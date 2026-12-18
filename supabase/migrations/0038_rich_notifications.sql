-- =============================================================================
-- Migration 0038: Rich Server-Side Notifications (QA context, AI Findings, Team)
-- =============================================================================
-- 1. Extend public.notification_type with AI_FINDING_SUBMITTED, MEMBER_JOINED,
--    ROLE_CHANGED, and INVITATION_DECLINED.
-- 2. Upgrade notify_issue_changes() to store actionable context (QA failure
--    reasons, QA verification notes, priority/due dates) instead of repeating
--    the issue title, align FOR_TESTING alerts with reporter-only QA, and
--    notify assignees when their resolved ticket is closed.
-- 3. Add table-level triggers for newly submitted AI findings (notifying QA &
--    Owners without duplicating on idempotent retries), project member joins &
--    role changes, and declined invitations — without modifying hardened RPCs.
-- =============================================================================

-- Top-level enum additions (cannot be used in the same transaction block).
alter type public.notification_type add value if not exists 'AI_FINDING_SUBMITTED';
alter type public.notification_type add value if not exists 'MEMBER_JOINED';
alter type public.notification_type add value if not exists 'ROLE_CHANGED';
alter type public.notification_type add value if not exists 'INVITATION_DECLINED';

-- 1. Rich issue lifecycle notifications
create or replace function public.notify_issue_changes()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := coalesce(auth.uid(), new.reporter_id);
  v_project_key text;
  v_issue_ref text;
  v_qa record;
  v_detail text;
  v_member record;
  v_priority_label text := initcap(new.priority::text);
begin
  select p.key into v_project_key
  from public.projects p
  where p.id = new.project_id;

  v_issue_ref := case
    when v_project_key is not null then format('[%s-%s]', v_project_key, new.issue_number)
    else format('Issue #%s', new.issue_number)
  end;

  -- On INSERT: notify assignee when created with an owner
  if (TG_OP = 'INSERT') then
    if new.assignee_id is not null then
      v_detail := format(
        'Priority: %s%s',
        v_priority_label,
        case when new.resolve_by is not null then format(' · Due %s', new.resolve_by) else '' end
      );
      perform public.create_notification(
        new.assignee_id,
        v_actor,
        'ISSUE_ASSIGNED',
        format('%s assigned to you', v_issue_ref),
        v_detail,
        new.project_id,
        new.id
      );
    end if;

  elsif (TG_OP = 'UPDATE') then
    -- Assignment changes
    if new.assignee_id is distinct from old.assignee_id and new.assignee_id is not null then
      v_detail := format(
        'Priority: %s%s',
        v_priority_label,
        case when new.resolve_by is not null then format(' · Due %s', new.resolve_by) else '' end
      );
      perform public.create_notification(
        new.assignee_id,
        v_actor,
        'ISSUE_ASSIGNED',
        format('%s assigned to you', v_issue_ref),
        v_detail,
        new.project_id,
        new.id
      );
    end if;

    -- Workflow status transitions
    if new.status is distinct from old.status then
      if new.status = 'FOR_TESTING' then
        -- Reporter-only QA (migration 0021/0025): alert the reporter directly first
        if new.reporter_id is not null then
          perform public.create_notification(
            new.reporter_id,
            v_actor,
            'READY_FOR_TESTING',
            format('%s is ready for your QA verification', v_issue_ref),
            format('Fix submitted for testing · Priority: %s', v_priority_label),
            new.project_id,
            new.id
          );
          -- Give project Owners visibility without spamming unrelated QA members
          for v_member in
            select m.user_id
            from public.project_members m
            where m.project_id = new.project_id
              and m.role = 'OWNER'
              and m.user_id <> v_actor
              and m.user_id is distinct from new.reporter_id
          loop
            perform public.create_notification(
              v_member.user_id,
              v_actor,
              'READY_FOR_TESTING',
              format('%s is ready for QA testing', v_issue_ref),
              format('Awaiting reporter QA verification · Priority: %s', v_priority_label),
              new.project_id,
              new.id
            );
          end loop;
        else
          -- Legacy/orphaned reporter fallback: notify Owners & QA
          for v_member in
            select m.user_id
            from public.project_members m
            where m.project_id = new.project_id
              and m.role in ('QA', 'OWNER')
              and m.user_id <> v_actor
          loop
            perform public.create_notification(
              v_member.user_id,
              v_actor,
              'READY_FOR_TESTING',
              format('%s is ready for QA testing', v_issue_ref),
              format('Fix submitted for testing · Priority: %s', v_priority_label),
              new.project_id,
              new.id
            );
          end loop;
        end if;

      elsif new.status = 'PASSED' then
        select qv.comment into v_qa
        from public.qa_verifications qv
        where qv.issue_id = new.id and qv.result = 'PASSED'
        order by qv.verified_at desc, qv.id desc
        limit 1;

        v_detail := left(
          coalesce(
            nullif(btrim(v_qa.comment), ''),
            'Passed QA verification and ready to close.'
          ),
          500
        );

        if new.reporter_id is not null then
          perform public.create_notification(
            new.reporter_id,
            v_actor,
            'QA_PASSED',
            format('%s passed QA verification', v_issue_ref),
            v_detail,
            new.project_id,
            new.id
          );
        end if;
        if new.assignee_id is not null and new.assignee_id is distinct from new.reporter_id then
          perform public.create_notification(
            new.assignee_id,
            v_actor,
            'QA_PASSED',
            format('%s passed QA verification', v_issue_ref),
            v_detail,
            new.project_id,
            new.id
          );
        end if;

      elsif new.status = 'FAILED' then
        select qv.failure_reason, qv.comment into v_qa
        from public.qa_verifications qv
        where qv.issue_id = new.id and qv.result = 'FAILED'
        order by qv.verified_at desc, qv.id desc
        limit 1;

        v_detail := left(
          coalesce(
            nullif(btrim(v_qa.failure_reason), ''),
            nullif(btrim(v_qa.comment), ''),
            'Rework required after QA verification.'
          ),
          500
        );

        if new.assignee_id is not null then
          perform public.create_notification(
            new.assignee_id,
            v_actor,
            'QA_FAILED',
            format('%s failed QA verification', v_issue_ref),
            v_detail,
            new.project_id,
            new.id
          );
        end if;

      elsif new.status = 'DONE' then
        v_detail := 'Ticket verified and marked closed.';
        if new.reporter_id is not null then
          perform public.create_notification(
            new.reporter_id,
            v_actor,
            'ISSUE_DONE',
            format('%s was closed', v_issue_ref),
            v_detail,
            new.project_id,
            new.id
          );
        end if;
        if new.assignee_id is not null and new.assignee_id is distinct from new.reporter_id then
          perform public.create_notification(
            new.assignee_id,
            v_actor,
            'ISSUE_DONE',
            format('%s was closed', v_issue_ref),
            v_detail,
            new.project_id,
            new.id
          );
        end if;
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_notify_issue_changes on public.issues;
create trigger trg_notify_issue_changes
after insert or update on public.issues
for each row execute function public.notify_issue_changes();

-- 2. Notify project Owners & QA when an AI assistant submits a new pending finding
create or replace function public.notify_ai_finding_submitted()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_project record;
  v_reviewer record;
  v_location text;
  v_message text;
begin
  if new.status <> 'PENDING' then
    return new;
  end if;

  select p.key, p.name, p.archived into v_project
  from public.projects p
  where p.id = new.project_id;

  if not found or v_project.archived then
    return new;
  end if;

  v_location := case
    when new.file_path is not null then
      format(
        ' (%s%s)',
        new.file_path,
        case when new.line_start is not null then ':' || new.line_start::text else '' end
      )
    else ''
  end;

  v_message := left(btrim(new.title) || v_location, 300);

  for v_reviewer in
    select m.user_id
    from public.project_members m
    where m.project_id = new.project_id
      and m.role in ('OWNER', 'QA')
  loop
    perform public.create_notification(
      v_reviewer.user_id,
      null,
      'AI_FINDING_SUBMITTED',
      format('[%s] New %s-priority AI finding awaiting review', v_project.key, lower(new.suggested_priority::text)),
      v_message,
      new.project_id,
      null
    );
  end loop;

  return new;
end;
$$;

drop trigger if exists trg_notify_ai_finding_submitted on public.ai_findings;
create trigger trg_notify_ai_finding_submitted
after insert on public.ai_findings
for each row execute function public.notify_ai_finding_submitted();

-- 3. Notify project Owners on member join, and notify members on role changes
create or replace function public.notify_project_member_changes()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_project record;
  v_member_name text;
  v_owner record;
begin
  select p.key, p.name, p.archived into v_project
  from public.projects p
  where p.id = new.project_id;

  if not found or v_project.archived then
    return new;
  end if;

  if (TG_OP = 'INSERT') then
    select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'A team member')
    into v_member_name
    from public.profiles pr
    where pr.id = new.user_id;

    for v_owner in
      select m.user_id
      from public.project_members m
      where m.project_id = new.project_id
        and m.role = 'OWNER'
        and m.user_id <> new.user_id
    loop
      perform public.create_notification(
        v_owner.user_id,
        new.user_id,
        'MEMBER_JOINED',
        format('%s joined %s', coalesce(v_member_name, 'A team member'), v_project.name),
        format('Joined [%s] as %s.', v_project.key, initcap(new.role::text)),
        new.project_id,
        null
      );
    end loop;

  elsif (TG_OP = 'UPDATE') then
    if new.role is distinct from old.role then
      perform public.create_notification(
        new.user_id,
        auth.uid(),
        'ROLE_CHANGED',
        format('Your role in %s changed to %s', v_project.name, initcap(new.role::text)),
        format('Updated from %s to %s in [%s].', initcap(old.role::text), initcap(new.role::text), v_project.key),
        new.project_id,
        null
      );
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_notify_project_member_changes on public.project_members;
create trigger trg_notify_project_member_changes
after insert or update on public.project_members
for each row execute function public.notify_project_member_changes();

-- 4. Notify inviter (or project Owners) when a pending invitation is declined
create or replace function public.notify_invitation_declined()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_project record;
  v_decliner_name text;
  v_actor uuid := auth.uid();
  v_owner record;
begin
  if old.status <> 'PENDING' or new.status <> 'DECLINED' then
    return new;
  end if;

  select p.key, p.name, p.archived into v_project
  from public.projects p
  where p.id = new.project_id;

  if not found or v_project.archived then
    return new;
  end if;

  if v_actor is not null then
    select coalesce(nullif(btrim(pr.full_name), ''), new.email)
    into v_decliner_name
    from public.profiles pr
    where pr.id = v_actor;
  end if;
  v_decliner_name := coalesce(v_decliner_name, new.email);

  if new.invited_by is not null and exists (
    select 1 from public.project_members m
    where m.project_id = new.project_id and m.user_id = new.invited_by
  ) then
    perform public.create_notification(
      new.invited_by,
      v_actor,
      'INVITATION_DECLINED',
      format('Invitation to %s was declined', v_project.name),
      format('%s declined the %s invitation for [%s].', v_decliner_name, initcap(new.role::text), v_project.key),
      new.project_id,
      null
    );
  else
    for v_owner in
      select m.user_id
      from public.project_members m
      where m.project_id = new.project_id and m.role = 'OWNER'
    loop
      perform public.create_notification(
        v_owner.user_id,
        v_actor,
        'INVITATION_DECLINED',
        format('Invitation to %s was declined', v_project.name),
        format('%s declined the %s invitation for [%s].', v_decliner_name, initcap(new.role::text), v_project.key),
        new.project_id,
        null
      );
    end loop;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_notify_invitation_declined on public.project_invitations;
create trigger trg_notify_invitation_declined
after update on public.project_invitations
for each row execute function public.notify_invitation_declined();

notify pgrst, 'reload schema';

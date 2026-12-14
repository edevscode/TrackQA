-- =============================================================================
-- TrackQA — Tier-1 Security Hardening (Zero Functional Impact)
-- =============================================================================
-- 1. Revoke direct execution of internal notification helper from all API roles.
-- 2. Revoke inherited PUBLIC/anon EXECUTE on legacy SECURITY DEFINER RPCs.
-- 3. Add explicit auth.uid() guards to accept/decline invitation RPCs.
-- 4. Prevent cross-project comment reassignment and DONE-freeze bypass on
--    public.issue_comments updates.
-- 5. Enforce DONE-issue freeze and active membership on
--    public.qa_verification_attachments INSERT/DELETE policies.
-- 6. Allow auth.users -> profiles.email sync while still blocking client edits.
-- 7. Constrain public avatars bucket size and allowed image MIME types.
-- =============================================================================

begin;

-- 1. Block direct API calls to internal notification helper (triggers still run as owner).
revoke all on function public.create_notification(
  uuid, uuid, public.notification_type, text, text, uuid, uuid
) from public, anon, authenticated, service_role;

-- 2. Revoke inherited PUBLIC and anon execution on legacy RPCs/helpers.
revoke execute on function public.is_project_member(uuid, uuid) from public, anon;
grant execute on function public.is_project_member(uuid, uuid) to authenticated;

revoke execute on function public.get_project_role(uuid, uuid) from public, anon;
grant execute on function public.get_project_role(uuid, uuid) to authenticated;

revoke execute on function public.is_project_owner(uuid, uuid) from public, anon;
grant execute on function public.is_project_owner(uuid, uuid) to authenticated;

revoke execute on function public.create_project(text, text, text) from public, anon;
grant execute on function public.create_project(text, text, text) to authenticated;

revoke execute on function public.invite_member(uuid, text, public.project_role) from public, anon;
grant execute on function public.invite_member(uuid, text, public.project_role) to authenticated;

revoke execute on function public.join_project_with_access_code(text) from public, anon;
grant execute on function public.join_project_with_access_code(text) to authenticated;

revoke execute on function public.regenerate_project_access_code(uuid) from public, anon;
grant execute on function public.regenerate_project_access_code(uuid) to authenticated;

revoke execute on function public.generate_project_access_code() from public, anon;
grant execute on function public.generate_project_access_code() to authenticated;

-- 3. Add explicit auth.uid() guards to invitation acceptance/decline RPCs.
create or replace function public.accept_project_invitation(p_invitation_id uuid)
returns public.project_members
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_invitation public.project_invitations;
  v_member public.project_members;
  v_email text;
begin
  if v_actor is null then
    raise exception 'You must be signed in to accept an invitation' using errcode = '42501';
  end if;

  select email into v_email from auth.users where id = v_actor;

  select * into v_invitation
  from public.project_invitations
  where id = p_invitation_id
  for update;

  if v_invitation is null then
    raise exception 'Invitation not found';
  end if;

  if v_invitation.status <> 'PENDING' then
    raise exception 'Invitation is no longer pending';
  end if;

  if v_invitation.expires_at < now() then
    update public.project_invitations set status = 'EXPIRED' where id = p_invitation_id;
    raise exception 'Invitation has expired';
  end if;

  if lower(v_email) is distinct from v_invitation.email then
    raise exception 'This invitation was not sent to your account email';
  end if;

  insert into public.project_members (project_id, user_id, role)
  values (v_invitation.project_id, v_actor, v_invitation.role)
  on conflict (project_id, user_id) do update set role = excluded.role
  returning * into v_member;

  update public.project_invitations
  set status = 'ACCEPTED', responded_at = now()
  where id = p_invitation_id;

  return v_member;
end;
$$;

create or replace function public.decline_project_invitation(p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_email text;
  v_invitation_email text;
begin
  if v_actor is null then
    raise exception 'You must be signed in to decline an invitation' using errcode = '42501';
  end if;

  select email into v_email from auth.users where id = v_actor;
  select email into v_invitation_email from public.project_invitations where id = p_invitation_id;

  if v_invitation_email is null then
    raise exception 'Invitation not found';
  end if;

  if lower(v_email) is distinct from v_invitation_email then
    raise exception 'This invitation was not sent to your account email';
  end if;

  update public.project_invitations
  set status = 'DECLINED', responded_at = now()
  where id = p_invitation_id and status = 'PENDING';
end;
$$;

revoke execute on function public.accept_project_invitation(uuid) from public, anon;
grant execute on function public.accept_project_invitation(uuid) to authenticated;

revoke execute on function public.decline_project_invitation(uuid) from public, anon;
grant execute on function public.decline_project_invitation(uuid) to authenticated;

-- 4. Lock immutable columns on public.issue_comments and tighten UPDATE RLS.
create or replace function public.guard_issue_comment_update()
returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if new.id is distinct from old.id
     or new.issue_id is distinct from old.issue_id
     or new.author_id is distinct from old.author_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Comment identity, issue, author, and creation timestamp cannot be changed'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_issue_comment_update() from public, anon, authenticated;

drop trigger if exists trg_guard_issue_comment_update on public.issue_comments;
create trigger trg_guard_issue_comment_update
before update on public.issue_comments
for each row execute function public.guard_issue_comment_update();

drop policy if exists "issue_comments_update_author" on public.issue_comments;
create policy "issue_comments_update_author"
on public.issue_comments for update
to authenticated
using (
  author_id = (select auth.uid())
  and exists (
    select 1 from public.issues i
    where i.id = issue_comments.issue_id
      and public.is_project_member(i.project_id)
      and i.status <> 'DONE'
  )
)
with check (
  author_id = (select auth.uid())
  and exists (
    select 1 from public.issues i
    where i.id = issue_comments.issue_id
      and public.is_project_member(i.project_id)
      and i.status <> 'DONE'
  )
);

-- 5. Enforce DONE-issue freeze and active membership on qa_verification_attachments.
drop policy if exists "qa_verification_attachments_insert_verifier" on public.qa_verification_attachments;
create policy "qa_verification_attachments_insert_verifier"
on public.qa_verification_attachments for insert
to authenticated
with check (
  uploaded_by = (select auth.uid())
  and exists (
    select 1 from public.qa_verifications qv
    join public.issues i on i.id = qv.issue_id
    where qv.id = qa_verification_attachments.qa_verification_id
      and qv.qa_user_id = (select auth.uid())
      and public.is_project_member(i.project_id)
      and i.status <> 'DONE'
  )
);

drop policy if exists "qa_verification_attachments_delete_uploader_or_owner" on public.qa_verification_attachments;
create policy "qa_verification_attachments_delete_uploader_or_owner"
on public.qa_verification_attachments for delete
to authenticated
using (
  exists (
    select 1 from public.qa_verifications qv
    join public.issues i on i.id = qv.issue_id
    where qv.id = qa_verification_attachments.qa_verification_id
      and public.is_project_member(i.project_id)
      and i.status <> 'DONE'
      and (
        qa_verification_attachments.uploaded_by = (select auth.uid())
        or public.is_project_owner(i.project_id)
      )
  )
);

-- 6. Fix auth.users -> profiles.email sync while still blocking direct client email overrides.
create or replace function public.handle_user_email_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if new.email is distinct from old.email then
    update public.profiles
    set email = lower(new.email), updated_at = now()
    where id = new.id;
  end if;
  return new;
end;
$$;

create or replace function public.prevent_profile_email_override()
returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.email := old.email;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- 7. Constrain public avatars storage bucket to safe raster images and 5 MiB max.
update storage.buckets
set file_size_limit = 5242880
where id = 'avatars';

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'storage'
      and table_name = 'buckets'
      and column_name = 'allowed_mime_types'
  ) then
    execute $sql$
      update storage.buckets
      set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
      where id = 'avatars'
    $sql$;
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;

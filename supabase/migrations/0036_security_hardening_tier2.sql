-- =============================================================================
-- TrackQA — Tier-2 Security Hardening
-- =============================================================================
-- 1. Isolate projects.access_code via column-level SELECT revocation, an
--    owner-only get_project_access_code RPC, and Realtime column filtering.
-- 2. Upgrade generate_project_access_code() to CSPRNG (gen_random_bytes).
-- 3. Enforce pi.expires_at > now() on projects_select_invited.
-- 4. Lock immutable/sensitive project columns on direct client UPDATE, and
--    authorize co-owners in regenerate_project_access_code without UUID oracle.
-- 5. Enforce a 200-item pending AI findings cap per project in mcp_submit_finding
--    while preserving idempotent retries.
-- 6. Align issue-attachments storage upload policy with Owner/Reporter table rules
--    and restrict allowed_mime_types on real Supabase storage.
-- =============================================================================

begin;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- 1. Column-level isolation for projects.access_code
revoke select on public.projects from public, anon, authenticated;
grant select (
  id, name, key, description, owner_id, issue_seq,
  archived, archived_at, created_at, updated_at, timezone, mcp_enabled
) on public.projects to authenticated;

create or replace function public.get_project_access_code(p_project_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_code text;
begin
  if v_actor is null or not public.is_project_owner(p_project_id, v_actor) then
    raise exception 'Only a project owner can view the access code' using errcode = '42501';
  end if;

  select p.access_code into v_code
  from public.projects p
  where p.id = p_project_id;

  return v_code;
end;
$$;

revoke all on function public.get_project_access_code(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_project_access_code(uuid) to authenticated;

-- Exclude access_code from Realtime broadcasts on public.projects (PG15+ column list).
-- REPLICA IDENTITY DEFAULT (primary key `id`) is required whenever a publication
-- uses a column list that omits a table column.
alter table public.projects replica identity default;

do $$
begin
  alter publication supabase_realtime drop table public.projects;
exception when undefined_object or others then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.projects (
    id, name, key, description, owner_id, issue_seq,
    archived, archived_at, created_at, updated_at, timezone, mcp_enabled
  );
exception when undefined_object or others then null;
end $$;

-- 2. Upgrade project access code generator to CSPRNG (12 uppercase hex chars = 48 bits)
create or replace function public.generate_project_access_code()
returns text
language plpgsql
set search_path = pg_catalog, public, extensions, pg_temp
as $$
declare
  v_code text;
  v_exists boolean;
begin
  loop
    v_code := upper(encode(gen_random_bytes(6), 'hex'));
    select exists(select 1 from public.projects where access_code = v_code) into v_exists;
    if not v_exists then
      return v_code;
    end if;
  end loop;
end;
$$;

revoke execute on function public.generate_project_access_code() from public, anon;
grant execute on function public.generate_project_access_code() to authenticated;

-- Redact access_code from join_project_with_access_code return value so newly enrolled
-- developers do not receive the secret code in the RPC response payload.
create or replace function public.join_project_with_access_code(p_access_code text)
returns public.projects
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_code text;
  v_project public.projects;
  v_user_id uuid;
  v_is_member boolean;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'You must be signed in to join a project' using errcode = '42501';
  end if;

  v_code := upper(trim(p_access_code));
  if v_code is null or v_code = '' then
    raise exception 'Please enter a valid access code' using errcode = '22023';
  end if;

  select * into v_project
  from public.projects
  where upper(trim(access_code)) = v_code
    and not archived;

  if v_project is null then
    raise exception 'Invalid access code';
  end if;

  select exists(
    select 1 from public.project_members
    where project_id = v_project.id
      and user_id = v_user_id
  ) into v_is_member;

  if not v_is_member then
    insert into public.project_members (project_id, user_id, role)
    values (v_project.id, v_user_id, 'DEVELOPER');
  end if;

  v_project.access_code := null;
  return v_project;
end;
$$;

revoke execute on function public.join_project_with_access_code(text) from public, anon;
grant execute on function public.join_project_with_access_code(text) to authenticated;

-- 3. Require unexpired pending invitation in projects_select_invited
drop policy if exists "projects_select_invited" on public.projects;
create policy "projects_select_invited"
on public.projects for select
to authenticated
using (
  exists (
    select 1 from public.project_invitations pi
    where pi.project_id = projects.id
      and pi.status = 'PENDING'
      and pi.expires_at > now()
      and pi.email = lower((select auth.jwt() ->> 'email'))
  )
);

-- 4. Guard immutable/sensitive columns on direct client UPDATE to public.projects
--    and authorize any project OWNER (including co-owners) in regenerate_project_access_code.
create or replace function public.before_project_update()
returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if new.key is distinct from old.key then
    raise exception 'Project key cannot be changed after creation';
  end if;

  if current_user in ('authenticated', 'anon') then
    if new.id is distinct from old.id
       or new.owner_id is distinct from old.owner_id
       or new.issue_seq is distinct from old.issue_seq
       or new.access_code is distinct from old.access_code
       or new.created_at is distinct from old.created_at then
      raise exception 'Project identity, owner, sequence, and access code cannot be modified directly'
        using errcode = '42501';
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.regenerate_project_access_code(p_project_id uuid)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, extensions, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_new_code text;
begin
  if v_user_id is null then
    raise exception 'You must be signed in' using errcode = '42501';
  end if;

  if not public.is_project_owner(p_project_id, v_user_id) then
    raise exception 'Only the project owner can regenerate the access code' using errcode = '42501';
  end if;

  v_new_code := public.generate_project_access_code();

  update public.projects
  set access_code = v_new_code,
      updated_at = now()
  where id = p_project_id;

  return v_new_code;
end;
$$;

revoke execute on function public.regenerate_project_access_code(uuid) from public, anon;
grant execute on function public.regenerate_project_access_code(uuid) to authenticated;

-- 5. Add bounded pending AI findings cap (200 per project) in mcp_submit_finding
--    preserving exact function signature, arg names, search_path, grants, and idempotency.
create or replace function public.mcp_submit_finding(
  p_token_hash text, p_project_id uuid, p_submission_id text,
  p_title text, p_description text, p_severity public.issue_priority,
  p_file_path text default null, p_line_start integer default null,
  p_line_end integer default null, p_evidence_excerpt text default null
)
returns table(id uuid, project_id uuid, status text, issue_id uuid, created_at timestamptz)
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_access record;
  v_finding public.ai_findings;
  v_pending_count integer;
begin
  if p_project_id is null or p_submission_id is null
    or char_length(p_submission_id) not between 1 and 128 or btrim(p_submission_id) = ''
    or p_title is null or char_length(p_title) not between 1 and 240 or btrim(p_title) = ''
    or p_description is null or char_length(p_description) not between 1 and 8000 or btrim(p_description) = ''
    or p_severity is null
    or (p_file_path is not null and (char_length(p_file_path) not between 1 and 1024 or btrim(p_file_path) = ''))
    or (p_line_start is not null and (p_file_path is null or p_line_start < 1))
    or (p_line_end is not null and (p_line_start is null or p_line_end < p_line_start))
    or char_length(p_evidence_excerpt) > 4000 then
    raise exception 'Invalid finding input' using errcode = '22023';
  end if;

  select * into v_access from public.resolve_mcp_connection(p_token_hash);
  if not found or v_access.project_id <> p_project_id then
    raise exception 'Connection unavailable' using errcode = '42501';
  end if;
  -- Serialize with disable/archive, membership removal and revocation. Recheck
  -- after acquiring all locks rather than trusting a previous resolver result.
  perform 1 from public.projects p where p.id = v_access.project_id for share;
  perform 1 from public.project_members m
    where m.project_id = v_access.project_id and m.user_id = v_access.user_id for share;
  perform 1 from public.mcp_connections c where c.id = v_access.connection_id for share;
  if not exists (select 1 from public.resolve_mcp_connection(p_token_hash) a
    where a.connection_id = v_access.connection_id and a.project_id = p_project_id) then
    raise exception 'Connection unavailable' using errcode = '42501';
  end if;

  -- Check for an existing idempotent submission before enforcing the pending queue cap.
  select f.* into v_finding from public.ai_findings f
    where f.connection_id = v_access.connection_id and f.submission_id = p_submission_id;

  if not found then
    select count(*)::integer into v_pending_count
    from public.ai_findings f
    where f.project_id = v_access.project_id
      and f.status = 'PENDING';

    if v_pending_count >= 200 then
      raise exception 'Pending AI findings limit reached for this project' using errcode = '54000';
    end if;

    insert into public.ai_findings as f
      (project_id, connection_id, submission_id, title, description, suggested_priority,
       file_path, line_start, line_end, evidence_excerpt)
    values (v_access.project_id, v_access.connection_id, p_submission_id, p_title,
      p_description, p_severity, p_file_path, p_line_start, p_line_end, p_evidence_excerpt)
    on conflict (connection_id, submission_id) do nothing;

    select f.* into strict v_finding from public.ai_findings f
      where f.connection_id = v_access.connection_id and f.submission_id = p_submission_id;
  end if;

  -- A retry with the same key and payload returns the existing finding, even
  -- after review. Reusing the key for different content must never overwrite it.
  if row(v_finding.title, v_finding.description, v_finding.suggested_priority,
      v_finding.file_path, v_finding.line_start, v_finding.line_end, v_finding.evidence_excerpt)
    is distinct from row(p_title, p_description, p_severity,
      p_file_path, p_line_start, p_line_end, p_evidence_excerpt) then
    raise exception 'Submission identifier already used for different content' using errcode = '22023';
  end if;
  return query select v_finding.id, v_finding.project_id, v_finding.status,
    v_finding.issue_id, v_finding.created_at;
end;
$$;

revoke all on function public.mcp_submit_finding(text,uuid,text,text,text,public.issue_priority,text,integer,integer,text)
  from public, anon, authenticated, service_role;
grant execute on function public.mcp_submit_finding(text,uuid,text,text,text,public.issue_priority,text,integer,integer,text)
  to service_role;

-- 6. Align issue-attachments storage upload policy with Owner/Reporter table rules
--    and restrict bucket allowed_mime_types (blocking HTML/SVG/JS active content).
drop policy if exists "issue_attachments_member_write" on storage.objects;
create policy "issue_attachments_member_write" on storage.objects for insert to authenticated
with check (
  bucket_id = 'issue-attachments' and exists (
    select 1 from public.issues i
    where i.project_id::text = (storage.foldername(name))[1]
      and i.id::text = (storage.foldername(name))[2]
      and public.is_project_member(i.project_id)
      and i.status <> 'DONE'
      and (public.is_project_owner(i.project_id) or i.reporter_id = auth.uid())
  )
);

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
      set allowed_mime_types = array[
        'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif',
        'video/mp4', 'video/webm', 'video/quicktime',
        'application/pdf', 'text/plain', 'text/csv', 'application/json',
        'application/zip', 'application/x-zip-compressed', 'application/octet-stream'
      ]
      where id = 'issue-attachments'
    $sql$;
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;

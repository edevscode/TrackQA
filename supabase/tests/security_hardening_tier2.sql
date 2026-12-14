-- Regression tests for 0036_security_hardening_tier2.sql
-- Executed automatically by tests/database.test.mjs inside a rolled-back transaction.
begin;

create temporary table tier2_fixture (
  owner_id uuid default gen_random_uuid(),
  co_owner_id uuid default gen_random_uuid(),
  dev_id uuid default gen_random_uuid(),
  reporter_id uuid default gen_random_uuid(),
  joiner_id uuid default gen_random_uuid(),
  expired_invitee_id uuid default gen_random_uuid(),
  active_invitee_id uuid default gen_random_uuid(),
  project_id uuid default gen_random_uuid(),
  issue_id uuid default gen_random_uuid()
);
insert into tier2_fixture default values;
grant select on tier2_fixture to authenticated, anon, service_role;

insert into auth.users (id, email)
select actor, actor::text || '@example.invalid'
from tier2_fixture f
cross join lateral unnest(array[
  f.owner_id, f.co_owner_id, f.dev_id, f.reporter_id,
  f.joiner_id, f.expired_invitee_id, f.active_invitee_id
]) actor;

insert into public.projects (id, name, key, owner_id)
select project_id, 'Tier2 Security Project',
  'T2' || upper(substr(replace(project_id::text, '-', ''), 1, 6)), owner_id
from tier2_fixture;

insert into public.project_members (project_id, user_id, role)
select f.project_id, actor, role
from tier2_fixture f
cross join lateral (values
  (f.owner_id, 'OWNER'::public.project_role),
  (f.co_owner_id, 'OWNER'::public.project_role),
  (f.reporter_id, 'QA'::public.project_role),
  (f.dev_id, 'DEVELOPER'::public.project_role)
) as m(actor, role);

-- Seed one active pending invitation and one expired pending invitation.
insert into public.project_invitations (project_id, email, role, invited_by, expires_at)
select project_id, active_invitee_id::text || '@example.invalid', 'DEVELOPER'::public.project_role, owner_id, now() + interval '7 days'
from tier2_fixture
union all
select project_id, expired_invitee_id::text || '@example.invalid', 'DEVELOPER'::public.project_role, owner_id, now() - interval '1 day'
from tier2_fixture;

-- Seed an issue reported by reporter_id and assigned to dev_id.
select set_config('request.jwt.claims', json_build_object(
  'sub', reporter_id, 'email', reporter_id::text || '@example.invalid', 'role', 'authenticated'
)::text, true) from tier2_fixture;
insert into public.issues (id, project_id, title, assignee_id)
select issue_id, project_id, 'Tier2 Storage Test Issue', dev_id from tier2_fixture;

-- 1. Verify column-level access_code isolation & owner-only RPC (including co-owners).
select set_config('request.jwt.claims', json_build_object(
  'sub', dev_id, 'email', dev_id::text || '@example.invalid', 'role', 'authenticated'
)::text, true) from tier2_fixture;
set local role authenticated;

do $$
declare
  f record;
  v_name text;
begin
  select * into f from tier2_fixture;

  -- Developer can read non-secret project columns.
  select name into v_name from public.projects where id = f.project_id;
  if v_name <> 'Tier2 Security Project' then
    raise exception 'Developer must still be able to read non-secret project columns';
  end if;

  -- Developer must NOT be able to select access_code column.
  begin
    execute format('select access_code from public.projects where id = %L', f.project_id);
    raise exception 'Developer must not be able to select projects.access_code';
  exception when insufficient_privilege then null; end;

  -- Developer must NOT be able to call get_project_access_code.
  begin
    perform public.get_project_access_code(f.project_id);
    raise exception 'Developer must not be able to call get_project_access_code';
  exception when insufficient_privilege then null; end;

  -- Assigned developer must NOT be able to upload directly into issue-attachments storage.
  begin
    insert into storage.objects (bucket_id, name, owner)
    values ('issue-attachments', f.project_id::text || '/' || f.issue_id::text || '/dev-upload', f.dev_id);
    raise exception 'Assigned developer must not upload to issue-attachments bucket';
  exception when insufficient_privilege then null; end;
end;
$$;

reset role;

-- 2. Verify expired pending invitee cannot read project row, while active invitee can read non-secret fields.
select set_config('request.jwt.claims', json_build_object(
  'sub', expired_invitee_id, 'email', expired_invitee_id::text || '@example.invalid', 'role', 'authenticated'
)::text, true) from tier2_fixture;
set local role authenticated;

do $$
declare
  f record;
begin
  select * into f from tier2_fixture;
  if exists (select 1 from public.projects where id = f.project_id) then
    raise exception 'Expired invitee must not see project row';
  end if;
end;
$$;

reset role;

select set_config('request.jwt.claims', json_build_object(
  'sub', active_invitee_id, 'email', active_invitee_id::text || '@example.invalid', 'role', 'authenticated'
)::text, true) from tier2_fixture;
set local role authenticated;

do $$
declare
  f record;
begin
  select * into f from tier2_fixture;
  if not exists (select 1 from public.projects where id = f.project_id) then
    raise exception 'Active unexpired invitee must see project row metadata';
  end if;
end;
$$;

reset role;

-- 3. Verify co-owner can view & rotate CSPRNG access code, and cannot directly tamper with owner_id/issue_seq/access_code.
select set_config('request.jwt.claims', json_build_object(
  'sub', co_owner_id, 'email', co_owner_id::text || '@example.invalid', 'role', 'authenticated'
)::text, true) from tier2_fixture;
set local role authenticated;

do $$
declare
  f record;
  v_code text;
  v_new_code text;
begin
  select * into f from tier2_fixture;

  v_code := public.get_project_access_code(f.project_id);
  if v_code is null or char_length(v_code) < 8 then
    raise exception 'Co-owner must be able to read project access code';
  end if;

  v_new_code := public.regenerate_project_access_code(f.project_id);
  if v_new_code !~ '^[0-9A-F]{12}$' then
    raise exception 'Regenerated CSPRNG access code must be 12 uppercase hex chars, got %', v_new_code;
  end if;

  -- Normal project metadata update must still work.
  update public.projects set name = 'Tier2 Updated Name', mcp_enabled = true where id = f.project_id;

  -- Direct update of owner_id must be blocked.
  begin
    update public.projects set owner_id = f.co_owner_id where id = f.project_id;
    raise exception 'Direct update of projects.owner_id must be blocked';
  exception when insufficient_privilege then null; end;

  -- Direct update of issue_seq must be blocked.
  begin
    update public.projects set issue_seq = 9999 where id = f.project_id;
    raise exception 'Direct update of projects.issue_seq must be blocked';
  exception when insufficient_privilege then null; end;

  -- Direct update of access_code must be blocked.
  begin
    update public.projects set access_code = '1' where id = f.project_id;
    raise exception 'Direct update of projects.access_code must be blocked';
  exception when insufficient_privilege then null; end;
end;
$$;

reset role;

-- 4. Verify join_project_with_access_code succeeds with rotated code and redacts access_code from return payload.
select set_config('request.jwt.claims', json_build_object(
  'sub', joiner_id, 'email', joiner_id::text || '@example.invalid', 'role', 'authenticated'
)::text, true) from tier2_fixture;
set local role authenticated;

do $$
declare
  f record;
  v_code text;
  v_joined public.projects;
begin
  select * into f from tier2_fixture;
  -- Read code temporarily as superuser? Instead test via a known rotated code fetched before role switch.
  null;
end;
$$;

reset role;

do $$
declare
  f record;
  v_code text;
  v_joined public.projects;
begin
  select * into f from tier2_fixture;
  select access_code into v_code from public.projects where id = f.project_id;

  perform set_config('request.jwt.claims', json_build_object(
    'sub', f.joiner_id, 'email', f.joiner_id::text || '@example.invalid', 'role', 'authenticated'
  )::text, true);
  set local role authenticated;

  select * into v_joined from public.join_project_with_access_code(v_code);
  if v_joined.id <> f.project_id then
    raise exception 'Expected joiner to join project via rotated code';
  end if;
  if v_joined.access_code is not null then
    raise exception 'join_project_with_access_code must redact access_code in returned row';
  end if;
end;
$$;

reset role;

-- 5. Verify mcp_submit_finding enforces 200-pending cap while preserving idempotent retries.
do $$
declare
  f record;
  v_conn_id uuid;
  v_token text;
  v_hash text;
  v_retry_id uuid;
  v_first_id uuid;
begin
  select * into f from tier2_fixture;

  perform set_config('request.jwt.claims', json_build_object(
    'sub', f.owner_id, 'email', f.owner_id::text || '@example.invalid', 'role', 'authenticated'
  )::text, true);
  set local role authenticated;

  select connection_id, access_token into v_conn_id, v_token
  from public.issue_mcp_connection_token(f.project_id, f.dev_id, 'Cap Test Agent');
  v_hash := encode(digest(v_token, 'sha256'), 'hex');

  reset role;
  -- Seed 199 pending findings directly, then submit #200 via RPC.
  insert into public.ai_findings (project_id, connection_id, submission_id, title, description, suggested_priority)
  select f.project_id, v_conn_id, 'seed-' || g::text, 'Seed finding ' || g::text, 'Desc', 'LOW'::public.issue_priority
  from generate_series(1, 199) g;

  set local role service_role;

  -- Submission #200 succeeds.
  select id into v_first_id from public.mcp_submit_finding(
    v_hash, f.project_id, 'sub-200', 'Finding 200', 'Desc 200', 'LOW'::public.issue_priority,
    '1. Open page', 'Page loads', 'Page crashes'
  );
  if v_first_id is null then
    raise exception '200th pending finding must succeed';
  end if;

  -- Idempotent retry of sub-200 still succeeds at cap.
  select id into v_retry_id from public.mcp_submit_finding(
    v_hash, f.project_id, 'sub-200', 'Finding 200', 'Desc 200', 'LOW'::public.issue_priority,
    '1. Open page', 'Page loads', 'Page crashes'
  );
  if v_retry_id <> v_first_id then
    raise exception 'Idempotent retry at cap must return existing finding id';
  end if;

  -- Submission #201 must fail with SQLSTATE 54000 (program_limit_exceeded).
  begin
    perform public.mcp_submit_finding(
      v_hash, f.project_id, 'sub-201', 'Finding 201', 'Desc 201', 'LOW'::public.issue_priority,
      '1. Open page', 'Page loads', 'Page crashes'
    );
    raise exception '201st pending finding must be rejected';
  exception when program_limit_exceeded then
    null;
  end;
end;
$$;

reset role;
rollback;

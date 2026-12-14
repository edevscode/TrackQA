-- Regression tests for 0035_security_hardening_tier1.sql
-- Executed automatically by tests/database.test.mjs inside a rolled-back transaction.
begin;

create temporary table tier1_fixture (
  owner_a uuid default gen_random_uuid(),
  owner_b uuid default gen_random_uuid(),
  proj_a uuid default gen_random_uuid(),
  proj_b uuid default gen_random_uuid(),
  issue_a_open uuid default gen_random_uuid(),
  issue_a_done uuid default gen_random_uuid(),
  issue_b_open uuid default gen_random_uuid(),
  comment_a uuid default gen_random_uuid(),
  verif_done uuid default gen_random_uuid(),
  verif_open uuid default gen_random_uuid()
);
insert into tier1_fixture default values;
grant select on tier1_fixture to authenticated, anon;

insert into auth.users (id, email)
select owner_a, 'owner-a-' || owner_a::text || '@example.invalid' from tier1_fixture
union all
select owner_b, 'owner-b-' || owner_b::text || '@example.invalid' from tier1_fixture;

-- 1. Verify avatars bucket size limit is 5 MiB.
do $$
declare
  v_limit bigint;
begin
  select file_size_limit into v_limit from storage.buckets where id = 'avatars';
  if v_limit is distinct from 5242880 then
    raise exception 'Expected avatars file_size_limit = 5242880, got %', v_limit;
  end if;
end;
$$;

-- 2. Verify auth.users email update syncs to profiles.email while client UPDATE cannot override it.
do $$
declare
  f record;
  v_synced text;
begin
  select * into f from tier1_fixture;
  update auth.users set email = 'Synced-' || f.owner_a::text || '@Example.Invalid' where id = f.owner_a;
  select email into v_synced from public.profiles where id = f.owner_a;
  if v_synced <> lower('Synced-' || f.owner_a::text || '@Example.Invalid') then
    raise exception 'auth.users email change failed to sync to profiles.email (got %)', v_synced;
  end if;
end;
$$;

-- Seed two separate projects and issues as owner_a and owner_b.
select set_config('request.jwt.claims', json_build_object(
  'sub', owner_a, 'email', lower('Synced-' || owner_a::text || '@Example.Invalid'), 'role', 'authenticated'
)::text, true) from tier1_fixture;
set local role authenticated;

do $$
declare
  f record;
  v_email text;
begin
  select * into f from tier1_fixture;

  -- Direct client profile email override must still be blocked.
  update public.profiles set email = 'spoofed@evil.invalid' where id = f.owner_a;
  select email into v_email from public.profiles where id = f.owner_a;
  if v_email = 'spoofed@evil.invalid' then
    raise exception 'Client was allowed to override profiles.email directly';
  end if;

  -- Direct call to create_notification must fail for authenticated.
  begin
    perform public.create_notification(
      f.owner_b, f.owner_a, 'INVITATION'::public.notification_type,
      'Spoofed', 'Body', null, null
    );
    raise exception 'authenticated must not be able to execute create_notification';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;

reset role;

-- Create projects and issues directly as superuser for clean fixture setup.
insert into public.projects (id, name, key, owner_id)
select proj_a, 'Proj A', 'PA' || upper(substr(replace(proj_a::text, '-', ''), 1, 6)), owner_a from tier1_fixture
union all
select proj_b, 'Proj B', 'PB' || upper(substr(replace(proj_b::text, '-', ''), 1, 6)), owner_b from tier1_fixture;

insert into public.project_members (project_id, user_id, role)
select proj_a, owner_a, 'OWNER'::public.project_role from tier1_fixture
union all
select proj_b, owner_b, 'OWNER'::public.project_role from tier1_fixture;

select set_config('request.jwt.claims', json_build_object('sub', owner_a, 'role', 'authenticated')::text, true) from tier1_fixture;
insert into public.issues (id, project_id, title, assignee_id)
select issue_a_open, proj_a, 'Open Issue A', owner_a from tier1_fixture
union all
select issue_a_done, proj_a, 'Done Issue A', owner_a from tier1_fixture;

-- Advance issue_a_done through lifecycle to DONE and attach a QA verification row.
update public.issues set status = 'IN_PROGRESS' where id = (select issue_a_done from tier1_fixture);
update public.issues set status = 'FOR_TESTING' where id = (select issue_a_done from tier1_fixture);
insert into public.qa_verifications (id, issue_id, qa_user_id, result)
select verif_done, issue_a_done, owner_a, 'PASSED' from tier1_fixture;
update public.issues set status = 'PASSED' where id = (select issue_a_done from tier1_fixture);
-- Also add a verification row on issue_a_open while still active.
update public.issues set status = 'IN_PROGRESS' where id = (select issue_a_open from tier1_fixture);
update public.issues set status = 'FOR_TESTING' where id = (select issue_a_open from tier1_fixture);
insert into public.qa_verifications (id, issue_id, qa_user_id, result)
select verif_open, issue_a_open, owner_a, 'FAILED' from tier1_fixture;
update public.issues set status = 'FAILED' where id = (select issue_a_open from tier1_fixture);

-- Seed an existing verification attachment before closing issue_a_done.
insert into public.qa_verification_attachments (qa_verification_id, uploaded_by, storage_path, file_name)
select verif_done, owner_a, proj_a::text || '/' || issue_a_done::text || '/preclose', 'preclose.png' from tier1_fixture;

update public.issues set status = 'DONE' where id = (select issue_a_done from tier1_fixture);

select set_config('request.jwt.claims', json_build_object('sub', owner_b, 'role', 'authenticated')::text, true) from tier1_fixture;
insert into public.issues (id, project_id, title)
select issue_b_open, proj_b, 'Open Issue B' from tier1_fixture;

-- 3. Verify anon cannot call create_notification or legacy SECURITY DEFINER RPCs.
select set_config('request.jwt.claims', '{}', true);
set local role anon;

do $$
declare
  f record;
begin
  select * into f from tier1_fixture;

  begin
    perform public.create_notification(f.owner_a, f.owner_b, 'INVITATION'::public.notification_type, 'x', 'y', f.proj_a, null);
    raise exception 'anon must not execute create_notification';
  exception when insufficient_privilege then null; end;

  begin
    perform public.is_project_member(f.proj_a, f.owner_a);
    raise exception 'anon must not execute is_project_member';
  exception when insufficient_privilege then null; end;

  begin
    perform public.get_project_role(f.proj_a, f.owner_a);
    raise exception 'anon must not execute get_project_role';
  exception when insufficient_privilege then null; end;

  begin
    perform public.is_project_owner(f.proj_a, f.owner_a);
    raise exception 'anon must not execute is_project_owner';
  exception when insufficient_privilege then null; end;

  begin
    perform public.accept_project_invitation(gen_random_uuid());
    raise exception 'anon must not execute accept_project_invitation';
  exception when insufficient_privilege then null; end;

  begin
    perform public.decline_project_invitation(gen_random_uuid());
    raise exception 'anon must not execute decline_project_invitation';
  exception when insufficient_privilege then null; end;

  begin
    perform public.join_project_with_access_code('ABCDEF12');
    raise exception 'anon must not execute join_project_with_access_code';
  exception when insufficient_privilege then null; end;

  begin
    perform public.generate_project_access_code();
    raise exception 'anon must not execute generate_project_access_code';
  exception when insufficient_privilege then null; end;
end;
$$;

reset role;

-- 4. Verify issue_comments update locks issue_id and blocks cross-project & DONE comment moves,
--    while normal content edits still succeed.
-- 5. Verify qa_verification_attachments blocks INSERT/DELETE on DONE issues,
--    while normal INSERT/DELETE on non-DONE issues still succeed.
select set_config('request.jwt.claims', json_build_object(
  'sub', owner_a, 'email', lower('Synced-' || owner_a::text || '@Example.Invalid'), 'role', 'authenticated'
)::text, true) from tier1_fixture;
set local role authenticated;

do $$
declare
  f record;
  v_deleted integer;
  v_att_id uuid;
begin
  select * into f from tier1_fixture;

  insert into public.issue_comments (id, issue_id, author_id, content)
  values (f.comment_a, f.issue_a_open, f.owner_a, 'Initial comment');

  -- Legitimate content update must still work.
  update public.issue_comments set content = 'Updated comment' where id = f.comment_a;

  -- Moving comment to another project's issue must fail.
  begin
    update public.issue_comments set issue_id = f.issue_b_open where id = f.comment_a;
    raise exception 'Author must not move comment to another project issue';
  exception when invalid_parameter_value or insufficient_privilege then
    null;
  end;

  -- Moving comment to a DONE issue must fail.
  begin
    update public.issue_comments set issue_id = f.issue_a_done where id = f.comment_a;
    raise exception 'Author must not move comment onto a DONE issue';
  exception when invalid_parameter_value or insufficient_privilege then
    null;
  end;

  -- Changing created_at must fail.
  begin
    update public.issue_comments set created_at = now() - interval '10 days' where id = f.comment_a;
    raise exception 'Author must not backdate comment created_at';
  exception when invalid_parameter_value then
    null;
  end;

  -- Inserting QA verification attachment on DONE issue must fail.
  begin
    insert into public.qa_verification_attachments (qa_verification_id, uploaded_by, storage_path, file_name)
    values (f.verif_done, f.owner_a, f.proj_a::text || '/' || f.issue_a_done::text || '/late', 'late.png');
    raise exception 'Must not insert qa_verification_attachments on DONE issue';
  exception when insufficient_privilege then
    null;
  end;

  -- Deleting QA verification attachment on DONE issue must affect 0 rows.
  delete from public.qa_verification_attachments where qa_verification_id = f.verif_done;
  get diagnostics v_deleted = row_count;
  if v_deleted <> 0 then
    raise exception 'Must not delete qa_verification_attachments on DONE issue';
  end if;

  -- Inserting & deleting QA verification attachment on active (non-DONE) issue must still work.
  insert into public.qa_verification_attachments (qa_verification_id, uploaded_by, storage_path, file_name)
  values (f.verif_open, f.owner_a, f.proj_a::text || '/' || f.issue_a_open::text || '/active', 'active.png')
  returning id into v_att_id;

  delete from public.qa_verification_attachments where id = v_att_id;
  get diagnostics v_deleted = row_count;
  if v_deleted <> 1 then
    raise exception 'Expected active QA verification attachment delete to succeed';
  end if;
end;
$$;

reset role;
rollback;

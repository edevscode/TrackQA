begin;

do $$
declare
  v_owner uuid := '10000000-0000-4000-8000-000000000001';
  v_qa uuid := '10000000-0000-4000-8000-000000000002';
  v_dev uuid := '10000000-0000-4000-8000-000000000003';
  v_invitee uuid := '10000000-0000-4000-8000-000000000004';
  v_project public.projects;
  v_issue_id uuid;
  v_inv_id uuid;
  v_code text;
  v_token text;
  v_hash text;
  v_notif record;
  v_count integer;
begin
  -- Seed auth users (handle_new_user creates profiles automatically)
  insert into auth.users (id, email, raw_user_meta_data) values
    (v_owner, 'notif-owner@example.test', '{"full_name":"Owner User"}'),
    (v_qa, 'notif-qa@example.test', '{"full_name":"QA Reviewer"}'),
    (v_dev, 'notif-dev@example.test', '{"full_name":"Dev Engineer"}'),
    (v_invitee, 'notif-invitee@example.test', '{"full_name":"Declining Invitee"}');

  -- Authenticate as Owner and create project
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select * into v_project from public.create_project('Notification Test App', 'NTF', null);

  -- Owner creating a project must not generate a self MEMBER_JOINED notification
  select count(*) into v_count from public.notifications where type = 'MEMBER_JOINED' and project_id = v_project.id;
  if v_count <> 0 then
    raise exception 'Expected 0 MEMBER_JOINED notifications on project creation, got %', v_count;
  end if;

  -- Regenerate access code and have Dev join -> Owner gets MEMBER_JOINED
  select public.get_project_access_code(v_project.id) into v_code;
  perform set_config('request.jwt.claims', json_build_object('sub', v_dev, 'role', 'authenticated')::text, true);
  perform public.join_project_with_access_code(v_code);

  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  select * into v_notif from public.notifications
  where recipient_id = v_owner and project_id = v_project.id and type = 'MEMBER_JOINED'
  order by created_at desc limit 1;
  if not found or v_notif.actor_id <> v_dev or v_notif.message not like '%Developer%' then
    raise exception 'Expected MEMBER_JOINED notification for owner with dev actor, got %', v_notif;
  end if;

  -- Have QA join via access code, then Owner upgrades QA role -> QA gets ROLE_CHANGED
  perform set_config('request.jwt.claims', json_build_object('sub', v_qa, 'role', 'authenticated')::text, true);
  perform public.join_project_with_access_code(v_code);

  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  update public.project_members set role = 'QA' where project_id = v_project.id and user_id = v_qa;

  perform set_config('request.jwt.claims', json_build_object('sub', v_qa, 'role', 'authenticated')::text, true);
  select * into v_notif from public.notifications
  where recipient_id = v_qa and project_id = v_project.id and type = 'ROLE_CHANGED'
  order by created_at desc limit 1;
  if not found or v_notif.actor_id <> v_owner or v_notif.message not like '%Developer to Qa%' then
    raise exception 'Expected ROLE_CHANGED notification for QA member, got %', v_notif;
  end if;

  -- Owner invites invitee, invitee declines -> Owner gets INVITATION_DECLINED
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  select id into v_inv_id from public.invite_member(v_project.id, 'notif-invitee@example.test', 'DEVELOPER');
  perform set_config('request.jwt.claims', json_build_object('sub', v_invitee, 'role', 'authenticated')::text, true);
  perform public.decline_project_invitation(v_inv_id);

  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  select * into v_notif from public.notifications
  where recipient_id = v_owner and project_id = v_project.id and type = 'INVITATION_DECLINED'
  order by created_at desc limit 1;
  if not found or v_notif.actor_id <> v_invitee or v_notif.message not like '%Declining Invitee%' then
    raise exception 'Expected INVITATION_DECLINED notification for owner, got %', v_notif;
  end if;

  -- QA reports an issue assigned to Dev -> Dev gets ISSUE_ASSIGNED with priority/due context (not duplicate title)
  perform set_config('request.jwt.claims', json_build_object('sub', v_qa, 'role', 'authenticated')::text, true);
  insert into public.issues (project_id, title, description, priority, assignee_id, resolve_by, deadline_mode)
  values (v_project.id, 'Payment retry duplicates charge', 'Repro details', 'HIGH', v_dev, '2026-12-30', 'single')
  returning id into v_issue_id;

  perform set_config('request.jwt.claims', json_build_object('sub', v_dev, 'role', 'authenticated')::text, true);
  select * into v_notif from public.notifications
  where recipient_id = v_dev and issue_id = v_issue_id and type = 'ISSUE_ASSIGNED'
  order by created_at desc limit 1;
  if not found or v_notif.message = 'Payment retry duplicates charge' or v_notif.message not like '%High%' then
    raise exception 'Expected contextual ISSUE_ASSIGNED message without duplicate title, got %', v_notif;
  end if;

  -- Dev moves issue IN_PROGRESS -> FOR_TESTING -> Reporter (QA) gets READY_FOR_TESTING
  update public.issues set status = 'IN_PROGRESS' where id = v_issue_id;
  update public.issues set status = 'FOR_TESTING' where id = v_issue_id;

  perform set_config('request.jwt.claims', json_build_object('sub', v_qa, 'role', 'authenticated')::text, true);
  select * into v_notif from public.notifications
  where recipient_id = v_qa and issue_id = v_issue_id and type = 'READY_FOR_TESTING'
  order by created_at desc limit 1;
  if not found or v_notif.title not like '%your QA verification%' then
    raise exception 'Expected direct READY_FOR_TESTING notification for reporter, got %', v_notif;
  end if;

  -- QA fails verification with failure_reason -> Dev gets QA_FAILED containing actual failure_reason!
  perform public.qa_verify_issue(v_issue_id, 'FAILED', 'Tested on Safari', 'Idempotency key missing on retry POST');

  perform set_config('request.jwt.claims', json_build_object('sub', v_dev, 'role', 'authenticated')::text, true);
  select * into v_notif from public.notifications
  where recipient_id = v_dev and issue_id = v_issue_id and type = 'QA_FAILED'
  order by created_at desc limit 1;
  if not found or v_notif.message <> 'Idempotency key missing on retry POST' then
    raise exception 'Expected QA_FAILED message to persist failure_reason, got %', v_notif;
  end if;

  -- Dev fixes and resubmits -> QA passes with comment -> Dev gets QA_PASSED with comment -> QA closes -> Dev gets ISSUE_DONE!
  update public.issues set status = 'IN_PROGRESS' where id = v_issue_id;
  update public.issues set status = 'FOR_TESTING' where id = v_issue_id;

  perform set_config('request.jwt.claims', json_build_object('sub', v_qa, 'role', 'authenticated')::text, true);
  perform public.qa_verify_issue(v_issue_id, 'PASSED', 'Verified clean retry header on staging.', null);

  perform set_config('request.jwt.claims', json_build_object('sub', v_dev, 'role', 'authenticated')::text, true);
  select * into v_notif from public.notifications
  where recipient_id = v_dev and issue_id = v_issue_id and type = 'QA_PASSED'
  order by created_at desc limit 1;
  if not found or v_notif.message <> 'Verified clean retry header on staging.' then
    raise exception 'Expected QA_PASSED message to persist QA comment, got %', v_notif;
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_qa, 'role', 'authenticated')::text, true);
  update public.issues set status = 'DONE' where id = v_issue_id;

  perform set_config('request.jwt.claims', json_build_object('sub', v_dev, 'role', 'authenticated')::text, true);
  select count(*) into v_count from public.notifications
  where recipient_id = v_dev and issue_id = v_issue_id and type = 'ISSUE_DONE';
  if v_count <> 1 then
    raise exception 'Expected assignee to receive ISSUE_DONE notification on close, got %', v_count;
  end if;

  -- MCP AI finding submission notifies OWNER & QA (NOT DEV), and idempotent retry does NOT duplicate
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  update public.projects set mcp_enabled = true where id = v_project.id;
  select access_token into v_token from public.issue_mcp_connection_token(v_project.id, v_owner, 'NotifTest');
  v_hash := encode(sha256(convert_to(v_token, 'utf8')), 'hex');

  reset role;
  set local role service_role;

  perform * from public.mcp_submit_finding(
    v_hash, v_project.id, 'notif-sub-1',
    'Null pointer in webhook parser',
    'Missing guard when signature header is absent.',
    'CRITICAL',
    '1. Send webhook without header.',
    'Returns HTTP 400.',
    'Throws TypeError 500.',
    'src/webhook.ts', 42, 48, 'const sig = headers.sig.trim()'
  );

  -- Idempotent retry must NOT create duplicate notifications
  perform * from public.mcp_submit_finding(
    v_hash, v_project.id, 'notif-sub-1',
    'Null pointer in webhook parser',
    'Missing guard when signature header is absent.',
    'CRITICAL',
    '1. Send webhook without header.',
    'Returns HTTP 400.',
    'Throws TypeError 500.',
    'src/webhook.ts', 42, 48, 'const sig = headers.sig.trim()'
  );

  -- Verify notifications as each authenticated user (also tests RLS isolation!)
  reset role;
  set local role authenticated;

  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  select count(*) into v_count from public.notifications
  where project_id = v_project.id and type = 'AI_FINDING_SUBMITTED' and recipient_id = v_owner;
  if v_count <> 1 then
    raise exception 'Expected exactly 1 AI_FINDING_SUBMITTED notification for owner, got %', v_count;
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_qa, 'role', 'authenticated')::text, true);
  select count(*) into v_count from public.notifications
  where project_id = v_project.id and type = 'AI_FINDING_SUBMITTED' and recipient_id = v_qa;
  if v_count <> 1 then
    raise exception 'Expected exactly 1 AI_FINDING_SUBMITTED notification for QA, got %', v_count;
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_dev, 'role', 'authenticated')::text, true);
  select count(*) into v_count from public.notifications
  where project_id = v_project.id and type = 'AI_FINDING_SUBMITTED' and recipient_id = v_dev;
  if v_count <> 0 then
    raise exception 'Expected 0 AI_FINDING_SUBMITTED notifications for Developer, got %', v_count;
  end if;
end $$;

rollback;

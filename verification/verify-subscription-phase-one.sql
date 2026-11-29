-- Run against disposable Supabase only. All fixture changes are rolled back.
\set ON_ERROR_STOP on
begin;

do $test$
declare
  school uuid;
  student public.students;
  other_student public.students;
  new_student uuid;
  student_member public.user_roles;
  parent_member public.user_roles;
  parent_guardian uuid;
  session_id uuid;
  stamp bigint:=extract(epoch from now());
  initial timestamptz;
  order_id uuid;
  token text:=gen_random_uuid()::text;
  snapshot record;
begin
  if strpos(pg_get_functiondef('public.is_native_student_request()'::regprocedure),'etlahjbwylasudkuqozc')=0
    then raise exception 'Disposable Auth issuer required'; end if;
  if not public.is_payment_deferred_access_mode() then raise exception 'Enforcement must default off'; end if;
  if (select count(*) from public.subscription_plans where is_active and
    ((id='daily' and amount_paise=100 and duration_hours=24)
       or (id='monthly' and amount_paise=3000 and duration_hours=720)))<>2 then
    raise exception 'Incorrect plan catalog'; end if;
  if has_table_privilege('authenticated','public.student_subscriptions','insert,update,delete')
    or has_table_privilege('authenticated','public.subscription_payment_intents','insert,update,delete')
    or has_table_privilege('service_role','app_private.subscription_payment_transactions','insert,update,delete')
    or has_function_privilege('service_role','public.extend_student_subscription_atomic(uuid,uuid,text,text,text,uuid)','execute')
  then raise exception 'Unverified payment or entitlement mutation available'; end if;

  select r.* into strict parent_member from public.user_roles r join public.profiles p on p.id=r.profile_id
    join public.guardians g on g.profile_id=r.profile_id join public.student_guardian_relationships rel
      on rel.guardian_id=g.id and rel.school_id=r.school_id and rel.relationship_status='verified' and rel.academic_access
    join public.students s on s.id=rel.student_id and s.school_id=r.school_id and s.enrollment_status='active'
      and s.portal_access_status='active'
    join public.pin_credentials c on c.student_id=s.id and c.credential_namespace='student' and c.status='active'
    where r.role_code='parent' and r.membership_status='active' and p.account_status='active'
      and not p.credential_reset_required and array['dashboard.parent.view','children.academics.read'] <@ r.permissions
    order by r.id limit 1;
  school:=parent_member.school_id;
  select id into strict parent_guardian from public.guardians where profile_id=parent_member.profile_id;
  select s.* into strict student from public.students s join public.student_guardian_relationships r on r.student_id=s.id
    join public.pin_credentials c on c.student_id=s.id and c.credential_namespace='student' and c.status='active'
    where s.school_id=school and s.enrollment_status='active' and s.portal_access_status='active'
      and r.guardian_id=parent_guardian and r.relationship_status='verified' and r.academic_access limit 1;
  select s.* into strict other_student from public.students s
    join public.student_subscriptions sub on sub.student_id=s.id and sub.trial_ends_at>now()
    where s.school_id=school and s.id<>student.id and s.enrollment_status='active'
      and s.portal_access_status='active' limit 1;

  insert into public.students(school_id,registration_number,display_name,enrollment_status,portal_access_status)
    values(school,app_private.next_student_registration_number(school,extract(year from now())::int),
      'Subscription verification fixture','active','pending_activation') returning id into new_student;
  select trial_started_at into strict initial from public.student_subscriptions where student_id=new_student;
  if public.activate_student_trial(new_student,school) is distinct from initial+interval '240 hours'
    or (select count(*) from public.subscription_events where student_id=new_student and event_type='trial_activated')<>1
    then raise exception 'Automatic trial initialization was not idempotent'; end if;
  begin
    update public.student_subscriptions set trial_started_at=initial+interval '1 hour',
      trial_ends_at=initial+interval '241 hours' where student_id=new_student;
    raise exception 'Trial timestamps were mutable';
  exception when check_violation then null; end;
  select * into strict snapshot from app_private.student_subscription_snapshot(new_student,school);
  if not snapshot.allowed or snapshot.status<>'trial_active' then raise exception 'Trial not recognized'; end if;

  -- Backdate an existing disposable fixture solely inside this rollback transaction.
  alter table public.student_subscriptions disable trigger preserve_student_trial;
  update public.student_subscriptions set trial_started_at=now()-interval '240 hours',trial_ends_at=now()
    where student_id=student.id;
  alter table public.student_subscriptions enable trigger preserve_student_trial;
  select * into strict snapshot from app_private.student_subscription_snapshot(student.id,school);
  if not snapshot.allowed or snapshot.status<>'expired' then raise exception 'Disabled enforcement failed at exact expiry'; end if;
  update app_private.subscription_rollout set enforce=true;
  if app_private.subscription_allows(student.id,school) then raise exception 'Exact expiry still authorizes'; end if;

  insert into public.subscription_payment_intents(student_id,school_id,plan_id,amount_paise,idempotency_key,status)
    values(student.id,school,'daily',100,token,'pending') returning id into order_id;
  if app_private.subscription_allows(student.id,school) then raise exception 'Pending order granted access'; end if;
  update public.subscription_payment_intents set status='failed' where id=order_id;
  if app_private.subscription_allows(student.id,school) then raise exception 'Failed order granted access'; end if;
  update public.subscription_payment_intents set status='successful' where id=order_id;
  if app_private.subscription_allows(student.id,school) then raise exception 'Order status alone granted access'; end if;
  insert into app_private.subscription_payment_transactions(order_id,gateway_provider,gateway_event_id,
    gateway_payment_id,outcome,amount_paise,verified_at)
    values(order_id,'disposable-fixture',token,token,'successful',100,now());
  insert into public.subscription_ledger(student_id,school_id,plan_id,amount_paise,duration_hours,payment_method,
    gateway_payment_id,idempotency_key,new_expiry)
    values(student.id,school,'daily',100,24,'upi',token,token,now()+interval '24 hours');
  if not app_private.subscription_allows(student.id,school)
    or (select status from app_private.student_subscription_snapshot(student.id,school))<>'subscription_active'
    then raise exception 'Verified ledger entitlement not recognized'; end if;
  begin
    insert into app_private.subscription_payment_transactions(order_id,gateway_provider,gateway_event_id,
      gateway_payment_id,outcome,amount_paise,verified_at)
      values(order_id,'disposable-fixture',gen_random_uuid()::text,token,'successful',100,now());
    raise exception 'Duplicate payment accepted';
  exception when unique_violation then null; end;
  insert into app_private.subscription_payment_transactions(order_id,gateway_provider,gateway_event_id,
    gateway_payment_id,outcome,amount_paise,verified_at)
    values(order_id,'disposable-fixture',gen_random_uuid()::text,token,'refunded',100,now());
  if app_private.subscription_allows(student.id,school) then raise exception 'Refunded entitlement grants access'; end if;

  select r.* into strict student_member from public.user_roles r where r.profile_id=student.profile_id
    and r.school_id=school and r.role_code='student' and r.membership_status='active';
  session_id:=gen_random_uuid();
  insert into auth.sessions(id,user_id,created_at,updated_at) values(session_id,student.profile_id,now(),now());
  insert into public.role_contexts(id,profile_id,school_id,role_code,assignment_id,authorization_version,context_version,expires_at)
    select session_id,p.id,school,'student',student_member.id,p.authorization_version,c.credential_version,now()+interval '10 minutes'
    from public.profiles p join public.pin_credentials c on c.profile_id=p.id and c.student_id=student.id
      and c.credential_namespace='student' where p.id=student.profile_id and c.status='active';
  perform set_config('request.jwt.claims',jsonb_build_object('iss','https://etlahjbwylasudkuqozc.supabase.co/auth/v1',
    'sub',student.profile_id,'role','authenticated','aud','authenticated','session_id',session_id,'exp',stamp+600,
    'aal','aal1','amr',jsonb_build_array(jsonb_build_object('method','otp','timestamp',stamp)))::text,true);
  set local role authenticated;
  if not public.student_session_is_live() or (public.read_portal_subscription()->>'allowed') is distinct from 'false'
    or public.read_portal_subscription(other_student.id) is not null or exists(select 1 from public.read_student_portal_identity())
    or exists(select 1 from public.students where id=student.id)
    or exists(select 1 from public.enrollments where student_id=student.id)
    or exists(select 1 from public.fee_invoices where student_id=student.id)
    then raise exception 'Expired Student scope, renewal, or direct read boundary failed'; end if;
  reset role;

  if not exists(select 1 from public.student_guardian_relationships where guardian_id=parent_guardian and student_id=other_student.id) then
    insert into public.student_guardian_relationships(school_id,student_id,guardian_id,relationship_status,academic_access)
      values(school,other_student.id,parent_guardian,'verified',true);
  end if;
  session_id:=gen_random_uuid();
  insert into auth.sessions(id,user_id,created_at,updated_at) values(session_id,parent_member.profile_id,now(),now());
  insert into public.role_contexts(id,profile_id,school_id,role_code,assignment_id,authorization_version,context_version,expires_at)
    select session_id,p.id,school,'parent',parent_member.id,p.authorization_version,1,now()+interval '10 minutes'
    from public.profiles p where p.id=parent_member.profile_id;
  perform set_config('request.jwt.claims',jsonb_build_object('iss','https://etlahjbwylasudkuqozc.supabase.co/auth/v1',
    'sub',parent_member.profile_id,'role','authenticated','aud','authenticated','session_id',session_id,'exp',stamp+600,
    'aal','aal1','amr',jsonb_build_array(jsonb_build_object('method','otp','timestamp',stamp)))::text,true);
  set local role authenticated;
  if not public.parent_session_is_live() or (public.read_portal_subscription(student.id)->>'allowed') is distinct from 'false'
    or (public.read_portal_subscription(other_student.id)->>'allowed') is distinct from 'true'
    or public.read_portal_subscription(new_student) is not null
    or exists(select 1 from public.students where id=student.id)
    or not exists(select 1 from public.students where id=other_student.id)
    then raise exception 'Parent multi-child access isolation failed'; end if;
  reset role;
  update app_private.subscription_rollout set enforce=false;
  set local role authenticated;
  if (public.read_portal_subscription(student.id)->>'allowed') is distinct from 'true'
    or not exists(select 1 from public.students where id=student.id)
    then raise exception 'Enforcement OFF does not preserve Parent access'; end if;
  reset role;
  raise notice 'Pricing, trial initialization/immutability/expiry, payment replay and refund, Student/Parent isolation and rollout default passed';
end $test$;

rollback;

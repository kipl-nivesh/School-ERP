begin;

-- Keep the legacy operator records and review path available to authorized operators.
revoke insert on public.school_registrations from public,anon,authenticated;
revoke all on function public.submit_school_registration(text,text,text,text,text,text,text,text,text,text)
  from public,anon,authenticated,service_role;

create table app_private.self_service_schools (
  id uuid primary key default gen_random_uuid(),
  admin_email text not null,
  details jsonb not null,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  school_id uuid unique references public.schools(id),
  factor_id uuid,
  email_verified_at timestamptz,
  expires_at timestamptz not null default now()+interval '24 hours',
  last_send_at timestamptz not null default now(),
  completed_at timestamptz
);
create index self_service_schools_pending_email on app_private.self_service_schools(admin_email) where school_id is null;

create table app_private.school_registration_limits (
  key text primary key,
  window_start timestamptz not null default now(),
  attempts integer not null default 1
);
alter table app_private.self_service_schools enable row level security;
alter table app_private.school_registration_limits enable row level security;
revoke all on app_private.self_service_schools,app_private.school_registration_limits from public,anon,authenticated,service_role;

create function app_private.take_school_registration_attempt(p_key text,p_limit integer) returns boolean
language plpgsql security definer set search_path='' as $$
declare used integer;
begin
  insert into app_private.school_registration_limits(key) values(p_key)
  on conflict(key) do update set
    attempts=case when school_registration_limits.window_start<=now()-interval '1 hour' then 1
      else least(school_registration_limits.attempts+1,p_limit+1) end,
    window_start=case when school_registration_limits.window_start<=now()-interval '1 hour' then now()
      else school_registration_limits.window_start end
  returning attempts into used;
  return used<=p_limit;
end $$;

-- Called via the server-only service client. Bind orphaned identities only via trusted app metadata.
create function public.prepare_self_service_school(p_email text,p_source text,p_details jsonb default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare requested_email text:=lower(trim(p_email)); r app_private.self_service_schools; u auth.users;
  source_allowed boolean; email_allowed boolean;
begin
  if requested_email is null or length(requested_email)>254 or requested_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
    or p_source is null or p_source !~ '^[a-f0-9]{64}$' then return null; end if;
  source_allowed:=app_private.take_school_registration_attempt('source:'||p_source,12);
  if not source_allowed then return null; end if;
  email_allowed:=app_private.take_school_registration_attempt('email:'||encode(sha256(convert_to(requested_email,'UTF8')),'hex'),5);
  if not email_allowed then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('school-registration:'||requested_email,0));

  select * into r from app_private.self_service_schools s where s.admin_email=requested_email and s.school_id is null
    order by s.last_send_at desc limit 1 for update;
  select * into u from auth.users a where lower(a.email)=requested_email order by a.created_at limit 1 for update;
  if u.id is not null and (
    r.id is null or u.raw_app_meta_data->>'school_registration' is distinct from r.id::text
      or (r.auth_user_id is not null and r.auth_user_id<>u.id)
      or (u.banned_until is not null and u.banned_until>now())
      or exists(select 1 from public.profiles where id=u.id)
      or exists(select 1 from app_private.platform_accounts where user_id=u.id)
  ) then return null; end if;

  if r.id is not null and r.expires_at>now() then
    if r.last_send_at>now()-interval '2 minutes' then return null; end if;
    update app_private.self_service_schools set last_send_at=now(),auth_user_id=coalesce(u.id,auth_user_id) where id=r.id;
    return jsonb_build_object('id',r.id,'create',u.id is null);
  end if;
  if r.id is not null and u.id is not null and r.expires_at<=now() then
    -- A new email proof is required to reopen a previously confirmed yet unprovisioned registration.
    update app_private.self_service_schools set last_send_at=now(),expires_at=now()+interval '24 hours',
      email_verified_at=null,auth_user_id=u.id where id=r.id;
    return jsonb_build_object('id',r.id,'create',false);
  end if;

  if jsonb_typeof(p_details) is distinct from 'object' or octet_length(p_details::text)>5000
    or not coalesce(length(trim(p_details->>'name')) between 3 and 160,false)
    or not coalesce(length(p_details->>'contactEmail')<=254 and p_details->>'contactEmail' ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$',false)
    or not coalesce(p_details->>'phone' ~ '^[+]?[0-9 -]{7,20}$',false)
    or not coalesce(length(trim(p_details->>'address')) between 3 and 255,false)
    or not coalesce(length(trim(p_details->>'city')) between 2 and 100,false)
    or not coalesce(length(trim(p_details->>'region')) between 2 and 100,false)
    or not coalesce(length(trim(p_details->>'postalCode')) between 3 and 20,false)
    or not coalesce(length(trim(p_details->>'board')) between 2 and 80,false)
    or not coalesce(length(trim(p_details->>'adminName')) between 2 and 160,false)
    or not exists(select 1 from pg_timezone_names where name=p_details->>'timezone')
  then return null; end if;
  insert into app_private.self_service_schools(admin_email,details) values(requested_email,p_details) returning id into r.id;
  insert into public.audit_events(event_type,details)
    values('self_service_school_requested',jsonb_build_object('registration_id',r.id));
  return jsonb_build_object('id',r.id,'create',true);
end $$;

-- Keep all pending state private. A verified recovery session establishes mailbox control;
-- a separate native password session is required for TOTP and activation.
create function app_private.self_service_identity(p_proof text) returns uuid
language sql stable security definer set search_path='' as $$
  select u.id from auth.users u join auth.sessions s on s.user_id=u.id and s.id::text=auth.jwt()->>'session_id'
  where u.id=auth.uid() and u.email_confirmed_at is not null
    and coalesce(u.banned_until<=now(),true) and coalesce(s.not_after>now(),true)
    and auth.jwt()->>'role'='authenticated'
    and case p_proof when 'password' then public.is_native_staff_request()
      when 'recovery' then exists(select 1 from auth.mfa_amr_claims m where m.session_id=s.id
        and m.authentication_method='recovery' and m.created_at>now()-interval '15 minutes')
      else false end
$$;

create function public.verify_self_service_school_email() returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid:=app_private.self_service_identity('recovery');
begin
  update app_private.self_service_schools r set auth_user_id=actor,email_verified_at=now()
  from auth.users u where u.id=actor and lower(u.email)=r.admin_email
    and u.raw_app_meta_data->>'school_registration'=r.id::text
    and (r.auth_user_id is null or r.auth_user_id=actor) and r.school_id is null and r.expires_at>now()
    and not exists(select 1 from public.profiles where id=actor)
    and not exists(select 1 from app_private.platform_accounts where user_id=actor);
  return found;
end $$;

create function public.self_service_school_status(p_proof text) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('factor',r.factor_id,'code',s.code,'name',r.details->>'name','contactEmail',r.details->>'contactEmail')
  from app_private.self_service_schools r join auth.users u on u.id=r.auth_user_id
  left join public.schools s on s.id=r.school_id
  where r.auth_user_id=app_private.self_service_identity(p_proof) and lower(u.email)=r.admin_email
    and u.raw_app_meta_data->>'school_registration'=r.id::text and r.email_verified_at is not null
    and ((r.school_id is null and r.expires_at>now()) or (r.school_id is not null and p_proof='password'))
$$;

create function public.bind_self_service_school_totp(p_factor uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid:=app_private.self_service_identity('password');
begin
  if public.self_service_school_status('password') is null then return false; end if;
  update app_private.self_service_schools r set factor_id=p_factor
  where r.auth_user_id=actor and r.school_id is null and r.expires_at>now()
    and exists(select 1 from auth.mfa_factors where id=p_factor and user_id=actor and factor_type='totp' and status='unverified')
    and not exists(select 1 from auth.mfa_factors where id=r.factor_id and user_id=actor and status='verified');
  return found;
end $$;

create function public.activate_self_service_school() returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=app_private.self_service_identity('password');
  r app_private.self_service_schools; new_school uuid; code text; item integer;
begin
  select * into r from app_private.self_service_schools where auth_user_id=actor for update;
  if not found or public.self_service_school_status('password') is null or auth.jwt()->>'aal' is distinct from 'aal2'
    or not exists(select 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id
      where s.id::text=auth.jwt()->>'session_id' and s.user_id=actor and s.aal::text='aal2'
        and f.id=r.factor_id and f.user_id=actor and f.factor_type='totp' and f.status='verified')
  then raise exception 'Activation denied' using errcode='42501'; end if;
  if r.school_id is not null then
    return (select jsonb_build_object('schoolId',id,'code',s.code) from public.schools s where id=r.school_id);
  end if;
  if exists(select 1 from public.profiles where id=actor) or exists(select 1 from app_private.platform_accounts where user_id=actor)
    then raise exception 'Activation denied' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('school-identity:' ||
    lower(trim(r.details->>'name')) || ':' || lower(trim(r.details->>'contactEmail')),0));
  if exists(select 1 from public.schools s join public.school_settings settings on settings.school_id=s.id
    where lower(trim(s.name))=lower(trim(r.details->>'name'))
      and lower(trim(settings.email))=lower(trim(r.details->>'contactEmail')))
    then raise exception 'School registration unavailable' using errcode='23505'; end if;
  for item in 1..8 loop
    code:='BC-'||upper(left(replace(gen_random_uuid()::text,'-',''),12));
    insert into public.schools as created(code,name,status,timezone,timezone_verified,timezone_verified_at,timezone_verified_by)
    values(code,r.details->>'name','active',r.details->>'timezone',true,now(),null)
    on conflict do nothing returning created.id into new_school;
    exit when new_school is not null;
  end loop;
  if new_school is null then raise exception 'School code allocation unavailable'; end if;
  insert into public.profiles(id,account_status,credential_reset_required) values(actor,'active',false);
  update public.schools set timezone_verified_by=actor where id=new_school;
  insert into public.staff_profiles(profile_id,school_id,display_name,email) values(actor,new_school,r.details->>'adminName',r.admin_email);
  -- School-scoped Admin permission ceiling (src/lib/auth/permissions.ts); no platform grants.
  insert into public.user_roles(profile_id,school_id,role_code,membership_status,manages_school_admins,permissions)
  values(actor,new_school,'admin','active',true,array[
    'dashboard.admin.view','school.settings.read','school.settings.write','admissions.read','admissions.write',
    'students.read','staff.read','academics.manage','attendance.read','attendance.write','homework.read','homework.write',
    'marks.read','marks.write','marks.publish','fees.read','fees.write','payments.read','payments.record','expenses.read',
    'expenses.write','receipts.read','reports.read','reports.export','announcements.read','announcements.write',
    'documents.read','audit.read','security.accounts.create','security.accounts.update','security.accounts.suspend',
    'security.credentials.reset','security.sessions.revoke','security.roles.assign','security.roles.revoke',
    'security.permissions.assign','security.permissions.revoke']);
  insert into public.school_settings(school_id,display_name,email,phone,address,board,currency_code,currency_symbol)
  values(new_school,r.details->>'name',r.details->>'contactEmail',r.details->>'phone',
    concat_ws(', ',r.details->>'address',r.details->>'city',r.details->>'region',r.details->>'postalCode'),
    r.details->>'board','INR','₹');
  insert into public.school_onboarding_progress(school_id,last_saved_by) values(new_school,actor);
  update app_private.self_service_schools set school_id=new_school,completed_at=now() where id=r.id;
  insert into public.audit_events(actor_profile_id,school_id,event_type,details)
  values(actor,new_school,'self_service_school_activated',jsonb_build_object('registration_id',r.id));
  return jsonb_build_object('schoolId',new_school,'code',code);
end $$;

revoke all on function app_private.take_school_registration_attempt(text,integer),app_private.self_service_identity(text),
  public.prepare_self_service_school(text,text,jsonb),public.verify_self_service_school_email(),
  public.self_service_school_status(text),public.bind_self_service_school_totp(uuid),public.activate_self_service_school()
  from public,anon,authenticated,service_role;
grant execute on function public.prepare_self_service_school(text,text,jsonb) to service_role;
grant execute on function public.verify_self_service_school_email(),public.self_service_school_status(text),
  public.bind_self_service_school_totp(uuid),public.activate_self_service_school() to authenticated;

-- Operator-only cleanup for abandoned, unconfirmed identities created by this flow.
create function app_private.purge_abandoned_school_registration(p_id uuid) returns boolean
language plpgsql security definer set search_path='' as $body$
declare r app_private.self_service_schools; candidate uuid;
begin
  select * into r from app_private.self_service_schools where id=p_id for update;
  if not found or r.school_id is not null or r.email_verified_at is not null
    or r.expires_at>now()-interval '7 days' then return false; end if;
  select u.id into candidate from auth.users u where lower(u.email)=r.admin_email
    and u.raw_app_meta_data->>'school_registration'=r.id::text
    and (r.auth_user_id is null or r.auth_user_id=u.id)
    and u.email_confirmed_at is null
    and not exists(select 1 from public.profiles where id=u.id)
    and not exists(select 1 from app_private.platform_accounts where user_id=u.id)
    and not exists(select 1 from auth.sessions where user_id=u.id)
    and not exists(select 1 from auth.mfa_factors where user_id=u.id)
    for update;
  if candidate is null and (r.auth_user_id is not null or exists(select 1 from auth.users where raw_app_meta_data->>'school_registration'=r.id::text))
    then return false; end if;
  if candidate is not null then delete from auth.users where id=candidate; end if;
  delete from app_private.self_service_schools where id=r.id;
  insert into public.audit_events(event_type,details)
    values('self_service_school_abandoned_purged',jsonb_build_object('registration_id',r.id));
  return true;
end $body$;
revoke all on function app_private.purge_abandoned_school_registration(uuid) from public,anon,authenticated,service_role;

commit;

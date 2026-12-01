begin;

alter table public.schools add column lifecycle_version bigint not null default 0 check (lifecycle_version>=0);
alter table app_private.platform_grants drop constraint platform_grants_permission_check;
alter table app_private.platform_grants add constraint platform_grants_permission_check
  check (permission in ('overview','schools','students','subscriptions','transactions','analytics','audit','settings','schools.lifecycle'));

-- The reviewed initial owner is the only existing identity receiving the write grant.
insert into app_private.platform_grants(user_id, permission)
select distinct a.user_id,'schools.lifecycle' from app_private.platform_accounts a
join app_private.platform_audit log on log.actor=a.user_id and log.target=a.user_id and log.action='owner.provisioned'
where a.state in ('pending','active')
on conflict do nothing;

create function app_private.grant_lifecycle_to_platform_owner() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into app_private.platform_grants(user_id,permission) values(new.actor,'schools.lifecycle') on conflict do nothing;
  return new;
end $$;
create trigger school_lifecycle_initial_owner after insert on app_private.platform_audit
for each row when (new.action='owner.provisioned' and new.actor=new.target)
execute function app_private.grant_lifecycle_to_platform_owner();

create table app_private.school_lifecycle_history (
  id bigint generated always as identity primary key,
  school_id uuid not null references public.schools(id),
  actor_id uuid not null,
  previous_status text not null check (previous_status in ('active','suspended')),
  status text not null check (status in ('active','suspended') and status<>previous_status),
  reason text not null check (length(reason) between 3 and 500 and reason !~ '[[:cntrl:]]'),
  occurred_at timestamptz not null default clock_timestamp()
);
create index school_lifecycle_history_recent on app_private.school_lifecycle_history(school_id,occurred_at desc,id desc);
alter table app_private.school_lifecycle_history enable row level security;
revoke all on app_private.school_lifecycle_history from public,anon,authenticated,service_role;
create trigger school_lifecycle_history_immutable before update or delete on app_private.school_lifecycle_history
for each row execute function public.reject_subscription_ledger_mutation();

-- Role-context creation for all five portals already uses this table. Lock the
-- school during session binding so suspension cannot miss a concurrent sign-in.
create function app_private.require_active_school_context() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.revoked_at is null then
    perform 1 from public.schools where id=new.school_id and status='active' for share nowait;
    if not found then raise exception 'School access unavailable' using errcode='42501'; end if;
  end if;
  return new;
end $$;
create trigger require_active_school_context
before insert or update of school_id,revoked_at,expires_at on public.role_contexts
for each row execute function app_private.require_active_school_context();

create function public.platform_change_school_status(
  p_school uuid,p_status text,p_reason text,p_confirm boolean,p_version bigint
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=app_private.platform_actor('workspace'); current_school public.schools;
  reason text:=trim(coalesce(p_reason,''));
begin
  if actor is null or not exists(select 1 from app_private.platform_grants where user_id=actor and permission='schools.lifecycle')
    or not exists(select 1 from jsonb_array_elements(auth.jwt()->'amr') m where m->>'method'='password'
      and to_timestamp((m->>'timestamp')::double precision) between now()-interval '5 minutes' and now()+interval '30 seconds')
    or not exists(select 1 from jsonb_array_elements(auth.jwt()->'amr') m where m->>'method'='totp'
      and to_timestamp((m->>'timestamp')::double precision) between now()-interval '5 minutes' and now()+interval '30 seconds')
  then raise exception 'Lifecycle authorization required' using errcode='42501'; end if;
  if p_confirm is distinct from true or p_status is null or p_status not in ('active','suspended')
    or p_version is null or p_version<0 or length(reason) not between 3 and 500 or reason ~ '[[:cntrl:]]'
  then raise exception 'Confirmation and a valid reason are required' using errcode='22023'; end if;

  select * into current_school from public.schools where id=p_school for update;
  if not found or current_school.status not in ('active','suspended') then
    raise exception 'School lifecycle unavailable' using errcode='22023';
  end if;
  if current_school.status=p_status then
    return jsonb_build_object('changed',false,'status',p_status);
  end if;
  if current_school.lifecycle_version<>p_version then
    raise exception 'School status changed. Refresh before retrying.' using errcode='40001';
  end if;

  update public.schools set status=p_status,lifecycle_version=lifecycle_version+1,updated_at=now()
    where id=p_school;
  if p_status='suspended' then
    -- Revoke this school's contexts and the native sessions currently bound to them.
    -- Independent sessions at other schools and the underlying identities remain intact.
    with revoked as (
      update public.role_contexts set revoked_at=clock_timestamp()
      where school_id=p_school and revoked_at is null returning id,profile_id
    )
    delete from auth.sessions s using revoked r where s.id=r.id and s.user_id=r.profile_id;
  end if;
  insert into app_private.school_lifecycle_history(school_id,actor_id,previous_status,status,reason)
    values(p_school,actor,current_school.status,p_status,reason);
  insert into app_private.platform_audit(actor,action,target,detail)
    values(actor,case when p_status='suspended' then 'school.suspended' else 'school.reactivated' end,p_school,reason);
  return jsonb_build_object('changed',true,'status',p_status);
end $$;

create function public.platform_school_detail(p_school uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=app_private.platform_actor('workspace'); result jsonb;
begin
  if actor is null or not exists(select 1 from app_private.platform_grants where user_id=actor and permission='schools')
    then raise exception 'Platform access denied' using errcode='42501'; end if;
  select jsonb_build_object('version',s.lifecycle_version::text,'email',settings.email,'phone',settings.phone,
    'status',s.status,'timezone',s.timezone,'timezone_status',case when s.timezone_verified then 'Verified' else 'Unverified' end,
    'teacher_count',counts.teachers,'accountant_count',counts.accountants,'parent_count',counts.parents,
    'staff_members',staff.items,'staff_truncated',staff.truncated,'history',history.items)
  into result from public.schools s left join public.school_settings settings on settings.school_id=s.id
  cross join lateral (
    select count(distinct m.profile_id) filter(where role_code='teacher') teachers,
      count(distinct m.profile_id) filter(where role_code='accountant') accountants,
      count(distinct m.profile_id) filter(where role_code='parent') parents
    from public.user_roles m where m.school_id=s.id and m.membership_status='active'
      and m.valid_from<=now() and (m.valid_until is null or m.valid_until>now())
  ) counts
  cross join lateral (
    with members as (
      select sp.display_name as name,m.role_code as role,m.manages_school_admins as admin_manager,
        (exists(select 1 from app_private.self_service_schools q where q.school_id=s.id and q.auth_user_id=m.profile_id)
          or exists(select 1 from public.school_registrations q where q.provisioned_school_id=s.id
            and q.provisioned_admin_profile_id=m.profile_id)) as primary_admin
      from public.user_roles m join public.staff_profiles sp on sp.profile_id=m.profile_id and sp.school_id=m.school_id
      join public.profiles p on p.id=m.profile_id and p.account_status='active' and not p.credential_reset_required
      where m.school_id=s.id and m.role_code in ('admin','teacher','accountant') and m.membership_status='active'
      and m.valid_from<=now() and (m.valid_until is null or m.valid_until>now())
      order by primary_admin desc,m.manages_school_admins desc,m.role_code,sp.display_name,m.id limit 51
    )
    select coalesce((select jsonb_agg(to_jsonb(p)) from (select * from members limit 50) p),'[]'::jsonb) items,
      (select count(*)>50 from members) truncated
  ) staff
  cross join lateral (
    select coalesce(jsonb_agg(to_jsonb(p) order by p.occurred_at desc,p.id desc),'[]'::jsonb) items
    from (select id,actor_id,previous_status,status,reason,occurred_at
      from app_private.school_lifecycle_history h where h.school_id=s.id
      order by occurred_at desc,id desc limit 50) p
  ) history
  where s.id=p_school;
  return result;
end $$;

revoke all on function app_private.require_active_school_context(),app_private.grant_lifecycle_to_platform_owner(),
  public.platform_change_school_status(uuid,text,text,boolean,bigint),public.platform_school_detail(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.platform_change_school_status(uuid,text,text,boolean,bigint),
  public.platform_school_detail(uuid) to authenticated;

commit;

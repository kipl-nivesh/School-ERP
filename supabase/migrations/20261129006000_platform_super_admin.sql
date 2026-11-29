begin;

create table app_private.platform_accounts (
  user_id uuid primary key references auth.users(id),
  state text not null default 'pending' check (state in ('pending','active','suspended','revoked')),
  enrollment_digest text check (enrollment_digest ~ '^[a-f0-9]{64}$'),
  enrollment_expires_at timestamptz,
  enrollment_session uuid,
  enrollment_authorized_at timestamptz,
  totp_factor uuid,
  enrolled_at timestamptz,
  created_at timestamptz not null default now()
);
create table app_private.platform_grants (
  user_id uuid not null references app_private.platform_accounts(user_id),
  permission text not null check (permission in ('overview','schools','students','subscriptions','transactions','analytics','audit','settings')),
  primary key (user_id, permission)
);
create table app_private.platform_audit (
  id bigint generated always as identity primary key,
  actor uuid not null,
  action text not null,
  target uuid,
  detail text,
  occurred_at timestamptz not null default clock_timestamp()
);
create index platform_audit_recent on app_private.platform_audit (occurred_at desc,id desc);
create index platform_intents_recent on public.subscription_payment_intents (created_at desc,id desc);
create index platform_transactions_order on app_private.subscription_payment_transactions (order_id,outcome,verified_at);
alter table app_private.platform_accounts enable row level security;
alter table app_private.platform_grants enable row level security;
alter table app_private.platform_audit enable row level security;
revoke all on app_private.platform_accounts,app_private.platform_grants,app_private.platform_audit from public,anon,authenticated,service_role;
create trigger platform_audit_immutable before update or delete on app_private.platform_audit
for each row execute function public.reject_subscription_ledger_mutation();

create function app_private.platform_actor(p_context text) returns uuid
language sql stable security definer set search_path='' as $$
  select a.user_id
  from app_private.platform_accounts a
  join auth.users u on u.id=a.user_id
  join auth.sessions s on s.user_id=u.id and s.id::text=auth.jwt()->>'session_id'
  where a.user_id=auth.uid() and u.email_confirmed_at is not null
    and coalesce(u.banned_until<=now(),true) and coalesce(s.not_after>now(),true)
    and not exists(select 1 from public.user_roles r where r.profile_id=a.user_id)
    and case p_context
      when 'recovery' then a.state='active' and exists (
        select 1 from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]')) m
        where m->>'method'='recovery' and to_timestamp((m->>'timestamp')::double precision) between now()-interval '15 minutes' and now()+interval '30 seconds')
      when 'login' then (a.state='active' or (a.state='pending' and a.enrollment_expires_at>now()))
        and public.is_native_staff_request()
      when 'workspace' then a.state='active' and a.enrolled_at is not null
        and public.is_native_staff_request() and auth.jwt()->>'aal'='aal2' and s.aal::text='aal2' and s.factor_id=a.totp_factor
        and exists(select 1 from auth.mfa_factors f where f.id=a.totp_factor and f.user_id=u.id and f.factor_type='totp' and f.status='verified')
      else false end
$$;

create function app_private.provision_first_platform_owner(p_user uuid,p_digest text,p_reference text) returns void
language plpgsql security definer set search_path='' as $$
begin
  lock table app_private.platform_accounts in share row exclusive mode;
  if exists(select 1 from app_private.platform_accounts) or p_digest is null or p_digest !~ '^[a-f0-9]{64}$'
    or p_reference is null or p_reference !~ '^[A-Za-z0-9._/-]{4,100}$'
    or not exists(select 1 from auth.users where id=p_user and email_confirmed_at is not null and encrypted_password <> '')
    or exists(select 1 from auth.sessions where user_id=p_user)
    or exists(select 1 from public.user_roles where profile_id=p_user)
    or exists(select 1 from auth.mfa_factors where user_id=p_user)
  then raise exception 'Owner bootstrap denied' using errcode='42501'; end if;
  insert into app_private.platform_accounts(user_id,enrollment_digest,enrollment_expires_at)
  values(p_user,p_digest,now()+interval '24 hours');
  insert into app_private.platform_grants
    select p_user, permission from unnest(array['overview','schools','students','subscriptions','transactions','analytics','audit','settings']) permission;
  insert into app_private.platform_audit(actor,action,target,detail) values
    (p_user,'owner.provisioned',p_user,p_reference),(p_user,'permissions.initialized',p_user,'initial owner reporting grants');
end $$;

create function public.platform_login_state() returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('pending',a.state='pending','enrollmentAuthorized',coalesce(a.enrollment_session::text=auth.jwt()->>'session_id',false),'factor',a.totp_factor)
  from app_private.platform_accounts a where a.user_id=app_private.platform_actor('login')
$$;

create function public.platform_authorize_enrollment(p_code text) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid:=app_private.platform_actor('login');
begin
  if actor is null or p_code is null or p_code !~ '^[a-f0-9]{64}$' then return false; end if;
  update app_private.platform_accounts set enrollment_session=(auth.jwt()->>'session_id')::uuid,
    enrollment_authorized_at=clock_timestamp(),totp_factor=null
  where user_id=actor and state='pending' and enrollment_digest=encode(sha256(convert_to(p_code,'UTF8')),'hex')
    and enrollment_expires_at>now()
    and (enrollment_session is null or enrollment_session::text=auth.jwt()->>'session_id'
      or not exists(select 1 from auth.sessions s where s.id=enrollment_session));
  return found;
end $$;

create function public.platform_bind_enrollment(p_factor uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid:=app_private.platform_actor('login');
begin
  if actor is null then return false; end if;
  update app_private.platform_accounts a set totp_factor=p_factor
  where a.user_id=actor and a.state='pending' and a.totp_factor is null
    and a.enrollment_session::text=auth.jwt()->>'session_id' and a.enrollment_expires_at>now()
    and exists(select 1 from auth.mfa_factors f where f.id=p_factor and f.user_id=actor
      and f.factor_type='totp' and f.status='unverified' and f.created_at>=a.enrollment_authorized_at);
  return found;
end $$;

create function public.platform_finish_enrollment() returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid:=app_private.platform_actor('login');
begin
  if actor is null or auth.jwt()->>'aal' is distinct from 'aal2' then return false; end if;
  update app_private.platform_accounts set state='active',enrollment_digest=null,enrollment_expires_at=null,enrollment_session=null,enrollment_authorized_at=null,enrolled_at=now()
  where user_id=actor and state='pending' and enrollment_session::text=auth.jwt()->>'session_id'
    and enrollment_expires_at>now()
    and exists(select 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id
      where s.id::text=auth.jwt()->>'session_id' and s.user_id=actor and s.aal::text='aal2'
        and f.id=totp_factor and f.user_id=actor and f.factor_type='totp' and f.status='verified');
  if not found then return false; end if;
  insert into app_private.platform_audit(actor,action,target) values(actor,'mfa.enrolled',actor);
  return true;
end $$;

create function public.platform_identity() returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',u.id,'email',u.email,'permissions',
    coalesce((select jsonb_agg(g.permission order by g.permission) from app_private.platform_grants g where g.user_id=u.id),'[]'::jsonb))
  from auth.users u where u.id=app_private.platform_actor('workspace')
$$;

create function public.platform_recovery_factor() returns uuid
language sql stable security definer set search_path='' as $$
  select a.totp_factor from app_private.platform_accounts a
  join auth.mfa_factors f on f.id=a.totp_factor and f.user_id=a.user_id and f.factor_type='totp' and f.status='verified'
  where a.user_id=app_private.platform_actor('recovery')
$$;

create function public.platform_audit_recovery() returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid:=app_private.platform_actor('recovery');
begin
  if actor is null or auth.jwt()->>'aal' is distinct from 'aal2' or not exists(
    select 1 from auth.sessions s where s.id::text=auth.jwt()->>'session_id'
      and s.user_id=actor and s.aal::text='aal2' and s.factor_id=public.platform_recovery_factor())
    then return false; end if;
  insert into app_private.platform_audit(actor,action,target) values(actor,'recovery.verified',actor);
  return true;
end $$;

create function public.platform_security_event(p_event text) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=app_private.platform_actor('workspace');
begin
  if actor_id is null or p_event is null or p_event not in ('auth.sign_in','auth.sign_out') then return false; end if;
  if exists(select 1 from app_private.platform_audit where platform_audit.actor=actor_id and action=p_event
    and occurred_at>now()-interval '1 minute') then return true; end if;
  insert into app_private.platform_audit(actor,action,target) values(actor_id,p_event,actor_id);
  return true;
end $$;

-- Session invalidation is enforced by platform_actor on the next request, including old JWTs.
create function public.platform_revoke_other_sessions() returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid:=app_private.platform_actor('workspace');
begin
  if actor is null or not exists(select 1 from app_private.platform_grants where user_id=actor and permission='settings')
    or not exists(select 1 from jsonb_array_elements(auth.jwt()->'amr') m where m->>'method'='password'
      and to_timestamp((m->>'timestamp')::double precision) between now()-interval '5 minutes' and now()+interval '30 seconds')
    or not exists(select 1 from jsonb_array_elements(auth.jwt()->'amr') m where m->>'method'='totp'
      and to_timestamp((m->>'timestamp')::double precision) between now()-interval '5 minutes' and now()+interval '30 seconds')
    then return false; end if;
  delete from auth.sessions where user_id=actor and id::text<>auth.jwt()->>'session_id';
  insert into app_private.platform_audit(actor,action,target) values(actor,'sessions.revoked',actor);
  return true;
end $$;

revoke all on function app_private.platform_actor(text),app_private.provision_first_platform_owner(uuid,text,text),
  public.platform_login_state(),public.platform_authorize_enrollment(text),public.platform_bind_enrollment(uuid),public.platform_finish_enrollment(),
  public.platform_identity(),public.platform_recovery_factor(),public.platform_audit_recovery(),public.platform_security_event(text),
  public.platform_revoke_other_sessions() from public,anon,authenticated,service_role;
grant execute on function public.platform_login_state(),public.platform_authorize_enrollment(text),public.platform_bind_enrollment(uuid),public.platform_finish_enrollment(),
  public.platform_identity(),public.platform_recovery_factor(),public.platform_audit_recovery(),public.platform_security_event(text),
  public.platform_revoke_other_sessions() to authenticated;


-- Views are private projections. Only the audited, permission-checked RPC reads them.
create view app_private.platform_subscription_directory as
select s.id,s.school_id,sc.name as school,s.display_name as student,s.registration_number as registration,
  s.portal_access_status as account_status,c.name as class,storage.timezone,
  e.status,e.trial_started_at,e.trial_ends_at,e.paid_until
from public.students s
join public.schools sc on sc.id=s.school_id
cross join lateral app_private.student_subscription_snapshot(s.id,s.school_id) e
left join lateral (select case when sc.timezone_verified then sc.timezone end as timezone) storage on true
left join lateral (
  select cl.name
  from public.enrollments en join public.sections sec on sec.id=en.section_id and sec.school_id=s.school_id
    join public.classes cl on cl.id=sec.class_id and cl.school_id=s.school_id
  where en.student_id=s.id and en.school_id=s.school_id and en.valid_from<=public.school_local_date(s.school_id)
  and (en.valid_until is null or en.valid_until>=public.school_local_date(s.school_id))
  order by en.valid_from desc,en.section_id limit 1
) c on true;

create view app_private.platform_verified_payments as
select o.id as order_id,o.student_id,o.school_id,o.plan_id,t.id as transaction_id,
  t.amount_paise,t.gateway_payment_id,t.verified_at,r.refunded_at
from public.subscription_payment_intents o
join app_private.subscription_payment_transactions t on t.order_id=o.id and t.outcome='successful'
  and t.amount_paise=o.amount_paise and t.verified_at<=now()
left join lateral (
  select min(x.verified_at) as refunded_at from app_private.subscription_payment_transactions x
  where x.order_id=o.id and x.outcome='refunded' and x.amount_paise=t.amount_paise
    and x.verified_at<=now() and x.gateway_provider=t.gateway_provider and x.gateway_payment_id=t.gateway_payment_id and x.verified_at>=t.verified_at
) r on true;

create view app_private.platform_transactions as
select o.id as order_id,coalesce(v.transaction_id,f.id) as transaction_id,s.display_name as student,
  sc.name as school,o.school_id,o.student_id,o.plan_id,o.amount_paise,o.created_at,
  v.verified_at,coalesce(v.gateway_payment_id,f.gateway_payment_id) as gateway_reference,
  case when v.refunded_at is not null then 'refunded' when v.transaction_id is not null then 'successful'
    when f.id is not null or o.status='failed' then 'failed'
    when o.status='expired' or (o.status in ('pending','processing') and o.expires_at<=now()) then 'expired'
    when o.status in ('pending','processing') then 'pending' else 'unverified' end as status
from public.subscription_payment_intents o
join public.students s on s.id=o.student_id and s.school_id=o.school_id
join public.schools sc on sc.id=o.school_id
left join app_private.platform_verified_payments v on v.order_id=o.id
left join lateral (
  select t.id,t.gateway_payment_id from app_private.subscription_payment_transactions t
  where t.order_id=o.id and t.outcome='failed' order by t.verified_at desc,t.id limit 1
) f on true;

create view app_private.platform_school_directory as
select sc.id,sc.name,sc.code,sc.status,
  case when sc.timezone_verified then sc.timezone end as timezone,sc.created_at,
  (select nullif(settings.address,'') from public.school_settings settings where settings.school_id=sc.id) as location,
  (select count(*) from public.students s where s.school_id=sc.id) as students,
  (select count(distinct profile_id) from public.user_roles r where r.school_id=sc.id
    and r.role_code in ('admin','teacher','accountant') and r.membership_status='active'
    and r.valid_from<=now() and (r.valid_until is null or r.valid_until>now())) as staff,
  (select count(distinct profile_id) from public.user_roles r where r.school_id=sc.id and r.role_code='admin'
    and r.membership_status='active' and r.valid_from<=now() and (r.valid_until is null or r.valid_until>now())) as admins,
  (select count(*) from public.students s cross join lateral app_private.student_subscription_snapshot(s.id,s.school_id) e
    where s.school_id=sc.id and e.status in ('trial_active','subscription_active')) as entitled
from public.schools sc;

revoke all on app_private.platform_subscription_directory,app_private.platform_verified_payments,
  app_private.platform_transactions,app_private.platform_school_directory from public,anon,authenticated,service_role;

create function app_private.platform_revenue() returns jsonb
language sql stable security definer set search_path='' as $$
with bounds as (
  select (now() at time zone 'Asia/Kolkata')::date as today
), payments as materialized (select * from app_private.platform_verified_payments),
totals as (
  select coalesce(sum(amount_paise),0)::text as collected,
    coalesce(sum(amount_paise) filter(where (verified_at at time zone 'Asia/Kolkata')::date=today),0)::text as today,
    coalesce(sum(amount_paise) filter(where (verified_at at time zone 'Asia/Kolkata')::date>=date_trunc('month',b.today::timestamp)::date),0)::text as month,
    coalesce(sum(amount_paise) filter(where (verified_at at time zone 'Asia/Kolkata')::date>=date_trunc('year',b.today::timestamp)::date),0)::text as year,
    coalesce(sum(amount_paise) filter(where refunded_at is not null),0)::text as refunded,
    count(*) filter(where plan_id='daily') as daily_orders,count(*) filter(where plan_id='monthly') as monthly_orders,
    count(distinct student_id) as paid_students,
    count(*)-count(distinct student_id) as repeat_payments
  from payments cross join bounds b
), buckets as (
  select 'daily' as period,b.today-n as bucket from bounds b cross join generate_series(0,29) n
  union all select 'monthly',(date_trunc('month',b.today::timestamp)-make_interval(months=>n))::date from bounds b cross join generate_series(0,11) n
), flow as (
  select period,case when period='daily' then d else date_trunc('month',d::timestamp)::date end as bucket,
    sum(collected)::text as collected,sum(refunded)::text as refunded
  from (
    select (verified_at at time zone 'Asia/Kolkata')::date d,amount_paise collected,0::bigint refunded from payments
    union all select (refunded_at at time zone 'Asia/Kolkata')::date,0,amount_paise from payments where refunded_at is not null
  ) events cross join (values ('daily'),('monthly')) p(period)
  group by 1,2
), school_totals as (
  select sc.name as school,sum(p.amount_paise)::text as collected,
    coalesce(sum(p.amount_paise) filter(where refunded_at is not null),0)::text as refunded
  from payments p join public.schools sc on sc.id=p.school_id
  group by sc.id,sc.name order by sum(p.amount_paise) desc,sc.id limit 25
)
select to_jsonb(totals) || jsonb_build_object(
  'trial_students',(select count(*) from public.student_subscriptions where trial_started_at is not null),
  'converted_trials',(select count(distinct p.student_id) from payments p join public.student_subscriptions s on s.student_id=p.student_id
    where s.trial_started_at is not null and p.verified_at>=s.trial_started_at and p.refunded_at is null),
  'series',(select jsonb_agg(jsonb_build_object('period',b.period,'date',b.bucket,'collected',coalesce(f.collected,'0'),'refunded',
    coalesce(f.refunded,'0')) order by b.bucket) from buckets b left join flow f using(period,bucket)),
  'schools',coalesce((select jsonb_agg(to_jsonb(s)) from school_totals s),'[]'::jsonb)
) from totals;
$$;

create function public.platform_read(
  p_module text,p_search text default '',p_status text default null,p_school uuid default null,
  p_target uuid default null,p_page integer default 1,p_from date default null,p_to date default null
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=app_private.platform_actor('workspace'); result jsonb;
  page_size constant integer:=25;
  start_at integer:=25*(greatest(1,least(coalesce(p_page,1),10000))-1);
  needle text:=lower(left(coalesce(p_search,''),120));
begin
  if actor_id is null or not exists(select 1 from app_private.platform_grants where user_id=actor_id and permission=p_module) then
    raise exception 'Platform access denied' using errcode='42501';
  end if;
  if p_module in ('schools','students','subscriptions','transactions','audit') then
    insert into app_private.platform_audit(actor,action,target,detail) values(actor_id,'platform.read',p_target,p_module);
  end if;
  case p_module
    when 'overview' then
      select jsonb_build_object('metrics',(select jsonb_build_object(
        'schools',count(*),'active_schools',count(*) filter(where status='active'),
        'suspended_schools',count(*) filter(where status='suspended')) from public.schools) ||
        (select jsonb_build_object('students',count(*),'trial',count(*) filter(where e.status='trial_active'),
          'paid',count(*) filter(where e.status='subscription_active'),'expired',count(*) filter(where e.status='expired'),
          'uninitialized',count(*) filter(where e.status='unregistered'),'suspended',count(*) filter(where e.status='suspended'))
          from public.students s cross join lateral app_private.student_subscription_snapshot(s.id,s.school_id) e),
        'revenue',(select jsonb_build_object('collected',r->'collected','today',r->'today','month',r->'month',
          'series',(select coalesce(jsonb_agg(item order by item->>'date'),'[]'::jsonb) from (
            select item from jsonb_array_elements(r->'series') item where item->>'period'='daily'
            order by item->>'date' desc limit 7) recent))
          from app_private.platform_revenue() r),
        'growth',(select coalesce(jsonb_agg(to_jsonb(g) order by g.month),'[]'::jsonb) from (
          select to_char(date_trunc('month',created_at at time zone 'Asia/Kolkata'),'YYYY-MM') as month,count(*) as schools
          from public.schools group by 1 order by 1 desc limit 12) g),
        'transactions',case when exists(select 1 from app_private.platform_grants where user_id=actor_id and permission='transactions')
          then (select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from
            (select * from app_private.platform_transactions order by created_at desc,order_id limit 5) t) else 'null'::jsonb end,
        'activities',case when exists(select 1 from app_private.platform_grants where user_id=actor_id and permission='audit')
          then (select coalesce(jsonb_agg(to_jsonb(a)),'[]'::jsonb) from
            (select * from app_private.platform_audit where action<>'platform.read' order by occurred_at desc,id desc limit 5) a)
          else 'null'::jsonb end) into result;
    when 'schools' then
      if p_target is not null then
        select to_jsonb(d)||jsonb_build_object('distribution',(
          select coalesce(jsonb_object_agg(status,total),'{}'::jsonb) from (
            select e.status,count(*) as total from public.students s
            cross join lateral app_private.student_subscription_snapshot(s.id,s.school_id) e
            where s.school_id=d.id group by e.status) totals)) into result
        from app_private.platform_school_directory d where d.id=p_target;
      else
        with page as (
          select * from app_private.platform_school_directory
          where (p_status is null or status=p_status) and (strpos(lower(name),needle)>0 or strpos(lower(code),needle)>0 or needle='')
          order by name,id limit page_size+1 offset start_at
        )
        select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(r)) from (select * from page limit page_size) r),'[]'::jsonb),
          'more',(select count(*)>page_size from page)) into result;
      end if;
    when 'students','subscriptions' then
      if p_target is not null then
        select to_jsonb(s)||jsonb_build_object('renewals',case
          when exists(select 1 from app_private.platform_grants where user_id=actor_id and permission='subscriptions')
          then (select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) from (
            select v.plan_id,v.amount_paise,v.verified_at,v.refunded_at,l.previous_expiry,l.new_expiry
            from app_private.platform_verified_payments v left join public.subscription_ledger l
              on l.gateway_payment_id=v.gateway_payment_id and l.student_id=v.student_id and l.school_id=v.school_id
              and l.plan_id=v.plan_id and l.amount_paise=v.amount_paise and l.payment_method='upi'
            where v.student_id=s.id and v.school_id=s.school_id order by v.verified_at desc,v.transaction_id limit 25) r)
          else 'null'::jsonb end) into result
        from app_private.platform_subscription_directory s where s.id=p_target and (p_school is null or s.school_id=p_school);
      else
        with page as (
          select * from app_private.platform_subscription_directory
          where (p_status is null or status=p_status) and (p_school is null or school_id=p_school)
            and (needle='' or strpos(lower(student),needle)>0 or strpos(lower(registration),needle)>0)
          order by student,id limit page_size+1 offset start_at
        )
        select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(r)) from (select * from page limit page_size) r),'[]'::jsonb),
          'more',(select count(*)>page_size from page)) into result;
      end if;
    when 'transactions' then
      with page as (
        select * from app_private.platform_transactions
        where (p_status is null or status=p_status) and (p_school is null or school_id=p_school)
          and (p_from is null or created_at >= (p_from::timestamp at time zone 'Asia/Kolkata'))
          and (p_to is null or created_at < ((p_to+1)::timestamp at time zone 'Asia/Kolkata'))
        order by created_at desc,order_id limit page_size+1 offset start_at
      )
      select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(r)) from (select * from page limit page_size) r),'[]'::jsonb),
        'more',(select count(*)>page_size from page)) into result;
    when 'analytics' then result:=app_private.platform_revenue();
    when 'audit' then
      with page as (
        select id,actor,action,target,detail,occurred_at from app_private.platform_audit
        where needle='' or strpos(lower(action),needle)>0 or strpos(actor::text,needle)>0 or strpos(coalesce(target::text,''),needle)>0
        order by occurred_at desc,id desc limit page_size+1 offset start_at
      )
      select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(r)) from (select * from page limit page_size) r),'[]'::jsonb),
        'more',(select count(*)>page_size from page)) into result;
    when 'settings' then
      select jsonb_build_object('enforcement',enforce,'timezone','Asia/Kolkata','gatewayConnected',false)
      into result from app_private.subscription_rollout where singleton;
  end case;
  if p_target is null and p_module in ('students','subscriptions','transactions') then
    result:=result || jsonb_build_object('schoolOptions',(select coalesce(jsonb_agg(to_jsonb(sc) order by sc.name,sc.id),'[]'::jsonb)
      from (select id,name from public.schools where id=p_school
        union all (select id,name from public.schools where id is distinct from p_school order by name,id limit 100)) sc));
  end if;
  return result;
end $$;

revoke all on function app_private.platform_revenue(),
  public.platform_read(text,text,text,uuid,uuid,integer,date,date) from public,anon,authenticated,service_role;
grant execute on function public.platform_read(text,text,text,uuid,uuid,integer,date,date) to authenticated;

create function public.platform_can_send_recovery(p_email text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from app_private.platform_accounts a join auth.users u on u.id=a.user_id
    join auth.mfa_factors f on f.id=a.totp_factor and f.user_id=u.id and f.factor_type='totp' and f.status='verified'
    where lower(u.email)=lower(p_email) and a.state='active' and u.email_confirmed_at is not null
      and coalesce(u.banned_until<=now(),true)
      and not exists(select 1 from public.user_roles role where role.profile_id=u.id))
$$;
revoke all on function public.platform_can_send_recovery(text) from public,anon,authenticated,service_role;
grant execute on function public.platform_can_send_recovery(text) to service_role;

commit;

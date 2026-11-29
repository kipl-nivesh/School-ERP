begin;

-- The launch switch is changed only by a separately reviewed database release.
create table app_private.subscription_rollout (
  singleton boolean primary key default true check (singleton),
  enforce boolean not null default false
);
insert into app_private.subscription_rollout default values;
alter table app_private.subscription_rollout enable row level security;
revoke all on app_private.subscription_rollout from public,anon,authenticated,service_role;

create or replace function public.is_payment_deferred_access_mode() returns boolean
language sql stable security definer set search_path='' as $$
  select not coalesce((select enforce from app_private.subscription_rollout where singleton),false)
$$;

alter table public.subscription_plans add constraint subscription_plans_fixed_terms check (
  (id='daily' and amount_paise=100 and duration_hours=24) or
  (id='monthly' and amount_paise=3000 and duration_hours=720)
);

-- Freeze the existing unverified extension entry point until a gateway is reviewed.
revoke execute on function public.extend_student_subscription_atomic(uuid,uuid,text,text,text,uuid)
  from public,anon,authenticated,service_role;

alter table public.student_subscriptions add constraint student_subscriptions_student_school_fk
  foreign key (student_id,school_id) references public.students(id,school_id);
alter table public.subscription_payment_intents add constraint subscription_intents_student_school_fk
  foreign key (student_id,school_id) references public.students(id,school_id);
alter table public.subscription_payment_intents drop constraint subscription_payment_intents_status_check;
alter table public.subscription_payment_intents add constraint subscription_payment_intents_status_check
  check (status in ('pending','processing','completed','successful','failed','expired','refunded'));
alter table public.subscription_payment_intents add constraint subscription_intents_fixed_price check (
  (plan_id='daily' and amount_paise=100) or (plan_id='monthly' and amount_paise=3000)
);

-- Reserved for verified UPI events. Phase 1 exposes no writer or payment endpoint.
create table app_private.subscription_payment_transactions (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.subscription_payment_intents(id),
  gateway_provider text not null check (length(trim(gateway_provider)) between 1 and 64),
  gateway_event_id text not null check (length(trim(gateway_event_id)) between 1 and 200),
  gateway_payment_id text not null check (length(trim(gateway_payment_id)) between 1 and 200),
  outcome text not null check (outcome in ('successful','failed','refunded')),
  amount_paise bigint not null check (amount_paise in (100,3000)),
  verified_at timestamptz not null,
  recorded_at timestamptz not null default clock_timestamp(),
  unique (gateway_provider,gateway_event_id)
);
create unique index subscription_successful_payment_once
  on app_private.subscription_payment_transactions(gateway_provider,gateway_payment_id)
  where outcome='successful';
create unique index subscription_successful_order_once
  on app_private.subscription_payment_transactions(order_id)
  where outcome='successful';
alter table app_private.subscription_payment_transactions enable row level security;
revoke all on app_private.subscription_payment_transactions from public,anon,authenticated,service_role;
create trigger subscription_transaction_immutable before update or delete
  on app_private.subscription_payment_transactions
  for each row execute function public.reject_subscription_ledger_mutation();

create function app_private.preserve_student_trial() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.trial_activated and (tg_op='DELETE' or new.trial_activated is distinct from true
    or new.trial_started_at is distinct from old.trial_started_at
    or new.trial_ends_at is distinct from old.trial_ends_at
    or new.student_id is distinct from old.student_id or new.school_id is distinct from old.school_id) then
    raise exception 'An initialized student trial is immutable' using errcode='23514';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger preserve_student_trial before update or delete on public.student_subscriptions
  for each row execute function app_private.preserve_student_trial();

create or replace function public.activate_student_trial(p_student_id uuid,p_school_id uuid) returns timestamptz
language plpgsql security definer set search_path='' as $$
declare started timestamptz; expiry timestamptz;
begin
  -- Lock the existing Student even when no subscription row exists yet.
  perform 1 from public.students where id=p_student_id and school_id=p_school_id for update;
  if not found then raise exception 'Student unavailable' using errcode='23503'; end if;
  started:=clock_timestamp();
  insert into public.student_subscriptions(student_id,school_id,trial_activated,trial_started_at,trial_ends_at)
  values(p_student_id,p_school_id,true,started,started+interval '240 hours')
  on conflict(student_id) do update set trial_activated=true,trial_started_at=excluded.trial_started_at,
    trial_ends_at=excluded.trial_ends_at,updated_at=excluded.trial_started_at
  where not student_subscriptions.trial_activated and student_subscriptions.school_id=excluded.school_id
  returning trial_ends_at into expiry;
  if found then
    insert into public.subscription_events(student_id,school_id,event_type,metadata)
      values(p_student_id,p_school_id,'trial_activated',jsonb_build_object(
        'trial_started_at',started,'trial_ends_at',expiry,'duration_hours',240));
  else
    select trial_ends_at into strict expiry from public.student_subscriptions
    where student_id=p_student_id and school_id=p_school_id;
  end if;
  return expiry;
end $$;

create function app_private.initialize_admitted_student_subscription() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.enrollment_status='active' then
    perform public.activate_student_trial(new.id,new.school_id);
  end if;
  return new;
end $$;
create trigger initialize_admitted_student_subscription after insert on public.students
  for each row execute function app_private.initialize_admitted_student_subscription();

create function app_private.student_subscription_snapshot(p_student uuid,p_school uuid)
returns table (allowed boolean,status text,trial_started_at timestamptz,trial_ends_at timestamptz,paid_until timestamptz)
language sql stable security definer set search_path='' as $$
  with state as (
    select s.trial_started_at,s.trial_ends_at,s.status_override,
      (select max(l.new_expiry) from public.subscription_ledger l
        join app_private.subscription_payment_transactions t
          on t.gateway_payment_id=l.gateway_payment_id and t.outcome='successful'
        join public.subscription_payment_intents o on o.id=t.order_id
        where l.student_id=p_student and l.school_id=p_school and l.payment_method='upi'
          and o.student_id=l.student_id and o.school_id=l.school_id and o.plan_id=l.plan_id
          and o.status='successful' and o.amount_paise=l.amount_paise and t.amount_paise=l.amount_paise
          and not exists(select 1 from app_private.subscription_payment_transactions refunded
            where refunded.order_id=o.id and refunded.outcome='refunded')) as paid_until
    from (select 1) anchor left join public.student_subscriptions s
      on s.student_id=p_student and s.school_id=p_school
  )
  select status_override is distinct from 'suspended'
      and (public.is_payment_deferred_access_mode() or coalesce(greatest(trial_ends_at,paid_until)>now(),false)),
    case when status_override='suspended' then 'suspended'
      when paid_until>now() then 'subscription_active'
      when trial_ends_at>now() then 'trial_active'
      when trial_ends_at is null and paid_until is null then 'unregistered'
      else 'expired' end,
    trial_started_at,trial_ends_at,paid_until
  from state
$$;

create function app_private.subscription_allows(p_student uuid,p_school uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select s.allowed from app_private.student_subscription_snapshot(p_student,p_school) s
$$;

create or replace function public.get_student_subscription_access(p_student_id uuid)
returns table(is_access_granted boolean,status text,trial_activated boolean,trial_ends_at timestamptz,current_period_expires_at timestamptz,remaining_seconds bigint)
language plpgsql stable security definer set search_path = '' as $$
declare stu public.students; school uuid;
begin
 school:=public.current_school_id();
 if school is null then raise exception 'Access denied' using errcode='42501'; end if;
 select * into stu from public.students where id=p_student_id and school_id=school;
 if not found then raise exception 'Access denied' using errcode='42501'; end if;
 if not exists(select 1 from public.user_roles m where m.profile_id=auth.uid() and m.school_id=school
  and m.role_code=(select rc.role_code from public.role_contexts rc where rc.id::text=auth.jwt()->>'session_id' and rc.profile_id=auth.uid() and rc.school_id=school and rc.revoked_at is null)
  and m.membership_status='active' and m.valid_from<=now() and (m.valid_until is null or m.valid_until>now())
  and (m.role_code in ('admin','accountant') or (m.role_code='student' and stu.profile_id=auth.uid())
   or (m.role_code='parent' and exists(select 1 from public.student_guardian_relationships r
    join public.guardians g on g.id=r.guardian_id
    where r.student_id=stu.id and r.school_id=school and g.profile_id=auth.uid()
    and r.relationship_status='verified' and r.valid_from<=now() and (r.valid_until is null or r.valid_until>now()) and (public.parent_student_purpose(stu.id,'academic') or public.parent_student_purpose(stu.id,'fee'))))))
 then raise exception 'Access denied' using errcode='42501'; end if;
 if not exists(select 1 from public.user_roles sm where sm.profile_id=stu.profile_id and sm.school_id=school and sm.role_code='student' and sm.membership_status='active' and sm.valid_from<=now() and (sm.valid_until is null or sm.valid_until>now())) or stu.portal_access_status<>'active' or stu.enrollment_status<>'active' or not exists(
  select 1 from public.profiles where id=stu.profile_id and account_status='active' and not credential_reset_required)
 then return query select false,'activation_required'::text,false,null::timestamptz,null::timestamptz,0::bigint; return; end if;
 return query select s.allowed,s.status,s.trial_started_at is not null,s.trial_ends_at,s.paid_until,
   greatest(0,floor(extract(epoch from greatest(s.trial_ends_at,s.paid_until)-now()))::bigint)
 from app_private.student_subscription_snapshot(stu.id,school) s;
end
$$;

-- Keep the existing Student identity RPC entitlement-gated for direct data policies.
create or replace function public.read_student_portal_identity()
returns table (school_id uuid,student_id uuid,school_name text,display_name text,
               registration_number text,database_date date)
language sql stable security definer set search_path='' as $$
  select s.school_id,s.id,sc.name,s.display_name,s.registration_number,public.school_local_date(s.school_id)
  from app_private.read_live_student_scope() live
  join public.students s on s.id=live.student_id and s.school_id=live.school_id
  join public.schools sc on sc.id=s.school_id
  where app_private.subscription_allows(s.id,s.school_id)
$$;

create or replace function app_private.read_live_parent_academic_sections()
returns table (school_id uuid, section_id uuid, class_id uuid, student_id uuid)
language sql stable security definer set search_path = '' as $$
  select sgr.school_id, e.section_id, sec.class_id, sgr.student_id
  from public.guardians g
  join public.student_guardian_relationships sgr on sgr.guardian_id = g.id
  join public.students st on st.id = sgr.student_id and st.school_id = sgr.school_id
  join public.enrollments e on e.student_id = sgr.student_id and e.school_id = sgr.school_id
  join public.sections sec on sec.id = e.section_id and sec.school_id = e.school_id
  where public.parent_session_is_live()
    and public.current_active_role() = 'parent'
    and public.current_role_has_permission('children.academics.read')
    and g.profile_id = auth.uid()
    and sgr.school_id = public.current_school_id()
    and sgr.relationship_status = 'verified'
    and sgr.academic_access = true
    and sgr.valid_from <= now()
    and (sgr.valid_until is null or sgr.valid_until > now())
    and st.enrollment_status = 'active'
    and (public.is_payment_deferred_access_mode() or app_private.subscription_allows(st.id, st.school_id))
    and e.valid_from <= current_date
    and (e.valid_until is null or e.valid_until >= current_date);
$$;

-- Enrollment and school-wide announcements have independent portal policies.
create policy enrollments_subscription_phase_one on public.enrollments as restrictive for select to authenticated
 using (public.is_payment_deferred_access_mode() or public.current_active_role() not in ('student','parent')
   or public.portal_student_access(student_id));

create function app_private.portal_has_entitled_child() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from public.student_guardian_relationships r
    where r.school_id=public.current_school_id()
      and (public.parent_student_purpose(r.student_id,'academic') or public.parent_student_purpose(r.student_id,'fee'))
      and app_private.subscription_allows(r.student_id,r.school_id)
  )
$$;
create policy announcements_subscription_phase_one on public.announcements as restrictive for select to authenticated
  using (public.is_payment_deferred_access_mode() or case public.current_active_role()
    when 'student' then exists(select 1 from public.read_student_portal_identity())
    when 'parent' then app_private.portal_has_entitled_child()
    else true end);

-- Recovery, login and renewal obtain minimal identity separately from paid content.
create function public.read_portal_subscription(p_student uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare stu public.students; sc public.schools; snapshot record; actor_role text:=public.current_active_role();
begin
  if actor_role='student' then
    select s.* into stu from app_private.read_live_student_scope() live
      join public.students s on s.id=live.student_id and s.school_id=live.school_id
      where p_student is null or p_student=s.id;
  elsif actor_role='parent' and public.parent_session_is_live() and p_student is not null then
    select s.* into stu from public.students s where s.id=p_student and s.school_id=public.current_school_id()
      and s.enrollment_status='active'
      and (public.parent_student_purpose(s.id,'academic') or public.parent_student_purpose(s.id,'fee'));
  else return null;
  end if;
  if not found then return null; end if;
  select * into strict sc from public.schools where id=stu.school_id;
  select * into strict snapshot from app_private.student_subscription_snapshot(stu.id,stu.school_id);
  return jsonb_build_object('studentId',stu.id,'studentName',stu.display_name,'registration',stu.registration_number,
    'allowed',snapshot.allowed,'status',snapshot.status,
    'expiresAt',greatest(snapshot.trial_ends_at,snapshot.paid_until),
    'timezone',case when sc.timezone_verified then sc.timezone end,
    'history',coalesce((
      select jsonb_agg(jsonb_build_object('id',o.id,'plan',o.plan_id,'amountPaise',o.amount_paise,
        'status',case
          when o.status in ('pending','processing') and o.expires_at<=now() then 'expired'
          when o.status in ('completed','successful') and not exists(
            select 1 from app_private.subscription_payment_transactions t
            where t.order_id=o.id and t.outcome='successful' and t.amount_paise=o.amount_paise
          ) then 'unverified'
          else o.status end,
        'createdAt',o.created_at) order by o.created_at desc,o.id)
      from (select * from public.subscription_payment_intents
        where student_id=stu.id and school_id=stu.school_id order by created_at desc,id limit 20) o
    ),'[]'::jsonb));
end $$;

revoke all on function app_private.preserve_student_trial(),app_private.initialize_admitted_student_subscription(),
  app_private.student_subscription_snapshot(uuid,uuid),app_private.subscription_allows(uuid,uuid),
  app_private.portal_has_entitled_child(),public.read_portal_subscription(uuid)
  from public,anon,authenticated,service_role;
grant execute on function app_private.portal_has_entitled_child(),public.read_portal_subscription(uuid) to authenticated;
create or replace function public.read_parent_portal_identity()
returns table (
  guardian_id uuid,
  profile_id uuid,
  school_id uuid,
  school_name text,
  display_name text,
  database_date date,
  children jsonb
)
language sql stable security definer set search_path = '' as $$
  select
    g.id as guardian_id,
    g.profile_id,
    sc.id as school_id,
    sc.name as school_name,
    g.display_name,
    public.school_local_date(sc.id) as database_date,
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'relationship_id', sgr.id,
          'student_id', s.id,
          'student_name', s.display_name,
          'full_name', s.display_name,
          'registration_number', s.registration_number,
          'academic_access', (sgr.academic_access and public.current_role_has_permission('children.academics.read')),
          'fee_access', (sgr.fee_access and public.current_role_has_permission('children.fees.read')),
          'relationship_version', sgr.relationship_version,
          'section_id', enr.section_id,
          'academic_year_id', enr.academic_year_id,
          'class_name', cls.name,
          'section_name', sec.name,
          'academic_year', ay.label
        )
        order by s.registration_number, s.id
      )
      from public.student_guardian_relationships sgr
      join public.students s on s.id = sgr.student_id and s.school_id = sgr.school_id
      left join lateral (
        select e.section_id, e.academic_year_id
        from public.enrollments e
        where (public.is_payment_deferred_access_mode() or app_private.subscription_allows(s.id,s.school_id))
          and e.student_id = s.id
          and e.school_id = s.school_id
          and e.valid_from <= public.school_local_date(sc.id)
          and (e.valid_until is null or e.valid_until >= public.school_local_date(sc.id))
        order by e.valid_from desc
        limit 1
      ) enr on true
      left join public.sections sec on sec.id = enr.section_id and sec.school_id = s.school_id
      left join public.classes cls on cls.id = sec.class_id and cls.school_id = s.school_id
      left join public.academic_years ay on ay.id = enr.academic_year_id and ay.school_id = s.school_id
      where sgr.guardian_id = g.id
        and sgr.school_id = sc.id
        and sgr.relationship_status = 'verified'
        and sgr.valid_from <= now()
        and (sgr.valid_until is null or sgr.valid_until > now())
        and (
          (sgr.academic_access and public.current_role_has_permission('children.academics.read'))
          or (sgr.fee_access and public.current_role_has_permission('children.fees.read'))
        )
        and s.enrollment_status = 'active'
    ), '[]'::jsonb) as children
  from public.guardians g
  join public.schools sc on sc.id = public.current_school_id()
  where public.parent_session_is_live()
    and g.profile_id = auth.uid();
$$;

create policy sections_subscription_phase_one on public.sections as restrictive for select to authenticated
  using (public.is_payment_deferred_access_mode() or case public.current_active_role()
    when 'student' then (school_id,id) in (select school_id,section_id from app_private.read_live_student_section())
    when 'parent' then (school_id,id) in (select school_id,section_id from app_private.read_live_parent_academic_sections())
    else true end);

create policy classes_subscription_phase_one on public.classes as restrictive for select to authenticated
  using (public.is_payment_deferred_access_mode() or case public.current_active_role()
    when 'student' then (school_id,id) in (select school_id,class_id from app_private.read_live_student_class())
    when 'parent' then (school_id,id) in (select school_id,class_id from app_private.read_live_parent_academic_sections())
    else true end);

create policy years_subscription_phase_one on public.academic_years as restrictive for select to authenticated
  using (public.is_payment_deferred_access_mode() or public.current_active_role() not in ('student','parent')
    or (school_id,id) in (select e.school_id,e.academic_year_id from public.enrollments e));

commit;

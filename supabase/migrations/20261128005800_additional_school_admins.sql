begin;

alter table public.user_roles add column manages_school_admins boolean not null default false;

create table app_private.school_admin_invitations (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id),
  inviter_id uuid not null references public.user_roles(id),
  email text not null,
  display_name text not null,
  permissions text[] not null,
  token_hash text not null unique,
  verified_by uuid,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  status text not null default 'pending' check (status in ('pending','accepted','revoked','expired')),
  membership_id uuid references public.user_roles(id)
);
create unique index school_admin_pending_email
  on app_private.school_admin_invitations(school_id,email) where status='pending';
alter table app_private.school_admin_invitations enable row level security;
revoke all on app_private.school_admin_invitations from public,anon,authenticated,service_role;
create unique index school_admin_invitation_membership
  on app_private.school_admin_invitations(membership_id) where membership_id is not null;

-- Existing role-only read policies remain available for existing memberships.
-- A managed Admin must hold the matching permission for these reads.
create function public.managed_admin_allows(p_permission text) returns boolean
language sql stable security definer set search_path='' as $$
  select not exists(
    select 1 from public.role_contexts c
    join app_private.school_admin_invitations i on i.membership_id=c.assignment_id and i.school_id=c.school_id
    where c.id::text=auth.jwt()->>'session_id' and c.profile_id=auth.uid()
  ) or public.current_role_has_permission(p_permission) is true
$$;
revoke all on function public.managed_admin_allows(text) from public,anon,authenticated,service_role;
grant execute on function public.managed_admin_allows(text) to authenticated;

create policy managed_admin_settings_read on public.school_settings as restrictive for select to authenticated
  using ((select public.managed_admin_allows('school.settings.read')));
create policy managed_admin_onboarding_read on public.school_onboarding_progress as restrictive for select to authenticated
  using ((select public.managed_admin_allows('school.settings.read')));
create policy managed_admin_legacy_invites_read on public.staff_invitations as restrictive for select to authenticated
  using ((select public.managed_admin_allows('security.roles.assign')));
create policy managed_admin_subscription_events_read on public.subscription_events as restrictive for select to authenticated
  using ((select public.managed_admin_allows('audit.read')));
create policy managed_admin_subscription_ledger_read on public.subscription_ledger as restrictive for select to authenticated
  using ((select public.managed_admin_allows('fees.read')));
create policy managed_admin_subscription_read on public.student_subscriptions as restrictive for select to authenticated
  using ((select public.managed_admin_allows('students.read')));

create function app_private.school_admin_delegate(p_actor uuid, p_permissions text[]) returns boolean
language sql stable set search_path='' as $$
  select coalesce(
    p_permissions <@ m.permissions
    and 'dashboard.admin.view'=any(p_permissions)
    and not exists(select 1 from unnest(p_permissions) as x(permission)
      where permission is null or permission like 'security.%' or permission like 'children.%'
        or (permission like 'dashboard.%' and permission<>'dashboard.admin.view')),
    false)
  from public.user_roles m
  where m.id=p_actor and m.role_code='admin' and m.manages_school_admins
    and m.membership_status='active' and m.valid_from<=now() and (m.valid_until is null or m.valid_until>now())
$$;

create function app_private.require_school_admin_manager(p_fresh boolean) returns public.user_roles
language plpgsql security definer set search_path='' as $$
declare school uuid := public.current_school_id(); actor public.user_roles;
begin
  if school is null or public.current_active_role() is distinct from 'admin'
    or auth.jwt()->>'aal' is distinct from 'aal2'
    or not exists(select 1 from auth.mfa_factors where user_id=auth.uid() and status='verified' and factor_type='totp')
    or (p_fresh and app_private.accountant_export_mfa_is_fresh() is not true)
  then raise exception 'School Admin management requires authorized native MFA' using errcode='42501'; end if;
  if p_fresh then
    perform pg_advisory_xact_lock(hashtextextended(school::text,0));
  end if;
  select m.* into actor from public.user_roles m join public.role_contexts c on c.assignment_id=m.id
    where c.id::text=auth.jwt()->>'session_id' and c.school_id=school and c.revoked_at is null
      and m.school_id=school and m.profile_id=auth.uid() and m.role_code='admin' and m.manages_school_admins
      and m.membership_status='active' and m.valid_from<=now() and (m.valid_until is null or m.valid_until>now());
  if not found then raise exception 'School Admin management denied' using errcode='42501'; end if;
  return actor;
end $$;

create function public.list_additional_school_admins() returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.user_roles := app_private.require_school_admin_manager(false);
begin
  return jsonb_build_object('permissions',actor.permissions,'entries',coalesce((
    select jsonb_agg(jsonb_build_object('id',i.id,'name',i.display_name,'email',i.email,
      'status',case when i.status='pending' and i.expires_at<=now() then 'expired' else i.status end,
      'account',m.membership_status,'membership',m.id,'permissions',coalesce(m.permissions,i.permissions),
      'mfa_enrolled',exists(select 1 from auth.mfa_factors f where f.user_id=m.profile_id
        and f.factor_type='totp' and f.status='verified')) order by i.display_name,i.id)
    from app_private.school_admin_invitations i left join public.user_roles m on m.id=i.membership_id
    where i.school_id=actor.school_id
  ),'[]'::jsonb));
end $$;

create function public.manage_additional_school_admin(
  p_intent text,p_id uuid default null,p_email text default null,p_name text default null,
  p_permissions text[] default null,p_token_hash text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.user_roles := app_private.require_school_admin_manager(true);
  invitation app_private.school_admin_invitations; target public.user_roles; email_address text;
begin
  if p_intent='invite' then
    p_email:=lower(trim(p_email));
    p_name:=trim(p_name);
    if p_email is null or length(p_email)>254 or p_email !~ '^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$'
      or p_name is null or length(p_name) not between 2 and 160 or p_name ~ '[[:cntrl:]]'
      or cardinality(p_permissions)>64 or app_private.school_admin_delegate(actor.id,p_permissions) is not true
      or p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
    then raise exception 'Invalid invitation or permissions' using errcode='22023'; end if;
    if exists(select 1 from auth.users u where lower(u.email)=p_email and
      (exists(select 1 from public.user_roles m where m.profile_id=u.id)
       or exists(select 1 from app_private.operators o where o.profile_id=u.id)))
    then raise exception 'Account unavailable' using errcode='23505'; end if;
    update app_private.school_admin_invitations set status='expired'
      where school_id=actor.school_id and email=p_email and status='pending' and expires_at<=now();
    insert into app_private.school_admin_invitations(school_id,inviter_id,email,display_name,permissions,token_hash)
      values(actor.school_id,actor.id,p_email,p_name,p_permissions,p_token_hash) returning * into invitation;
    email_address:=invitation.email;
  else
    select * into invitation from app_private.school_admin_invitations
      where id=p_id and school_id=actor.school_id for update;
    if not found then return null; end if;
    if p_intent='resend' then
      if invitation.status not in ('pending','expired') or p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
        or app_private.school_admin_delegate(actor.id,invitation.permissions) is not true then return null; end if;
      update app_private.school_admin_invitations set status='pending',inviter_id=actor.id,
        expires_at=now()+interval '24 hours',token_hash=p_token_hash,verified_by=null where id=invitation.id;
      email_address:=invitation.email;
    elsif p_intent='revoke' then
      if invitation.status not in ('pending','expired')
        or app_private.school_admin_delegate(actor.id,invitation.permissions) is not true then return null; end if;
      update app_private.school_admin_invitations set status='revoked' where id=invitation.id;
    elsif p_intent in ('suspend','reactivate','permissions','recovery') then
      select * into target from public.user_roles where id=invitation.membership_id
        and school_id=actor.school_id and role_code='admin' and profile_id<>auth.uid() and not manages_school_admins
        and membership_status in ('active','suspended') for update;
      if not found or app_private.school_admin_delegate(actor.id,target.permissions) is not true then return null; end if;
      if p_intent='permissions' then
        if cardinality(p_permissions)>64 or app_private.school_admin_delegate(actor.id,p_permissions) is not true
        then return null; end if;
        update public.user_roles set permissions=p_permissions where id=target.id;
      elsif p_intent='suspend' then
        if target.membership_status<>'active' or not exists(
          select 1 from public.user_roles m join public.profiles p on p.id=m.profile_id
          join auth.users u on u.id=m.profile_id join auth.mfa_factors f on f.user_id=u.id
          where m.school_id=actor.school_id and m.id<>target.id and m.role_code='admin'
            and m.membership_status='active' and m.valid_from<=now() and (m.valid_until is null or m.valid_until>now())
            and 'dashboard.admin.view'=any(m.permissions) and p.account_status='active' and not p.credential_reset_required
            and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=now())
            and f.status='verified' and f.factor_type='totp'
        ) then return null; end if;
        update public.user_roles set membership_status='suspended' where id=target.id;
      elsif p_intent='reactivate' then
        if target.membership_status<>'suspended' or not exists(select 1 from public.profiles p
          where p.id=target.profile_id and p.account_status='active' and not p.credential_reset_required)
        then return null; end if;
        update public.user_roles set membership_status='active' where id=target.id;
      else
        if target.membership_status<>'active' then return null; end if;
      end if;
      if p_intent in ('permissions','suspend') then
        delete from auth.sessions s using public.role_contexts c
          where s.id=c.id and s.user_id=target.profile_id and c.profile_id=target.profile_id
            and c.school_id=actor.school_id;
        update public.role_contexts set revoked_at=now() where school_id=actor.school_id
          and profile_id=target.profile_id and revoked_at is null;
      end if;
    else return null;
    end if;
  end if;
  insert into public.audit_events(actor_profile_id,target_profile_id,event_type,school_id,details)
    values(auth.uid(),target.profile_id,'school_admin_'||p_intent,actor.school_id,
      jsonb_strip_nulls(jsonb_build_object('invitation_id',invitation.id,'membership_id',target.id,
        'previous_permissions',case when p_intent='permissions' then target.permissions end,
        'permissions',p_permissions)));
  return jsonb_build_object('id',invitation.id,'email',email_address);
end $$;

create function public.accept_additional_school_admin(p_token text) returns boolean
language plpgsql security definer set search_path='' as $$
declare invitation app_private.school_admin_invitations; candidate_school uuid; membership uuid;
  token_digest text; email_address text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$'
    or public.staff_session_is_live() is not true or app_private.staff_password_is_recent() is not true
  then return false; end if;
  token_digest:=encode(sha256(convert_to(p_token,'UTF8')),'hex');
  select school_id into candidate_school from app_private.school_admin_invitations where token_hash=token_digest;
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,1));
  perform pg_advisory_xact_lock(hashtextextended(candidate_school::text,0));
  select * into invitation from app_private.school_admin_invitations where token_hash=token_digest for update;
  if not found or invitation.status<>'pending' or invitation.expires_at<=now()
    or invitation.verified_by is distinct from auth.uid()
    or not exists(select 1 from public.schools where id=candidate_school and status='active')
    or app_private.school_admin_delegate(invitation.inviter_id,invitation.permissions) is not true
    or not exists(select 1 from public.user_roles where id=invitation.inviter_id and school_id=candidate_school)
    or exists(select 1 from public.user_roles where profile_id=auth.uid())
    or exists(select 1 from app_private.operators where profile_id=auth.uid()) then return false; end if;
  select lower(email) into email_address from auth.users where id=auth.uid() and email_confirmed_at is not null;
  if email_address is distinct from invitation.email then return false; end if;
  insert into public.profiles(id,account_status,credential_reset_required)
    values(auth.uid(),'active',false) on conflict(id) do nothing;
  if not exists(select 1 from public.profiles where id=auth.uid() and account_status='active'
    and not credential_reset_required for update) then return false; end if;
  insert into public.staff_profiles(profile_id,school_id,display_name,email,is_active)
    values(auth.uid(),candidate_school,invitation.display_name,email_address,true);
  insert into public.user_roles(profile_id,school_id,role_code,membership_status,permissions)
    values(auth.uid(),candidate_school,'admin','active',invitation.permissions) returning id into membership;
  update app_private.school_admin_invitations set status='accepted',membership_id=membership where id=invitation.id;
  insert into public.audit_events(actor_profile_id,target_profile_id,event_type,school_id,details)
    values(auth.uid(),auth.uid(),'school_admin_activated',candidate_school,
      jsonb_build_object('invitation_id',invitation.id,'membership_id',membership));
  return true;
end $$;

create function public.verify_school_admin_invitation(p_token text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' or public.staff_session_is_live() is not true
    or not exists(
      select 1 from jsonb_array_elements(case when jsonb_typeof(auth.jwt()->'amr')='array'
        then auth.jwt()->'amr' else '[]'::jsonb end) a
      where a->>'method'='otp' and case when jsonb_typeof(a->'timestamp')='number'
        then (a->>'timestamp')::numeric between extract(epoch from now())-900 and extract(epoch from now())
        else false end
    ) then return false; end if;
  update app_private.school_admin_invitations i set verified_by=u.id
    from auth.users u, public.schools s
    where i.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')
      and i.status='pending' and i.expires_at>now() and s.id=i.school_id and s.status='active'
      and u.id=auth.uid() and lower(u.email)=i.email and u.email_confirmed_at is not null
      and app_private.school_admin_delegate(i.inviter_id,i.permissions)
      and not exists(select 1 from public.user_roles m where m.profile_id=u.id)
      and not exists(select 1 from app_private.operators o where o.profile_id=u.id)
      and not exists(select 1 from auth.mfa_factors f where f.user_id=u.id and f.status='verified');
  return found;
end
$$;

revoke all on function app_private.school_admin_delegate(uuid,text[]),
  app_private.require_school_admin_manager(boolean) from public,anon,authenticated,service_role;
revoke all on function public.list_additional_school_admins(),
  public.manage_additional_school_admin(text,uuid,text,text,text[],text),
  public.accept_additional_school_admin(text),public.verify_school_admin_invitation(text)
  from public,anon,authenticated,service_role;
grant execute on function public.list_additional_school_admins(),
  public.manage_additional_school_admin(text,uuid,text,text,text[],text),
  public.accept_additional_school_admin(text),public.verify_school_admin_invitation(text) to authenticated;

commit;

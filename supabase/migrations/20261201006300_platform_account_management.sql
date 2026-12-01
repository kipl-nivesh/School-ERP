begin;

-- A singleton row serializes owner-only mutations and ownership transfer.
create table app_private.platform_owner (
  singleton boolean primary key default true check(singleton),
  user_id uuid not null references app_private.platform_accounts(user_id)
);
alter table app_private.platform_owner enable row level security;
revoke all on app_private.platform_owner from public,anon,authenticated,service_role;

do $$
declare owner_count integer;
begin
  select count(distinct a.user_id) into owner_count
  from app_private.platform_accounts a join app_private.platform_audit l
    on l.actor=a.user_id and l.target=a.user_id and l.action='owner.provisioned';
  if owner_count>1 then raise exception 'Ambiguous platform ownership'; end if;
end $$;
insert into app_private.platform_owner(user_id)
select distinct a.user_id from app_private.platform_accounts a join app_private.platform_audit l
  on l.actor=a.user_id and l.target=a.user_id and l.action='owner.provisioned';

create function app_private.platform_record_bootstrap_owner() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into app_private.platform_owner(user_id) values(new.actor);
  return new;
end $$;
create trigger platform_record_bootstrap_owner after insert on app_private.platform_audit
for each row when(new.action='owner.provisioned' and new.actor=new.target)
execute function app_private.platform_record_bootstrap_owner();

create table app_private.platform_owner_transfer (
  id uuid primary key default gen_random_uuid(),
  current_owner uuid not null references app_private.platform_accounts(user_id),
  recipient uuid not null references app_private.platform_accounts(user_id),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp()+interval '24 hours'),
  state text not null default 'pending' check(state in ('pending','accepted','cancelled','expired')),
  check(current_owner<>recipient)
);
create unique index platform_one_pending_transfer
  on app_private.platform_owner_transfer ((true)) where state='pending';
alter table app_private.platform_owner_transfer enable row level security;
revoke all on app_private.platform_owner_transfer from public,anon,authenticated,service_role;

create function app_private.platform_fresh_actor() returns uuid
language sql stable security definer set search_path='' as $$
  select app_private.platform_actor('workspace')
  where exists(select 1 from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]')) m
    where m->>'method'='password' and jsonb_typeof(m->'timestamp')='number'
      and (m->>'timestamp')::numeric between extract(epoch from now())-300 and extract(epoch from now())+30)
  and exists(select 1 from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]')) m
    where m->>'method'='totp' and jsonb_typeof(m->'timestamp')='number'
      and (m->>'timestamp')::numeric between extract(epoch from now())-300 and extract(epoch from now())+30);
$$;

create function public.platform_account_settings() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor_id uuid:=app_private.platform_actor('workspace'); owner_id uuid;
begin
  if actor_id is null then return null; end if;
  select user_id into owner_id from app_private.platform_owner where singleton;
  return jsonb_build_object('owner',actor_id=owner_id,
    'sessionStarted',(select created_at from auth.sessions where id::text=auth.jwt()->>'session_id' and user_id=actor_id),
    'admins',case when actor_id=owner_id then coalesce((
      select jsonb_agg(jsonb_build_object('id',a.user_id,'email',u.email,'name',a.display_name,'state',a.state,'owner',a.user_id=owner_id,
        'permissions',(select coalesce(jsonb_agg(g.permission order by g.permission),'[]') from app_private.platform_grants g where g.user_id=a.user_id))
        order by a.created_at,a.user_id)
      from app_private.platform_accounts a join auth.users u on u.id=a.user_id),'[]') else '[]' end,
    'transfer',(select to_jsonb(t) from app_private.platform_owner_transfer t
      where state='pending' and expires_at>now() and actor_id in (current_owner,recipient)),
    'history',coalesce((select jsonb_agg(to_jsonb(h) order by occurred_at desc,id desc)
      from (select id,actor,action,occurred_at from app_private.platform_audit l
        where l.action<>'platform.read' and (l.target=actor_id or l.actor=actor_id or actor_id=owner_id)
        order by occurred_at desc,id desc limit 30) h),'[]'));
end $$;

create function public.platform_manage_account(p_target uuid,p_action text,p_grants text[] default null) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor_id uuid; owner_id uuid; account_state text;
begin
  select user_id into owner_id from app_private.platform_owner where singleton for update;
  actor_id:=app_private.platform_fresh_actor();
  if actor_id is null or actor_id is distinct from owner_id or actor_id=p_target then return false; end if;
  select state into account_state from app_private.platform_accounts where user_id=p_target for update;
  if not found or account_state not in ('active','suspended') then return false; end if;

  case p_action
    when 'grant' then
      if p_grants is null or cardinality(p_grants)>9 or array_position(p_grants,null) is not null
        or not(p_grants <@ array['overview','schools','students','subscriptions','transactions','analytics','audit','settings','schools.lifecycle'])
        or ('schools.lifecycle'=any(p_grants) and not('schools'=any(p_grants)))
        or exists(select 1 from unnest(p_grants) g(permission) where not exists(
          select 1 from app_private.platform_grants where user_id=actor_id and permission=g.permission))
      then return false; end if;
      delete from app_private.platform_grants where user_id=p_target and permission<>all(p_grants);
      insert into app_private.platform_grants(user_id,permission)
        select p_target,g.permission from unnest(p_grants) g(permission) on conflict do nothing;
    when 'suspend' then
      if account_state='suspended' then return true; end if;
      update app_private.platform_accounts set state='suspended' where user_id=p_target;
      update app_private.platform_owner_transfer set state='cancelled' where recipient=p_target and state='pending';
    when 'reactivate' then
      if account_state='active' then return true; end if;
      if not exists(select 1 from app_private.platform_accounts a join auth.mfa_factors f on f.id=a.totp_factor
        join auth.users u on u.id=a.user_id where a.user_id=p_target and a.enrolled_at is not null
        and f.user_id=p_target and f.status='verified' and f.factor_type='totp' and u.email_confirmed_at is not null
        and coalesce(u.banned_until<=now(),true)
        and not exists(select 1 from public.user_roles where profile_id=p_target))
      then return false; end if;
      update app_private.platform_accounts set state='active' where user_id=p_target;
    when 'revoke_sessions' then null;
    else return false;
  end case;
  delete from auth.sessions where user_id=p_target;
  insert into app_private.platform_audit(actor,action,target,detail)
    values(actor_id,'platform.account.'||p_action,p_target,case when p_action='grant' then array_to_string(p_grants,',') end);
  return true;
end $$;

create function public.platform_manage_transfer(p_action text,p_reference uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor_id uuid; owner_id uuid; pending app_private.platform_owner_transfer;
begin
  select user_id into owner_id from app_private.platform_owner where singleton for update;
  actor_id:=app_private.platform_fresh_actor();
  if actor_id is null or owner_id is null then return false; end if;
  update app_private.platform_owner_transfer set state='expired' where state='pending' and expires_at<=now();

  if p_action='begin' then
    if actor_id<>owner_id or p_reference=actor_id
      or exists(select 1 from app_private.platform_owner_transfer where state='pending')
      or not exists(select 1 from app_private.platform_accounts a join auth.mfa_factors f on f.id=a.totp_factor
        join auth.users u on u.id=a.user_id where a.user_id=p_reference and a.state='active' and a.enrolled_at is not null
        and f.user_id=p_reference and f.status='verified' and f.factor_type='totp'
        and u.email_confirmed_at is not null and coalesce(u.banned_until<=now(),true)
        and not exists(select 1 from public.user_roles where profile_id=p_reference))
    then return false; end if;
    insert into app_private.platform_owner_transfer(current_owner,recipient) values(actor_id,p_reference);
    insert into app_private.platform_audit(actor,action,target) values(actor_id,'platform.transfer.initiated',p_reference);
    return true;
  end if;

  select * into pending from app_private.platform_owner_transfer
    where id=p_reference and state='pending' and current_owner=owner_id for update;
  if not found then return false; end if;
  if p_action='cancel' and actor_id=owner_id then
    update app_private.platform_owner_transfer set state='cancelled' where id=pending.id;
    insert into app_private.platform_audit(actor,action,target) values(actor_id,'platform.transfer.cancelled',pending.recipient);
    return true;
  end if;

  if p_action is distinct from 'accept' or actor_id<>pending.recipient then return false; end if;
  update app_private.platform_owner set user_id=actor_id where singleton;
  update app_private.platform_owner_transfer set state='accepted' where id=pending.id;
  insert into app_private.platform_grants(user_id,permission)
    select actor_id,permission from app_private.platform_grants where user_id=owner_id on conflict do nothing;
  delete from app_private.platform_grants where user_id=owner_id;
  delete from auth.sessions where user_id in (actor_id,owner_id);
  insert into app_private.platform_audit(actor,action,target) values(actor_id,'platform.transfer.accepted',owner_id);
  return true;
end $$;

revoke all on function app_private.platform_record_bootstrap_owner(),app_private.platform_fresh_actor(),
  public.platform_account_settings(),public.platform_manage_account(uuid,text,text[]),public.platform_manage_transfer(text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.platform_account_settings(),public.platform_manage_account(uuid,text,text[]),
  public.platform_manage_transfer(text,uuid) to authenticated;

create function public.platform_finish_password_change() returns boolean
language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=app_private.platform_fresh_actor();
begin
  if actor_id is null then return false; end if;
  delete from auth.sessions where user_id=actor_id;
  insert into app_private.platform_audit(actor,action,target) values(actor_id,'platform.password.changed',actor_id);
  return true;
end $$;

create or replace function public.platform_revoke_other_sessions() returns boolean
language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=app_private.platform_fresh_actor();
begin
  if actor_id is null then return false; end if;
  delete from auth.sessions where user_id=actor_id and id::text<>auth.jwt()->>'session_id';
  insert into app_private.platform_audit(actor,action,target) values(actor_id,'sessions.revoked',actor_id);
  return true;
end $$;

revoke all on function public.platform_finish_password_change() from public,anon,authenticated,service_role;
grant execute on function public.platform_finish_password_change() to authenticated;
create table app_private.platform_factor_replacement (
  user_id uuid primary key references app_private.platform_accounts(user_id),
  session_id uuid not null,
  factor_id uuid not null,
  old_factor_id uuid not null,
  expires_at timestamptz not null default (clock_timestamp()+interval '10 minutes'),
  check(factor_id<>old_factor_id)
);
alter table app_private.platform_factor_replacement enable row level security;
revoke all on app_private.platform_factor_replacement from public,anon,authenticated,service_role;

create function app_private.platform_preserve_bound_factor() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from app_private.platform_accounts a
    where a.totp_factor=old.id and a.user_id=old.user_id and a.state='active')
  then raise exception 'Replace the platform authenticator before removing it' using errcode='42501'; end if;
  return old;
end $$;
create trigger platform_preserve_bound_factor before delete on auth.mfa_factors
for each row execute function app_private.platform_preserve_bound_factor();

create function public.platform_begin_factor_replacement(p_factor uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=app_private.platform_fresh_actor(); previous_factor uuid;
begin
  if actor_id is null then return false; end if;
  select totp_factor into previous_factor from app_private.platform_accounts
    where user_id=actor_id and state='active' for update;
  if previous_factor is null or previous_factor=p_factor or not exists(
    select 1 from auth.mfa_factors f where f.id=p_factor and f.user_id=actor_id
      and f.factor_type='totp' and f.status='unverified' and f.created_at>now()-interval '5 minutes')
  then return false; end if;
  insert into app_private.platform_factor_replacement(user_id,session_id,factor_id,old_factor_id)
    values(actor_id,(auth.jwt()->>'session_id')::uuid,p_factor,previous_factor)
  on conflict(user_id) do update set session_id=excluded.session_id,factor_id=excluded.factor_id,
    old_factor_id=excluded.old_factor_id,expires_at=excluded.expires_at
    where app_private.platform_factor_replacement.expires_at<=now();
  return found;
end $$;

create function public.platform_factor_replacement_challenge() returns uuid
language sql stable security definer set search_path='' as $$
  select r.factor_id from app_private.platform_factor_replacement r
  join app_private.platform_accounts a on a.user_id=r.user_id and a.totp_factor=r.old_factor_id and a.state='active'
  join auth.sessions s on s.id=r.session_id and s.user_id=a.user_id
  where r.user_id=auth.uid() and s.id::text=auth.jwt()->>'session_id' and r.expires_at>now()
    and public.is_native_staff_request() and auth.jwt()->>'aal'='aal2' and s.aal::text='aal2'
    and s.factor_id in (r.old_factor_id,r.factor_id)
$$;

create function public.platform_finish_factor_replacement() returns boolean
language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=auth.uid(); approved uuid; replacement app_private.platform_factor_replacement;
begin
  approved:=public.platform_factor_replacement_challenge();
  if approved is null then return false; end if;
  perform 1 from app_private.platform_accounts where user_id=actor_id and state='active' for update;
  if not found then return false; end if;
  select * into replacement from app_private.platform_factor_replacement
    where user_id=actor_id and factor_id=approved and session_id::text=auth.jwt()->>'session_id'
      and expires_at>now() for update;
  if not found or exists(select 1 from public.user_roles where profile_id=actor_id)
    or not exists(select 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id
      join auth.users u on u.id=s.user_id where s.id=replacement.session_id
      and s.user_id=actor_id and s.aal::text='aal2' and s.factor_id=approved
      and (s.not_after is null or s.not_after>now()) and u.email_confirmed_at is not null
      and coalesce(u.banned_until<=now(),true) and f.user_id=actor_id and f.status='verified' and f.factor_type='totp')
  then return false; end if;
  update app_private.platform_accounts set totp_factor=approved,enrolled_at=now()
    where user_id=actor_id and totp_factor=replacement.old_factor_id;
  if not found then return false; end if;
  delete from auth.mfa_factors where id=replacement.old_factor_id and user_id=actor_id;
  delete from app_private.platform_factor_replacement where user_id=actor_id;
  delete from auth.sessions where user_id=actor_id;
  insert into app_private.platform_audit(actor,action,target)
    values(actor_id,'platform.authenticator.replaced',actor_id);
  return true;
end $$;

revoke all on function app_private.platform_preserve_bound_factor(),
  public.platform_begin_factor_replacement(uuid),public.platform_factor_replacement_challenge(),
  public.platform_finish_factor_replacement() from public,anon,authenticated,service_role;
grant execute on function public.platform_begin_factor_replacement(uuid),
  public.platform_factor_replacement_challenge(),public.platform_finish_factor_replacement() to authenticated;
alter table app_private.platform_accounts add column display_name text
  check(display_name is null or (length(display_name) between 2 and 120 and display_name !~ '[[:cntrl:]]'));

create table app_private.platform_admin_invites (
  id uuid primary key default gen_random_uuid(),
  creator uuid not null references app_private.platform_accounts(user_id),
  email text not null check(email=lower(email) and length(email)<=254),
  display_name text not null check(length(display_name) between 2 and 120 and display_name !~ '[[:cntrl:]]'),
  digest text not null unique check(digest ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid unique,
  created_at timestamptz not null default clock_timestamp(),
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp()+interval '24 hours'),
  state text not null default 'invited' check(state in ('invited','revoked','accepted'))
);
create unique index platform_unique_invited_email on app_private.platform_admin_invites(email) where state='invited';
alter table app_private.platform_admin_invites enable row level security;
revoke all on app_private.platform_admin_invites from public,anon,authenticated,service_role;

create function public.platform_manage_invite(p_action text,p_invite uuid,p_email text,p_name text,p_digest text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare owner_id uuid; actor_id uuid; invitation app_private.platform_admin_invites; address text:=lower(trim(p_email));
begin
  select user_id into owner_id from app_private.platform_owner where singleton for update;
  actor_id:=app_private.platform_fresh_actor();
  if actor_id is null or actor_id is distinct from owner_id then return null; end if;
  if p_action='invite' then
    if address is null or address !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or length(address)>254
      or p_name is null or length(trim(p_name)) not between 2 and 120 or p_name ~ '[[:cntrl:]]'
      or p_digest is null or p_digest !~ '^[0-9a-f]{64}$'
      or exists(select 1 from auth.users where lower(email)=address or lower(email_change)=address)
      or exists(select 1 from app_private.platform_admin_invites where email=address and state='invited')
      or (select count(*) from app_private.platform_admin_invites where creator=actor_id and issued_at>now()-interval '1 hour')>=10
    then return null; end if;
    insert into app_private.platform_admin_invites(creator,email,display_name,digest)
      values(actor_id,address,trim(p_name),p_digest) returning * into invitation;
  elsif p_action in ('resend','revoke') then
    select * into invitation from app_private.platform_admin_invites where id=p_invite and state='invited' for update;
    if not found then return null; end if;
    if p_action='resend' then
      if p_digest is null or p_digest !~ '^[0-9a-f]{64}$' or invitation.issued_at>now()-interval '2 minutes'
        or exists(select 1 from auth.users where lower(email)=invitation.email and id is distinct from invitation.auth_user_id)
      then return null; end if;
      update app_private.platform_admin_invites set digest=p_digest,issued_at=clock_timestamp(),
        expires_at=clock_timestamp()+interval '24 hours' where id=invitation.id returning * into invitation;
    else
      update app_private.platform_admin_invites set state='revoked' where id=invitation.id;
    end if;
  else return null;
  end if;
  insert into app_private.platform_audit(actor,action,target)
    values(actor_id,'platform.invitation.'||p_action,invitation.id);
  return jsonb_build_object('id',invitation.id,'email',invitation.email,'userId',invitation.auth_user_id);
end $$;

-- Only the server that generated the native invite can bind the new identity.
create function public.platform_bind_invitation_identity(p_invite uuid,p_digest text,p_user uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update app_private.platform_admin_invites i set auth_user_id=p_user
  where i.id=p_invite and i.digest=p_digest and i.state='invited' and i.expires_at>now()
    and (i.auth_user_id is null or i.auth_user_id=p_user)
    and exists(select 1 from auth.users u where u.id=p_user and lower(u.email)=i.email
      and (i.auth_user_id=p_user or (u.created_at>=i.created_at and u.email_confirmed_at is null))
      and not exists(select 1 from public.profiles where id=u.id)
      and not exists(select 1 from public.user_roles where profile_id=u.id)
      and not exists(select 1 from app_private.self_service_schools where auth_user_id=u.id)
      and not exists(select 1 from app_private.platform_accounts where user_id=u.id));
  return found;
end $$;

create function public.platform_check_invitation(p_invite uuid,p_digest text)
returns uuid language sql stable security definer set search_path='' as $$
  select i.auth_user_id from app_private.platform_admin_invites i
    where i.id=p_invite and i.digest=p_digest and i.auth_user_id is not null and i.state='invited' and i.expires_at>now()
$$;

create function public.platform_accept_invitation(p_invite uuid,p_digest text)
returns boolean language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=auth.uid(); invitation app_private.platform_admin_invites;
begin
  if not public.is_native_staff_request() or not exists(
    select 1 from auth.sessions s join auth.users u on u.id=s.user_id where s.user_id=actor_id
      and s.id::text=auth.jwt()->>'session_id' and s.created_at>now()-interval '15 minutes'
      and coalesce(s.not_after>now(),true) and u.email_confirmed_at is not null
      and coalesce(u.banned_until<=now(),true))
    or not exists(select 1 from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]')) m
      where m->>'method' in ('otp','invite','magiclink') and jsonb_typeof(m->'timestamp')='number'
        and (m->>'timestamp')::numeric between extract(epoch from now())-900 and extract(epoch from now())+30)
  then return false; end if;
  select i.* into invitation from app_private.platform_admin_invites i
    join auth.users u on u.id=i.auth_user_id and lower(u.email)=i.email
    where i.id=p_invite and i.digest=p_digest and i.auth_user_id=actor_id and i.state='invited' and i.expires_at>now()
    for update of i;
  if not found or exists(select 1 from public.profiles where id=actor_id)
    or exists(select 1 from public.user_roles where profile_id=actor_id)
    or exists(select 1 from app_private.self_service_schools where auth_user_id=actor_id)
  then return false; end if;
  insert into app_private.platform_accounts(user_id,display_name,enrollment_digest,enrollment_expires_at)
    values(actor_id,invitation.display_name,invitation.digest,now()+interval '24 hours')
    on conflict do nothing;
  if not found then return false; end if;
  update app_private.platform_admin_invites set state='accepted' where id=invitation.id;
  insert into app_private.platform_audit(actor,action,target) values(actor_id,'platform.invitation.accepted',actor_id);
  return true;
end $$;

create function public.platform_invitation_directory() returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(i) order by issued_at desc),'[]')
  from (select id,email,display_name,issued_at,expires_at,
    case when state='invited' and expires_at<=now() then 'expired' else state end as state
    from app_private.platform_admin_invites
    where (select user_id from app_private.platform_owner where singleton)=app_private.platform_actor('workspace')
    order by issued_at desc,id desc limit 50) i
$$;

revoke all on function public.platform_manage_invite(text,uuid,text,text,text),public.platform_bind_invitation_identity(uuid,text,uuid),
  public.platform_check_invitation(uuid,text),public.platform_accept_invitation(uuid,text),public.platform_invitation_directory()
  from public,anon,authenticated,service_role;
grant execute on function public.platform_manage_invite(text,uuid,text,text,text),public.platform_accept_invitation(uuid,text),
  public.platform_invitation_directory() to authenticated;
grant execute on function public.platform_bind_invitation_identity(uuid,text,uuid),public.platform_check_invitation(uuid,text) to service_role;
create table app_private.platform_email_change (
  user_id uuid primary key references app_private.platform_accounts(user_id),
  current_email text not null,
  proposed_email text not null,
  requested_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp()+interval '30 minutes'),
  check(current_email<>proposed_email)
);
alter table app_private.platform_email_change enable row level security;
revoke all on app_private.platform_email_change from public,anon,authenticated,service_role;

create function public.platform_manage_email_change(p_operation text,p_email text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=app_private.platform_fresh_actor(); current_address text; proposed text:=lower(trim(p_email));
begin
  if actor_id is null then return false; end if;
  -- Lock the same Auth row used by confirmation to serialize with cancellation.
  select lower(email) into current_address from auth.users where id=actor_id for update;
  if p_operation='cancel' then
    delete from app_private.platform_email_change where user_id=actor_id;
    if found then
      insert into app_private.platform_audit(actor,action,target) values(actor_id,'platform.email.cancelled',actor_id);
    end if;
    return true;
  end if;
  if p_operation is distinct from 'begin' or proposed is null or proposed=current_address or length(proposed)>254
    or proposed !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    or exists(select 1 from auth.users where id<>actor_id and (lower(email)=proposed or lower(email_change)=proposed))
    or exists(select 1 from app_private.platform_admin_invites where email=proposed and state='invited' and expires_at>now())
    or (select count(*) from app_private.platform_audit where actor=actor_id and action='platform.email.requested'
      and occurred_at>now()-interval '1 hour')>=3
  then return false; end if;
  insert into app_private.platform_email_change(user_id,current_email,proposed_email)
    values(actor_id,current_address,proposed)
  on conflict(user_id) do update set current_email=excluded.current_email,proposed_email=excluded.proposed_email,
    requested_at=excluded.requested_at,expires_at=excluded.expires_at
    where app_private.platform_email_change.expires_at<=now();
  if not found then return false; end if;
  insert into app_private.platform_audit(actor,action,target) values(actor_id,'platform.email.requested',actor_id);
  return true;
end $$;

-- GoTrue first records one successful native confirmation and then changes
-- the email after the distinct second confirmation. An immediate provider
-- update or a single-address confirmation has no intermediate status.
create function app_private.platform_guard_email_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare approval app_private.platform_email_change;
begin
  if old.email is not distinct from new.email
    or not exists(select 1 from app_private.platform_accounts where user_id=old.id)
  then return new; end if;
  select * into approval from app_private.platform_email_change where user_id=old.id for update;
  if not found or approval.expires_at<=clock_timestamp()
    or approval.current_email is distinct from lower(old.email)
    or approval.proposed_email is distinct from lower(new.email)
    or lower(old.email_change) is distinct from approval.proposed_email
    or old.email_change_confirm_status is distinct from 1
    or new.email_change_confirm_status is distinct from 0
    or old.email_change_sent_at is null or old.email_change_sent_at<approval.requested_at
  then raise exception 'Platform email change requires both native confirmations' using errcode='42501'; end if;
  delete from app_private.platform_email_change where user_id=old.id;
  delete from auth.sessions where user_id=old.id;
  insert into app_private.platform_audit(actor,action,target) values(old.id,'platform.email.changed',old.id);
  return new;
end $$;
create trigger platform_guard_email_change before update of email on auth.users
for each row execute function app_private.platform_guard_email_change();

revoke all on function public.platform_manage_email_change(text,text),app_private.platform_guard_email_change()
  from public,anon,authenticated,service_role;
grant execute on function public.platform_manage_email_change(text,text) to authenticated;
create function public.platform_transfer_notification_targets(p_action text,p_reference uuid)
returns text[] language plpgsql stable security definer set search_path='' as $$
declare actor_id uuid:=app_private.platform_fresh_actor(); owner_id uuid; recipient_id uuid;
begin
  if actor_id is null then return null; end if;
  select user_id into owner_id from app_private.platform_owner where singleton;
  if p_action='begin' and actor_id=owner_id then
    select user_id into recipient_id from app_private.platform_accounts where user_id=p_reference and state='active';
  elsif p_action in ('cancel','accept') then
    select recipient into recipient_id from app_private.platform_owner_transfer
    where id=p_reference and current_owner=owner_id and state='pending' and expires_at>now()
      and ((p_action='cancel' and actor_id=owner_id) or (p_action='accept' and actor_id=recipient));
  end if;
  if recipient_id is null then return null; end if;
  return array(select email from auth.users where id in (owner_id,recipient_id) and email_confirmed_at is not null);
end $$;
revoke all on function public.platform_transfer_notification_targets(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_transfer_notification_targets(text,uuid) to authenticated;
commit;

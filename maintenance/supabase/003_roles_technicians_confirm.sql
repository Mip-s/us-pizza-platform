-- 28/9: who does what
--   operations_team : sees all, approves, assigns technicians, urgency, cancels, manages technicians. Does NOT report faults.
--   outlet_manager  : reports faults for their outlet(s), notes, confirms a fix (or reopens it)
--   area_manager    : same as outlet manager for their outlets + approves NORMAL-priority faults
--   technician      : new login; sees only faults assigned to them: ETA, arrived, on hold, fixed (notes + cost), notes,
--                     own availability. Linked to technician_pool by user_id, or by matching email until linked.
-- New stage: 'fixed' = technician says it's fixed, waiting for the outlet to confirm -> 'resolved'.

-- ---------------------------------------------------------------- roles
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role = any (array['operations_team', 'area_manager', 'outlet_manager', 'customer_service', 'technician']));

-- ---------------------------------------------------------------- faults: 'fixed' stage
alter table maintenance_tracker.faults drop constraint if exists faults_status_check;
alter table maintenance_tracker.faults add constraint faults_status_check
  check (status in ('reported', 'approved', 'assigned', 'in_progress', 'on_hold', 'fixed', 'resolved', 'cancelled'));
alter table maintenance_tracker.faults
  add column if not exists fixed_at timestamptz,          -- technician marked it fixed (used for the fix-by target)
  add column if not exists confirmed_by uuid references auth.users (id) on delete set null,  -- outlet sign-off
  add column if not exists reopened_count integer not null default 0;

-- ---------------------------------------------------------------- helpers
create or replace function maintenance_tracker.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p where p.user_id = auth.uid()
$$;

create or replace function maintenance_tracker.my_technician_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select t.id from maintenance_tracker.technician_pool t
   where t.is_active
     and (t.user_id = auth.uid()
          or (t.user_id is null and t.email is not null and lower(t.email) = lower(auth.jwt() ->> 'email')))
   order by (t.user_id = auth.uid()) desc nulls last
   limit 1
$$;

-- Outlet names/codes for display (not sensitive), so technicians see where a job is
-- without getting access to the outlet itself (uptime, reviews …).
create or replace function maintenance_tracker.outlet_directory()
returns table (outlet_id uuid, code text, name text, region text)
language sql stable security definer set search_path = '' as $$
  select o.outlet_id, o.code, o.name, o.region from public.outlets o
$$;
revoke all on function maintenance_tracker.outlet_directory() from public, anon;
grant execute on function maintenance_tracker.outlet_directory() to authenticated, service_role;
revoke all on function maintenance_tracker.my_role() from public, anon;
revoke all on function maintenance_tracker.my_technician_id() from public, anon;
grant execute on function maintenance_tracker.my_role(), maintenance_tracker.my_technician_id() to authenticated, service_role;

-- ---------------------------------------------------------------- policies
drop policy if exists faults_read on maintenance_tracker.faults;
drop policy if exists faults_report on maintenance_tracker.faults;
drop policy if exists faults_ops on maintenance_tracker.faults;
create policy faults_read on maintenance_tracker.faults for select to authenticated
  using (public.is_operations_team() or public.has_outlet_access(outlet_id)
         or technician_id = maintenance_tracker.my_technician_id());
-- only outlet / area managers report (operations checks, ingestion uses the service key)
create policy faults_report on maintenance_tracker.faults for insert to authenticated
  with check (maintenance_tracker.my_role() in ('outlet_manager', 'area_manager') and public.has_outlet_access(outlet_id));
-- who may touch a row; WHAT they may change is checked by the fault_a_guard trigger
create policy faults_update on maintenance_tracker.faults for update to authenticated
  using (public.is_operations_team() or public.has_outlet_access(outlet_id)
         or technician_id = maintenance_tracker.my_technician_id())
  with check (public.is_operations_team() or public.has_outlet_access(outlet_id)
              or technician_id = maintenance_tracker.my_technician_id());

drop policy if exists events_read on maintenance_tracker.fault_events;
drop policy if exists events_note on maintenance_tracker.fault_events;
create policy events_read on maintenance_tracker.fault_events for select to authenticated
  using (exists (select 1 from maintenance_tracker.faults f where f.id = fault_id));   -- = faults you can see
create policy events_note on maintenance_tracker.fault_events for insert to authenticated
  with check (event_type = 'note' and actor_id = auth.uid()
              and exists (select 1 from maintenance_tracker.faults f where f.id = fault_id));

drop policy if exists assets_read on maintenance_tracker.assets;
create policy assets_read on maintenance_tracker.assets for select to authenticated
  using (public.is_operations_team() or public.has_outlet_access(outlet_id)
         or exists (select 1 from maintenance_tracker.faults f
                     where f.asset_id = assets.id and f.technician_id = maintenance_tracker.my_technician_id()));

-- technicians may flip their own availability (guard below limits it to that column)
drop policy if exists technicians_self on maintenance_tracker.technician_pool;
create policy technicians_self on maintenance_tracker.technician_pool for update to authenticated
  using (id = maintenance_tracker.my_technician_id()) with check (id = maintenance_tracker.my_technician_id());

-- ---------------------------------------------------------------- guard: what each role may change
create or replace function maintenance_tracker.fault_a_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_role    text := maintenance_tracker.my_role();
  v_changed text[];
  v_allowed text[];
  v_ok      boolean := false;
  s0 text := old.status;
  s1 text := new.status;
begin
  -- service key (ingestion, chaser Worker) and operations: anything
  if auth.uid() is null or v_role = 'operations_team' then
    return new;
  end if;

  select coalesce(array_agg(n.key), '{}') into v_changed
    from jsonb_each(to_jsonb(new)) n
    join jsonb_each(to_jsonb(old)) o using (key)
   where n.value is distinct from o.value and n.key <> 'updated_at';

  if old.technician_id is not null and old.technician_id = maintenance_tracker.my_technician_id() then
    v_allowed := array['status', 'eta_at', 'resolution_notes', 'repair_cost'];
    v_ok := s1 = s0 and s0 in ('assigned', 'in_progress', 'on_hold')                          -- ETA / notes only
         or (s0 = 'assigned' and s1 in ('in_progress', 'on_hold', 'fixed'))
         or (s0 = 'in_progress' and s1 in ('on_hold', 'fixed'))
         or (s0 = 'on_hold' and s1 in ('in_progress', 'fixed'));
    if s1 = 'fixed' and coalesce(btrim(new.resolution_notes), '') = '' then
      raise exception 'Say what was done before marking it fixed.';
    end if;
  elsif v_role in ('outlet_manager', 'area_manager') and public.has_outlet_access(old.outlet_id) then
    v_allowed := array['status'];
    v_ok := (s0 = 'fixed' and s1 in ('resolved', 'assigned'))                                    -- confirm / reopen
         or (v_role = 'area_manager' and s0 = 'reported' and s1 = 'approved' and old.urgency = 'normal');
  end if;

  if not v_ok then
    raise exception 'Not allowed: % cannot move this fault from % to %', coalesce(v_role, 'this user'), s0, s1;
  end if;
  if not (v_changed <@ v_allowed) then
    raise exception 'Not allowed to change: %', array_to_string(array(select unnest(v_changed) except select unnest(v_allowed)), ', ');
  end if;
  return new;
end $$;

drop trigger if exists fault_a_guard on maintenance_tracker.faults;
create trigger fault_a_guard before update on maintenance_tracker.faults      -- runs before fault_before_write (name order)
  for each row execute function maintenance_tracker.fault_a_guard();

create or replace function maintenance_tracker.technician_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.is_operations_team() then return new; end if;
  if (to_jsonb(new) - 'is_available' - 'updated_at') is distinct from (to_jsonb(old) - 'is_available' - 'updated_at') then
    raise exception 'Technicians can only change their availability.';
  end if;
  return new;
end $$;
drop trigger if exists technician_guard on maintenance_tracker.technician_pool;
create trigger technician_guard before update on maintenance_tracker.technician_pool
  for each row execute function maintenance_tracker.technician_guard();

-- ---------------------------------------------------------------- stage timestamps (adds 'fixed', confirm, reopen)
create or replace function maintenance_tracker.fault_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  a record;
  t record;
begin
  if new.asset_id is not null and (tg_op = 'INSERT' or new.asset_id is distinct from old.asset_id) then
    select outlet_id, asset_type into a from maintenance_tracker.assets where id = new.asset_id;
    if a.outlet_id is distinct from new.outlet_id then
      raise exception 'asset % does not belong to outlet %', new.asset_id, new.outlet_id;
    end if;
    new.asset_type := a.asset_type;
  end if;

  select is_urgent, sla_hours into t from maintenance_tracker.asset_types where asset_type = new.asset_type;

  if tg_op = 'INSERT' then
    if new.urgency_source = 'auto' then
      new.urgency := case when t.is_urgent then 'urgent' else 'normal' end;
    end if;
    new.sla_due_at := coalesce(new.sla_due_at, new.reported_at + make_interval(hours => t.sla_hours));
  else
    if new.urgency is distinct from old.urgency then
      new.urgency_source := 'manual';
    end if;
    new.updated_at := now();
    -- reopened by the outlet: back to the technician, clock keeps running
    if old.status = 'fixed' and new.status in ('assigned', 'in_progress') then
      new.fixed_at := null;
      new.reopened_count := old.reopened_count + 1;
    end if;
  end if;

  if new.technician_id is not null and (tg_op = 'INSERT' or new.technician_id is distinct from old.technician_id) then
    new.assigned_at := coalesce(new.assigned_at, now());
    if new.status in ('reported', 'approved') then new.status := 'assigned'; end if;
  end if;
  -- the human OK: approving, or assigning a technician straight away
  if new.status in ('approved', 'assigned', 'in_progress', 'fixed') and new.approved_at is null then
    new.approved_at := now();
  end if;
  if new.approved_at is not null and new.approved_by is null then
    new.approved_by := auth.uid();
  end if;
  if new.status = 'in_progress' and new.arrived_at is null then new.arrived_at := now(); end if;
  if new.status in ('fixed', 'resolved') and new.fixed_at is null then new.fixed_at := now(); end if;
  if new.status = 'resolved' and new.resolved_at is null then
    new.resolved_at := now();
    new.confirmed_by := coalesce(new.confirmed_by, auth.uid());
  end if;
  return new;
end $$;

-- log: fixed / resolved carry the technician's notes
create or replace function maintenance_tracker.fault_log_events() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_name  text := maintenance_tracker.my_name();  -- defined at the end of this file
begin
  if tg_op = 'INSERT' then
    insert into maintenance_tracker.fault_events (fault_id, event_type, to_status, actor_id, actor_name, data)
    values (new.id, 'reported', new.status, coalesce(new.reported_by, v_actor), coalesce(new.reporter_name, v_name),
            jsonb_build_object('urgency', new.urgency, 'asset_type', new.asset_type, 'source', new.source));
    return new;
  end if;
  if new.status is distinct from old.status then
    insert into maintenance_tracker.fault_events (fault_id, event_type, from_status, to_status, actor_id, actor_name, note)
    values (new.id, 'status_changed', old.status, new.status, v_actor, v_name,
            case when new.status = 'fixed' then new.resolution_notes
                 when new.status = 'resolved' and old.status <> 'fixed' then new.resolution_notes
                 when new.status = 'cancelled' then new.cancelled_reason end);
  end if;
  if new.urgency is distinct from old.urgency then
    insert into maintenance_tracker.fault_events (fault_id, event_type, actor_id, actor_name, data)
    values (new.id, 'urgency_changed', v_actor, v_name, jsonb_build_object('from', old.urgency, 'to', new.urgency));
  end if;
  if new.technician_id is distinct from old.technician_id then
    insert into maintenance_tracker.fault_events (fault_id, event_type, actor_id, actor_name, data)
    values (new.id, 'assigned', v_actor, v_name, jsonb_build_object(
      'from', old.technician_id, 'to', new.technician_id,
      'technician', (select t.name from maintenance_tracker.technician_pool t where t.id = new.technician_id),
      'eta', new.eta_at));
  elsif new.eta_at is distinct from old.eta_at and new.eta_at is not null then
    insert into maintenance_tracker.fault_events (fault_id, event_type, actor_id, actor_name, data)
    values (new.id, 'assigned', v_actor, v_name, jsonb_build_object(
      'to', new.technician_id, 'eta', new.eta_at, 'eta_only', true,
      'technician', (select t.name from maintenance_tracker.technician_pool t where t.id = new.technician_id)));
  end if;
  if new.repair_cost is distinct from old.repair_cost then
    insert into maintenance_tracker.fault_events (fault_id, event_type, actor_id, actor_name, data)
    values (new.id, 'cost_updated', v_actor, v_name, jsonb_build_object('from', old.repair_cost, 'to', new.repair_cost));
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- open-fault view (outlet names via the directory)
drop view if exists maintenance_tracker.open_faults;
create view maintenance_tracker.open_faults with (security_invoker = true) as
select f.id, f.fault_no, f.status, f.urgency, f.urgency_source, f.description, f.source,
       f.outlet_id, o.code as outlet_code, o.name as outlet_name, o.region,
       f.asset_id, a.label as asset_label, f.asset_type, t.label as asset_type_label, t.category,
       f.technician_id, tp.name as technician_name, tp.phone as technician_phone,
       f.reporter_name, f.reported_at, f.approved_at, f.assigned_at, f.eta_at, f.arrived_at, f.fixed_at,
       f.resolution_notes, f.repair_cost, f.reopened_count, f.sla_due_at, f.sla_breached_at,
       round(extract(epoch from (now() - f.reported_at)) / 3600.0, 1) as age_hours,
       round(extract(epoch from (f.sla_due_at - coalesce(f.fixed_at, now()))) / 3600.0, 1) as hours_to_sla,
       coalesce(f.fixed_at, now()) > f.sla_due_at as is_overdue
  from maintenance_tracker.faults f
  join maintenance_tracker.outlet_directory() o on o.outlet_id = f.outlet_id
  join maintenance_tracker.asset_types t on t.asset_type = f.asset_type
  left join maintenance_tracker.assets a on a.id = f.asset_id
  left join maintenance_tracker.technician_pool tp on tp.id = f.technician_id
 where f.status not in ('resolved', 'cancelled');
grant select on maintenance_tracker.open_faults to authenticated, service_role;

-- ---------------------------------------------------------------- fixes applied the same day
-- These helpers had no fixed search_path, so they failed when called from the locked-down triggers above
alter function public.has_outlet_access(uuid) set search_path = public;
alter function public.is_operations_team() set search_path = public;

-- Name for the log: profile name, else the technician-list name
create or replace function maintenance_tracker.my_name() returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select p.full_name from public.profiles p where p.user_id = auth.uid()),
    (select t.name from maintenance_tracker.technician_pool t where t.id = maintenance_tracker.my_technician_id()))
$$;
revoke all on function maintenance_tracker.my_name() from public, anon;
grant execute on function maintenance_tracker.my_name() to authenticated, service_role;
-- (fault_log_events now uses v_name := maintenance_tracker.my_name())

create or replace function maintenance_tracker.fault_event_name() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.actor_name is null and new.actor_id is not null and new.actor_id = auth.uid() then
    new.actor_name := maintenance_tracker.my_name();
  elsif new.actor_name is null and new.actor_id is not null then
    new.actor_name := (select p.full_name from public.profiles p where p.user_id = new.actor_id);
  end if;
  return new;
end $$;

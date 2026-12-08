-- 011 (15/10, applied as plain SQL): chaser follow-ups (worker/chase.js + worker/rules.js) and three logic gaps in the database.
--   faults.held_at          when the fault went on hold (cleared when it leaves on_hold): on-hold reminders count from it
--   faults.chaser_notices   one-off notices the chaser already sent, e.g. {"ops_queue": "...", "confirm": "...",
--                           "ck_back": "...", "ops_stale": "...", "ops_hold": "<held_at of that hold>"}; cleared on reopen
--   Off duty: a technician going off duty hands their urgent jobs that aren't started yet ("assigned") to another
--             technician (or back to the queue, where ops are told if nobody covers the outlet). Started jobs and
--             normal jobs stay with them.
--   Reopen ("No, still broken"): if the technician has left (inactive), or the fault is urgent and they're off duty,
--             it goes to another technician (nobody covers the outlet: back to the queue).
--   System changes made by these triggers (pg_trigger_depth() > 1) pass the per-role guard and are logged as Auto-assign.

alter table maintenance_tracker.faults
  add column if not exists held_at timestamptz,
  add column if not exists chaser_notices jsonb not null default '{}'::jsonb;

-- faults already on hold: from their history (latest move to on_hold), else last update
update maintenance_tracker.faults f
   set held_at = coalesce((select max(e.created_at) from maintenance_tracker.fault_events e
                            where e.fault_id = f.id and e.event_type = 'status_changed' and e.to_status = 'on_hold'), f.updated_at)
 where f.status = 'on_hold' and f.held_at is null;

-- ---------- guard: let trigger-made (system) changes through ----------
create or replace function maintenance_tracker.fault_a_guard()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
declare
  v_role    text := maintenance_tracker.my_role();
  v_changed text[];
  v_allowed text[];
  v_ok      boolean := false;
  s0 text := old.status;
  s1 text := new.status;
begin
  -- service key, operations, or an update made by another trigger (e.g. off duty -> urgent jobs handed over)
  if auth.uid() is null or v_role = 'operations_team' or pg_trigger_depth() > 1 then
    return new;
  end if;

  select coalesce(array_agg(n.key), '{}') into v_changed
    from jsonb_each(to_jsonb(new)) n
    join jsonb_each(to_jsonb(old)) o using (key)
   where n.value is distinct from o.value and n.key <> 'updated_at';

  if old.technician_id is not null and old.technician_id = maintenance_tracker.my_technician_id() then
    v_allowed := array['status', 'eta_at', 'resolution_notes', 'repair_cost'];
    v_ok := s1 = s0 and s0 in ('assigned', 'in_progress', 'on_hold')
         or (s0 = 'assigned' and s1 in ('in_progress', 'on_hold', 'fixed'))
         or (s0 = 'in_progress' and s1 in ('on_hold', 'fixed'))
         or (s0 = 'on_hold' and s1 in ('in_progress', 'fixed'));
    if s1 = 'fixed' and coalesce(btrim(new.resolution_notes), '') = '' then
      raise exception 'Say what was done before marking it fixed.';
    end if;
  elsif v_role in ('outlet_manager', 'area_manager') and public.has_outlet_access(old.outlet_id) then
    v_allowed := array['status'];
    v_ok := (s0 = 'fixed' and s1 in ('resolved', 'assigned'));
  end if;

  if not v_ok then
    raise exception 'Not allowed: % cannot move this fault from % to %', coalesce(v_role, 'this user'), s0, s1;
  end if;
  if not (v_changed <@ v_allowed) then
    raise exception 'Not allowed to change: %', array_to_string(array(select unnest(v_changed) except select unnest(v_allowed)), ', ');
  end if;
  return new;
end $function$;

-- ---------- fault_before_write: held_at, chaser_notices on reopen, reopen to a technician who can come ----------
create or replace function maintenance_tracker.fault_before_write()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
declare
  a record;
  t record;
  tech record;
begin
  if tg_op = 'INSERT' and auth.uid() is not null then
    if not exists (select 1 from public.outlets o where o.outlet_id = new.outlet_id and o.monitored) then
      raise exception 'This outlet is not covered by the Maintenance Tracker.';
    end if;
    new.status := 'reported';           new.urgency_source := 'auto';     new.source := 'outlet_form';
    new.reported_at := now();           new.reported_by := auth.uid();
    new.reporter_name := coalesce(maintenance_tracker.my_name(), auth.jwt() ->> 'email');
    new.external_ref := null;           new.sla_due_at := null;           new.sla_breached_at := null;
    new.technician_id := null;          new.assigned_at := null;          new.eta_at := null;
    new.approved_by := null;            new.approved_at := null;          new.arrived_at := null;
    new.fixed_at := null;               new.resolved_at := null;          new.confirmed_by := null;
    new.resolution_notes := null;       new.repair_cost := null;          new.cancelled_reason := null;
    new.notified_supply_chain_at := null; new.notified_finance_at := null;
    new.last_chased_at := null;         new.chase_count := 0;             new.reopened_count := 0;
    new.held_at := null;                new.chaser_notices := '{}'::jsonb;
  end if;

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
    new.sla_due_at := case when new.urgency = 'urgent'
                           then coalesce(new.sla_due_at, new.reported_at + make_interval(hours => coalesce(t.sla_hours, 2)))
                      end;
    if new.technician_id is null and new.status in ('reported', 'approved') then
      perform pg_advisory_xact_lock(hashtext('maintenance_tracker.assign'));
      new.technician_id := maintenance_tracker.pick_technician(new.outlet_id, new.asset_type, new.urgency = 'urgent');
    end if;
  else
    if new.urgency is distinct from old.urgency then
      new.urgency_source := 'manual';
      new.sla_due_at := case when new.urgency = 'urgent' then now() + make_interval(hours => coalesce(t.sla_hours, 2)) end;
    end if;
    new.updated_at := now();
    if old.status = 'fixed' and new.status in ('assigned', 'in_progress') then
      new.fixed_at := null;
      new.reopened_count := old.reopened_count + 1;
      new.last_chased_at := null;
      if new.status = 'assigned' then new.arrived_at := null; new.eta_at := null; end if;
      if new.resolution_notes is not distinct from old.resolution_notes then new.resolution_notes := null; end if;
      -- 15/10: Central Kitchen was told it's back working: a reopen tells them again ("stock at risk")
      if old.chaser_notices ? 'ck_back' then new.notified_supply_chain_at := null; end if;
      new.chaser_notices := '{}'::jsonb;
      -- 15/10: back to a technician who can come. Left (inactive): someone else, or the queue.
      -- Urgent and off duty: someone else, or the queue (ops are told if nobody covers the outlet). Normal: stays.
      if new.status = 'assigned' and new.technician_id is not null and new.technician_id is not distinct from old.technician_id then
        select is_active, is_available into tech from maintenance_tracker.technician_pool where id = new.technician_id;
        if not coalesce(tech.is_active, false) or (new.urgency = 'urgent' and not tech.is_available) then
          perform pg_advisory_xact_lock(hashtext('maintenance_tracker.assign'));
          -- null: the branch below puts it back in the queue
          new.technician_id := maintenance_tracker.pick_technician(new.outlet_id, new.asset_type, new.urgency = 'urgent');
        end if;
      end if;
    end if;
    if new.technician_id is null and old.technician_id is not null
       and new.status in ('assigned', 'in_progress', 'on_hold') then
      new.status := 'reported';
      new.assigned_at := null; new.eta_at := null; new.arrived_at := null; new.last_chased_at := null;
    end if;
    if new.technician_id is not null and old.technician_id is not null and new.technician_id <> old.technician_id then
      if new.status in ('in_progress', 'on_hold') then new.status := 'assigned'; end if;
      new.arrived_at := null;
      if new.eta_at is not distinct from old.eta_at then new.eta_at := null; end if;
    end if;
  end if;

  if new.technician_id is not null and (tg_op = 'INSERT' or new.technician_id is distinct from old.technician_id) then
    new.assigned_at := case when tg_op = 'INSERT' then coalesce(new.assigned_at, now()) else now() end;
    if new.status in ('reported', 'approved') then new.status := 'assigned'; end if;
  end if;
  if new.status in ('approved', 'assigned', 'in_progress', 'fixed') and new.approved_at is null then
    new.approved_at := now();
  end if;
  if new.approved_at is not null and new.approved_by is null and maintenance_tracker.my_role() = 'operations_team' then
    new.approved_by := auth.uid();
  end if;
  if new.status = 'in_progress' and new.arrived_at is null then new.arrived_at := now(); end if;
  if new.status in ('fixed', 'resolved') and new.fixed_at is null then new.fixed_at := now(); end if;
  if new.status = 'resolved' and new.resolved_at is null then
    new.resolved_at := now();
    new.confirmed_by := coalesce(new.confirmed_by, auth.uid());
  end if;
  -- 15/10: when it went on hold (on-hold reminders count from here)
  if new.status = 'on_hold' then
    if tg_op = 'INSERT' or old.status is distinct from 'on_hold' or new.held_at is null then new.held_at := now(); end if;
  else
    new.held_at := null;
  end if;
  return new;
end $function$;

-- ---------- history: changes made by another trigger, or the chaser closing a fix nobody confirmed ----------
create or replace function maintenance_tracker.fault_log_events()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
declare
  v_system boolean := pg_trigger_depth() > 1;   -- e.g. technician went off duty -> job handed over
  v_actor uuid := case when v_system then null else auth.uid() end;
  v_name  text := case when v_system then 'Auto-assign' else maintenance_tracker.my_name() end;
begin
  if tg_op = 'INSERT' then
    insert into maintenance_tracker.fault_events (fault_id, event_type, to_status, actor_id, actor_name, data)
    values (new.id, 'reported', new.status, coalesce(new.reported_by, v_actor), coalesce(new.reporter_name, v_name),
            jsonb_build_object('urgency', new.urgency, 'asset_type', new.asset_type, 'source', new.source));
    if new.technician_id is not null then
      insert into maintenance_tracker.fault_events (fault_id, event_type, actor_id, actor_name, data)
      values (new.id, 'assigned', null, 'Auto-assign', jsonb_build_object(
        'to', new.technician_id, 'auto', true,
        'technician', (select t.name from maintenance_tracker.technician_pool t where t.id = new.technician_id)));
    end if;
    return new;
  end if;
  if new.status is distinct from old.status then
    insert into maintenance_tracker.fault_events (fault_id, event_type, from_status, to_status, actor_id, actor_name, note)
    values (new.id, 'status_changed', old.status, new.status, v_actor,
            coalesce(v_name, case when v_actor is null then
                                case when old.status = 'fixed' and new.status = 'resolved' then 'Auto-close' else 'Auto-assign' end
                              end),
            case when new.status = 'fixed' then new.resolution_notes
                 when new.status = 'resolved' and old.status <> 'fixed' then new.resolution_notes
                 when new.status = 'resolved' and v_actor is null then 'Closed automatically: the outlet did not confirm the fix within 3 days.'
                 when new.status = 'cancelled' then new.cancelled_reason end);
  end if;
  if new.urgency is distinct from old.urgency then
    insert into maintenance_tracker.fault_events (fault_id, event_type, actor_id, actor_name, data)
    values (new.id, 'urgency_changed', v_actor, v_name, jsonb_build_object('from', old.urgency, 'to', new.urgency));
  end if;
  if new.technician_id is distinct from old.technician_id then
    insert into maintenance_tracker.fault_events (fault_id, event_type, actor_id, actor_name, data)
    values (new.id, 'assigned', v_actor, coalesce(v_name, case when v_actor is null then 'Auto-assign' end), jsonb_build_object(
      'from', old.technician_id, 'to', new.technician_id, 'auto', v_actor is null,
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
end $function$;

-- ---------- technician leaves / goes off duty ----------
create or replace function maintenance_tracker.technician_after_update()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
declare r record; v uuid;
begin
  if old.is_active and not new.is_active then
    -- left: every open job goes back to the queue (assign_waiting below hands it to someone else)
    update maintenance_tracker.faults set technician_id = null
     where technician_id = new.id and status in ('assigned', 'in_progress', 'on_hold');
    perform maintenance_tracker.assign_waiting();
  elsif new.is_active and old.is_available and not new.is_available then
    -- 15/10: off duty: urgent jobs not started yet go to another technician; if no on-duty technician covers the
    -- outlet, back to the queue (the chaser tells ops). Started and normal jobs stay with them.
    perform pg_advisory_xact_lock(hashtext('maintenance_tracker.assign'));
    for r in select id, outlet_id, asset_type from maintenance_tracker.faults
              where technician_id = new.id and status = 'assigned' and urgency = 'urgent'
              order by reported_at loop
      v := maintenance_tracker.pick_technician(r.outlet_id, r.asset_type, true);
      update maintenance_tracker.faults set technician_id = v where id = r.id;
    end loop;
  elsif new.is_active and new.is_available and not (old.is_active and old.is_available) then
    -- back on duty (or back from inactive): pick up waiting jobs now rather than on the next chaser run
    perform maintenance_tracker.assign_waiting();
  end if;
  return null;
end $function$;

create or replace trigger technician_after_update after update of is_active, is_available on maintenance_tracker.technician_pool
  for each row execute function maintenance_tracker.technician_after_update();

-- 012 (5/11, bug sweep M1 + M2): reopening a fault ("No, still broken") restarts it.
--   assigned_at := now()      the chaser ignores faults assigned / reported more than 3 days ago; a reopen after day 3
--                             (fix on day 2, outlet says "still broken" on day 3.5) was never chased again
--   sla_due_at := now() + 2 h  (urgent only) the old fix-by time had passed, so a reopened oven / fridge was overdue at once
-- Same function as 011 with those two lines added in the reopen branch. Run in the Supabase SQL editor.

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
      -- 5/11: a reopen starts the job again. assigned_at moves to now (it stayed at the first assignment, so a fault
      -- reopened more than 3 days after it was assigned counted as stale: never fetched or chased by the chaser), and an
      -- urgent fault gets a fresh fix-by time (the old one had passed, so it was overdue the moment it was reopened).
      new.assigned_at := now();
      if new.urgency = 'urgent' then new.sla_due_at := now() + make_interval(hours => coalesce(t.sla_hours, 2)); end if;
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

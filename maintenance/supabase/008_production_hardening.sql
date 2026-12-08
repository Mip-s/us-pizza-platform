-- 008 (8/10): production review fixes. Applied to Supabase as migrations "maintenance_hardening_assign_lock" + "maintenance_hardening_triggers".
--  1. Reports from the page can't pre-fill workflow fields (status, technician, fix-by time, costs …): a signed-in
--     reporter only sets outlet / equipment / description; everything else comes from the database. Only
--     monitored outlets (no franchise / MFM, 6/10) can be reported on from the page. The service key (ingestion) is unchanged.
--  2. Reopened ("No, still broken"): arrival / ETA / old work notes cleared and the chase starts fresh, so the
--     technician gets a "reopened" push (normal faults used to get none).
--  3. Changing the technician (ops): the new technician starts at "assigned" (not "being fixed" with the old
--     technician's arrival / ETA).
--  4. Technician removed (deleted, or set inactive): their open jobs go back to the queue and are auto-assigned again
--     (they used to stay "assigned" to nobody, which nothing ever picked up).
--  5. Two faults reported at the same moment can't both grab the same free technician (assignment is serialised).
--  6. Notes: the name on a note is always the signed-in person's own name.
--  7. Unused 2-argument pick_technician dropped.

create or replace function maintenance_tracker.fault_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  a record;
  t record;
begin
  -- (1) signed-in reporter (the page): only outlet / equipment / description come from them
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
                      end;  -- normal faults: no fix-by time
    -- no approval step: urgent -> always a technician (a busy one if nobody is free); normal -> a free one, else the queue
    if new.technician_id is null and new.status in ('reported', 'approved') then
      perform pg_advisory_xact_lock(hashtext('maintenance_tracker.assign'));   -- (5)
      new.technician_id := maintenance_tracker.pick_technician(new.outlet_id, new.asset_type, new.urgency = 'urgent');
    end if;
  else
    if new.urgency is distinct from old.urgency then
      new.urgency_source := 'manual';
      new.sla_due_at := case when new.urgency = 'urgent' then now() + make_interval(hours => coalesce(t.sla_hours, 2)) end;
    end if;
    new.updated_at := now();
    -- (2) reopened by the outlet: back to the same technician, who has to come again; fix-by clock keeps running
    if old.status = 'fixed' and new.status in ('assigned', 'in_progress') then
      new.fixed_at := null;
      new.reopened_count := old.reopened_count + 1;
      new.last_chased_at := null;
      if new.status = 'assigned' then new.arrived_at := null; new.eta_at := null; end if;
      if new.resolution_notes is not distinct from old.resolution_notes then new.resolution_notes := null; end if;
    end if;
    -- (4) technician removed from an open job: back to the queue
    if new.technician_id is null and old.technician_id is not null
       and new.status in ('assigned', 'in_progress', 'on_hold') then
      new.status := 'reported';
      new.assigned_at := null; new.eta_at := null; new.arrived_at := null; new.last_chased_at := null;
    end if;
    -- (3) a different technician takes over: they start at "assigned"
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
  return new;
end $$;

-- (5) the queue retry takes the same lock as a new report
create or replace function maintenance_tracker.assign_waiting()
returns integer language plpgsql security definer set search_path to '' as $$
declare r record; v uuid; n int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('maintenance_tracker.assign'));
  for r in select id, outlet_id, asset_type, urgency from maintenance_tracker.faults
            where technician_id is null and status in ('reported','approved')
            order by (urgency = 'urgent') desc, reported_at loop
    v := maintenance_tracker.pick_technician(r.outlet_id, r.asset_type, r.urgency = 'urgent');
    if v is not null then
      update maintenance_tracker.faults set technician_id = v where id = r.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- (4) technician set inactive: release their open jobs (fault_before_write puts them back in the queue)
create or replace function maintenance_tracker.technician_after_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.is_active and not new.is_active then
    update maintenance_tracker.faults set technician_id = null
     where technician_id = new.id and status in ('assigned', 'in_progress', 'on_hold');
  end if;
  return null;
end $$;
revoke all on function maintenance_tracker.technician_after_update() from public, anon, authenticated;
create or replace trigger technician_after_update after update of is_active on maintenance_tracker.technician_pool
  for each row execute function maintenance_tracker.technician_after_update();

-- (6) a person's note always carries their own name
create or replace function maintenance_tracker.fault_event_name() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and new.actor_id = auth.uid() then
    new.actor_name := maintenance_tracker.my_name();
    if new.event_type = 'note' then new.data := '{}'::jsonb; end if;
  elsif new.actor_name is null and new.actor_id is not null then
    new.actor_name := (select p.full_name from public.profiles p where p.user_id = new.actor_id);
  end if;
  return new;
end $$;

-- (7) NOT applied yet (Supabase asks to confirm drops): run in the SQL editor when convenient. Harmless meanwhile —
--     nothing calls it and only the service role can execute it.
-- drop function if exists maintenance_tracker.pick_technician(uuid, text);

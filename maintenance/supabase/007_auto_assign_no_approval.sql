-- 007 (7/10): no approval step. A technician is assigned automatically when a fault is reported;
-- the only human step is the outlet / area manager confirming the fix.
-- Applied to Supabase as migration "maintenance_auto_assign" (full text of the replaced trigger functions is there):
--   fault_before_write : on INSERT, technician_id := pick_technician(...) -> status 'assigned', no approver recorded
--   fault_log_events   : logs the automatic assignment as an 'assigned' event by "Auto-assign" (data.auto = true)
--   fault_a_guard      : area-manager "approve normal fault" removed; managers can only confirm (fixed -> resolved) or reopen

-- Best technician: active + available, covers the outlet's region (empty regions = everywhere);
-- prefer specialty match, then regional techs, then fewest open jobs.
create or replace function maintenance_tracker.pick_technician(p_outlet uuid, p_asset_type text)
returns uuid language sql stable security definer set search_path to '' as $$
  select t.id
    from maintenance_tracker.technician_pool t
    cross join lateral (select o.region from public.outlets o where o.outlet_id = p_outlet) o
    cross join lateral (
      select count(*) n from maintenance_tracker.faults f
       where f.technician_id = t.id and f.status in ('assigned','in_progress','on_hold')) j
   where t.is_active and t.is_available
     and (coalesce(cardinality(t.regions), 0) = 0 or o.region = any(t.regions))
   order by (p_asset_type = any(coalesce(t.specialties, '{}'))) desc,
            (coalesce(cardinality(t.regions), 0) > 0) desc,
            j.n, random()
   limit 1
$$;

-- Retry for faults nobody could take; called by the chaser cron (worker/chase.js) every 5 min.
create or replace function maintenance_tracker.assign_waiting()
returns integer language plpgsql security definer set search_path to '' as $$
declare r record; v uuid; n int := 0;
begin
  for r in select id, outlet_id, asset_type from maintenance_tracker.faults
            where technician_id is null and status in ('reported','approved') loop
    v := maintenance_tracker.pick_technician(r.outlet_id, r.asset_type);
    if v is not null then
      update maintenance_tracker.faults set technician_id = v where id = r.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

revoke all on function maintenance_tracker.pick_technician(uuid, text) from public, anon, authenticated;
revoke all on function maintenance_tracker.assign_waiting() from public, anon, authenticated;
grant execute on function maintenance_tracker.assign_waiting() to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Later on 7/10: busy technicians + queue (Supabase migrations "maintenance_busy_queue_pick" / "_trigger2").
-- Busy = has a job assigned or in progress (on hold = waiting for parts, counts as free).
-- Normal faults only go to a FREE technician, else they queue; urgent faults (oven/fridge/freezer) always get
-- someone: a free technician first, otherwise the least-loaded busy one. Replaces pick_technician(uuid, text) above
-- (the old 2-argument version is unused; drop it: drop function maintenance_tracker.pick_technician(uuid, text);)
create or replace function maintenance_tracker.pick_technician(p_outlet uuid, p_asset_type text, p_urgent boolean)
returns uuid language sql stable security definer set search_path to '' as $$
  select t.id
    from maintenance_tracker.technician_pool t
    cross join lateral (select o.region from public.outlets o where o.outlet_id = p_outlet) o
    cross join lateral (
      select count(*) n from maintenance_tracker.faults f
       where f.technician_id = t.id and f.status in ('assigned','in_progress')) j
   where t.is_active and t.is_available
     and (coalesce(cardinality(t.regions), 0) = 0 or o.region = any(t.regions))
     and (p_urgent or j.n = 0)
   order by (j.n = 0) desc,
            (p_asset_type = any(coalesce(t.specialties, '{}'))) desc,
            (coalesce(cardinality(t.regions), 0) > 0) desc,
            j.n, random()
   limit 1
$$;
revoke all on function maintenance_tracker.pick_technician(uuid, text, boolean) from public, anon, authenticated;

-- Queue: urgent first, then oldest. One at a time, so each assignment makes that technician busy for the next.
create or replace function maintenance_tracker.assign_waiting()
returns integer language plpgsql security definer set search_path to '' as $$
declare r record; v uuid; n int := 0;
begin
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

-- Waiting faults no technician covers at all (only these push to ops; queued ones don't).
create or replace function maintenance_tracker.uncovered_faults()
returns setof uuid language sql stable security definer set search_path to '' as $$
  select f.id from maintenance_tracker.faults f
   where f.technician_id is null and f.status in ('reported','approved')
     and maintenance_tracker.pick_technician(f.outlet_id, f.asset_type, true) is null
$$;
revoke all on function maintenance_tracker.uncovered_faults() from public, anon, authenticated;
grant execute on function maintenance_tracker.uncovered_faults() to service_role;

-- fault_before_write (INSERT): technician_id := pick_technician(outlet_id, asset_type, urgency = 'urgent')

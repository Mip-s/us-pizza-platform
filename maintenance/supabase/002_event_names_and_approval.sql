-- 28/9: log actor names on every event, record who approved (also when assigning straight away)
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
  end if;

  if new.technician_id is not null and (tg_op = 'INSERT' or new.technician_id is distinct from old.technician_id) then
    new.assigned_at := coalesce(new.assigned_at, now());
    if new.status in ('reported', 'approved') then new.status := 'assigned'; end if;
  end if;
  -- the human OK: approving, or assigning a technician straight away
  if new.status in ('approved', 'assigned', 'in_progress') and new.approved_at is null then
    new.approved_at := now();
  end if;
  if new.approved_at is not null and new.approved_by is null then
    new.approved_by := auth.uid();
  end if;
  if new.status = 'in_progress' and new.arrived_at is null then new.arrived_at := now(); end if;
  if new.status = 'resolved' and new.resolved_at is null then new.resolved_at := now(); end if;
  return new;
end $$;

create or replace function maintenance_tracker.fault_log_events() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_name  text := (select p.full_name from public.profiles p where p.user_id = auth.uid());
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
            case new.status when 'resolved' then new.resolution_notes when 'cancelled' then new.cancelled_reason end);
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
  end if;
  if new.repair_cost is distinct from old.repair_cost then
    insert into maintenance_tracker.fault_events (fault_id, event_type, actor_id, actor_name, data)
    values (new.id, 'cost_updated', v_actor, v_name, jsonb_build_object('from', old.repair_cost, 'to', new.repair_cost));
  end if;
  return new;
end $$;

create or replace function maintenance_tracker.fault_event_name() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.actor_name is null and new.actor_id is not null then
    new.actor_name := (select p.full_name from public.profiles p where p.user_id = new.actor_id);
  end if;
  return new;
end $$;

drop trigger if exists fault_event_name on maintenance_tracker.fault_events;
create trigger fault_event_name before insert on maintenance_tracker.fault_events
  for each row execute function maintenance_tracker.fault_event_name();

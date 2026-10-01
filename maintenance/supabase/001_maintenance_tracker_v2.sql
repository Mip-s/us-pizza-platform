-- Maintenance Tracker v2: table structure
-- D2 Asset Master  -> asset_types + assets
-- D1 Active Faults & Maintenance Log -> faults + fault_events
-- Urgent = only assets that directly stop sales / put stock at risk (oven, fridge, freezer).
-- Chasing, escalation and notifications run in a Worker (like Uptime + Review Watcher);
-- the database only keeps the data consistent (urgency, SLA due time, status timestamps, event log).

-- ---------------------------------------------------------------- clean out v1 (all tables empty)
drop trigger if exists fault_classify_trigger on maintenance_tracker.faults;
drop trigger if exists fault_report_trigger on maintenance_tracker.faults;
drop function if exists maintenance_tracker.classify_fault_urgency();
drop function if exists maintenance_tracker.on_fault_report();
drop function if exists maintenance_tracker.chase_unresolved_faults();
drop function if exists maintenance_tracker.notify_fault_stakeholders(uuid);
drop table if exists maintenance_tracker.escalation_log;
drop table if exists maintenance_tracker.faults;
drop table if exists maintenance_tracker.technician_pool;
drop table if exists maintenance_tracker.asset_types;

-- ---------------------------------------------------------------- asset_types (categories + rules)
create table maintenance_tracker.asset_types (
  asset_type          text primary key check (asset_type ~ '^[a-z_]+$'),
  label               text not null,
  category            text not null check (category in ('kitchen', 'it', 'facility')),
  is_urgent           boolean not null default false,   -- faults on this type start as 'urgent'
  sla_hours           integer not null default 24 check (sla_hours > 0),
  notify_supply_chain boolean not null default false,   -- stock at risk
  notify_finance      boolean not null default false,   -- lost sales
  description         text,
  sort_order          integer not null default 100
);

insert into maintenance_tracker.asset_types
  (asset_type, label, category, is_urgent, sla_hours, notify_supply_chain, notify_finance, description, sort_order) values
  ('oven',        'Oven',             'kitchen',  true,   2, false, true,  'Pizza oven: outlet cannot sell without it', 10),
  ('fridge',      'Fridge / chiller', 'kitchen',  true,   2, true,  true,  'Chiller: stock spoils, sales stop',          20),
  ('freezer',     'Freezer',          'kitchen',  true,   2, true,  true,  'Freezer: stock spoils, sales stop',          30),
  ('fryer',       'Fryer',            'kitchen',  false, 24, false, false, null, 40),
  ('dough_mixer', 'Dough mixer',      'kitchen',  false, 24, false, false, null, 50),
  ('dishwasher',  'Dishwasher',       'kitchen',  false, 24, false, false, null, 60),
  ('ice_machine', 'Ice machine',      'kitchen',  false, 24, false, false, null, 70),
  ('exhaust',     'Exhaust / hood',   'kitchen',  false, 24, false, false, null, 80),
  ('pos',         'POS',              'it',       false,  8, false, false, 'Also watched by the Uptime Monitor', 110),
  ('kds',         'KDS',              'it',       false,  8, false, false, 'Also watched by the Uptime Monitor', 120),
  ('kiosk',       'Self-order kiosk', 'it',       false,  8, false, false, 'Also watched by the Uptime Monitor', 130),
  ('ods',         'Order display',    'it',       false,  8, false, false, null, 140),
  ('printer',     'Printer',          'it',       false,  8, false, false, 'Receipt / label printer', 150),
  ('network',     'Internet / network','it',      false,  8, false, false, 'Router, Wi-Fi, internet line', 160),
  ('aircon',      'Air-conditioning', 'facility', false, 24, false, false, null, 210),
  ('plumbing',    'Plumbing',         'facility', false, 24, false, false, 'Water, sinks, drains', 220),
  ('electrical',  'Electrical',       'facility', false, 24, false, false, 'Power points, wiring, lighting', 230),
  ('other',       'Other',            'facility', false, 24, false, false, null, 999);

-- ---------------------------------------------------------------- assets (D2 Asset Master)
create table maintenance_tracker.assets (
  id             uuid primary key default gen_random_uuid(),
  outlet_id      uuid not null references public.outlets (outlet_id) on delete cascade,
  asset_type     text not null references maintenance_tracker.asset_types (asset_type) on update cascade,
  label          text not null,              -- e.g. 'Oven', 'Fridge 2', 'POS-1'
  station        text,                       -- uptime-monitor station name for IT devices (POS-1, KDS-2 …)
  brand          text,
  model          text,
  serial_no      text,
  installed_on   date,
  warranty_until date,
  is_active      boolean not null default true,
  notes          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (outlet_id, label)
);
create index on maintenance_tracker.assets (outlet_id);

-- ---------------------------------------------------------------- technicians
create table maintenance_tracker.technician_pool (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  company      text,                          -- vendor / in-house
  phone        text,
  email        text,
  user_id      uuid references auth.users (id) on delete set null,  -- if they get a hub login later
  specialties  text[] not null default '{}',  -- asset_type values
  regions      text[] not null default '{}',  -- outlets.region values
  is_available boolean not null default true,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------- faults (D1 Active Faults)
create table maintenance_tracker.faults (
  id               uuid primary key default gen_random_uuid(),
  fault_no         bigint generated always as identity unique,    -- short ref for people: #123
  outlet_id        uuid not null references public.outlets (outlet_id),
  asset_id         uuid references maintenance_tracker.assets (id) on delete set null,
  asset_type       text not null references maintenance_tracker.asset_types (asset_type) on update cascade,
  description      text not null,

  urgency          text not null default 'normal' check (urgency in ('urgent', 'normal')),
  urgency_source   text not null default 'auto'   check (urgency_source in ('auto', 'manual')),
  status           text not null default 'reported'
                   check (status in ('reported', 'approved', 'assigned', 'in_progress', 'on_hold', 'resolved', 'cancelled')),

  -- where it came from (ingestion writes source + external_ref; the pair is unique so re-runs don't duplicate)
  source           text not null default 'outlet_form'
                   check (source in ('outlet_form', 'ingestion', 'uptime_monitor', 'manual')),
  external_ref     text,
  reported_by      uuid references auth.users (id) on delete set null,
  reporter_name    text,
  reported_at      timestamptz not null default now(),
  sla_due_at       timestamptz,               -- reported_at + asset type SLA (set by trigger)

  approved_by      uuid references auth.users (id) on delete set null,   -- the human "OK" before dispatch
  approved_at      timestamptz,
  technician_id    uuid references maintenance_tracker.technician_pool (id) on delete set null,
  assigned_at      timestamptz,
  eta_at           timestamptz,
  arrived_at       timestamptz,
  resolved_at      timestamptz,
  resolution_notes text,
  repair_cost      numeric(12, 2),
  cancelled_reason text,

  sla_breached_at          timestamptz,       -- set by the chaser when sla_due_at passes unresolved
  notified_supply_chain_at timestamptz,       -- set by the Worker once actually sent
  notified_finance_at      timestamptz,

  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (source, external_ref)
);
create index on maintenance_tracker.faults (outlet_id);
create index on maintenance_tracker.faults (asset_id);
create index faults_open_idx on maintenance_tracker.faults (sla_due_at) where status not in ('resolved', 'cancelled');

-- ---------------------------------------------------------------- fault_events (Maintenance Log / repair history)
create table maintenance_tracker.fault_events (
  id          bigint generated always as identity primary key,
  fault_id    uuid not null references maintenance_tracker.faults (id) on delete cascade,
  created_at  timestamptz not null default now(),
  event_type  text not null check (event_type in
              ('reported', 'status_changed', 'urgency_changed', 'assigned', 'note', 'escalated', 'notified', 'cost_updated')),
  from_status text,
  to_status   text,
  actor_id    uuid default auth.uid(),       -- null = system / Worker
  actor_name  text,
  note        text,
  data        jsonb not null default '{}'::jsonb   -- e.g. {"level":2,"to":"area_manager"} for escalations
);
create index on maintenance_tracker.fault_events (fault_id, created_at);

-- ---------------------------------------------------------------- triggers
create or replace function maintenance_tracker.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger assets_touch before update on maintenance_tracker.assets
  for each row execute function maintenance_tracker.touch_updated_at();
create trigger technician_pool_touch before update on maintenance_tracker.technician_pool
  for each row execute function maintenance_tracker.touch_updated_at();

-- Before insert/update: asset -> type, urgency + SLA from the type, status timestamps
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
  if new.status = 'approved' and new.approved_at is null then
    new.approved_at := now();
    new.approved_by := coalesce(new.approved_by, auth.uid());
  end if;
  if new.status = 'in_progress' and new.arrived_at is null then new.arrived_at := now(); end if;
  if new.status = 'resolved' and new.resolved_at is null then new.resolved_at := now(); end if;
  return new;
end $$;

create trigger fault_before_write before insert or update on maintenance_tracker.faults
  for each row execute function maintenance_tracker.fault_before_write();

-- After insert/update: write the log
create or replace function maintenance_tracker.fault_log_events() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into maintenance_tracker.fault_events (fault_id, event_type, to_status, actor_id, actor_name, data)
    values (new.id, 'reported', new.status, new.reported_by, new.reporter_name,
            jsonb_build_object('urgency', new.urgency, 'asset_type', new.asset_type, 'source', new.source));
    return new;
  end if;
  if new.status is distinct from old.status then
    insert into maintenance_tracker.fault_events (fault_id, event_type, from_status, to_status)
    values (new.id, 'status_changed', old.status, new.status);
  end if;
  if new.urgency is distinct from old.urgency then
    insert into maintenance_tracker.fault_events (fault_id, event_type, data)
    values (new.id, 'urgency_changed', jsonb_build_object('from', old.urgency, 'to', new.urgency));
  end if;
  if new.technician_id is distinct from old.technician_id then
    insert into maintenance_tracker.fault_events (fault_id, event_type, data)
    values (new.id, 'assigned', jsonb_build_object('from', old.technician_id, 'to', new.technician_id));
  end if;
  if new.repair_cost is distinct from old.repair_cost then
    insert into maintenance_tracker.fault_events (fault_id, event_type, data)
    values (new.id, 'cost_updated', jsonb_build_object('from', old.repair_cost, 'to', new.repair_cost));
  end if;
  return new;
end $$;

create trigger fault_log_events after insert or update on maintenance_tracker.faults
  for each row execute function maintenance_tracker.fault_log_events();

-- ---------------------------------------------------------------- open-fault view (P3 dashboard)
create or replace view maintenance_tracker.open_faults with (security_invoker = true) as
select f.id, f.fault_no, f.status, f.urgency, f.urgency_source, f.description, f.source,
       f.outlet_id, o.code as outlet_code, o.name as outlet_name, o.region,
       f.asset_id, a.label as asset_label, f.asset_type, t.label as asset_type_label, t.category,
       f.technician_id, tp.name as technician_name, tp.phone as technician_phone,
       f.reported_at, f.approved_at, f.assigned_at, f.eta_at, f.arrived_at, f.sla_due_at, f.sla_breached_at,
       round(extract(epoch from (now() - f.reported_at)) / 3600.0, 1) as age_hours,
       round(extract(epoch from (f.sla_due_at - now())) / 3600.0, 1) as hours_to_sla,
       now() > f.sla_due_at as is_overdue
  from maintenance_tracker.faults f
  join public.outlets o on o.outlet_id = f.outlet_id
  join maintenance_tracker.asset_types t on t.asset_type = f.asset_type
  left join maintenance_tracker.assets a on a.id = f.asset_id
  left join maintenance_tracker.technician_pool tp on tp.id = f.technician_id
 where f.status not in ('resolved', 'cancelled');

-- ---------------------------------------------------------------- access
grant usage on schema maintenance_tracker to authenticated, service_role;
grant all on all tables in schema maintenance_tracker to service_role;
grant all on all sequences in schema maintenance_tracker to service_role;
grant select on all tables in schema maintenance_tracker to authenticated;
grant insert on maintenance_tracker.faults, maintenance_tracker.fault_events to authenticated;
grant update on maintenance_tracker.faults to authenticated;
grant insert, update, delete on maintenance_tracker.asset_types, maintenance_tracker.assets,
      maintenance_tracker.technician_pool to authenticated;

alter table maintenance_tracker.asset_types     enable row level security;
alter table maintenance_tracker.assets          enable row level security;
alter table maintenance_tracker.technician_pool enable row level security;
alter table maintenance_tracker.faults          enable row level security;
alter table maintenance_tracker.fault_events    enable row level security;

-- everyone signed in can read the categories; ops edits them
create policy asset_types_read  on maintenance_tracker.asset_types for select to authenticated using (true);
create policy asset_types_ops   on maintenance_tracker.asset_types for all to authenticated
  using (public.is_operations_team()) with check (public.is_operations_team());

-- assets: see your outlets; ops manages the register
create policy assets_read on maintenance_tracker.assets for select to authenticated
  using (public.is_operations_team() or public.has_outlet_access(outlet_id));
create policy assets_ops  on maintenance_tracker.assets for all to authenticated
  using (public.is_operations_team()) with check (public.is_operations_team());

-- technicians: readable (managers see who is coming); ops manages
create policy technicians_read on maintenance_tracker.technician_pool for select to authenticated using (true);
create policy technicians_ops  on maintenance_tracker.technician_pool for all to authenticated
  using (public.is_operations_team()) with check (public.is_operations_team());

-- faults: managers see + report for their outlets; ops sees all and approves / assigns / closes
create policy faults_read   on maintenance_tracker.faults for select to authenticated
  using (public.is_operations_team() or public.has_outlet_access(outlet_id));
create policy faults_report on maintenance_tracker.faults for insert to authenticated
  with check (public.is_operations_team() or public.has_outlet_access(outlet_id));
create policy faults_ops    on maintenance_tracker.faults for update to authenticated
  using (public.is_operations_team()) with check (public.is_operations_team());

-- log: readable with the fault; people can add notes to faults they can see
create policy events_read on maintenance_tracker.fault_events for select to authenticated
  using (exists (select 1 from maintenance_tracker.faults f where f.id = fault_id
                 and (public.is_operations_team() or public.has_outlet_access(f.outlet_id))));
create policy events_note on maintenance_tracker.fault_events for insert to authenticated
  with check (event_type = 'note' and actor_id = auth.uid()
              and exists (select 1 from maintenance_tracker.faults f where f.id = fault_id
                          and (public.is_operations_team() or public.has_outlet_access(f.outlet_id))));

-- ---------------------------------------------------------------- seed the asset register (generic, no brands yet)
-- kitchen: one generic oven / fridge / freezer per outlet
insert into maintenance_tracker.assets (outlet_id, asset_type, label)
select o.outlet_id, k.asset_type, k.label
  from public.outlets o
 cross join (values ('oven', 'Oven'), ('fridge', 'Fridge'), ('freezer', 'Freezer')) as k (asset_type, label);

-- IT: every monitored station (POS / KDS / kiosk / ODS) from outlet_stations
insert into maintenance_tracker.assets (outlet_id, asset_type, label, station)
select s.outlet_id, s.channel, s.station, s.station
  from uptime.outlet_stations s
 where s.channel in ('pos', 'kds', 'kiosk', 'ods')
on conflict (outlet_id, label) do nothing;

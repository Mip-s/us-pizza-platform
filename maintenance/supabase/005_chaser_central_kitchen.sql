-- 30/9 Maintenance chaser (only the flow in the ops diagram) + Central Kitchen role. Applied as migration
-- maintenance_chaser_central_kitchen.
--   oven / fridge / freezer (urgent) -> chase the technician; Central Kitchen "stock at risk" notice
--   everything else                  -> normal queue, no pushes
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('operations_team', 'area_manager', 'outlet_manager', 'customer_service', 'technician', 'central_kitchen'));

create or replace function public.is_central_kitchen() returns boolean
language sql stable security definer set search_path = 'public' as $$
  select exists (select 1 from profiles where user_id = auth.uid() and role = 'central_kitchen');
$$;

update maintenance_tracker.asset_types set notify_supply_chain = true where asset_type in ('oven', 'fridge', 'freezer');

drop policy if exists faults_read on maintenance_tracker.faults;
create policy faults_read on maintenance_tracker.faults for select to authenticated using (
  public.is_operations_team() or public.has_outlet_access(outlet_id)
  or technician_id = maintenance_tracker.my_technician_id()
  or (public.is_central_kitchen() and asset_type in (select t.asset_type from maintenance_tracker.asset_types t where t.notify_supply_chain)));
drop policy if exists assets_read on maintenance_tracker.assets;
create policy assets_read on maintenance_tracker.assets for select to authenticated using (
  public.is_operations_team() or public.has_outlet_access(outlet_id)
  or exists (select 1 from maintenance_tracker.faults f where f.asset_id = assets.id and f.technician_id = maintenance_tracker.my_technician_id())
  or public.is_central_kitchen());
drop policy if exists ck_see_all on public.outlets;
create policy ck_see_all on public.outlets for select to authenticated using (public.is_central_kitchen());

alter table maintenance_tracker.faults add column if not exists chase_count int not null default 0;
alter table maintenance_tracker.faults add column if not exists last_chased_at timestamptz;

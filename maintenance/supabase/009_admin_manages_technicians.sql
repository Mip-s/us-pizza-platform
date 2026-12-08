-- 009 (8/10): only the admin manages technicians (hub User admin → /api/admin/technicians, service key).
-- Signed-in users (operations, the technician themselves) can only switch a technician on / off duty (is_available).
-- Applied to Supabase as migration "maintenance_admin_manages_technicians".
revoke insert, delete on maintenance_tracker.technician_pool from authenticated;

create or replace function maintenance_tracker.technician_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return new; end if;   -- service key: hub admin API, chaser
  if (to_jsonb(new) - 'is_available' - 'updated_at') is distinct from (to_jsonb(old) - 'is_available' - 'updated_at') then
    raise exception 'Technicians are added and edited by the admin (hub → Users → Technicians). Here you can only switch someone on or off duty.';
  end if;
  return new;
end $$;

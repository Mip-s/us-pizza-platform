-- 28/9: live updates. The dashboard subscribes to fault changes and new history entries.
-- Realtime applies the same row-level security, so each person only receives rows they can see.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'maintenance_tracker' and tablename = 'fault_events') then
    alter publication supabase_realtime add table maintenance_tracker.fault_events;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'maintenance_tracker' and tablename = 'faults') then
    alter publication supabase_realtime add table maintenance_tracker.faults;
  end if;
end $$;

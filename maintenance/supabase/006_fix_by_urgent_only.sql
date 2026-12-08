-- 1/10: only urgent faults (oven / fridge / freezer, or marked urgent by operations) have a fix-by time.
-- Normal faults: no fix-by time, never "overdue" — they wait in the normal queue (they were never chased anyway).
--   asset_types.sla_hours: kept only for the urgent types (2 h); null for the rest.
--   faults.sla_due_at: set on report for urgent faults; set (now + 2 h) when operations raise a fault to urgent;
--   cleared when they lower it to normal.

alter table maintenance_tracker.asset_types alter column sla_hours drop not null;
alter table maintenance_tracker.asset_types alter column sla_hours drop default;
update maintenance_tracker.asset_types set sla_hours = null where not is_urgent;

do $mig$
declare
  d text := pg_get_functiondef('maintenance_tracker.fault_before_write'::regproc);
  old1 text := $a$    new.sla_due_at := coalesce(new.sla_due_at, new.reported_at + make_interval(hours => t.sla_hours));$a$;
  new1 text := $a$    new.sla_due_at := case when new.urgency = 'urgent'
                           then coalesce(new.sla_due_at, new.reported_at + make_interval(hours => coalesce(t.sla_hours, 2)))
                      end;  -- normal faults: no fix-by time$a$;
  old2 text := $a$    if new.urgency is distinct from old.urgency then
      new.urgency_source := 'manual';
    end if;$a$;
  new2 text := $a$    if new.urgency is distinct from old.urgency then
      new.urgency_source := 'manual';
      -- raised to urgent: the 2 h clock starts now · lowered to normal: no fix-by time
      new.sla_due_at := case when new.urgency = 'urgent' then now() + make_interval(hours => coalesce(t.sla_hours, 2)) end;
    end if;$a$;
begin
  if position(old1 in d) = 0 or position(old2 in d) = 0 then raise exception 'fault_before_write has changed - anchors not found'; end if;
  execute replace(replace(d, old1, new1), old2, new2);
end $mig$;

update maintenance_tracker.faults set sla_due_at = null where urgency = 'normal';

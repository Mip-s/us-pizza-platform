-- 012 (5/11): remove database leftovers that do nothing. Run once in the Supabase SQL editor.
--   fault_needs_before_photo / fault_needs_after_photo: the photo triggers were switched off on 9/10 (the functions only
--   `return new` / `return null`), see README "Photos".
--   pick_technician(uuid, text): the old 2-argument version, replaced on 7/10 by pick_technician(uuid, text, boolean);
--   nothing calls it any more (assign_waiting, uncovered_faults, fault_before_write and technician_after_update all use
--   the 3-argument one).
-- Everything else stays in the database on purpose: fault_a_guard / fault_before_write (what each role may change, the
-- browser talks to Supabase directly), fault_log_events (history), and the technician assignment functions (instant,
-- one at a time under a lock). The timing rules (reminders, reopen, auto-close) are in worker/rules.js + worker/chase.js.

drop trigger if exists fault_needs_before_photo on maintenance_tracker.faults;
drop trigger if exists fault_needs_after_photo on maintenance_tracker.faults;
drop function if exists maintenance_tracker.fault_needs_before_photo();
drop function if exists maintenance_tracker.fault_needs_after_photo();
drop function if exists maintenance_tracker.pick_technician(uuid, text);

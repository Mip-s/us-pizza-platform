-- 017 · Franchise outlets are left out of the GRN Chaser (decided 5/10).
-- They are not in Codemax (no Purchases Analysis branch), so they could never be checked anyway — this just takes
-- them off the board. Nothing is deleted: the switch is grn_chaser.outlet_settings.is_active (false = not checked,
-- not chased, not shown on the board). Which outlets are franchises comes from public.outlets.category.
-- Paste this whole file into Supabase → SQL editor → Run. Safe to run more than once.

insert into grn_chaser.outlet_settings (outlet_id, is_active, notes)
select o.outlet_id, false, 'Franchise — excluded from the GRN Chaser (5/10)'
  from public.outlets o
 where o.category = 'Franchise'
on conflict (outlet_id) do update
   set is_active = false, notes = excluded.notes, updated_at = now();

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- TO UNDO (bring franchises back): run only the statement below.
--
-- update grn_chaser.outlet_settings s
--    set is_active = true, notes = null, updated_at = now()
--   from public.outlets o
--  where o.outlet_id = s.outlet_id and o.category = 'Franchise'
--    and s.notes = 'Franchise — excluded from the GRN Chaser (5/10)';
--
-- (They will still need their Codemax branch name in outlet_settings.codemax_branch before they can be checked.)

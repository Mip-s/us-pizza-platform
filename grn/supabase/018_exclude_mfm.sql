-- 018 · MFM kiosk outlets are left out of the GRN Chaser, like the franchises (017) — decided 6/10.
-- (025A MFM Tanjung Tokong, 051A MFM Taman Connaught, 075A MFM Hextar World Empire City Mall, 081A MFM Kota Damansara,
-- and any future "MFM …" outlet.) Same switch as 017: grn_chaser.outlet_settings.is_active = false (not checked, not
-- chased, not shown on the board). Their Codemax branch name is kept, so bringing them back is one statement.
--
-- Unlike the franchises, the MFM outlets already have GRN checks. Their open ones (pending / missing / keyed after
-- missing) are set to "excused" so they are never chased and don't count towards repeat offenders / the HOD panel.
-- run_compliance leaves an excused check alone (unless its reason is "No PO due"). Nothing is deleted.
-- Paste this whole file into Supabase → SQL editor → Run. Safe to run more than once.

insert into grn_chaser.outlet_settings (outlet_id, is_active, notes)
select o.outlet_id, false, 'MFM — excluded from the GRN Chaser (6/10)'
  from public.outlets o
 where o.name ilike 'MFM %'
on conflict (outlet_id) do update
   set is_active = false, notes = excluded.notes, updated_at = now();

update grn_chaser.compliance_checks c
   set status = 'excused', excuse_reason = 'MFM — excluded from the GRN Chaser (6/10)', checked_at = now()
  from public.outlets o
 where o.outlet_id = c.outlet_id and o.name ilike 'MFM %'
   and c.status in ('pending', 'missing', 'keyed_after_missing');

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- TO UNDO (bring the MFM outlets back): run only the two statements below, then "Upload and chase" (or wait for the
-- 30-min re-check) so the excused checks are worked out again.
--
-- update grn_chaser.outlet_settings s
--    set is_active = true, notes = null, updated_at = now()
--  where s.notes = 'MFM — excluded from the GRN Chaser (6/10)';
--
-- update grn_chaser.compliance_checks
--    set status = 'pending', excuse_reason = null
--  where excuse_reason = 'MFM — excluded from the GRN Chaser (6/10)';

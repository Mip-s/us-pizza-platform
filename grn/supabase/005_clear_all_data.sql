-- 30/9: "Clear all uploaded data" button (operations only) — wipe everything that came from Codemax uploads and
-- start over. Rules, message templates and outlet closures are kept. The chase log goes with the checks (FK cascade).
-- Also: GRN escalation happens with the first chase (the board no longer shows "escalate after").
update grn_chaser.rules set escalate_after_hours = 0 where submission_type = 'grn';

create or replace function grn_chaser.clear_all_data() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.is_operations_team() then
    raise exception 'only the operations team can clear the data' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'deliveries', (select count(*) from grn_chaser.deliveries),
    'grns',       (select count(*) from grn_chaser.stock_submissions),
    'checks',     (select count(*) from grn_chaser.compliance_checks),
    'messages',   (select count(*) from grn_chaser.chase_log),
    'uploads',    (select count(*) from grn_chaser.import_batches)) into r;
  delete from grn_chaser.compliance_checks where true;   -- chase_log cascades
  delete from grn_chaser.stock_submissions where true;
  delete from grn_chaser.deliveries where true;
  delete from grn_chaser.import_batches where true;
  update grn_chaser.outlet_settings set codemax_branch = null where codemax_branch is not null;
  update grn_chaser.rules set active_from = null where active_from is not null;
  return r;
end $$;
revoke all on function grn_chaser.clear_all_data() from public, anon;
grant execute on function grn_chaser.clear_all_data() to authenticated;

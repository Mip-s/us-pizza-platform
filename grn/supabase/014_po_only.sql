-- 014 · PO-only GRN chaser: "does each PO have a GRN?" — Purchases Analysis General is the only upload.
-- (Replaces 013b — no need to run 013b.)
-- Paste this whole file into Supabase → SQL editor → Run. Safe to run more than once.
--
-- One check per outlet per PO delivery date (the date on the PO). For each PO that day (cancelled POs ignored):
--   GRN No. on the PO (or the PO is COMPLETED)              -> done
--   no GRN, delivery date + grace (rules.match_after_days)  -> pending ("not keyed yet")
--   no GRN, grace passed (and a PO report uploaded after)   -> missing (chased, counts as a miss)
--   a PO that was missing and is keyed later                -> keyed_after_missing (still a miss)
--   no PO due that day any more, after a chase              -> excused ("No PO due")
-- "Late" is not used: the PO delivery date is only the planned date, so it can't say when goods really arrived.
--
-- Removed: delivery orders (deliveries, delivery_sources, match_deliveries), the GRN report / stock count uploads
-- (stock_submissions, after_import trigger), the stock count rules, the old GRN-date check (run_compliance_legacy).

-- The day a PO is due: its delivery date (never before the PO date — a few are keyed with an earlier date)
create or replace function grn_chaser.po_due(p_po_date date, p_delivery_date date)
returns date language sql immutable set search_path = '' as $$
  select greatest(p_po_date, coalesce(p_delivery_date, p_po_date))
$$;
create or replace function grn_chaser.po_cancelled(p_status text)
returns boolean language sql immutable set search_path = '' as $$
  select upper(coalesce(p_status, '')) like 'CANCEL%'
$$;

create or replace function grn_chaser.run_compliance(p_from date default null, p_to date default null)
returns table(business_date date, on_time integer, late integer, missing integer, pending integer, excused integer)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_today date := (now() at time zone 'Asia/Kuala_Lumpur')::date;
  v_from  date := coalesce(p_from, v_today - 7);
  v_to    date := coalesce(p_to, v_today);
  v_rule  grn_chaser.rules;
  v_seen  date;   -- last day a Purchases Analysis was uploaded: the GRN state is known up to then
begin
  -- GRN: one check per outlet per PO delivery date
  -- the board starts from the first PO due in the uploads (set once; "Clear all data" resets it)
  -- (only when unset: an UPDATE on rules fires rules_recheck -> run_compliance, even when it changes no row)
  if exists (select 1 from grn_chaser.rules where submission_type = 'grn' and active_from is null)
     and exists (select 1 from grn_chaser.purchase_orders) then
    update grn_chaser.rules
       set active_from = (select min(grn_chaser.po_due(po.po_date, po.delivery_date)) from grn_chaser.purchase_orders po),
           updated_at = now()
     where submission_type = 'grn';
  end if;
  select * into v_rule from grn_chaser.rules where submission_type = 'grn';
  if found and v_rule.enabled and v_rule.active_from is not null then
    select max((b.imported_at at time zone 'Asia/Kuala_Lumpur')::date) into v_seen
      from grn_chaser.import_batches b where b.source = 'codemax:po';

    insert into grn_chaser.compliance_checks (outlet_id, business_date, submission_type, due_at)
    select distinct po.outlet_id, grn_chaser.po_due(po.po_date, po.delivery_date), 'grn',
           ((grn_chaser.po_due(po.po_date, po.delivery_date) + v_rule.due_offset_days) + v_rule.due_time) at time zone 'Asia/Kuala_Lumpur'
      from grn_chaser.purchase_orders po
      join grn_chaser.outlet_settings s on s.outlet_id = po.outlet_id and s.codemax_branch is not null and s.is_active
     where grn_chaser.po_due(po.po_date, po.delivery_date) between greatest(v_from, v_rule.active_from) and v_to
       and not grn_chaser.po_cancelled(po.status)
       and not exists (select 1 from grn_chaser.outlet_closures x
                        where x.outlet_id = po.outlet_id and x.closed_on = grn_chaser.po_due(po.po_date, po.delivery_date))
    on conflict (outlet_id, business_date, submission_type) do nothing;

    -- days with no PO due any more (or from the old delivery-order check), never chased: removed
    delete from grn_chaser.compliance_checks c
     where c.business_date between v_from and v_to
       and c.chase_count = 0 and c.status <> 'excused'
       and not exists (
         select 1 from grn_chaser.purchase_orders po
           join grn_chaser.outlet_settings s on s.outlet_id = po.outlet_id and s.codemax_branch is not null and s.is_active
          where po.outlet_id = c.outlet_id and grn_chaser.po_due(po.po_date, po.delivery_date) = c.business_date
            and not grn_chaser.po_cancelled(po.status));

    delete from grn_chaser.compliance_checks c
     using grn_chaser.outlet_closures x
     where x.outlet_id = c.outlet_id and x.closed_on = c.business_date
       and c.submission_type = 'grn' and c.status in ('pending', 'missing') and c.chase_count = 0;

    update grn_chaser.compliance_checks c
       set expected_docs = a.n,
           received_docs = a.received,
           missing_refs  = coalesce(a.missing, '{}'::text[]),
           submitted_at  = a.last_grn::timestamp at time zone 'Asia/Kuala_Lumpur',
           uploads_seen  = a.uploads,
           status        = case when a.n = 0 then 'excused'                                   -- no PO due any more, after a chase
                                when a.worst = 1 and c.status in ('missing', 'keyed_after_missing') then 'keyed_after_missing'
                                else (array['on_time', 'on_time', 'pending', 'pending', 'missing'])[a.worst] end,
           excuse_reason = case when a.n = 0 then 'No PO due' when c.excuse_reason = 'No PO due' then null else c.excuse_reason end,
           checked_at    = now()
      from (
        select c2.id,
               count(e.po_no)::int as n,
               count(e.po_no) filter (where e.received)::int as received,
               array_agg(e.po_no order by e.po_no) filter (where e.po_no is not null and not e.received) as missing,
               max(e.first_grn) as last_grn,
               max(u.uploads) as uploads,
               coalesce(max(case when e.po_no is null then null
                                 when e.received then 1
                                 when u.overdue then 5
                                 else 3 end), 1) as worst
          from grn_chaser.compliance_checks c2
          cross join lateral (
            select (select count(distinct (b.imported_at at time zone 'Asia/Kuala_Lumpur')::date)::int
                      from grn_chaser.import_batches b
                     where b.source = 'codemax:po'
                       and (b.imported_at at time zone 'Asia/Kuala_Lumpur')::date > c2.business_date) as uploads,
                   v_today > c2.business_date + v_rule.match_after_days
                   and v_seen > c2.business_date + v_rule.match_after_days as overdue
          ) u
          left join lateral (
            select po.po_no, g.first_grn,
                   (g.first_grn is not null or upper(coalesce(po.status, '')) like 'COMPLETED%') as received
              from grn_chaser.purchase_orders po
              left join lateral (select min(pg.grn_date) as first_grn from grn_chaser.po_grns pg
                                  where pg.outlet_id = po.outlet_id and pg.po_no = po.po_no) g on true
             where po.outlet_id = c2.outlet_id
               and grn_chaser.po_due(po.po_date, po.delivery_date) = c2.business_date
               and not grn_chaser.po_cancelled(po.status)
          ) e on true
         where c2.submission_type = 'grn' and c2.business_date between v_from and v_to
           and (c2.status <> 'excused' or c2.excuse_reason = 'No PO due')
         group by c2.id
      ) a
     where c.id = a.id;
  end if;

  return query
    select c.business_date,
           count(*) filter (where c.status = 'on_time')::int,
           count(*) filter (where c.status = 'late')::int,
           count(*) filter (where c.status = 'missing')::int,
           count(*) filter (where c.status = 'pending')::int,
           count(*) filter (where c.status = 'excused')::int
      from grn_chaser.compliance_checks c
     where c.business_date between v_from and v_to
     group by c.business_date
     order by c.business_date;
end $$;
revoke execute on function grn_chaser.run_compliance(date, date) from public, anon, authenticated;
grant execute on function grn_chaser.run_compliance(date, date) to service_role;

-- Rules saved on the board -> re-check the last 35 days. Skipped when the update came from run_compliance itself.
create or replace function grn_chaser.after_rules_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() = 1 then
    perform grn_chaser.run_compliance(((now() at time zone 'Asia/Kuala_Lumpur')::date - 35), null);
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------- remove everything that isn't PO -> GRN
-- (after the new run_compliance exists: changing rules fires a re-check)
drop trigger if exists after_import on grn_chaser.deliveries;
drop trigger if exists after_import on grn_chaser.stock_submissions;
drop function if exists grn_chaser.after_import();
drop function if exists grn_chaser.match_deliveries(date, date);
drop function if exists grn_chaser.run_compliance_legacy(date, date);
drop function if exists grn_chaser.is_shipped(text);

alter table grn_chaser.compliance_checks drop constraint if exists compliance_checks_submission_id_fkey;
alter table grn_chaser.compliance_checks drop column if exists submission_id;
drop table if exists grn_chaser.deliveries;
drop table if exists grn_chaser.delivery_sources;
drop table if exists grn_chaser.stock_submissions;

delete from grn_chaser.compliance_checks where submission_type <> 'grn';   -- chase_log cascades
delete from grn_chaser.type_labels where submission_type <> 'grn';
delete from grn_chaser.rules where submission_type <> 'grn';
alter table grn_chaser.rules
  drop column if exists grn_supplier,
  drop column if exists match_before_days,
  drop column if exists window_start,
  drop column if exists missing_after_uploads;
update grn_chaser.rules set label = 'Goods receive (GRN)' where submission_type = 'grn';

alter table grn_chaser.purchase_orders
  drop column if exists items,
  drop column if exists line_count,
  drop column if exists ordered_value;
alter table grn_chaser.po_grns drop constraint if exists po_grns_source_check;
update grn_chaser.po_grns set source = 'po' where source <> 'po';
alter table grn_chaser.po_grns add constraint po_grns_source_check check (source = 'po');
-- (old codemax:do upload rows stay in import_batches as history)

create index if not exists purchase_orders_due_idx
  on grn_chaser.purchase_orders (outlet_id, grn_chaser.po_due(po_date, delivery_date));

-- Chase / escalation messages: the PO's delivery date, and what to do if nothing came
update grn_chaser.message_templates set body = v.body
  from (values
    ('chase', 'en', 'The {type} for the PO due on {date} is not in Codemax yet ({note}). Please key it in — if nothing was delivered, cancel the PO in Codemax. Already keyed? It clears at the next report upload.'),
    ('chase', 'ms', '{type} untuk PO yang dijadualkan pada {date} belum ada dalam Codemax ({note}). Sila masukkan — jika tiada barang dihantar, batalkan PO dalam Codemax. Sudah dimasukkan? Ia akan hilang selepas laporan seterusnya dimuat naik.'),
    ('chase', 'zh', '{date} 到货的采购单（PO）的{type}尚未录入 Codemax（{note}）。请录入；如未收到货，请在 Codemax 取消该 PO。已录入？下次上传报表后会自动清除。'),
    ('chase', 'my', '{date} ရောက်ရန် PO အတွက် {type} ကို Codemax ထဲ မထည့်ရသေးပါ ({note})။ ထည့်သွင်းပေးပါ — ပစ္စည်း မရောက်ပါက Codemax တွင် PO ကို ပယ်ဖျက်ပါ။ ထည့်ပြီးပါက နောက်အစီရင်ခံစာ တင်ပြီးနောက် ပျောက်သွားမည်။'),
    ('escalation', 'en', '{code} {outlet} has not keyed in the {type} for the PO due on {date}. That is {misses} misses in the last {days} days.'),
    ('escalation', 'ms', '{code} {outlet} belum memasukkan {type} untuk PO yang dijadualkan pada {date}. Ini {misses} kali tertinggal dalam {days} hari lepas.'),
    ('escalation', 'zh', '{code} {outlet} 尚未录入 {date} 到货 PO 的{type}。过去 {days} 天内已有 {misses} 次未按时录入。'),
    ('escalation', 'my', '{code} {outlet} သည် {date} ရောက်ရန် PO အတွက် {type} ကို မထည့်ရသေးပါ။ ပြီးခဲ့သော {days} ရက်အတွင်း {misses} ကြိမ် ပျက်ကွက်သည်။')
  ) as v(k, lang, body)
 where template_key = v.k and language = v.lang;

-- ---------------------------------------------------------------- clear all data (operations): POs + checks
create or replace function grn_chaser.clear_all_data()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.is_operations_team() then
    raise exception 'only the operations team can clear the data' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'pos',      (select count(*) from grn_chaser.purchase_orders),
    'grns',     (select count(*) from grn_chaser.po_grns),
    'checks',   (select count(*) from grn_chaser.compliance_checks),
    'messages', (select count(*) from grn_chaser.chase_log),
    'uploads',  (select count(*) from grn_chaser.import_batches)) into r;
  delete from grn_chaser.compliance_checks where true;   -- chase_log cascades
  delete from grn_chaser.po_grns where true;
  delete from grn_chaser.purchase_orders where true;
  delete from grn_chaser.import_batches where true;
  update grn_chaser.outlet_settings set codemax_branch = null where codemax_branch is not null;
  update grn_chaser.rules set active_from = null where active_from is not null;
  return r;
end $$;
revoke execute on function grn_chaser.clear_all_data() from public, anon;
grant execute on function grn_chaser.clear_all_data() to authenticated;

-- re-check the last 60 days with the new rule (clears the old delivery-order days that were never chased)
update grn_chaser.rules set active_from = null where submission_type = 'grn';
select count(*) as days_checked from grn_chaser.run_compliance(((now() at time zone 'Asia/Kuala_Lumpur')::date - 60), null);

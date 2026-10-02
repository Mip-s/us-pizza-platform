-- 015 · One PO = outlet + P.O. No. + Requisition No.
-- Codemax re-uses P.O. numbers: the same number at two branches (PO-15479 = USJ Taipan and Ayer Keroh) or twice at
-- one branch for two requisitions / suppliers (PO-01548 at West Coast Plaza). Keyed by branch + P.O. No. only, the
-- second one overwrote the first and could pick up its GRN. Now the Requisition No. is part of the key.
-- Paste this whole file into Supabase → SQL editor → Run, THEN push, THEN upload the Purchases Analysis files again
-- (the stored POs are cleared here — they can't be told apart without the requisition number).

alter table grn_chaser.purchase_orders add column if not exists req_no text not null default '';
alter table grn_chaser.po_grns add column if not exists req_no text not null default '';

delete from grn_chaser.po_grns where true;
delete from grn_chaser.purchase_orders where true;

alter table grn_chaser.purchase_orders drop constraint if exists purchase_orders_pkey;
alter table grn_chaser.purchase_orders add constraint purchase_orders_pkey primary key (outlet_id, po_no, req_no);
alter table grn_chaser.po_grns drop constraint if exists po_grns_pkey;
alter table grn_chaser.po_grns add constraint po_grns_pkey primary key (outlet_id, po_no, req_no, grn_no);

-- Codemax branch names that don't match the outlet name on the hub
insert into grn_chaser.outlet_settings (outlet_id, codemax_branch)
select o.outlet_id, v.branch
  from (values ('078', 'Lucernce Square'), ('075', 'Hextar Empire City'), ('083', 'LSH 33 Sentul')) as v(code, branch)
  join public.outlets o on o.code = v.code
on conflict (outlet_id) do update set codemax_branch = excluded.codemax_branch;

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
                                  where pg.outlet_id = po.outlet_id and pg.po_no = po.po_no and pg.req_no = po.req_no) g on true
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

-- Clear all data keeps the Codemax branch names (they are set-up, not uploaded data)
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
  update grn_chaser.rules set active_from = null where active_from is not null;
  return r;
end $$;
revoke execute on function grn_chaser.clear_all_data() from public, anon;
grant execute on function grn_chaser.clear_all_data() to authenticated;

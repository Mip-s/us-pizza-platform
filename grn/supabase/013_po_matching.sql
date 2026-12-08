-- 013 · GRN check through the outlet's purchase order (applied 2026-10-02; finish with 013b_run_in_sql_editor.sql)
--
-- Before: deliveries were matched to GRNs by date, and one GRN date could only be used once — so two deliveries
-- keyed on the same day made one of them look missing, and a top-up delivery could hide behind another's GRN.
-- Now: delivery (DO listing, with its item lines) -> the outlet's PO with the same items (Purchases Analysis
-- General) -> that PO's GRN No. / GRN Date. Each PO belongs to one delivery.
--
--   * purchase_orders / po_grns   — from the Purchases Analysis General upload (GRN report also feeds po_grns)
--   * deliveries.items / so_no    — item code -> qty and the sales order, from the DO listing
--   * deliveries.po_no            — the PO the delivery was matched to (match_deliveries)
--   * CONFIRMED delivery orders count as delivered (Codemax prints CONFIRMED instead of SHIPPED since ~30/9)
--   * new status 'no_po'          — delivered, but the outlet never raised a PO, so no GRN can be keyed
--   * an outlet is checked once it has POs uploaded (franchises / Singapore never raise Codemax POs)

-- ---------------------------------------------------------------- tables
create table if not exists grn_chaser.purchase_orders (
  outlet_id     uuid not null references public.outlets(outlet_id) on delete cascade,
  po_no         text not null,
  po_date       date not null,
  delivery_date date,
  supplier      text,
  status        text,
  branch_name   text,
  items         jsonb,            -- { "USRW00205": 4, … } ordered qty per item code
  line_count    integer,
  ordered_value numeric,
  batch_id      bigint references grn_chaser.import_batches(id) on delete set null,
  updated_at    timestamptz not null default now(),
  primary key (outlet_id, po_no)  -- each Codemax company (direct / JV) numbers its POs separately
);
create index if not exists purchase_orders_outlet_date_idx on grn_chaser.purchase_orders (outlet_id, po_date);

create table if not exists grn_chaser.po_grns (
  outlet_id  uuid not null references public.outlets(outlet_id) on delete cascade,
  po_no      text not null,
  grn_no     text not null,
  grn_date   date not null,
  source     text not null default 'po' check (source in ('po', 'grn')), -- Purchases Analysis / GRN report
  updated_at timestamptz not null default now(),
  primary key (outlet_id, po_no, grn_no)
);

alter table grn_chaser.deliveries
  add column if not exists items jsonb,
  add column if not exists so_no text,
  add column if not exists po_no text,
  add column if not exists match_score numeric;
create index if not exists deliveries_outlet_po_idx on grn_chaser.deliveries (outlet_id, po_no);
create index if not exists deliveries_date_idx on grn_chaser.deliveries (delivery_date);

alter table grn_chaser.purchase_orders enable row level security;
alter table grn_chaser.po_grns enable row level security;
drop policy if exists purchase_orders_read on grn_chaser.purchase_orders;
create policy purchase_orders_read on grn_chaser.purchase_orders for select to authenticated
  using (grn_chaser.is_staff() and (public.is_operations_team() or public.has_outlet_access(outlet_id)));
drop policy if exists po_grns_read on grn_chaser.po_grns;
create policy po_grns_read on grn_chaser.po_grns for select to authenticated
  using (grn_chaser.is_staff() and (public.is_operations_team() or public.has_outlet_access(outlet_id)));
grant select on grn_chaser.purchase_orders, grn_chaser.po_grns to authenticated;
grant all on grn_chaser.purchase_orders, grn_chaser.po_grns to service_role;

-- ---------------------------------------------------------------- statuses
-- (is_shipped: CONFIRMED counts as delivered — see 013b_run_in_sql_editor.sql)
alter table grn_chaser.compliance_checks drop constraint if exists compliance_checks_status_check;
alter table grn_chaser.compliance_checks add constraint compliance_checks_status_check
  check (status in ('pending', 'on_time', 'late', 'missing', 'excused', 'keyed_after_missing', 'no_po'));

-- ---------------------------------------------------------------- delivery -> PO
-- For deliveries in [p_from, p_to]: the PO at the same outlet, from the delivery's supplier, planned within
-- -7..+14 days of the delivery, with the most items in common (both ways: a 1-item top-up can't claim a 50-line
-- PO). POs raised after the delivery lose a little (prefer the PO that was there first). Without item lines
-- (older uploads) the total and the number of lines decide. Best pairs first; each PO is used once.
create or replace function grn_chaser.match_deliveries(p_from date, p_to date)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_default text;
  v_n int := 0;
  r record;
begin
  select upper(grn_supplier) into v_default from grn_chaser.rules where submission_type = 'grn';
  update grn_chaser.deliveries set po_no = null, match_score = null
   where delivery_date between p_from and p_to and po_no is not null;

  for r in
    with d as (
      select dl.id, dl.outlet_id, dl.delivery_date, dl.items, dl.item_count, dl.total_cost,
             upper(nullif(btrim(dl.raw->>'customer_po'), '')) as cpo,   -- kiosks: = their PO number exactly
             upper(coalesce(ds.grn_supplier, v_default, '')) as sup,
             (select count(*) from jsonb_object_keys(dl.items)) as nd
        from grn_chaser.deliveries dl
        left join grn_chaser.delivery_sources ds on ds.source = dl.source
       where dl.delivery_date between p_from and p_to and grn_chaser.is_shipped(dl.status)),
    p as (
      select po.*, (select count(*) from jsonb_object_keys(po.items)) as np
        from grn_chaser.purchase_orders po
       where coalesce(po.status, '') !~* 'cancel'
         and not exists (select 1 from grn_chaser.deliveries x   -- already taken by a delivery outside the window
                          where x.outlet_id = po.outlet_id and x.po_no = po.po_no
                            and x.delivery_date not between p_from and p_to)),
    c as (
      select d.id as did, p.outlet_id, p.po_no, d.item_count,
             d.cpo is not null and d.cpo = upper(p.po_no) as exact,
             d.delivery_date - coalesce(p.delivery_date, p.po_date) as gap,
             greatest(0, p.po_date - d.delivery_date) as late_po,
             case when d.items is not null and p.items is not null and d.nd + p.np > 0
                  then 2.0 * (select count(*) from jsonb_object_keys(d.items) k where p.items ? k) / (d.nd + p.np) end as ov,
             case when p.ordered_value > 0 then d.total_cost / p.ordered_value end as ratio,
             abs(coalesce(d.item_count, 0) - coalesce(p.line_count, 0)) as dn
        from d
        join p on p.outlet_id = d.outlet_id and upper(coalesce(p.supplier, '')) like '%' || d.sup || '%'
       where d.delivery_date - coalesce(p.delivery_date, p.po_date) between -7 and 14)
    select did, outlet_id, po_no,
           case when exact then 2
                when ov is not null then ov - 0.005 * abs(gap) - 0.02 * late_po
                else 1 - abs(1 - ratio) - 0.02 * dn - 0.01 * abs(gap) - 0.02 * late_po end as score
      from c
     where exact
        or (ov is not null and ov >= 0.6)
        or (ov is null and ratio is not null and abs(1 - ratio) <= 0.3 and dn <= greatest(3, 0.25 * coalesce(item_count, 0)))
     order by score desc, did, po_no
  loop
    continue when exists (select 1 from grn_chaser.deliveries where id = r.did and po_no is not null);
    continue when exists (select 1 from grn_chaser.deliveries where outlet_id = r.outlet_id and po_no = r.po_no);
    update grn_chaser.deliveries set po_no = r.po_no, match_score = round(r.score::numeric, 3) where id = r.did;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke execute on function grn_chaser.match_deliveries(date, date) from public, anon, authenticated;

-- ---------------------------------------------------------------- compliance
-- The check before this migration is kept as run_compliance_legacy and used until the first PO upload.
do $$ begin
  if to_regprocedure('grn_chaser.run_compliance_legacy(date,date)') is null then
    alter function grn_chaser.run_compliance(date, date) rename to run_compliance_legacy;
  end if;
end $$;
-- (run_compliance itself: see 013b_run_in_sql_editor.sql)

-- 28/9: GRN check from the Codemax Report Center
--   Delivery Order Listing (By Delivery Date)  -> grn_chaser.deliveries        (what the central kitchen delivered to each branch)
--   Store Received Notes                       -> grn_chaser.stock_submissions (submission_type 'grn', do_ref = the DO it receives)
-- GRN rule: every delivery order must have a store received note by the cut-off (per outlet per delivery day:
-- all received on time = on_time, all received but some after the cut-off = late, any missing after the cut-off = missing).
-- Safety: a rule only starts expecting anything from the first day its data arrives (rules.active_from, set automatically),
-- so nothing is chased before the ingestion is live — e.g. the daily stock count has no Codemax report yet.

-- ---------------------------------------------------------------- rules: per-delivery mode + start date
alter table grn_chaser.rules drop constraint if exists rules_frequency_check;
alter table grn_chaser.rules add constraint rules_frequency_check check (frequency in ('daily', 'per_delivery'));
alter table grn_chaser.rules add column if not exists active_from date;   -- null = no data yet -> nothing expected
update grn_chaser.rules set frequency = 'per_delivery', enabled = true, label = 'GRN (store received note)' where submission_type = 'grn';

-- ---------------------------------------------------------------- Codemax branch name -> outlet
alter table grn_chaser.outlet_settings add column if not exists codemax_branch text;
create unique index if not exists outlet_settings_codemax_branch_key on grn_chaser.outlet_settings (lower(codemax_branch)) where codemax_branch is not null;

-- ---------------------------------------------------------------- deliveries (Delivery Order Listing)
create table if not exists grn_chaser.deliveries (
  id            bigint generated always as identity primary key,
  outlet_id     uuid not null references public.outlets (outlet_id),
  do_no         text not null unique,     -- Codemax delivery order number
  delivery_date date not null,            -- the day it reached the outlet
  delivered_at  timestamptz,
  status        text,                     -- as in Codemax (e.g. Delivered / Partial / Cancelled)
  item_count    integer,
  total_cost    numeric(14, 2),
  batch_id      bigint references grn_chaser.import_batches (id) on delete set null,
  raw           jsonb,
  ingested_at   timestamptz not null default now()
);
create index if not exists deliveries_outlet_date on grn_chaser.deliveries (outlet_id, delivery_date);

alter table grn_chaser.stock_submissions add column if not exists do_ref text;   -- store received note -> DO number
create index if not exists stock_submissions_do_ref on grn_chaser.stock_submissions (do_ref) where do_ref is not null;

-- ---------------------------------------------------------------- compliance rows: document counts
alter table grn_chaser.compliance_checks
  add column if not exists expected_docs integer,          -- GRN: deliveries that day
  add column if not exists received_docs integer,          -- GRN: of those, with a store received note
  add column if not exists missing_refs text[];            -- GRN: DO numbers still without a note

-- ---------------------------------------------------------------- P2 compliance check (daily + per delivery)
create or replace function grn_chaser.run_compliance(p_from date default null, p_to date default null)
returns table (business_date date, on_time int, late int, missing int, pending int, excused int)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column   -- output columns share names with table columns
declare
  v_today date := (now() at time zone 'Asia/Kuala_Lumpur')::date;
  v_from  date := coalesce(p_from, v_today - 7);
  v_to    date := coalesce(p_to, v_today);
begin
  -- 1a) daily rules: every active outlet, every day from the rule's first data
  insert into grn_chaser.compliance_checks (outlet_id, business_date, submission_type, due_at)
  select o.outlet_id, d::date, r.submission_type,
         ((d::date + r.due_offset_days) + r.due_time) at time zone 'Asia/Kuala_Lumpur'
    from public.outlets o
    left join grn_chaser.outlet_settings s on s.outlet_id = o.outlet_id
    cross join grn_chaser.rules r
    cross join generate_series(greatest(v_from, r.active_from), v_to, interval '1 day') d
   where coalesce(s.is_active, true) and r.enabled and r.frequency = 'daily' and r.active_from is not null
     and not exists (select 1 from grn_chaser.outlet_closures c where c.outlet_id = o.outlet_id and c.closed_on = d::date)
  on conflict (outlet_id, business_date, submission_type) do nothing;

  -- 1b) per-delivery rules (GRN): only outlet-days that had a delivery
  insert into grn_chaser.compliance_checks (outlet_id, business_date, submission_type, due_at)
  select distinct dl.outlet_id, dl.delivery_date, r.submission_type,
         ((dl.delivery_date + r.due_offset_days) + r.due_time) at time zone 'Asia/Kuala_Lumpur'
    from grn_chaser.deliveries dl
    join grn_chaser.rules r on r.submission_type = 'grn' and r.enabled and r.frequency = 'per_delivery' and r.active_from is not null
    left join grn_chaser.outlet_settings s on s.outlet_id = dl.outlet_id
   where dl.delivery_date between greatest(v_from, r.active_from) and v_to
     and coalesce(s.is_active, true)
     and coalesce(lower(dl.status), '') not in ('cancelled', 'void', 'voided')
  on conflict (outlet_id, business_date, submission_type) do nothing;

  -- a day marked closed after the fact: drop its open check
  delete from grn_chaser.compliance_checks c
   using grn_chaser.outlet_closures x
   where x.outlet_id = c.outlet_id and x.closed_on = c.business_date
     and c.status in ('pending', 'missing') and c.chase_count = 0;

  -- 2a) daily: earliest submission for that outlet / day / type
  update grn_chaser.compliance_checks c
     set submission_id = m.id,
         submitted_at  = m.at,
         status = case when m.id is not null and m.at <= c.due_at then 'on_time'
                       when m.id is not null then 'late'
                       when now() > c.due_at then 'missing'
                       else 'pending' end,
         checked_at = now()
    from (
      select c2.id as check_id, s.id, coalesce(s.submitted_at, s.ingested_at) as at
        from grn_chaser.compliance_checks c2
        join grn_chaser.rules r on r.submission_type = c2.submission_type and r.frequency = 'daily'
        left join lateral (
          select s.* from grn_chaser.stock_submissions s
           where s.outlet_id = c2.outlet_id and s.submission_type = c2.submission_type
             and s.business_date = c2.business_date
           order by coalesce(s.submitted_at, s.ingested_at)
           limit 1) s on true
       where c2.business_date between v_from and v_to and c2.status <> 'excused'
    ) m
   where c.id = m.check_id;

  -- 2b) per delivery: each delivery order needs a store received note (matched on DO number;
  --     notes without a DO number count against that outlet's deliveries of the same day)
  update grn_chaser.compliance_checks c
     set expected_docs = m.expected,
         received_docs = m.received,
         missing_refs  = case when m.received >= m.expected then '{}'::text[] else m.missing_refs end,
         submitted_at  = m.last_at,
         status = case when m.expected > 0 and m.received >= m.expected and m.last_at <= c.due_at then 'on_time'
                       when m.expected > 0 and m.received >= m.expected then 'late'
                       when now() > c.due_at then 'missing'
                       else 'pending' end,
         checked_at = now()
    from (
      select c2.id as check_id,
             count(*)::int as expected,
             least(count(*), count(srn.id) + coalesce(max(loose.n), 0))::int as received,
             array_remove(array_agg(case when srn.id is null then dl.do_no end order by dl.do_no), null) as missing_refs,
             greatest(max(coalesce(srn.submitted_at, srn.ingested_at)), max(loose.last_at)) as last_at
        from grn_chaser.compliance_checks c2
        join grn_chaser.rules r on r.submission_type = c2.submission_type and r.frequency = 'per_delivery'
        join grn_chaser.deliveries dl
          on dl.outlet_id = c2.outlet_id and dl.delivery_date = c2.business_date
         and coalesce(lower(dl.status), '') not in ('cancelled', 'void', 'voided')
        left join lateral (
          select s.id, s.submitted_at, s.ingested_at from grn_chaser.stock_submissions s
           where s.submission_type = 'grn' and s.do_ref = dl.do_no
           order by coalesce(s.submitted_at, s.ingested_at) limit 1) srn on true
        left join lateral (
          select count(*)::int as n, max(coalesce(s.submitted_at, s.ingested_at)) as last_at
            from grn_chaser.stock_submissions s
           where s.submission_type = 'grn' and s.do_ref is null
             and s.outlet_id = c2.outlet_id and s.business_date = c2.business_date) loose on true
       where c2.business_date between v_from and v_to and c2.status <> 'excused'
       group by c2.id
    ) m
   where c.id = m.check_id;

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

-- ---------------------------------------------------------------- imports: start the rule on first data, then re-check
create or replace function grn_chaser.after_import() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_from date; v_to date; v_today date := (now() at time zone 'Asia/Kuala_Lumpur')::date;
begin
  if tg_table_name = 'deliveries' then
    select min(n.delivery_date), max(n.delivery_date) into v_from, v_to from new_rows n;
    update grn_chaser.rules set active_from = v_from, updated_at = now()
     where submission_type = 'grn' and active_from is null and v_from is not null;
  else
    select min(n.business_date), max(n.business_date) into v_from, v_to from new_rows n;
    update grn_chaser.rules r set active_from = x.first_day, updated_at = now()
      from (select n.submission_type, min(n.business_date) as first_day from new_rows n group by 1) x
     where r.submission_type = x.submission_type and r.active_from is null and r.frequency = 'daily';
  end if;
  if v_from is not null then
    perform grn_chaser.run_compliance(least(v_from, v_today - 7), greatest(v_to, v_today));
  end if;
  return null;
end $$;

drop trigger if exists after_import on grn_chaser.deliveries;
create trigger after_import after insert on grn_chaser.deliveries
  referencing new table as new_rows for each statement execute function grn_chaser.after_import();

-- ---------------------------------------------------------------- access
grant all on grn_chaser.deliveries to service_role;
grant select on grn_chaser.deliveries to authenticated;
alter table grn_chaser.deliveries enable row level security;
drop policy if exists deliveries_read on grn_chaser.deliveries;
create policy deliveries_read on grn_chaser.deliveries for select to authenticated
  using (grn_chaser.is_staff() and (public.is_operations_team() or public.has_outlet_access(outlet_id)));

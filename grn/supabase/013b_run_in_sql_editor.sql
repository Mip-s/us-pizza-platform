-- 013b · GRN check through the PO — the part that needs the Supabase SQL editor (contains DELETE statements).
-- Paste this whole file into Supabase → SQL editor → Run. Safe to run more than once.
-- (013_po_matching.sql's tables, columns and match_deliveries() are already applied;
--  the current check was kept as grn_chaser.run_compliance_legacy and is used until the first PO upload.)

-- CONFIRMED = delivered in the new DO numbering (DO/26/…); only draft / approved / cancelled orders are not
create or replace function grn_chaser.is_shipped(p_status text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(lower(trim(p_status)), '') not in ('', 'draft', 'pending', 'open', 'approved', 'cancelled', 'canceled', 'void', 'voided', 'rejected')
$$;


-- ---------------------------------------------------------------- compliance
-- Stock counts (daily / window) are unchanged. GRN (per_delivery): one check per outlet per delivery day.
-- Each delivery that day: its PO's first GRN date vs the delivery date —
--   same day = on_time · within the late window (rules.match_after_days) = late · later = keyed_after_missing
--   no GRN: pending until the late window is over (and a PO report uploaded after it confirms it), then missing
--   no PO matched: not checked (this is a GRN chaser, not a PO chaser) — pending only while it could still match
-- The day shows the worst of its deliveries; a day whose deliveries are all unmatched is not on the board.
create or replace function grn_chaser.run_compliance(p_from date default null, p_to date default null)
returns table(business_date date, on_time integer, late integer, missing integer, pending integer, excused integer)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_today date := (now() at time zone 'Asia/Kuala_Lumpur')::date;
  v_from  date := coalesce(p_from, v_today - 7);
  v_to    date := coalesce(p_to, v_today);
  v_rule  grn_chaser.rules;
  v_seen  date;   -- last day a Purchases Analysis was uploaded: GRN / PO state is known up to then
begin
  -- Until the first Purchases Analysis upload, keep the old GRN-date check (the board never goes blank)
  if not exists (select 1 from grn_chaser.import_batches where source = 'codemax:po') then
    return query select * from grn_chaser.run_compliance_legacy(p_from, p_to);
    return;
  end if;

  -- daily / window checks (stock counts; paused while their rules are disabled)
  insert into grn_chaser.compliance_checks (outlet_id, business_date, submission_type, due_at)
  select o.outlet_id, d::date, r.submission_type,
         ((d::date + r.due_offset_days) + r.due_time) at time zone 'Asia/Kuala_Lumpur'
    from public.outlets o
    join grn_chaser.outlet_settings s on s.outlet_id = o.outlet_id and s.codemax_branch is not null
    cross join grn_chaser.rules r
    cross join generate_series(greatest(v_from, r.active_from), v_to, interval '1 day') d
   where s.is_active and r.enabled and r.frequency in ('daily', 'window') and r.active_from is not null
     and not exists (select 1 from grn_chaser.outlet_closures c where c.outlet_id = o.outlet_id and c.closed_on = d::date)
  on conflict (outlet_id, business_date, submission_type) do nothing;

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

  update grn_chaser.compliance_checks c
     set submission_id = coalesce(m.in_id, m.any_id),
         submitted_at  = coalesce(m.in_at, m.any_at),
         status = case when m.in_id is not null then 'on_time'
                       when m.any_id is not null and now() > c.due_at then 'late'
                       when m.any_id is not null then 'pending'
                       when now() > c.due_at then 'missing'
                       else 'pending' end,
         checked_at = now()
    from (
      select c2.id as check_id, w.id as in_id, w.at as in_at, a.id as any_id, a.at as any_at
        from grn_chaser.compliance_checks c2
        join grn_chaser.rules r on r.submission_type = c2.submission_type and r.frequency = 'window'
        left join lateral (
          select s.id, s.submitted_at as at from grn_chaser.stock_submissions s
           where s.outlet_id = c2.outlet_id and s.submission_type = c2.submission_type
             and s.business_date = c2.business_date
             and s.submitted_at >= ((c2.business_date + r.window_start) at time zone 'Asia/Kuala_Lumpur')
             and s.submitted_at <= c2.due_at
           order by s.submitted_at limit 1) w on true
        left join lateral (
          select s.id, s.submitted_at as at from grn_chaser.stock_submissions s
           where s.outlet_id = c2.outlet_id and s.submission_type = c2.submission_type
             and s.business_date = c2.business_date
           order by s.submitted_at limit 1) a on true
       where c2.business_date between v_from and v_to and c2.status <> 'excused'
    ) m
   where c.id = m.check_id;

  -- GRN per delivery
  select * into v_rule from grn_chaser.rules where submission_type = 'grn' and frequency = 'per_delivery';
  if found and v_rule.enabled and v_rule.active_from is not null then
    perform grn_chaser.match_deliveries(greatest(v_from, v_rule.active_from) - 7, v_to);
    select max((b.imported_at at time zone 'Asia/Kuala_Lumpur')::date) into v_seen
      from grn_chaser.import_batches b where b.source = 'codemax:po';
    -- A delivery is checked if it is shipped and either matched to a PO, or still inside its late window
    -- (its PO may not be uploaded yet). Past the window with no PO it is ignored.

    -- one check per outlet per delivery day, for outlets in Codemax that raise POs
    insert into grn_chaser.compliance_checks (outlet_id, business_date, submission_type, due_at)
    select distinct dl.outlet_id, dl.delivery_date, 'grn',
           ((dl.delivery_date + v_rule.due_offset_days) + v_rule.due_time) at time zone 'Asia/Kuala_Lumpur'
      from grn_chaser.deliveries dl
      join grn_chaser.outlet_settings s on s.outlet_id = dl.outlet_id and s.codemax_branch is not null and s.is_active
     where dl.delivery_date between greatest(v_from, v_rule.active_from) and v_to
       and grn_chaser.is_shipped(dl.status) and (dl.po_no is not null or dl.delivery_date + v_rule.match_after_days >= least(v_today, v_seen))
       and exists (select 1 from grn_chaser.purchase_orders po where po.outlet_id = dl.outlet_id)
    on conflict (outlet_id, business_date, submission_type) do nothing;

    -- days with nothing to check any more (delivery removed / not shipped / outlet not checked), never chased
    delete from grn_chaser.compliance_checks c
     where c.submission_type = 'grn' and c.business_date between v_from and v_to
       and c.chase_count = 0 and c.status <> 'excused'
       and not exists (
         select 1 from grn_chaser.deliveries dl
           join grn_chaser.outlet_settings s on s.outlet_id = dl.outlet_id and s.codemax_branch is not null and s.is_active
          where dl.outlet_id = c.outlet_id and dl.delivery_date = c.business_date and grn_chaser.is_shipped(dl.status)
            and (dl.po_no is not null or dl.delivery_date + v_rule.match_after_days >= least(v_today, v_seen))
            and exists (select 1 from grn_chaser.purchase_orders po where po.outlet_id = dl.outlet_id));

    delete from grn_chaser.compliance_checks c
     using grn_chaser.outlet_closures x
     where x.outlet_id = c.outlet_id and x.closed_on = c.business_date
       and c.submission_type = 'grn' and c.status in ('pending', 'missing') and c.chase_count = 0;

    update grn_chaser.compliance_checks c
       set expected_docs = a.n,
           received_docs = a.received,
           missing_refs  = coalesce(a.missing, '{}'::text[]),
           submission_id = null,
           submitted_at  = a.last_grn::timestamp at time zone 'Asia/Kuala_Lumpur',
           uploads_seen  = a.uploads,
           status        = a.status,
           checked_at    = now()
      from (
        select c2.id,
               count(*)::int as n,
               count(*) filter (where e.first_grn is not null)::int as received,
               array_agg(e.do_no order by e.do_no) filter (where e.first_grn is null) as missing,
               max(e.first_grn) as last_grn,
               max(e.uploads) as uploads,
               (array['on_time', 'late', 'pending', 'keyed_after_missing', 'missing'])[max(e.rank)] as status
          from grn_chaser.compliance_checks c2
          cross join lateral (
            select dl.do_no, g.first_grn, u.uploads,
                   case when dl.po_no is null then 3                                       -- pending (no PO yet)
                        when g.first_grn is null and u.overdue then 5                      -- missing
                        when g.first_grn is null then 3                                    -- pending
                        when g.first_grn <= dl.delivery_date then 1                        -- on_time
                        when g.first_grn <= dl.delivery_date + v_rule.match_after_days then 2 -- late
                        else 4 end as rank                                                 -- keyed_after_missing
              from grn_chaser.deliveries dl
              left join lateral (select min(pg.grn_date) as first_grn from grn_chaser.po_grns pg
                                  where pg.outlet_id = dl.outlet_id and pg.po_no = dl.po_no) g on true
              cross join lateral (
                select (select count(distinct (b.imported_at at time zone 'Asia/Kuala_Lumpur')::date)::int
                          from grn_chaser.import_batches b
                         where b.source = 'codemax:po'
                           and (b.imported_at at time zone 'Asia/Kuala_Lumpur')::date > dl.delivery_date) as uploads,
                       v_today > dl.delivery_date + v_rule.match_after_days
                       and exists (select 1 from grn_chaser.import_batches b
                                    where b.source = 'codemax:po'
                                      and (b.imported_at at time zone 'Asia/Kuala_Lumpur')::date > dl.delivery_date + v_rule.match_after_days) as overdue
              ) u
             where dl.outlet_id = c2.outlet_id and dl.delivery_date = c2.business_date and grn_chaser.is_shipped(dl.status)
               and (dl.po_no is not null or dl.delivery_date + v_rule.match_after_days >= least(v_today, v_seen))
          ) e
         where c2.submission_type = 'grn' and c2.business_date between v_from and v_to and c2.status <> 'excused'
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

-- ---------------------------------------------------------------- clear all data: also POs
create or replace function grn_chaser.clear_all_data()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.is_operations_team() then
    raise exception 'only the operations team can clear the data' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'deliveries', (select count(*) from grn_chaser.deliveries),
    'grns',       (select count(*) from grn_chaser.po_grns),
    'pos',        (select count(*) from grn_chaser.purchase_orders),
    'checks',     (select count(*) from grn_chaser.compliance_checks),
    'messages',   (select count(*) from grn_chaser.chase_log),
    'uploads',    (select count(*) from grn_chaser.import_batches)) into r;
  delete from grn_chaser.compliance_checks where true;   -- chase_log cascades
  delete from grn_chaser.po_grns where true;
  delete from grn_chaser.purchase_orders where true;
  delete from grn_chaser.stock_submissions where true;
  delete from grn_chaser.deliveries where true;
  delete from grn_chaser.import_batches where true;
  update grn_chaser.outlet_settings set codemax_branch = null where codemax_branch is not null;
  update grn_chaser.rules set active_from = null where active_from is not null;
  return r;
end $$;
revoke execute on function grn_chaser.clear_all_data() from public, anon;
grant execute on function grn_chaser.clear_all_data() to authenticated;

grant execute on function grn_chaser.run_compliance(date, date) to service_role;

-- temporary tables used while testing on 2/10
drop table if exists grn_chaser._load, grn_chaser._load_codes, grn_chaser._load_codes2;

-- 30/9: GRN check = Delivery Order Listing (By Delivery Date) cross-checked with the GRN Report Summary.
--   Delivery Order Listing -> deliveries (one per DO to an outlet; status SHIPPED = delivered, CONFIRMED / APPROVED = not yet)
--   GRN Report Summary     -> stock_submissions 'grn' (one per GRN; no deliveries from this report any more)
-- The two reports share no document number (DO "Customer PO No." PO/26/… ≠ GRN "Source Document No" PO-…), so a
-- delivery day is matched to a warehouse GRN (supplier MY US FOOD SDN BHD) at the same outlet by date.
-- Only outlets that key GRNs in Codemax (appear in a GRN report) are checked.

alter table grn_chaser.rules add column if not exists grn_supplier text not null default 'MY US FOOD SDN BHD';
alter table grn_chaser.rules add column if not exists match_before_days int not null default 1 check (match_before_days between 0 and 7);
alter table grn_chaser.rules add column if not exists match_after_days  int not null default 3 check (match_after_days between 0 and 14);

-- DO statuses that mean "it left the warehouse" (anything not listed as not-yet / cancelled counts)
create or replace function grn_chaser.is_shipped(p_status text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(lower(trim(p_status)), '') not in ('', 'draft', 'pending', 'open', 'approved', 'confirmed', 'cancelled', 'canceled', 'void', 'voided', 'rejected')
$$;

-- the old GRN-report-derived deliveries (one per PO) are replaced by the DO listing
delete from grn_chaser.compliance_checks where submission_type = 'grn' and chase_count = 0;
delete from grn_chaser.deliveries where do_no not ilike 'DO%';

create or replace function grn_chaser.run_compliance(p_from date default null, p_to date default null)
returns table (business_date date, on_time int, late int, missing int, pending int, excused int)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column   -- output columns share names with table columns
declare
  v_today date := (now() at time zone 'Asia/Kuala_Lumpur')::date;
  v_from  date := coalesce(p_from, v_today - 7);
  v_to    date := coalesce(p_to, v_today);
  v_rule  grn_chaser.rules;
  v_chk   record;
  v_gdate date;
  v_pass  int;
  v_used  text[];
  v_matched jsonb;
begin
  -- 1a) daily + window rules: every outlet that is in Codemax (codemax_branch set by the uploads),
  --     every day from the rule's first data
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

  -- 1b) per-delivery rules (GRN): outlet-days with a SHIPPED delivery order, only at outlets that key GRNs in Codemax
  --     (codemax_branch is set from the GRN reports; franchises / SG that never GRN in Codemax are not checked)
  insert into grn_chaser.compliance_checks (outlet_id, business_date, submission_type, due_at)
  select distinct dl.outlet_id, dl.delivery_date, r.submission_type,
         ((dl.delivery_date + r.due_offset_days) + r.due_time) at time zone 'Asia/Kuala_Lumpur'
    from grn_chaser.deliveries dl
    join grn_chaser.rules r on r.submission_type = 'grn' and r.enabled and r.frequency = 'per_delivery' and r.active_from is not null
    join grn_chaser.outlet_settings s on s.outlet_id = dl.outlet_id and s.codemax_branch is not null and s.is_active
   where dl.delivery_date between greatest(v_from, r.active_from) and v_to
     and grn_chaser.is_shipped(dl.status)
  on conflict (outlet_id, business_date, submission_type) do nothing;

  -- a DO that turned out not shipped / cancelled: drop its open check
  delete from grn_chaser.compliance_checks c
   where c.submission_type = 'grn' and c.status in ('pending', 'missing') and c.chase_count = 0
     and c.business_date between v_from and v_to
     and not exists (select 1 from grn_chaser.deliveries dl
                      where dl.outlet_id = c.outlet_id and dl.delivery_date = c.business_date and grn_chaser.is_shipped(dl.status));

  -- a day marked closed after the fact: drop its open check
  delete from grn_chaser.compliance_checks c
   using grn_chaser.outlet_closures x
   where x.outlet_id = c.outlet_id and x.closed_on = c.business_date
     and c.status in ('pending', 'missing') and c.chase_count = 0;

  -- 2a) daily: earliest submission for that outlet / day / type, against the due time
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

  -- 2c) window (stock counts): a count inside [window start, window end] passes; otherwise the
  --     earliest count of that business day is kept (so its time shows) and it fails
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

  -- 2b) per delivery (GRN): there is no shared document number between the DO listing and the GRN report, so a
  --     delivery day is matched to a GRN DAY at the same outlet from the warehouse supplier (rules.grn_supplier):
  --     pass 1 = GRN on the same day; pass 2 = nearest remaining GRN day in [D - match_before_days, D + match_after_days].
  --     Each GRN day is used once. GRN on / before D = on time · after D = late · none = missing (after due) / pending.
  for v_rule in select * from grn_chaser.rules where submission_type = 'grn' and frequency = 'per_delivery' loop
    v_used := '{}';
    v_matched := '{}'::jsonb;  -- check id -> GRN date
    for v_pass in 1..2 loop
      for v_chk in
        select c.id, c.outlet_id, c.business_date
          from grn_chaser.compliance_checks c
         where c.submission_type = 'grn' and c.business_date between v_from - 7 and v_to
         order by c.outlet_id, c.business_date
      loop
        continue when v_matched ? v_chk.id::text;
        select g.grn_date into v_gdate
          from (select distinct s.business_date as grn_date
                  from grn_chaser.stock_submissions s
                 where s.submission_type = 'grn' and s.outlet_id = v_chk.outlet_id
                   and upper(coalesce(s.supplier, '')) like '%' || upper(v_rule.grn_supplier) || '%'
                   and s.business_date between v_chk.business_date - case when v_pass = 1 then 0 else v_rule.match_before_days end
                                           and v_chk.business_date + case when v_pass = 1 then 0 else v_rule.match_after_days end
                   and not ((s.outlet_id::text || '|' || s.business_date::text) = any (v_used))) g
         order by abs(g.grn_date - v_chk.business_date), g.grn_date
         limit 1;
        if found then
          v_used := v_used || (v_chk.outlet_id::text || '|' || v_gdate::text);
          v_matched := v_matched || jsonb_build_object(v_chk.id::text, v_gdate);
        end if;
      end loop;
    end loop;

    update grn_chaser.compliance_checks c
       set expected_docs = d.n,
           received_docs = case when m.gdate is not null then d.n else 0 end,
           missing_refs  = case when m.gdate is not null then '{}'::text[] else d.refs end,
           submission_id = (select min(s.id) from grn_chaser.stock_submissions s
                             where s.submission_type = 'grn' and s.outlet_id = c.outlet_id and s.business_date = m.gdate
                               and upper(coalesce(s.supplier, '')) like '%' || upper(v_rule.grn_supplier) || '%'),
           submitted_at  = m.gdate::timestamp at time zone 'Asia/Kuala_Lumpur',
           status = case when m.gdate is not null and m.gdate <= c.business_date then 'on_time'
                         when m.gdate is not null then 'late'
                         when now() > c.due_at then 'missing'
                         else 'pending' end,
           checked_at = now()
      from (select c2.id, c2.outlet_id as o_id, c2.business_date as b_date, (v_matched ->> c2.id::text)::date as gdate
              from grn_chaser.compliance_checks c2
             where c2.submission_type = 'grn' and c2.business_date between v_from and v_to and c2.status <> 'excused') m
      cross join lateral (
        select count(*)::int as n, array_agg(dl.do_no order by dl.do_no) as refs
          from grn_chaser.deliveries dl
         where dl.outlet_id = m.o_id and dl.delivery_date = m.b_date and grn_chaser.is_shipped(dl.status)) d
     where c.id = m.id;
  end loop;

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


-- saving the GRN rules on the board (supplier, match window) re-checks the last 7 days straight away
create or replace function grn_chaser.after_rules_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform grn_chaser.run_compliance(null, null);
  return null;
end $$;
drop trigger if exists rules_recheck on grn_chaser.rules;
create trigger rules_recheck after update on grn_chaser.rules
  for each statement execute function grn_chaser.after_rules_change();

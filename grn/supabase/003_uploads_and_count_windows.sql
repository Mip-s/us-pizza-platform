-- 29/9: Codemax reports are uploaded by operations through the board (no automatic ingestion).
--   GRN Report Summary                  -> deliveries (one per PO) + stock_submissions 'grn' (one per GRN)
--   Stock Movement Details (FG/SFG/RM)  -> stock_submissions 'opening_count' / 'closing_count' (count sessions)
--   Stock Balance (by date)             -> only used to link Codemax branch / storage names to outlets
-- Stock counts are judged by a time WINDOW (not a due time):
--   opening count 08:30–10:30, close count 22:00–03:00 (next day)
--   inside the window = on_time (PASS) · counted but outside it = late (FAILED, time shown) · none = missing (FAILED)
-- GRN: same day as delivery. Only outlets that appear in Codemax get checks (the JV outlets today).

-- ---------------------------------------------------------------- new check types
alter table grn_chaser.rules drop constraint if exists rules_submission_type_check;
alter table grn_chaser.rules add constraint rules_submission_type_check
  check (submission_type in ('stock_count', 'grn', 'opening_count', 'closing_count'));
alter table grn_chaser.stock_submissions drop constraint if exists stock_submissions_submission_type_check;
alter table grn_chaser.stock_submissions add constraint stock_submissions_submission_type_check
  check (submission_type in ('stock_count', 'grn', 'opening_count', 'closing_count'));
alter table grn_chaser.rules drop constraint if exists rules_frequency_check;
alter table grn_chaser.rules add constraint rules_frequency_check check (frequency in ('daily', 'per_delivery', 'window'));

-- window rules: window_start (on the business day) .. due (business day + due_offset_days, due_time)
alter table grn_chaser.rules add column if not exists window_start time;

insert into grn_chaser.rules (submission_type, label, enabled, frequency, window_start, due_offset_days, due_time,
                              repeat_threshold, repeat_window_days, escalate_after_hours)
values ('opening_count', 'Opening stock count', true, 'window', '08:30', 0, '10:30', 3, 14, 2),
       ('closing_count', 'Close stock count',   true, 'window', '22:00', 1, '03:00', 3, 14, 8)
on conflict (submission_type) do nothing;

-- the old single "daily stock count" is replaced by the two windows
update grn_chaser.rules set enabled = false, updated_at = now() where submission_type = 'stock_count';
-- GRN: keyed in on the day of delivery
update grn_chaser.rules set due_offset_days = 0, due_time = '23:59:59', label = 'Goods receive (GRN)', updated_at = now()
 where submission_type = 'grn';

insert into grn_chaser.type_labels (submission_type, language, label) values
  ('opening_count', 'en', 'Opening stock count'), ('opening_count', 'ms', 'Kiraan stok pembukaan'),
  ('opening_count', 'zh', '开店盘点'),            ('opening_count', 'my', 'ဆိုင်ဖွင့် စတော့ရေတွက်ခြင်း'),
  ('closing_count', 'en', 'Close stock count'),   ('closing_count', 'ms', 'Kiraan stok penutupan'),
  ('closing_count', 'zh', '闭店盘点'),            ('closing_count', 'my', 'ဆိုင်ပိတ် စတော့ရေတွက်ခြင်း')
on conflict do nothing;
update grn_chaser.type_labels set label = case language when 'en' then 'Goods receive (GRN)' else label end where submission_type = 'grn';

-- ---------------------------------------------------------------- compliance check
create or replace function grn_chaser.run_compliance(p_from date default null, p_to date default null)
returns table (business_date date, on_time int, late int, missing int, pending int, excused int)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column   -- output columns share names with table columns
declare
  v_today date := (now() at time zone 'Asia/Kuala_Lumpur')::date;
  v_from  date := coalesce(p_from, v_today - 7);
  v_to    date := coalesce(p_to, v_today);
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

  -- 2b) per delivery: each delivery (PO) needs a GRN (matched on the PO number)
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
     where r.submission_type = x.submission_type and r.active_from is null and r.frequency in ('daily', 'window');
  end if;
  if v_from is not null then
    perform grn_chaser.run_compliance(least(v_from, v_today - 7), greatest(v_to, v_today));
  end if;
  return null;
end $$;

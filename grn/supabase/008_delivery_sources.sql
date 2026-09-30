-- 30/9: delivery orders from more than one source (warehouse PKT-KL, central kitchen CK-KL, another Codemax branch…).
-- deliveries.source = the issuing Codemax branch ("Branch Code" in the DO listing). delivery_sources maps a source to
-- the supplier name its deliveries carry in the outlets' GRN report; a source not listed uses rules.grn_supplier.
-- Each source of an outlet-day needs its own GRN (see 2b below).

alter table grn_chaser.deliveries add column if not exists source text;
update grn_chaser.deliveries set source = raw ->> 'from' where source is null and raw ? 'from';

create table if not exists grn_chaser.delivery_sources (
  source       text primary key,               -- Codemax "Branch Code" of the DO listing (PKT-KL, CK-KL, …)
  label        text,
  grn_supplier text not null,                   -- as printed in the GRN report's "Supplier Name"
  updated_at   timestamptz not null default now()
);
alter table grn_chaser.delivery_sources enable row level security;
drop policy if exists delivery_sources_staff_read on grn_chaser.delivery_sources;
create policy delivery_sources_staff_read on grn_chaser.delivery_sources for select to authenticated using (true);
grant select on grn_chaser.delivery_sources to authenticated;
grant all on grn_chaser.delivery_sources to service_role;
insert into grn_chaser.delivery_sources (source, label, grn_supplier) values
  ('PKT-KL', 'Warehouse PKT', 'MY US FOOD SDN BHD'),
  ('CK-KL',  'Central Kitchen KL', 'MY US FOOD SDN BHD')
on conflict (source) do nothing;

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
  v_unit  record;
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
  -- 2b) per delivery (GRN). The DO listing and the GRN report share no document number, so each outlet-day is split
  --     into its delivery SOURCES (the issuing Codemax branch, e.g. PKT-KL warehouse, CK-KL central kitchen) and each
  --     source is matched to a GRN DAY at that outlet from that source's supplier (delivery_sources.grn_supplier, else
  --     rules.grn_supplier): pass 1 = same day, pass 2 = nearest in [D - match_before_days, D + match_after_days].
  --     Each (outlet, supplier, GRN day) is used once. All sources matched on / before D = on time, some after = late;
  --     a source without a GRN: its DO numbers are missing -> pending ("not keyed yet") until missing_after_uploads
  --     upload days after D, then missing (deliveries older than a week: missing outright).
  for v_rule in select * from grn_chaser.rules where submission_type = 'grn' and frequency = 'per_delivery' loop
    v_used := '{}';
    v_matched := '{}'::jsonb;  -- "check id|source" -> GRN date
    for v_pass in 1..2 loop
      for v_unit in
        select c.id, c.outlet_id, c.business_date, u.source,
               upper(coalesce(ds.grn_supplier, v_rule.grn_supplier)) as supplier
          from grn_chaser.compliance_checks c
          join (select distinct dl.outlet_id, dl.delivery_date, coalesce(dl.source, '') as source
                  from grn_chaser.deliveries dl where grn_chaser.is_shipped(dl.status)) u
            on u.outlet_id = c.outlet_id and u.delivery_date = c.business_date
          left join grn_chaser.delivery_sources ds on ds.source = u.source
         where c.submission_type = 'grn' and c.business_date between v_from - 7 and v_to
         order by c.outlet_id, c.business_date, u.source
      loop
        continue when v_matched ? (v_unit.id::text || '|' || v_unit.source);
        select g.grn_date into v_gdate
          from (select distinct s.business_date as grn_date
                  from grn_chaser.stock_submissions s
                 where s.submission_type = 'grn' and s.outlet_id = v_unit.outlet_id
                   and upper(coalesce(s.supplier, '')) like '%' || v_unit.supplier || '%'
                   and s.business_date between v_unit.business_date - case when v_pass = 1 then 0 else v_rule.match_before_days end
                                           and v_unit.business_date + case when v_pass = 1 then 0 else v_rule.match_after_days end
                   and not ((s.outlet_id::text || '|' || v_unit.supplier || '|' || s.business_date::text) = any (v_used))) g
         order by abs(g.grn_date - v_unit.business_date), g.grn_date
         limit 1;
        if found then
          v_used := v_used || (v_unit.outlet_id::text || '|' || v_unit.supplier || '|' || v_gdate::text);
          v_matched := v_matched || jsonb_build_object(v_unit.id::text || '|' || v_unit.source, v_gdate);
        end if;
      end loop;
    end loop;

    update grn_chaser.compliance_checks c
       set expected_docs = d.n,
           received_docs = d.received,
           missing_refs  = coalesce(d.missing, '{}'::text[]),
           submission_id = (select min(s.id) from grn_chaser.stock_submissions s
                             where s.submission_type = 'grn' and s.outlet_id = c.outlet_id and s.business_date = d.last_grn),
           submitted_at  = d.last_grn::timestamp at time zone 'Asia/Kuala_Lumpur',
           uploads_seen  = m.uploads,
           status = case when d.received >= d.n and d.last_grn <= c.business_date then 'on_time'
                         when d.received >= d.n then 'late'
                         when m.uploads >= v_rule.missing_after_uploads or c.business_date < v_today - 7 then 'missing'
                         else 'pending' end,
           checked_at = now()
      from (select c2.id, c2.outlet_id as o_id, c2.business_date as b_date,
                   (select count(distinct (b.imported_at at time zone 'Asia/Kuala_Lumpur')::date)::int
                      from grn_chaser.import_batches b
                     where b.source = 'codemax:grn'
                       and (b.imported_at at time zone 'Asia/Kuala_Lumpur')::date > c2.business_date) as uploads
              from grn_chaser.compliance_checks c2
             where c2.submission_type = 'grn' and c2.business_date between v_from and v_to and c2.status <> 'excused') m
      cross join lateral (
        select count(*)::int as n,
               count(*) filter (where (v_matched ->> (m.id::text || '|' || coalesce(dl.source, ''))) is not null)::int as received,
               array_agg(dl.do_no order by dl.do_no)
                 filter (where (v_matched ->> (m.id::text || '|' || coalesce(dl.source, ''))) is null) as missing,
               max((v_matched ->> (m.id::text || '|' || coalesce(dl.source, '')))::date) as last_grn
          from grn_chaser.deliveries dl
         where dl.outlet_id = m.o_id and dl.delivery_date = m.b_date and grn_chaser.is_shipped(dl.status)) d
     where c.id = m.id and d.n > 0;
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

select grn_chaser.run_compliance(((now() at time zone 'Asia/Kuala_Lumpur')::date - 35), null);

-- 30/9: area manager daily summary (applied as migration grn_area_manager_summary)
alter table grn_chaser.chase_log alter column outlet_id drop not null;
alter table grn_chaser.chase_log drop constraint if exists chase_log_level_check;
alter table grn_chaser.chase_log add constraint chase_log_level_check check (level in ('reminder', 'chase', 'escalation', 'summary'));
drop policy if exists chase_read on grn_chaser.chase_log;
create policy chase_read on grn_chaser.chase_log for select to authenticated
  using (grn_chaser.is_staff() and (public.is_operations_team() or public.has_outlet_access(outlet_id) or recipient_user_id = auth.uid()));
alter table grn_chaser.message_templates drop constraint if exists message_templates_template_key_check;
alter table grn_chaser.message_templates add constraint message_templates_template_key_check check (template_key in ('chase', 'escalation', 'summary'));
insert into grn_chaser.message_templates (template_key, language, title, body) values
  ('summary', 'en', 'GRN summary · {date}', 'Your outlets — missing GRN: {missing}. Not keyed yet: {pending}. Repeat offenders: {offenders}.'),
  ('summary', 'ms', 'Ringkasan GRN · {date}', 'Outlet anda — GRN tiada: {missing}. Belum dimasukkan: {pending}. Pesalah berulang: {offenders}.'),
  ('summary', 'zh', 'GRN 汇总 · {date}', '您的门店 — 缺失 GRN：{missing}。尚未录入：{pending}。屡次违规：{offenders}。'),
  ('summary', 'my', 'GRN အကျဉ်းချုပ် · {date}', 'သင့်ဆိုင်များ — GRN မရှိ: {missing}။ မထည့်ရသေး: {pending}။ ထပ်ခါထပ်ခါ ပျက်ကွက်: {offenders}။')
on conflict (template_key, language) do update set title = excluded.title, body = excluded.body;

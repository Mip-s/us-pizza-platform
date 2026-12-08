-- 30/9: GRN chasing follows the UPLOADS, not the clock. A delivery without a GRN is "not keyed yet" (pending)
-- until GRN reports uploaded on rules.missing_after_uploads (default 3) different days after the delivery still don't
-- have it -> missing. compliance_checks.uploads_seen = those upload days. Each upload day sends one reminder
-- (worker/rules.js). Deliveries older than 7 days are missing outright and never chased.

alter table grn_chaser.rules add column if not exists missing_after_uploads int not null default 3 check (missing_after_uploads between 1 and 10);
alter table grn_chaser.compliance_checks add column if not exists uploads_seen int not null default 0;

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
           uploads_seen  = m.uploads,
           -- no GRN yet: "not keyed yet" (pending) until GRN reports uploaded on missing_after_uploads different
           -- days after the delivery still don't have it; deliveries older than a week are missing outright
           status = case when m.gdate is not null and m.gdate <= c.business_date then 'on_time'
                         when m.gdate is not null then 'late'
                         when m.uploads >= v_rule.missing_after_uploads or c.business_date < v_today - 7 then 'missing'
                         else 'pending' end,
           checked_at = now()
      from (select c2.id, c2.outlet_id as o_id, c2.business_date as b_date, (v_matched ->> c2.id::text)::date as gdate,
                   (select count(distinct (b.imported_at at time zone 'Asia/Kuala_Lumpur')::date)::int
                      from grn_chaser.import_batches b
                     where b.source = 'codemax:grn'
                       and (b.imported_at at time zone 'Asia/Kuala_Lumpur')::date > c2.business_date) as uploads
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



-- chase wording: reminder k of n, and "already keyed? it clears at the next upload"
update grn_chaser.message_templates set title = v.title, body = v.body from (values
  ('chase','en','{type} not keyed — {code} {outlet}','The {type} for the delivery on {date} is not in Codemax yet (reminder {reminder} of {max}). Please key it in. Already keyed? It clears at the next report upload.'),
  ('chase','ms','{type} belum dimasukkan — {code} {outlet}','{type} untuk penghantaran pada {date} belum ada dalam Codemax (peringatan {reminder} daripada {max}). Sila masukkan. Sudah dimasukkan? Ia akan hilang selepas laporan seterusnya dimuat naik.'),
  ('chase','zh','{type}未录入 — {code} {outlet}','{date} 送货的{type}尚未录入 Codemax（第 {reminder}/{max} 次提醒）。请录入。已录入？下次上传报表后会自动清除。'),
  ('chase','my','{type} မထည့်ရသေးပါ — {code} {outlet}','{date} ပို့ဆောင်မှုအတွက် {type} ကို Codemax ထဲ မထည့်ရသေးပါ (သတိပေးချက် {reminder}/{max})။ ထည့်သွင်းပေးပါ။ ထည့်ပြီးပါက နောက်အစီရင်ခံစာ တင်ပြီးနောက် ပျောက်သွားမည်။')
) as v(k, l, title, body)
where template_key = v.k and language = v.l;

select grn_chaser.run_compliance(null, null);

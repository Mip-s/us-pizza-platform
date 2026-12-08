-- 30/9: GRN repeat offender = within the last repeat_window_days (14), by delivery date:
--   misses (late + missing) >= repeat_threshold (3)
--   OR misses >= repeat_pct (50) % of its decided deliveries, with at least repeat_pct_min_misses (2) misses
-- ("3 in 14 days" alone almost never fires: outlets only get ~1.7 warehouse deliveries per 14 days.)
-- Pending ("not keyed yet") and excused checks don't count either way.
-- (repeat_last_deliveries was tried first and is no longer used.)
alter table grn_chaser.rules add column if not exists repeat_last_deliveries int check (repeat_last_deliveries between 1 and 20);
alter table grn_chaser.rules add column if not exists repeat_pct int check (repeat_pct between 1 and 100);
alter table grn_chaser.rules add column if not exists repeat_pct_min_misses int not null default 2 check (repeat_pct_min_misses between 1 and 10);
update grn_chaser.rules set repeat_threshold = 3, repeat_window_days = 14, repeat_pct = 50, repeat_pct_min_misses = 2, updated_at = now()
 where submission_type = 'grn';

create or replace view grn_chaser.outlet_compliance with (security_invoker = true) as
 WITH r AS (
         SELECT rules.submission_type, rules.frequency, rules.repeat_threshold, rules.repeat_window_days,
                rules.repeat_last_deliveries, rules.repeat_pct, rules.repeat_pct_min_misses
           FROM grn_chaser.rules
          WHERE rules.enabled
        ), c AS (
         SELECT c_1.outlet_id, c_1.business_date, c_1.submission_type, c_1.status,
                r.repeat_threshold, r.repeat_window_days,
                c_1.business_date > ((now() AT TIME ZONE 'Asia/Kuala_Lumpur'::text)::date - r.repeat_window_days) AS in_window
           FROM grn_chaser.compliance_checks c_1
             JOIN r USING (submission_type)
          WHERE c_1.business_date >= ((now() AT TIME ZONE 'Asia/Kuala_Lumpur'::text)::date - greatest(30, r.repeat_window_days))
        ), agg AS (
 SELECT o.outlet_id, o.code, o.name, o.region, c.submission_type,
    count(*) FILTER (WHERE c.status = ANY (ARRAY['on_time','late','missing']) AND c.business_date >= ((now() AT TIME ZONE 'Asia/Kuala_Lumpur'::text)::date - 30)) AS expected_30d,
    count(*) FILTER (WHERE c.status = 'on_time' AND c.business_date >= ((now() AT TIME ZONE 'Asia/Kuala_Lumpur'::text)::date - 30)) AS on_time_30d,
    count(*) FILTER (WHERE c.status = 'late' AND c.business_date >= ((now() AT TIME ZONE 'Asia/Kuala_Lumpur'::text)::date - 30)) AS late_30d,
    count(*) FILTER (WHERE c.status = 'missing' AND c.business_date >= ((now() AT TIME ZONE 'Asia/Kuala_Lumpur'::text)::date - 30)) AS missing_30d,
    count(*) FILTER (WHERE c.in_window AND c.status = ANY (ARRAY['late','missing'])) AS misses_w,
    count(*) FILTER (WHERE c.in_window AND c.status = ANY (ARRAY['on_time','late','missing'])) AS decided_w,
    max(c.repeat_threshold) AS repeat_threshold,
    max(c.repeat_window_days) AS repeat_window_days,
    bool_or(c.status = 'missing' AND c.business_date >= ((now() AT TIME ZONE 'Asia/Kuala_Lumpur'::text)::date - 1)) AS missing_now,
    max(c.business_date) FILTER (WHERE c.status = 'on_time') AS last_on_time_date
   FROM c JOIN outlets o ON o.outlet_id = c.outlet_id
  GROUP BY o.outlet_id, o.code, o.name, o.region, c.submission_type
        )
 SELECT a.outlet_id, a.code, a.name, a.region, a.submission_type, a.expected_30d, a.on_time_30d, a.late_30d, a.missing_30d,
    round(100.0 * a.on_time_30d::numeric / NULLIF(a.expected_30d, 0)::numeric, 1) AS compliance_pct_30d,
    a.misses_w AS misses_in_window,
    a.repeat_threshold, a.repeat_window_days,
    (a.misses_w >= a.repeat_threshold
      OR (r.repeat_pct IS NOT NULL AND a.misses_w >= r.repeat_pct_min_misses AND a.misses_w * 100 >= r.repeat_pct * a.decided_w)) AS is_repeat_offender,
    a.missing_now, a.last_on_time_date,
    r.repeat_last_deliveries,
    a.decided_w AS recent_deliveries,
    r.repeat_pct,
    r.repeat_pct_min_misses
   FROM agg a
   JOIN r USING (submission_type);

update grn_chaser.message_templates set body = v.body from (values
  ('escalation','en','{code} {outlet} has not keyed in the {type} for the delivery on {date}. That is {misses} misses in the last {days} days.'),
  ('escalation','ms','{code} {outlet} belum memasukkan {type} untuk penghantaran pada {date}. Ini {misses} kali tertinggal dalam {days} hari lepas.'),
  ('escalation','zh','{code} {outlet} 尚未录入 {date} 送货的{type}。过去 {days} 天内已有 {misses} 次未按时录入。'),
  ('escalation','my','{code} {outlet} သည် {date} ပို့ဆောင်မှုအတွက် {type} ကို မထည့်ရသေးပါ။ ပြီးခဲ့သော {days} ရက်အတွင်း {misses} ကြိမ် ပျက်ကွက်သည်။')
) as v(k, l, body)
where template_key = v.k and language = v.l;

-- 30/9 (later): misses = MISSING only (a late GRN was keyed), and the window = the days the board's 14-day strip
-- shows (up to yesterday). Applied as migration grn_repeat_offender_missing_only — only the two lines differ:
--   in_window: business_date >= today - repeat_window_days AND business_date < today
--   misses_w:  count(*) FILTER (WHERE in_window AND status = 'missing')

-- 30/9: contacts for the board's "Repeat offenders" section (RLS hides other managers' rows, so this reads them as
-- definer, but only for outlets the caller can already see)
create or replace function grn_chaser.outlet_contacts(p_outlet_ids uuid[])
returns table (outlet_id uuid, role text, full_name text, phone text, email text)
language sql stable security definer set search_path = '' as $$
  with visible as (
    select o.outlet_id, o.area_manager_id
      from public.outlets o
     where o.outlet_id = any (p_outlet_ids)
       and (public.is_operations_team() or public.has_outlet_access(o.outlet_id))
  )
  select v.outlet_id, 'outlet_manager', p.full_name, om.phone, coalesce(om.email, u.email::text)
    from visible v
    join public.outlet_managers om on om.outlet_id = v.outlet_id
    left join public.profiles p on p.user_id = om.user_id
    left join auth.users u on u.id = om.user_id
  union all
  select v.outlet_id, 'area_manager', p.full_name, am.phone, coalesce(am.email, u.email::text)
    from visible v
    join public.area_managers am on am.id = v.area_manager_id
    left join public.profiles p on p.user_id = am.user_id
    left join auth.users u on u.id = am.user_id
$$;
revoke all on function grn_chaser.outlet_contacts(uuid[]) from public, anon;
grant execute on function grn_chaser.outlet_contacts(uuid[]) to authenticated;

-- 30/9: the board's day strip shows exactly the repeat window, so the window is capped at a month
alter table grn_chaser.rules drop constraint if exists rules_repeat_window_days_max;
alter table grn_chaser.rules add constraint rules_repeat_window_days_max check (repeat_window_days between 1 and 31);

-- 30/9: saving the rules re-checks everything the board shows (last 35 days), not just the default last week
create or replace function grn_chaser.after_rules_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform grn_chaser.run_compliance(((now() at time zone 'Asia/Kuala_Lumpur')::date - 35), null);
  return null;
end $$;

-- GRN & Stock Chaser: table structure
--   D1 Ingested Stock Submissions  -> import_batches + stock_submissions   (written by the Codemax ingestion, service key)
--   Expected schedule              -> rules (daily stock count on; GRN ready but off)
--   D2 Outlet Master & Language    -> outlet_settings + profiles.preferred_language (set by each user in the hub)
--   D3 Compliance History & Log    -> compliance_checks (one row per outlet / day / type) + chase_log
--   P3 Localisation                -> message_templates (en / ms / zh / my)
--   P2 Compliance check            -> grn_chaser.run_compliance(): builds expected rows, matches submissions,
--                                     marks on_time / late / missing. Runs automatically after every import.
-- Chasing + push (P4) runs in a Worker, like the other engines.

create schema if not exists grn_chaser;

-- ---------------------------------------------------------------- language per user (hub setting)
alter table public.profiles add column if not exists preferred_language text;
alter table public.profiles drop constraint if exists profiles_preferred_language_check;
alter table public.profiles add constraint profiles_preferred_language_check
  check (preferred_language is null or preferred_language in ('en', 'ms', 'zh', 'my'));
comment on column public.profiles.preferred_language is 'en English, ms Bahasa Melayu, zh 中文, my မြန်မာ — chase messages use this; null = outlet default, then English';

-- ---------------------------------------------------------------- expected schedule
create table grn_chaser.rules (
  submission_type   text primary key check (submission_type in ('stock_count', 'grn')),
  label             text not null,
  enabled           boolean not null default true,
  frequency         text not null default 'daily' check (frequency in ('daily')),
  due_offset_days   integer not null default 1 check (due_offset_days between 0 and 7), -- 1 = next day
  due_time          time not null default '10:00',          -- MYT/SGT (both UTC+8)
  repeat_threshold  integer not null default 3 check (repeat_threshold > 0),  -- misses in the window = repeat offender
  repeat_window_days integer not null default 14 check (repeat_window_days between 1 and 90),
  escalate_after_hours integer not null default 4 check (escalate_after_hours >= 0), -- still missing this long after due -> area manager
  updated_at        timestamptz not null default now()
);
insert into grn_chaser.rules (submission_type, label, enabled, due_offset_days, due_time) values
  ('stock_count', 'Daily stock count', true, 1, '10:00'),
  ('grn', 'Goods received (GRN)', false, 1, '10:00');

-- ---------------------------------------------------------------- outlet master (chase settings per outlet)
create table grn_chaser.outlet_settings (
  outlet_id          uuid primary key references public.outlets (outlet_id) on delete cascade,
  is_active          boolean not null default true,     -- false = never chased (e.g. kiosk counted with its parent)
  default_language   text not null default 'en' check (default_language in ('en', 'ms', 'zh', 'my')),
  notes              text,
  updated_at         timestamptz not null default now()
);
insert into grn_chaser.outlet_settings (outlet_id) select outlet_id from public.outlets;

-- days an outlet is closed / exempt (renovation, public holiday closure …): no check expected
create table grn_chaser.outlet_closures (
  outlet_id   uuid not null references public.outlets (outlet_id) on delete cascade,
  closed_on   date not null,
  reason      text,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  primary key (outlet_id, closed_on)
);

-- ---------------------------------------------------------------- D1: ingested submissions
create table grn_chaser.import_batches (
  id           bigint generated always as identity primary key,
  source       text not null default 'codemax',
  file_name    text,
  business_date date,                 -- the trading day the export covers (optional)
  row_count    integer,
  imported_at  timestamptz not null default now(),
  imported_by  text,                  -- script / person name
  notes        text
);

create table grn_chaser.stock_submissions (
  id               bigint generated always as identity primary key,
  outlet_id        uuid not null references public.outlets (outlet_id),
  submission_type  text not null check (submission_type in ('stock_count', 'grn')),
  business_date    date not null,     -- trading day the count / delivery belongs to
  codemax_ref      text not null,     -- Codemax document number (dedupe key)
  submitted_at     timestamptz,       -- when it was keyed in Codemax (if the export has it)
  submitted_by     text,
  item_count       integer,
  total_value      numeric(14, 2),
  supplier         text,              -- GRN only
  batch_id         bigint references grn_chaser.import_batches (id) on delete set null,
  raw              jsonb,             -- original export row, for checking
  ingested_at      timestamptz not null default now(),
  unique (outlet_id, submission_type, codemax_ref)
);
create index on grn_chaser.stock_submissions (outlet_id, submission_type, business_date);

-- ---------------------------------------------------------------- D3: compliance history
create table grn_chaser.compliance_checks (
  id               bigint generated always as identity primary key,
  outlet_id        uuid not null references public.outlets (outlet_id) on delete cascade,
  business_date    date not null,
  submission_type  text not null references grn_chaser.rules (submission_type),
  due_at           timestamptz not null,
  status           text not null default 'pending'
                   check (status in ('pending', 'on_time', 'late', 'missing', 'excused')),
  submission_id    bigint references grn_chaser.stock_submissions (id) on delete set null,
  submitted_at     timestamptz,
  chase_count      integer not null default 0,
  last_chased_at   timestamptz,
  escalated_at     timestamptz,        -- sent to area manager / HOD
  excused_by       uuid references auth.users (id) on delete set null,
  excuse_reason    text,
  checked_at       timestamptz not null default now(),
  unique (outlet_id, business_date, submission_type)
);
create index compliance_open_idx on grn_chaser.compliance_checks (due_at) where status in ('pending', 'missing');
create index on grn_chaser.compliance_checks (business_date);

-- every message sent (P4 dispatch log)
create table grn_chaser.chase_log (
  id                bigint generated always as identity primary key,
  check_id          bigint references grn_chaser.compliance_checks (id) on delete cascade,
  outlet_id         uuid not null references public.outlets (outlet_id) on delete cascade,
  level             text not null check (level in ('reminder', 'chase', 'escalation')),
  channel           text not null default 'push' check (channel in ('push')),
  recipient_user_id uuid references auth.users (id) on delete set null,
  recipient_role    text,
  language          text not null check (language in ('en', 'ms', 'zh', 'my')),
  title             text not null,
  body              text not null,
  delivered         boolean,
  error             text,
  sent_at           timestamptz not null default now()
);
create index on grn_chaser.chase_log (outlet_id, sent_at desc);

-- ---------------------------------------------------------------- P3: message templates
-- Placeholders: {outlet} {code} {date} {type} {due} {misses} {days}
create table grn_chaser.message_templates (
  template_key text not null check (template_key in ('chase', 'escalation')),
  language     text not null check (language in ('en', 'ms', 'zh', 'my')),
  title        text not null,
  body         text not null,
  updated_at   timestamptz not null default now(),
  primary key (template_key, language)
);
insert into grn_chaser.message_templates (template_key, language, title, body) values
  ('chase', 'en', '{type} missing — {code} {outlet}',
   'The {type} for {date} has not been keyed into Codemax. It was due {due}. Please key it in now.'),
  ('chase', 'ms', '{type} belum dimasukkan — {code} {outlet}',
   '{type} untuk {date} belum dimasukkan ke dalam Codemax. Tarikh akhir: {due}. Sila masukkan sekarang.'),
  ('chase', 'zh', '{type}未录入 — {code} {outlet}',
   '{date} 的{type}尚未录入 Codemax，截止时间为 {due}。请立即录入。'),
  ('chase', 'my', '{type} မထည့်ရသေးပါ — {code} {outlet}',
   '{date} အတွက် {type} ကို Codemax ထဲသို့ မထည့်ရသေးပါ။ နောက်ဆုံးအချိန် {due} ဖြစ်သည်။ ယခုပင် ထည့်သွင်းပေးပါ။'),
  ('escalation', 'en', 'Repeat miss: {code} {outlet}',
   '{code} {outlet} has not keyed in the {type} for {date}. That is {misses} misses in the last {days} days.'),
  ('escalation', 'ms', 'Kerap tertinggal: {code} {outlet}',
   '{code} {outlet} belum memasukkan {type} untuk {date}. Ini kali ke-{misses} dalam {days} hari lepas.'),
  ('escalation', 'zh', '多次未录入：{code} {outlet}',
   '{code} {outlet} 尚未录入 {date} 的{type}。这是过去 {days} 天内第 {misses} 次未按时录入。'),
  ('escalation', 'my', 'ထပ်ခါထပ်ခါ မထည့်ပါ — {code} {outlet}',
   '{code} {outlet} သည် {date} အတွက် {type} ကို မထည့်ရသေးပါ။ ပြီးခဲ့သော {days} ရက်အတွင်း {misses} ကြိမ်မြောက် ဖြစ်သည်။');

-- type labels per language (used for {type})
create table grn_chaser.type_labels (
  submission_type text not null references grn_chaser.rules (submission_type),
  language        text not null check (language in ('en', 'ms', 'zh', 'my')),
  label           text not null,
  primary key (submission_type, language)
);
insert into grn_chaser.type_labels values
  ('stock_count', 'en', 'Daily stock count'), ('stock_count', 'ms', 'Kiraan stok harian'),
  ('stock_count', 'zh', '每日盘点'),          ('stock_count', 'my', 'နေ့စဉ် စတော့ရေတွက်ခြင်း'),
  ('grn', 'en', 'GRN'), ('grn', 'ms', 'GRN (penerimaan barang)'), ('grn', 'zh', '收货单 (GRN)'), ('grn', 'my', 'GRN (ပစ္စည်းလက်ခံ)');

-- ---------------------------------------------------------------- P2: compliance check
-- Builds the expected rows for p_from..p_to (default: the last 7 trading days up to yesterday + today),
-- then matches submissions: on_time (keyed by due), late (after due), missing (none and past due), pending.
-- Excused rows are left alone. Safe to run any number of times.
create or replace function grn_chaser.run_compliance(p_from date default null, p_to date default null)
returns table (business_date date, on_time int, late int, missing int, pending int, excused int)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column   -- output columns share names with table columns
declare
  v_today date := (now() at time zone 'Asia/Kuala_Lumpur')::date;
  v_from  date := coalesce(p_from, v_today - 7);
  v_to    date := coalesce(p_to, v_today);
begin
  -- 1) expected: every active outlet x every enabled daily rule x each day (not closed)
  insert into grn_chaser.compliance_checks (outlet_id, business_date, submission_type, due_at)
  select o.outlet_id, d::date, r.submission_type,
         ((d::date + r.due_offset_days) + r.due_time) at time zone 'Asia/Kuala_Lumpur'
    from public.outlets o
    left join grn_chaser.outlet_settings s on s.outlet_id = o.outlet_id
    cross join grn_chaser.rules r
    cross join generate_series(v_from, v_to, interval '1 day') d
   where coalesce(s.is_active, true) and r.enabled and r.frequency = 'daily'
     and not exists (select 1 from grn_chaser.outlet_closures c where c.outlet_id = o.outlet_id and c.closed_on = d::date)
  on conflict (outlet_id, business_date, submission_type) do nothing;

  -- a day marked closed after the fact: drop its open check
  delete from grn_chaser.compliance_checks c
   using grn_chaser.outlet_closures x
   where x.outlet_id = c.outlet_id and x.closed_on = c.business_date
     and c.status in ('pending', 'missing') and c.chase_count = 0;

  -- 2) match the earliest submission for that outlet / day / type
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
        left join lateral (
          select s.* from grn_chaser.stock_submissions s
           where s.outlet_id = c2.outlet_id and s.submission_type = c2.submission_type
             and s.business_date = c2.business_date
           order by coalesce(s.submitted_at, s.ingested_at)
           limit 1) s on true
       where c2.business_date between v_from and v_to and c2.status <> 'excused'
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

-- Re-check automatically whenever the ingestion loads submissions (once per INSERT statement)
create or replace function grn_chaser.after_import() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_from date; v_to date;
begin
  select min(n.business_date), max(n.business_date) into v_from, v_to from new_rows n;
  if v_from is not null then
    perform grn_chaser.run_compliance(least(v_from, (now() at time zone 'Asia/Kuala_Lumpur')::date - 7),
                                      greatest(v_to, (now() at time zone 'Asia/Kuala_Lumpur')::date));
  end if;
  return null;
end $$;
create trigger after_import after insert on grn_chaser.stock_submissions
  referencing new table as new_rows for each statement execute function grn_chaser.after_import();

-- Ops / area manager: excuse a miss (e.g. system down, outlet closed that day)
create or replace function grn_chaser.excuse_check(p_check_id bigint, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  select * into c from grn_chaser.compliance_checks where id = p_check_id;
  if c is null then raise exception 'not found'; end if;
  if not (public.is_operations_team()
          or ((select role from public.profiles where user_id = auth.uid()) = 'area_manager' and public.has_outlet_access(c.outlet_id))) then
    raise exception 'Only operations or the area manager can excuse a missed count.';
  end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'Give a reason.'; end if;
  update grn_chaser.compliance_checks
     set status = 'excused', excused_by = auth.uid(), excuse_reason = btrim(p_reason), checked_at = now()
   where id = p_check_id;
end $$;

-- ---------------------------------------------------------------- views for the board
-- Per outlet: last 30 days compliance + misses in the repeat window (repeat offender flag)
create or replace view grn_chaser.outlet_compliance with (security_invoker = true) as
with r as (select * from grn_chaser.rules where enabled),
c as (
  select c.*, r.repeat_threshold, r.repeat_window_days
    from grn_chaser.compliance_checks c join r using (submission_type)
   where c.business_date >= (now() at time zone 'Asia/Kuala_Lumpur')::date - 30
)
select o.outlet_id, o.code, o.name, o.region, c.submission_type,
       count(*) filter (where c.status in ('on_time', 'late', 'missing'))                         as expected_30d,
       count(*) filter (where c.status = 'on_time')                                                as on_time_30d,
       count(*) filter (where c.status = 'late')                                                   as late_30d,
       count(*) filter (where c.status = 'missing')                                                as missing_30d,
       round(100.0 * count(*) filter (where c.status = 'on_time')
             / nullif(count(*) filter (where c.status in ('on_time', 'late', 'missing')), 0), 1)  as compliance_pct_30d,
       count(*) filter (where c.status in ('late', 'missing')
                          and c.business_date > (now() at time zone 'Asia/Kuala_Lumpur')::date - c.repeat_window_days) as misses_in_window,
       max(c.repeat_threshold)                                                                     as repeat_threshold,
       max(c.repeat_window_days)                                                                   as repeat_window_days,
       count(*) filter (where c.status in ('late', 'missing')
                          and c.business_date > (now() at time zone 'Asia/Kuala_Lumpur')::date - c.repeat_window_days)
         >= max(c.repeat_threshold)                                                                as is_repeat_offender,
       bool_or(c.status = 'missing' and c.business_date >= (now() at time zone 'Asia/Kuala_Lumpur')::date - 1) as missing_now,
       max(c.business_date) filter (where c.status = 'on_time')                                    as last_on_time_date
  from c join public.outlets o on o.outlet_id = c.outlet_id
 group by o.outlet_id, o.code, o.name, o.region, c.submission_type;

-- ---------------------------------------------------------------- access
grant usage on schema grn_chaser to authenticated, service_role;
grant all on all tables in schema grn_chaser to service_role;
grant all on all sequences in schema grn_chaser to service_role;
grant select on all tables in schema grn_chaser to authenticated;
grant insert, delete on grn_chaser.outlet_closures to authenticated;
grant update on grn_chaser.rules, grn_chaser.outlet_settings, grn_chaser.message_templates, grn_chaser.type_labels to authenticated;
revoke all on function grn_chaser.run_compliance(date, date) from public, anon, authenticated;
grant execute on function grn_chaser.run_compliance(date, date) to service_role;
revoke all on function grn_chaser.excuse_check(bigint, text) from public, anon;
grant execute on function grn_chaser.excuse_check(bigint, text) to authenticated;

alter table grn_chaser.rules              enable row level security;
alter table grn_chaser.outlet_settings    enable row level security;
alter table grn_chaser.outlet_closures    enable row level security;
alter table grn_chaser.import_batches     enable row level security;
alter table grn_chaser.stock_submissions  enable row level security;
alter table grn_chaser.compliance_checks  enable row level security;
alter table grn_chaser.chase_log          enable row level security;
alter table grn_chaser.message_templates  enable row level security;
alter table grn_chaser.type_labels        enable row level security;

-- who uses this engine: operations + outlet / area managers (not customer service / technicians)
create or replace function grn_chaser.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where user_id = auth.uid()
                  and role in ('operations_team', 'area_manager', 'outlet_manager'))
$$;
revoke all on function grn_chaser.is_staff() from public, anon;
grant execute on function grn_chaser.is_staff() to authenticated;

create policy rules_read      on grn_chaser.rules for select to authenticated using (grn_chaser.is_staff());
create policy rules_ops       on grn_chaser.rules for update to authenticated using (public.is_operations_team()) with check (public.is_operations_team());
create policy templates_read  on grn_chaser.message_templates for select to authenticated using (grn_chaser.is_staff());
create policy templates_ops   on grn_chaser.message_templates for update to authenticated using (public.is_operations_team()) with check (public.is_operations_team());
create policy labels_read     on grn_chaser.type_labels for select to authenticated using (grn_chaser.is_staff());
create policy labels_ops      on grn_chaser.type_labels for update to authenticated using (public.is_operations_team()) with check (public.is_operations_team());
create policy batches_ops     on grn_chaser.import_batches for select to authenticated using (public.is_operations_team());

create policy settings_read   on grn_chaser.outlet_settings for select to authenticated
  using (grn_chaser.is_staff() and (public.is_operations_team() or public.has_outlet_access(outlet_id)));
create policy settings_ops    on grn_chaser.outlet_settings for update to authenticated
  using (public.is_operations_team()) with check (public.is_operations_team());

create policy closures_read   on grn_chaser.outlet_closures for select to authenticated
  using (grn_chaser.is_staff() and (public.is_operations_team() or public.has_outlet_access(outlet_id)));
create policy closures_write  on grn_chaser.outlet_closures for insert to authenticated
  with check (public.is_operations_team()
              or ((select role from public.profiles where user_id = auth.uid()) = 'area_manager' and public.has_outlet_access(outlet_id)));
create policy closures_delete on grn_chaser.outlet_closures for delete to authenticated
  using (public.is_operations_team()
         or ((select role from public.profiles where user_id = auth.uid()) = 'area_manager' and public.has_outlet_access(outlet_id)));

create policy submissions_read on grn_chaser.stock_submissions for select to authenticated
  using (grn_chaser.is_staff() and (public.is_operations_team() or public.has_outlet_access(outlet_id)));
create policy checks_read      on grn_chaser.compliance_checks for select to authenticated
  using (grn_chaser.is_staff() and (public.is_operations_team() or public.has_outlet_access(outlet_id)));
create policy chase_read       on grn_chaser.chase_log for select to authenticated
  using (grn_chaser.is_staff() and (public.is_operations_team() or public.has_outlet_access(outlet_id)));

-- users set their own language (hub setting). A function, not an update policy on profiles:
-- an "update own row" policy would also let people change their own role.
create or replace function public.set_my_language(p_language text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_language is not null and p_language not in ('en', 'ms', 'zh', 'my') then
    raise exception 'Unknown language %', p_language;
  end if;
  update public.profiles set preferred_language = p_language where user_id = auth.uid();
end $$;
revoke all on function public.set_my_language(text) from public, anon;
grant execute on function public.set_my_language(text) to authenticated;

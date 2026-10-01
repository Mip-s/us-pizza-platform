-- 1/10: "Keyed after missing". A GRN keyed AFTER its delivery was marked missing (later than the late window) used to
-- never match, so the delivery stayed missing forever (and that stray GRN could get matched to a newer delivery).
-- Now a 3rd matching pass (after the normal same-day / late-window passes) gives still-unmatched deliveries whose late
-- window is over the earliest unused GRN day from (D + match_after_days, D + 14] -> status 'keyed_after_missing'
-- (newest deliveries first, so a very late GRN goes to the nearest earlier delivery, not the oldest).
-- It is no longer chased, but it still counts as a MISS for repeat offenders (and is not on time).
-- Written as in-place edits of the live run_compliance (009) and outlet_compliance view, so nothing else changes.

alter table grn_chaser.compliance_checks drop constraint if exists compliance_checks_status_check;
alter table grn_chaser.compliance_checks add constraint compliance_checks_status_check
  check (status in ('pending', 'on_time', 'late', 'missing', 'excused', 'keyed_after_missing'));

do $mig$
declare
  d text := pg_get_functiondef('grn_chaser.run_compliance'::regproc);
  edits text[][] := array[
    -- declare + reset the late-match map
    array[$a$  v_matched jsonb;$a$, $a$  v_matched jsonb;
  v_late    jsonb;$a$],
    array[$a$    v_matched := '{}'::jsonb;$a$, $a$    v_matched := '{}'::jsonb;
    v_late := '{}'::jsonb;$a$],
    -- pass 3 right after the two normal passes
    array[$a$      end loop;
    end loop;
$a$, $a$      end loop;
    end loop;
    -- pass 3: keyed after missing (late window over, GRN keyed up to 14 days after the delivery)
    for v_unit in
      select c.id, c.outlet_id, c.business_date, u.source,
             upper(coalesce(ds.grn_supplier, v_rule.grn_supplier)) as supplier
        from grn_chaser.compliance_checks c
        join (select distinct dl.outlet_id, dl.delivery_date, coalesce(dl.source, '') as source
                from grn_chaser.deliveries dl where grn_chaser.is_shipped(dl.status)) u
          on u.outlet_id = c.outlet_id and u.delivery_date = c.business_date
        left join grn_chaser.delivery_sources ds on ds.source = u.source
       where c.submission_type = 'grn' and c.business_date between v_from - 7 and v_to
         and c.business_date + v_rule.match_after_days < v_today
       order by c.outlet_id, c.business_date desc, u.source  -- newest first: a very late GRN belongs to the nearest earlier delivery
    loop
      continue when v_matched ? (v_unit.id::text || '|' || v_unit.source);
      select g.grn_date into v_gdate
        from (select distinct s.business_date as grn_date
                from grn_chaser.stock_submissions s
               where s.submission_type = 'grn' and s.outlet_id = v_unit.outlet_id
                 and upper(coalesce(s.supplier, '')) like '%' || v_unit.supplier || '%'
                 and s.business_date > v_unit.business_date + v_rule.match_after_days
                 and s.business_date <= v_unit.business_date + 14
                 and not ((s.outlet_id::text || '|' || v_unit.supplier || '|' || s.business_date::text) = any (v_used))) g
       order by g.grn_date
       limit 1;
      if found then
        v_used := v_used || (v_unit.outlet_id::text || '|' || v_unit.supplier || '|' || v_gdate::text);
        v_late := v_late || jsonb_build_object(v_unit.id::text || '|' || v_unit.source, v_gdate);
      end if;
    end loop;
$a$],
    array[$a$s.business_date = d.last_grn)$a$, $a$s.business_date = greatest(d.last_grn, d.last_late))$a$],
    array[$a$received_docs = d.received,$a$, $a$received_docs = d.received + d.late_received,$a$],
    array[$a$submitted_at  = d.last_grn::timestamp$a$, $a$submitted_at  = greatest(d.last_grn, d.last_late)::timestamp$a$],
    array[$a$when d.received >= d.n then 'late'$a$, $a$when d.received >= d.n then 'late'
                         when d.received + d.late_received >= d.n then 'keyed_after_missing'$a$],
    array[$a$is null) as missing,$a$, $a$is null and (v_late ->> (m.id::text || '|' || coalesce(dl.source, ''))) is null) as missing,$a$],
    array[$a$::date) as last_grn$a$, $a$::date) as last_grn,
               count(*) filter (where (v_late ->> (m.id::text || '|' || coalesce(dl.source, ''))) is not null)::int as late_received,
               max((v_late ->> (m.id::text || '|' || coalesce(dl.source, '')))::date) as last_late$a$]
  ];
  i int;
  vdef text := pg_get_viewdef('grn_chaser.outlet_compliance'::regclass);
begin
  for i in 1..array_length(edits, 1) loop
    if (length(d) - length(replace(d, edits[i][1], ''))) / length(edits[i][1]) <> 1 then
      raise exception 'run_compliance anchor % not found exactly once: %', i, edits[i][1];
    end if;
    d := replace(d, edits[i][1], edits[i][2]);
  end loop;
  execute d;

  -- repeat offenders + 30-day stats: keyed-after-missing is a decided delivery and a miss
  if position($v$ARRAY['on_time'::text, 'late'::text, 'missing'::text]$v$ in vdef) = 0
     or position($v$(c.in_window AND (c.status = 'missing'::text))$v$ in vdef) = 0 then
    raise exception 'outlet_compliance anchors not found';
  end if;
  vdef := replace(vdef, $v$ARRAY['on_time'::text, 'late'::text, 'missing'::text]$v$,
                        $v$ARRAY['on_time'::text, 'late'::text, 'missing'::text, 'keyed_after_missing'::text]$v$);
  vdef := replace(vdef, $v$(c.in_window AND (c.status = 'missing'::text))$v$,
                        $v$(c.in_window AND (c.status = ANY (ARRAY['missing'::text, 'keyed_after_missing'::text])))$v$);
  execute 'create or replace view grn_chaser.outlet_compliance with (security_invoker = true) as ' || vdef;
end $mig$;

select grn_chaser.run_compliance(((now() at time zone 'Asia/Kuala_Lumpur')::date - 35), null);

-- 23/11: "Clear uploaded data" on the hub can remove just some days (and optionally one outlet) instead of everything.
-- Removes the POs (and their GRN links) whose due day (po_due = delivery date, else PO date + rule) falls in the range,
-- and the checks for those days (chase_log cascades). Rules, templates and outlet settings are kept; import_batches
-- history stays. run_compliance() rebuilds the checks of any day that still has POs.
create or replace function grn_chaser.clear_po_range(p_from date, p_to date, p_outlet uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_pos int; v_grns int; v_checks int; v_messages int;
begin
  if not public.is_operations_team() then
    raise exception 'only the operations team can clear the data' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'choose a date range' using errcode = '22023';
  end if;

  select count(*) into v_messages from grn_chaser.chase_log l
    join grn_chaser.compliance_checks c on c.id = l.check_id
   where c.business_date between p_from and p_to and (p_outlet is null or c.outlet_id = p_outlet);

  with gone as (
    select outlet_id, po_no from grn_chaser.purchase_orders po
     where grn_chaser.po_due(po.po_date, po.delivery_date) between p_from and p_to
       and (p_outlet is null or po.outlet_id = p_outlet)
  ), g as (
    delete from grn_chaser.po_grns pg using gone
     where pg.outlet_id = gone.outlet_id and pg.po_no = gone.po_no returning 1
  ) select count(*) into v_grns from g;

  with p as (
    delete from grn_chaser.purchase_orders po
     where grn_chaser.po_due(po.po_date, po.delivery_date) between p_from and p_to
       and (p_outlet is null or po.outlet_id = p_outlet) returning 1
  ) select count(*) into v_pos from p;

  with c as (
    delete from grn_chaser.compliance_checks c
     where c.business_date between p_from and p_to and (p_outlet is null or c.outlet_id = p_outlet) returning 1
  ) select count(*) into v_checks from c;

  return jsonb_build_object('pos', v_pos, 'grns', v_grns, 'checks', v_checks, 'messages', v_messages);
end $$;
revoke execute on function grn_chaser.clear_po_range(date, date, uuid) from public, anon;
grant execute on function grn_chaser.clear_po_range(date, date, uuid) to authenticated;

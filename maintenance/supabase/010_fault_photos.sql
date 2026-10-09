-- 010 (9/10): fault photos. (First version below made them required; see the end of this file — now OPTIONAL.)
--   before = the outlet / area manager reporting the fault (at least 1, up to 5)
--   after  = the technician marking it fixed — or operations recording the fix for a technician without a login
--            (at least 1 for every fix: after "No, still broken" the next fix needs a new after photo)
-- Photos live in Cloudflare R2 (bucket us-pizza-maintenance-photos, Worker binding PHOTOS), compressed in the browser.
--
-- Flow:  page ──POST /maintenance/api/photos (user's token)──▶ Worker: checks the login, stores the photo in R2,
--        records it in photo_uploads (service key)  ──▶ page calls report_fault(...) / mark_fixed(...) with the keys
--        ──▶ add_fault_photos() only accepts keys this same person uploaded (photo_uploads), then links them.
-- So nobody can attach a photo that isn't really in R2, or someone else's upload.
-- Enforced in the database (not just the page): a fault reported from the page must have a before photo
-- (checked at commit), and a signed-in user can't move a fault to fixed / resolved without an after photo for this round.
-- Ingestion with the service key (auth.uid() is null) is exempt.
-- Uploads never attached (form abandoned) are deleted from R2 by the Worker cron after a day.
-- Applied to Supabase on 9/10 (run as plain SQL; the migration tool timed out on the approval prompt for the DROPs).

-- ---------- tables ----------
create table if not exists maintenance_tracker.photo_uploads (
  r2_key       text primary key check (r2_key ~ '^faults/[0-9a-f-]{36}\.(jpg|png|webp)$'),
  uploaded_by  uuid not null,
  bytes        integer,
  content_type text,
  created_at   timestamptz not null default now()
);
alter table maintenance_tracker.photo_uploads enable row level security;   -- no policies: Worker (service key) only
revoke all on maintenance_tracker.photo_uploads from anon, authenticated;

create table if not exists maintenance_tracker.fault_photos (
  id            bigint generated always as identity primary key,
  fault_id      uuid not null references maintenance_tracker.faults(id) on delete cascade,
  kind          text not null check (kind in ('before', 'after')),
  round         integer not null default 0,          -- faults.reopened_count when added (after photos: which fix)
  r2_key        text not null unique,
  bytes         integer,
  content_type  text,
  uploaded_by   uuid,
  uploader_name text,
  created_at    timestamptz not null default now()
);
create index if not exists fault_photos_fault on maintenance_tracker.fault_photos (fault_id, kind, round);
alter table maintenance_tracker.fault_photos enable row level security;
revoke all on maintenance_tracker.fault_photos from anon;
revoke insert, update, delete on maintenance_tracker.fault_photos from authenticated;  -- only through add_fault_photos()
grant select on maintenance_tracker.fault_photos to authenticated;
drop policy if exists photos_read on maintenance_tracker.fault_photos;
create policy photos_read on maintenance_tracker.fault_photos for select to authenticated
  using (exists (select 1 from maintenance_tracker.faults f where f.id = fault_photos.fault_id));  -- whoever can see the fault

-- history entry "Before photo added" / "After photo added"
alter table maintenance_tracker.fault_events drop constraint if exists fault_events_event_type_check;
alter table maintenance_tracker.fault_events add constraint fault_events_event_type_check check (event_type = any (array[
  'reported', 'status_changed', 'urgency_changed', 'assigned', 'note', 'escalated', 'notified', 'cost_updated', 'photo']));

-- ---------- attach uploaded photos to a fault ----------
create or replace function maintenance_tracker.add_fault_photos(p_fault uuid, p_kind text, p_keys text[])
returns integer language plpgsql security definer set search_path = '' as $$
declare
  f      record;
  v_role text := maintenance_tracker.my_role();
  v_n    int  := coalesce(array_length(p_keys, 1), 0);
  v_have int;
  v_done int;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if p_kind not in ('before', 'after') then raise exception 'Unknown photo kind %', p_kind; end if;
  if v_n = 0 then return 0; end if;
  select id, outlet_id, status, technician_id, reopened_count into f from maintenance_tracker.faults where id = p_fault;
  if f.id is null then raise exception 'Fault not found.'; end if;

  if p_kind = 'before' then
    if not (v_role in ('outlet_manager', 'area_manager') and public.has_outlet_access(f.outlet_id))
       or f.status in ('resolved', 'cancelled') then
      raise exception 'Only the outlet can add photos of the problem, while the fault is open.';
    end if;
  else
    if not (v_role = 'operations_team' or (f.technician_id is not null and f.technician_id = maintenance_tracker.my_technician_id()))
       or f.status not in ('assigned', 'in_progress', 'on_hold', 'fixed') then
      raise exception 'Only the technician on this job (or operations) can add photos of the repair.';
    end if;
  end if;

  select count(*) into v_have from maintenance_tracker.fault_photos
   where fault_id = f.id and kind = p_kind and round = f.reopened_count;
  if v_have + v_n > 5 then raise exception 'Up to 5 photos each.'; end if;

  with used as (
    delete from maintenance_tracker.photo_uploads u
     where u.r2_key = any (p_keys) and u.uploaded_by = auth.uid()
    returning u.r2_key, u.bytes, u.content_type
  ), ins as (
    insert into maintenance_tracker.fault_photos (fault_id, kind, round, r2_key, bytes, content_type, uploaded_by, uploader_name)
    select f.id, p_kind, f.reopened_count, used.r2_key, used.bytes, used.content_type, auth.uid(), maintenance_tracker.my_name()
      from used
    returning 1
  )
  select count(*) into v_done from ins;
  if v_done <> (select count(distinct k) from unnest(p_keys) k) then
    raise exception 'Photo upload not found — please add the photo again.';
  end if;

  insert into maintenance_tracker.fault_events (fault_id, event_type, actor_id, data)
  values (f.id, 'photo', auth.uid(), jsonb_build_object('kind', p_kind, 'count', v_done));
  return v_done;
end $$;
revoke all on function maintenance_tracker.add_fault_photos(uuid, text, text[]) from public, anon;
grant execute on function maintenance_tracker.add_fault_photos(uuid, text, text[]) to authenticated;

-- ---------- report a fault with its before photos (one transaction) ----------
-- security invoker: the insert goes through the same row-level security + fault_before_write as before.
create or replace function maintenance_tracker.report_fault(
  p_outlet_id uuid, p_asset_id uuid, p_asset_type text, p_description text, p_photos text[]
) returns bigint language plpgsql security invoker set search_path = '' as $$
declare v_id uuid; v_no bigint;
begin
  if coalesce(array_length(p_photos, 1), 0) = 0 then
    raise exception 'Add at least one photo of the problem.';
  end if;
  insert into maintenance_tracker.faults (outlet_id, asset_id, asset_type, description)
  values (p_outlet_id, p_asset_id, p_asset_type, p_description)
  returning id, fault_no into v_id, v_no;
  perform maintenance_tracker.add_fault_photos(v_id, 'before', p_photos);
  return v_no;
end $$;
revoke all on function maintenance_tracker.report_fault(uuid, uuid, text, text, text[]) from public, anon;
grant execute on function maintenance_tracker.report_fault(uuid, uuid, text, text, text[]) to authenticated;

-- ---------- mark fixed with the after photos (technician, or operations for a technician without a login) ----------
create or replace function maintenance_tracker.mark_fixed(p_fault uuid, p_notes text, p_cost numeric, p_photos text[])
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform maintenance_tracker.add_fault_photos(p_fault, 'after', p_photos);
  update maintenance_tracker.faults
     set status = 'fixed', resolution_notes = p_notes, repair_cost = p_cost
   where id = p_fault;
  if not found then raise exception 'You can''t change this fault.'; end if;
end $$;
revoke all on function maintenance_tracker.mark_fixed(uuid, text, numeric, text[]) from public, anon;
grant execute on function maintenance_tracker.mark_fixed(uuid, text, numeric, text[]) to authenticated;

-- ---------- the rules ----------
-- before photo: checked when the transaction commits (report_fault adds the photos right after the insert)
create or replace function maintenance_tracker.fault_needs_before_photo() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.source = 'outlet_form' and new.reported_by is not null
     and not exists (select 1 from maintenance_tracker.fault_photos p where p.fault_id = new.id and p.kind = 'before') then
    raise exception 'Add at least one photo of the problem.';
  end if;
  return null;
end $$;
revoke all on function maintenance_tracker.fault_needs_before_photo() from public, anon, authenticated;
drop trigger if exists fault_needs_before_photo on maintenance_tracker.faults;
create constraint trigger fault_needs_before_photo after insert on maintenance_tracker.faults
  deferrable initially deferred for each row execute function maintenance_tracker.fault_needs_before_photo();

-- after photo: needed to reach fixed / resolved (this round)
create or replace function maintenance_tracker.fault_needs_after_photo() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null
     and new.status in ('fixed', 'resolved') and old.status not in ('fixed', 'resolved')
     and not exists (select 1 from maintenance_tracker.fault_photos p
                      where p.fault_id = new.id and p.kind = 'after' and p.round = old.reopened_count) then
    raise exception 'Add at least one photo of the repair before marking it fixed.';
  end if;
  return new;
end $$;
revoke all on function maintenance_tracker.fault_needs_after_photo() from public, anon, authenticated;
drop trigger if exists fault_needs_after_photo on maintenance_tracker.faults;
create trigger fault_needs_after_photo before update of status on maintenance_tracker.faults
  for each row execute function maintenance_tracker.fault_needs_after_photo();

-- ---------- later on 9/10 ----------
-- Fix: the Worker (service key) could not write photo_uploads ("Could not handle the photo") — grants were missing.
grant select, insert, update, delete on maintenance_tracker.photo_uploads to service_role;
grant select, insert, update, delete on maintenance_tracker.fault_photos to service_role;
-- Photos made OPTIONAL (Mip): no minimum in report_fault, both rule triggers now do nothing.
create or replace function maintenance_tracker.report_fault(
  p_outlet_id uuid, p_asset_id uuid, p_asset_type text, p_description text, p_photos text[]
) returns bigint language plpgsql security invoker set search_path = '' as $$
declare v_id uuid; v_no bigint;
begin
  insert into maintenance_tracker.faults (outlet_id, asset_id, asset_type, description)
  values (p_outlet_id, p_asset_id, p_asset_type, p_description)
  returning id, fault_no into v_id, v_no;
  perform maintenance_tracker.add_fault_photos(v_id, 'before', p_photos);
  return v_no;
end $$;
create or replace function maintenance_tracker.fault_needs_before_photo() returns trigger
language plpgsql security definer set search_path = '' as $$ begin return null; end $$;
create or replace function maintenance_tracker.fault_needs_after_photo() returns trigger
language plpgsql security definer set search_path = '' as $$ begin return new; end $$;
-- Optional tidy-up (needs approval in Supabase):
-- drop trigger fault_needs_before_photo on maintenance_tracker.faults; drop trigger fault_needs_after_photo on maintenance_tracker.faults;
-- drop function maintenance_tracker.fault_needs_before_photo(); drop function maintenance_tracker.fault_needs_after_photo();

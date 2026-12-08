-- 019 · Cancelled POs are detected the same way in the database and on the board (12/10).
-- A PO is cancelled when its Codemax status STARTS with "cancel" (any case, spaces trimmed), e.g. CANCELLED.
-- The board's upload preview (src/importers.js isCancelled) uses the same rule; it used to count "cancel" anywhere.
-- Applied to Supabase on 12/10 (migration grn_po_cancelled_trim). Safe to run more than once.

create or replace function grn_chaser.po_cancelled(p_status text)
 returns boolean
 language sql
 immutable
 set search_path to ''
as $function$
  select upper(btrim(coalesce(p_status, ''))) like 'CANCEL%'
$function$;

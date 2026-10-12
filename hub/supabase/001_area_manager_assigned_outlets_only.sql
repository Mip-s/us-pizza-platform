-- 12/10: area managers only see the outlets assigned to them (outlets.area_manager_id),
-- matching the hub's User admin page. Removes the old region-wide match from has_outlet_access.
-- (Applied to Supabase on 12/10 as migration has_outlet_access_assigned_only.)
CREATE OR REPLACE FUNCTION public.has_outlet_access(target_outlet_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    -- Outlet manager of this outlet
    SELECT 1 FROM outlet_managers
    WHERE user_id = auth.uid() AND outlet_id = target_outlet_id
    UNION ALL
    -- Area manager assigned to this outlet
    SELECT 1 FROM area_managers am
    JOIN outlets o ON o.area_manager_id = am.id
    WHERE am.user_id = auth.uid() AND o.outlet_id = target_outlet_id
  );
$function$;

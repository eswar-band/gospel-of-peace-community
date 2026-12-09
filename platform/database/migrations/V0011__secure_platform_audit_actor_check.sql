-- V0011: evaluate platform audit actors through a narrowly scoped definer function.
-- The function only answers whether an ID has the immutable platform role;
-- callers cannot modify role assignments and PUBLIC receives no execute grant.
CREATE OR REPLACE FUNCTION public.is_platform_super_admin(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.platform_user_roles r
     WHERE r.user_id = p_user_id
       AND r.role_key = 'super_admin'
  );
$function$;

REVOKE ALL ON FUNCTION public.is_platform_super_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_platform_super_admin(uuid) TO gpc_app_runtime;

DROP POLICY IF EXISTS audit_logs_insert_scope ON public.audit_logs;
CREATE POLICY audit_logs_insert_scope ON public.audit_logs
  FOR INSERT
  WITH CHECK (
    (
      tenant_id IS NOT NULL
      AND tenant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
    )
    OR
    (
      tenant_id IS NULL
      AND actor_user_id IS NOT NULL
      AND public.is_platform_super_admin(actor_user_id)
    )
  );

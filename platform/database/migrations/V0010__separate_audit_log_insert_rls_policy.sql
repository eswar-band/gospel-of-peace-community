-- V0010: separate audit INSERT policy from tenant-scoped read/mutation policies.
-- Platform audit rows are global and must not be constrained by a tenant
-- SELECT/USING policy. INSERT authorization is expressed in one dedicated
-- WITH CHECK policy; tenant audit rows still require matching tenant context.
DROP POLICY IF EXISTS audit_logs_scope ON public.audit_logs;

CREATE POLICY audit_logs_tenant_select ON public.audit_logs
  FOR SELECT
  USING (
    tenant_id IS NOT NULL
    AND tenant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
  );

CREATE POLICY audit_logs_tenant_update ON public.audit_logs
  FOR UPDATE
  USING (
    tenant_id IS NOT NULL
    AND tenant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
  )
  WITH CHECK (
    tenant_id IS NOT NULL
    AND tenant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
  );

CREATE POLICY audit_logs_tenant_delete ON public.audit_logs
  FOR DELETE
  USING (
    tenant_id IS NOT NULL
    AND tenant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
  );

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
      AND EXISTS (
        SELECT 1
          FROM public.platform_user_roles r
         WHERE r.user_id = actor_user_id
           AND r.role_key = 'super_admin'
      )
    )
  );

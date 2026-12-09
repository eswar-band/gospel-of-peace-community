-- V0009: express tenant and platform audit insertion rules in one RLS policy.
-- Platform audit rows are global (tenant_id IS NULL); tenant audit rows remain
-- visible/writable only in the matching transaction-local tenant context.
-- Keeping both INSERT alternatives in one WITH CHECK avoids policy-composition
-- ambiguity between the tenant-scope and platform-admin INSERT policies.
DROP POLICY IF EXISTS audit_logs_tenant_scope ON public.audit_logs;
DROP POLICY IF EXISTS audit_logs_platform_admin_insert ON public.audit_logs;

CREATE POLICY audit_logs_scope ON public.audit_logs
  FOR ALL
  USING (
    tenant_id IS NOT NULL
    AND tenant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
  )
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

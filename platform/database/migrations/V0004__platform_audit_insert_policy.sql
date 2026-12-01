-- V0004: permit narrowly scoped platform audit writes for verified Super Admin actors.
-- Tenant audit writes remain governed by the existing tenant_id RLS policy.
CREATE POLICY audit_logs_platform_admin_insert ON public.audit_logs
  FOR INSERT
  WITH CHECK (
    tenant_id IS NULL
    AND actor_user_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.platform_user_roles r
       WHERE r.user_id = actor_user_id AND r.role_key = 'super_admin'
    )
  );

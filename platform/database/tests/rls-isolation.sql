\set ON_ERROR_STOP on
BEGIN;

INSERT INTO public.tenants (id, name, slug, status) VALUES
 ('10000000-0000-4000-8000-000000000001', 'Tenant A', 'tenant-a', 'active'),
 ('20000000-0000-4000-8000-000000000002', 'Tenant B', 'tenant-b', 'active');
INSERT INTO public.users (id, email, email_normalized, status) VALUES
 ('10000000-0000-4000-8000-000000000011', 'a@example.test', 'a@example.test', 'active'),
 ('20000000-0000-4000-8000-000000000022', 'b@example.test', 'b@example.test', 'active');
INSERT INTO public.platform_user_roles (user_id, role_key) VALUES
 ('10000000-0000-4000-8000-000000000011', 'super_admin');
INSERT INTO public.tenant_domains
 (id, tenant_id, hostname, domain_type, verification_status, lifecycle_status, is_primary, verified_at) VALUES
 ('10000000-0000-4000-8000-000000000012', '10000000-0000-4000-8000-000000000001', 'a.example.test', 'custom_domain', 'verified', 'active', true, now()),
 ('20000000-0000-4000-8000-000000000023', '20000000-0000-4000-8000-000000000002', 'b.example.test', 'custom_domain', 'verified', 'active', true, now());
INSERT INTO public.tenant_memberships (id, tenant_id, user_id, role_key, status) VALUES
 ('10000000-0000-4000-8000-000000000013', '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000011', 'member', 'active'),
 ('20000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000022', 'member', 'active');
INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, action, resource_type, outcome) VALUES
 ('10000000-0000-4000-8000-000000000014', '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000011', 'test.created', 'test', 'success'),
 ('20000000-0000-4000-8000-000000000025', '20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000022', 'test.created', 'test', 'success');

SET LOCAL ROLE gpc_app_runtime;
DO $$
DECLARE bypass_rls boolean; superuser boolean;
BEGIN
  SELECT rolbypassrls, rolsuper INTO bypass_rls, superuser
  FROM pg_roles WHERE rolname = current_user;
  IF bypass_rls OR superuser THEN
    RAISE EXCEPTION 'Runtime role must not be superuser or have BYPASSRLS';
  END IF;
  IF NOT has_table_privilege(current_user, 'public.email_outbox', 'SELECT')
     OR NOT has_table_privilege(current_user, 'public.email_outbox', 'INSERT')
     OR NOT has_table_privilege(current_user, 'public.email_outbox', 'UPDATE') THEN
    RAISE EXCEPTION 'Runtime role is missing encrypted email outbox grants';
  END IF;
  IF NOT has_table_privilege(current_user, 'public.user_auth_security', 'SELECT')
     OR NOT has_table_privilege(current_user, 'public.user_auth_security', 'INSERT')
     OR NOT has_table_privilege(current_user, 'public.user_auth_security', 'UPDATE') THEN
    RAISE EXCEPTION 'Runtime role is missing account login-security grants';
  END IF;
  IF NOT has_table_privilege(current_user, 'public.users', 'SELECT')
     OR NOT has_table_privilege(current_user, 'public.user_sessions', 'SELECT')
     OR NOT has_table_privilege(current_user, 'public.auth_action_tokens', 'SELECT')
     OR NOT has_table_privilege(current_user, 'public.platform_user_roles', 'SELECT') THEN
    RAISE EXCEPTION 'Runtime role is missing the scoped authentication read grants';
  END IF;
  IF has_table_privilege(current_user, 'public.audit_logs', 'UPDATE')
     OR has_table_privilege(current_user, 'public.audit_logs', 'DELETE')
     OR has_table_privilege(current_user, 'public.audit_logs', 'TRUNCATE') THEN
    RAISE EXCEPTION 'Runtime role must not mutate or truncate audit logs';
  END IF;
  IF has_table_privilege(current_user, 'public.platform_user_roles', 'INSERT')
     OR has_table_privilege(current_user, 'public.platform_user_roles', 'UPDATE')
     OR has_table_privilege(current_user, 'public.platform_user_roles', 'DELETE') THEN
    RAISE EXCEPTION 'Runtime role must not manage platform-level role assignments';
  END IF;
END
$$;
INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, action, resource_type, outcome)
VALUES ('30000000-0000-4000-8000-000000000034', NULL,
        '10000000-0000-4000-8000-000000000011', 'test.platform_audit', 'platform_security', 'success');

DO $rls$
BEGIN
  BEGIN
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, action, resource_type, outcome)
    VALUES ('30000000-0000-4000-8000-000000000035', NULL,
            '20000000-0000-4000-8000-000000000022', 'test.platform_audit_denied',
            'platform_security', 'success');
    RAISE EXCEPTION 'A non-Super Admin unexpectedly inserted a platform audit row';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$rls$;
SELECT set_config('app.tenant_id', '', true);
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.tenant_memberships;
  IF n <> 0 THEN RAISE EXCEPTION 'Expected no memberships without tenant context; got %', n; END IF;
  SELECT count(*) INTO n FROM public.audit_logs;
  IF n <> 0 THEN RAISE EXCEPTION 'Expected no audit rows without tenant context'; END IF;
END
$$;

SELECT set_config('app.tenant_id', '10000000-0000-4000-8000-000000000001', true);
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.tenant_memberships;
  IF n <> 1 THEN RAISE EXCEPTION 'Tenant A expected one membership, got %', n; END IF;
  SELECT count(*) INTO n FROM public.audit_logs;
  IF n <> 1 THEN RAISE EXCEPTION 'Tenant A expected one audit row, got %', n; END IF;
END
$$;

UPDATE public.tenant_memberships SET status = 'suspended'
WHERE id = '20000000-0000-4000-8000-000000000024';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.tenant_memberships
             WHERE id = '20000000-0000-4000-8000-000000000024') THEN
    RAISE EXCEPTION 'Tenant A was able to see Tenant B membership';
  END IF;
END
$$;

DO $$
BEGIN
  BEGIN
    INSERT INTO public.tenant_memberships (id, tenant_id, user_id, role_key, status)
    VALUES ('30000000-0000-4000-8000-000000000033',
            '20000000-0000-4000-8000-000000000002',
            '20000000-0000-4000-8000-000000000022', 'member', 'active');
    RAISE EXCEPTION 'Cross-tenant insert unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$$;

SELECT set_config('app.tenant_id', '', true);
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.tenant_domains;
  IF n <> 2 THEN RAISE EXCEPTION 'Resolver expected two active verified domains, got %', n; END IF;
END
$$;

ROLLBACK;

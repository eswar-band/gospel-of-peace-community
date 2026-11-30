-- V0001: global identity, tenant routing, memberships, sessions and audit foundation.
-- Run with the dedicated migration credential. The gpc_app_runtime group role
-- must be provisioned separately by a database administrator before migration.

CREATE TABLE public.tenants (
    id uuid PRIMARY KEY,
    name varchar(160) NOT NULL,
    slug varchar(80) NOT NULL UNIQUE,
    status varchar(24) NOT NULL CHECK (status IN ('provisioning', 'active', 'suspended', 'closed')),
    default_locale varchar(16) NOT NULL DEFAULT 'en',
    default_timezone varchar(64) NOT NULL DEFAULT 'Asia/Kolkata',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT tenants_slug_format CHECK (slug ~ '^[a-z0-9]+([a-z0-9-]*[a-z0-9])?$'),
    CONSTRAINT tenants_locale_nonempty CHECK (length(btrim(default_locale)) > 0),
    CONSTRAINT tenants_timezone_nonempty CHECK (length(btrim(default_timezone)) > 0)
);
CREATE INDEX tenants_status_created_idx ON public.tenants (status, created_at DESC);

CREATE TABLE public.users (
    id uuid PRIMARY KEY,
    email varchar(320) NOT NULL,
    email_normalized varchar(320) NOT NULL UNIQUE,
    email_verified_at timestamptz,
    password_hash text,
    status varchar(24) NOT NULL DEFAULT 'pending_verification'
        CHECK (status IN ('pending_verification', 'active', 'locked', 'disabled')),
    last_login_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT users_email_normalized_nonempty CHECK (length(btrim(email_normalized)) > 0)
);

CREATE TABLE public.tenant_domains (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    hostname varchar(253) NOT NULL UNIQUE,
    domain_type varchar(24) NOT NULL CHECK (domain_type IN ('platform_subdomain', 'custom_domain')),
    verification_status varchar(24) NOT NULL DEFAULT 'pending'
        CHECK (verification_status IN ('pending', 'verified', 'failed', 'revoked')),
    lifecycle_status varchar(24) NOT NULL DEFAULT 'pending'
        CHECK (lifecycle_status IN ('pending', 'active', 'inactive')),
    is_primary boolean NOT NULL DEFAULT false,
    verified_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT tenant_domains_tenant_id_id_unique UNIQUE (tenant_id, id),
    CONSTRAINT tenant_domains_hostname_normalized CHECK (
        hostname = lower(hostname) AND hostname = btrim(hostname)
        AND length(hostname) BETWEEN 1 AND 253
    ),
    CONSTRAINT tenant_domains_active_requires_verification CHECK (
        lifecycle_status <> 'active'
        OR (verification_status = 'verified' AND verified_at IS NOT NULL)
    )
);
CREATE UNIQUE INDEX tenant_domains_one_primary_per_tenant_idx
    ON public.tenant_domains (tenant_id) WHERE is_primary;
CREATE INDEX tenant_domains_tenant_lifecycle_idx ON public.tenant_domains (tenant_id, lifecycle_status);

CREATE TABLE public.platform_user_roles (
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    role_key varchar(40) NOT NULL CHECK (role_key IN ('super_admin')),
    assigned_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
    assigned_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, role_key)
);
CREATE INDEX platform_user_roles_role_assigned_idx ON public.platform_user_roles (role_key, assigned_at DESC);

CREATE TABLE public.tenant_memberships (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    role_key varchar(24) NOT NULL CHECK (role_key IN ('church_admin', 'member')),
    status varchar(24) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'active', 'suspended', 'rejected', 'ended')),
    requested_at timestamptz,
    approved_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
    approved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT tenant_memberships_one_per_user UNIQUE (tenant_id, user_id),
    CONSTRAINT tenant_memberships_tenant_id_id_unique UNIQUE (tenant_id, id)
);
CREATE INDEX tenant_memberships_tenant_status_created_idx
    ON public.tenant_memberships (tenant_id, status, created_at DESC);
CREATE INDEX tenant_memberships_user_status_idx ON public.tenant_memberships (user_id, status);

CREATE TABLE public.user_sessions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    token_hash bytea NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    user_agent_summary varchar(300),
    ip_prefix varchar(64),
    CONSTRAINT user_sessions_expiry_after_creation CHECK (expires_at > created_at)
);
CREATE INDEX user_sessions_user_expiry_idx ON public.user_sessions (user_id, expires_at);
CREATE INDEX user_sessions_active_user_seen_idx
    ON public.user_sessions (user_id, last_seen_at DESC) WHERE revoked_at IS NULL;

CREATE TABLE public.audit_logs (
    id uuid PRIMARY KEY,
    tenant_id uuid REFERENCES public.tenants(id) ON DELETE RESTRICT,
    actor_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
    action varchar(100) NOT NULL,
    resource_type varchar(80) NOT NULL,
    resource_id varchar(160),
    outcome varchar(24) NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
    correlation_id uuid,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_tenant_created_idx ON public.audit_logs (tenant_id, created_at DESC);
CREATE INDEX audit_logs_actor_created_idx ON public.audit_logs (actor_user_id, created_at DESC);
CREATE INDEX audit_logs_resource_created_idx ON public.audit_logs (resource_type, resource_id, created_at DESC);

-- Defense in depth. The API must resolve and authorize tenant context before
-- setting this transaction-local value. A custom GUC does not protect against
-- arbitrary SQL execution using a compromised database credential.
ALTER TABLE public.tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_memberships_tenant_scope ON public.tenant_memberships
    USING (tenant_id::text = NULLIF(current_setting('app.tenant_id', true), ''))
    WITH CHECK (tenant_id::text = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_tenant_scope ON public.audit_logs
    USING (tenant_id IS NOT NULL AND tenant_id::text = NULLIF(current_setting('app.tenant_id', true), ''))
    WITH CHECK (tenant_id IS NOT NULL AND tenant_id::text = NULLIF(current_setting('app.tenant_id', true), ''));

-- Verified active hostnames are intentionally discoverable by the tenant
-- resolver before tenant context exists. Writes remain tenant-context scoped.
ALTER TABLE public.tenant_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_domains FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_domains_active_resolver_read ON public.tenant_domains FOR SELECT
    USING (verification_status = 'verified' AND lifecycle_status = 'active');
CREATE POLICY tenant_domains_tenant_write ON public.tenant_domains FOR ALL
    USING (tenant_id::text = NULLIF(current_setting('app.tenant_id', true), ''))
    WITH CHECK (tenant_id::text = NULLIF(current_setting('app.tenant_id', true), ''));

GRANT USAGE ON SCHEMA public TO gpc_app_runtime;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT SELECT ON public.tenants, public.tenant_domains TO gpc_app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tenant_memberships TO gpc_app_runtime;
-- No direct runtime grants on global users, platform_user_roles or user_sessions yet.
-- Add narrowly scoped identity/session access after the authentication query path is implemented and reviewed.
GRANT SELECT, INSERT ON public.audit_logs TO gpc_app_runtime;

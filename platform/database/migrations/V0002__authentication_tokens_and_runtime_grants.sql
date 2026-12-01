-- V0002: email verification and password-reset token storage.
-- Tokens are high-entropy random values; only SHA-256 hashes are persisted.

CREATE TABLE public.auth_action_tokens (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    purpose varchar(32) NOT NULL CHECK (purpose IN ('email_verification', 'password_reset')),
    token_hash bytea NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT auth_action_tokens_expiry_after_creation CHECK (expires_at > created_at)
);
CREATE INDEX auth_action_tokens_user_purpose_idx
    ON public.auth_action_tokens (user_id, purpose, created_at DESC);
CREATE INDEX auth_action_tokens_expiry_idx
    ON public.auth_action_tokens (expires_at) WHERE consumed_at IS NULL;

-- Authentication requires narrowly scoped access to global identity/session
-- records. Do not grant schema ownership, DDL, superuser or BYPASSRLS.
GRANT SELECT, INSERT, UPDATE ON public.users TO gpc_app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_sessions TO gpc_app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.auth_action_tokens TO gpc_app_runtime;
GRANT SELECT ON public.platform_user_roles TO gpc_app_runtime;

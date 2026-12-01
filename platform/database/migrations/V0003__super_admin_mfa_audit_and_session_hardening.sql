-- V0003: Super Admin TOTP MFA, recovery codes, idle sessions and immutable audit events.
ALTER TABLE public.user_sessions
  ADD COLUMN idle_expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes'),
  ADD COLUMN last_rotated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.user_sessions
  ADD CONSTRAINT user_sessions_idle_expiry_after_creation
  CHECK (idle_expires_at > created_at);

CREATE TABLE public.user_mfa (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE RESTRICT,
  secret_ciphertext bytea NOT NULL,
  secret_nonce bytea NOT NULL CHECK (octet_length(secret_nonce) = 12),
  secret_tag bytea NOT NULL CHECK (octet_length(secret_tag) = 16),
  enabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.user_mfa_recovery_codes (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  code_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);
CREATE INDEX user_mfa_recovery_codes_user_unused_idx
  ON public.user_mfa_recovery_codes (user_id) WHERE used_at IS NULL;

GRANT SELECT, INSERT, UPDATE ON public.user_mfa TO gpc_app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.user_mfa_recovery_codes TO gpc_app_runtime;

-- Application runtime is already INSERT-only on audit_logs. This trigger adds
-- defense in depth against accidental UPDATE/DELETE grants in future migrations.
CREATE OR REPLACE FUNCTION public.reject_audit_log_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs are immutable';
END;
$$;
CREATE TRIGGER audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.reject_audit_log_mutation();
REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM gpc_app_runtime;

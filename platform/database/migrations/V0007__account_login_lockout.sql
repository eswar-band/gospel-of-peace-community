-- V0007: bounded account-level login lockout state.
CREATE TABLE public.user_auth_security (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE RESTRICT,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  window_started_at timestamptz,
  locked_until timestamptz,
  last_failure_at timestamptz,
  lockout_alerted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.user_auth_security TO gpc_app_runtime;

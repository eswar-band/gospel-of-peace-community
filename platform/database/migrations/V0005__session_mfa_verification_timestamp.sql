-- V0005: bind recent MFA proof to the browser session for sensitive MFA management.
ALTER TABLE public.user_sessions
  ADD COLUMN mfa_verified_at timestamptz;

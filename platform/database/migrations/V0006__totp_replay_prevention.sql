-- V0006: persist the last accepted TOTP time-step to prevent replay.
ALTER TABLE public.user_mfa
  ADD COLUMN last_totp_counter bigint;

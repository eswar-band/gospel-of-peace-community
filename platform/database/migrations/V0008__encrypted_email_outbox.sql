-- Durable, encrypted outbox for platform security-alert email.
CREATE TABLE public.email_outbox (
  id uuid PRIMARY KEY,
  message_type text NOT NULL CHECK (message_type IN ('login_lockout', 'mfa_reset')),
  dedupe_key text NOT NULL UNIQUE,
  payload_ciphertext bytea NOT NULL,
  payload_nonce bytea NOT NULL CHECK (octet_length(payload_nonce) = 12),
  payload_tag bytea NOT NULL CHECK (octet_length(payload_tag) = 16),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'dead')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  locked_by uuid,
  sent_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'sending' AND locked_until IS NOT NULL AND locked_by IS NOT NULL)
      OR (status <> 'sending' AND locked_until IS NULL AND locked_by IS NULL)),
  CHECK ((status = 'sent' AND sent_at IS NOT NULL) OR (status <> 'sent' AND sent_at IS NULL))
);
CREATE INDEX email_outbox_pending_idx ON public.email_outbox (available_at, created_at)
  WHERE status IN ('pending', 'sending');
CREATE INDEX email_outbox_dead_idx ON public.email_outbox (updated_at)
  WHERE status = 'dead';
GRANT SELECT, INSERT, UPDATE ON public.email_outbox TO gpc_app_runtime;

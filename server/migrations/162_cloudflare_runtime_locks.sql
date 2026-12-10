-- Cross-request mutex leases for Worker isolates using Hyperdrive transaction pooling.
-- A lease survives across many short database transactions without session-level advisory locks.
CREATE TABLE IF NOT EXISTS public.runtime_locks (
  lock_key text PRIMARY KEY,
  owner_token uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS runtime_locks_expiry_idx ON public.runtime_locks(expires_at);
ALTER TABLE public.runtime_locks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.runtime_locks FROM anon, authenticated;

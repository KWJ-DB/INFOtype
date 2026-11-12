-- 컴시간 refuses requests from the API server, so the week data is fetched through the site (from the
-- student's own network) and handed to the API, which keeps the latest copy per school.
CREATE TABLE IF NOT EXISTS public.comcigan_blobs (
  code text NOT NULL,
  r smallint NOT NULL,
  data jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (code, r)
);

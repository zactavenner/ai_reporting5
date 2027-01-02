-- Creative Desk draft requests may also ask for a 9:16 Stories / Reels creative.
-- Only this allowed-value rule changes: no table, column, permission or row changes.
ALTER TABLE public.creative_desk_jobs DROP CONSTRAINT creative_desk_jobs_format_check;
ALTER TABLE public.creative_desk_jobs
  ADD CONSTRAINT creative_desk_jobs_format_check CHECK (format IN ('square','portrait','story'));

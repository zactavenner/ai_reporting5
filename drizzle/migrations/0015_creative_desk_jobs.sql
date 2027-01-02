-- Creative Desk work requests: an isolated, service-only queue the owner's
-- workstation pulls from. Only the creative_desk_* objects are touched.

CREATE TABLE public.creative_desk_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('cycle','refresh','paid','organic','draft')),
  client_id uuid,
  client text,
  source_id text,
  source_title text,
  format text CHECK (format IN ('square','portrait')),
  topic text CHECK (topic IN (
    'accredited investors','real estate investing','private equity','commercial real estate',
    'energy investing','capital raising','freight investing')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed')),
  requested_by text NOT NULL CHECK (requested_by <> ''),
  requested_by_id text NOT NULL CHECK (requested_by_id <> ''),
  requested_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  finished_at timestamptz,
  detail text NOT NULL DEFAULT '' CHECK (length(detail) <= 500),
  proposal_id uuid REFERENCES public.creative_desk_proposals(id),
  CHECK ((kind = 'draft') = (client_id IS NOT NULL AND format IS NOT NULL)),
  CHECK (kind = 'draft' OR (client_id IS NULL AND client IS NULL AND source_id IS NULL AND source_title IS NULL AND format IS NULL)),
  CHECK ((kind IN ('paid','organic')) = (topic IS NOT NULL))
);
CREATE INDEX creative_desk_jobs_status_idx ON public.creative_desk_jobs (status, requested_at, id);
CREATE INDEX creative_desk_jobs_recent_idx ON public.creative_desk_jobs (requested_at DESC, id);
CREATE INDEX creative_desk_jobs_proposal_idx ON public.creative_desk_jobs (proposal_id);
-- One identical request can be outstanding at a time.
CREATE UNIQUE INDEX creative_desk_jobs_outstanding_idx ON public.creative_desk_jobs (
  kind, coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce(source_id, ''), coalesce(format, ''), coalesce(topic, '')
) WHERE status IN ('queued','running');

-- Server time only. queued -> running -> completed/failed, or queued -> failed (expiry).
CREATE FUNCTION public.creative_desk_job_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'queued';
    NEW.requested_at := now();
    NEW.claimed_at := NULL;
    NEW.finished_at := NULL;
    NEW.detail := '';
    NEW.proposal_id := NULL;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.kind, NEW.client_id, NEW.client, NEW.source_id, NEW.source_title, NEW.format, NEW.topic,
      NEW.requested_by, NEW.requested_by_id, NEW.requested_at)
     IS DISTINCT FROM
     (OLD.id, OLD.kind, OLD.client_id, OLD.client, OLD.source_id, OLD.source_title, OLD.format, OLD.topic,
      OLD.requested_by, OLD.requested_by_id, OLD.requested_at) THEN
    RAISE EXCEPTION 'creative_desk: a request cannot be edited';
  END IF;
  IF OLD.status = 'queued' AND NEW.status = 'running' THEN
    NEW.claimed_at := now();
    NEW.finished_at := NULL;
  ELSIF (OLD.status = 'queued' AND NEW.status = 'failed')
     OR (OLD.status = 'running' AND NEW.status IN ('completed','failed')) THEN
    NEW.claimed_at := OLD.claimed_at;
    NEW.finished_at := now();
  ELSE
    RAISE EXCEPTION 'creative_desk: invalid request status change';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER creative_desk_job_guard BEFORE INSERT OR UPDATE ON public.creative_desk_jobs
  FOR EACH ROW EXECUTE FUNCTION public.creative_desk_job_guard();

CREATE FUNCTION public.creative_desk_expire_jobs() RETURNS void
LANGUAGE sql SET search_path = public AS $$
  UPDATE public.creative_desk_jobs
     SET status = 'failed', detail = 'Expired: the workstation did not start this within 60 minutes.'
   WHERE status = 'queued' AND requested_at < now() - interval '60 minutes';
  UPDATE public.creative_desk_jobs
     SET status = 'failed', detail = 'Expired: no result from the workstation within 20 minutes.'
   WHERE status = 'running' AND claimed_at < now() - interval '20 minutes';
$$;

-- Dedup, cap (5 outstanding) and cooldown (60s) are decided under one lock,
-- so simultaneous clicks cannot slip past them.
CREATE FUNCTION public.creative_desk_enqueue_job(
  p_kind text, p_client_id uuid, p_client text, p_source_id text, p_source_title text,
  p_format text, p_topic text, p_actor text, p_actor_id text
) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('creative_desk_jobs'));
  PERFORM public.creative_desk_expire_jobs();

  SELECT id INTO v_id FROM public.creative_desk_jobs
   WHERE status IN ('queued','running') AND kind = p_kind
     AND client_id IS NOT DISTINCT FROM p_client_id AND source_id IS NOT DISTINCT FROM p_source_id
     AND format IS NOT DISTINCT FROM p_format AND topic IS NOT DISTINCT FROM p_topic
   LIMIT 1;
  IF v_id IS NOT NULL THEN
    RETURN jsonb_build_object('result', 'duplicate', 'id', v_id);
  END IF;

  IF (SELECT count(*) FROM public.creative_desk_jobs WHERE status IN ('queued','running')) >= 5 THEN
    RETURN jsonb_build_object('result', 'queue_full');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.creative_desk_jobs
     WHERE finished_at > now() - interval '60 seconds' AND kind = p_kind
       AND client_id IS NOT DISTINCT FROM p_client_id AND source_id IS NOT DISTINCT FROM p_source_id
       AND format IS NOT DISTINCT FROM p_format AND topic IS NOT DISTINCT FROM p_topic
  ) THEN
    RETURN jsonb_build_object('result', 'cooldown');
  END IF;

  INSERT INTO public.creative_desk_jobs
    (kind, client_id, client, source_id, source_title, format, topic, requested_by, requested_by_id)
  VALUES
    (p_kind, p_client_id, p_client, p_source_id, p_source_title, p_format, p_topic, p_actor, p_actor_id)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('result', 'queued', 'id', v_id);
END $$;

-- Hands out the oldest queued, unexpired request exactly once.
CREATE FUNCTION public.creative_desk_claim_job() RETURNS SETOF public.creative_desk_jobs
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  PERFORM public.creative_desk_expire_jobs();
  RETURN QUERY
    UPDATE public.creative_desk_jobs j SET status = 'running'
     WHERE j.id = (
       SELECT q.id FROM public.creative_desk_jobs q
        WHERE q.status = 'queued'
        ORDER BY q.requested_at, q.id
        LIMIT 1 FOR UPDATE SKIP LOCKED
     ) AND j.status = 'queued'
    RETURNING j.*;
END $$;

REVOKE ALL ON FUNCTION
  public.creative_desk_job_guard(), public.creative_desk_expire_jobs(), public.creative_desk_claim_job(),
  public.creative_desk_enqueue_job(text, uuid, text, text, text, text, text, text, text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.creative_desk_expire_jobs(), public.creative_desk_claim_job(),
  public.creative_desk_enqueue_job(text, uuid, text, text, text, text, text, text, text)
TO service_role;

REVOKE ALL ON public.creative_desk_jobs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.creative_desk_jobs TO service_role;
ALTER TABLE public.creative_desk_jobs ENABLE ROW LEVEL SECURITY;

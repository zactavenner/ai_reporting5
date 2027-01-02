-- Creative Desk: isolated, service-only tables. No existing table is touched.

CREATE TABLE public.creative_desk_proposals (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL,
  client text NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL CHECK (version > 0),
  headline text NOT NULL,
  primary_text text NOT NULL,
  cta text NOT NULL,
  disclosure text NOT NULL,
  rationale text NOT NULL,
  source_url text NOT NULL DEFAULT '',
  format text NOT NULL,
  preview text NOT NULL CHECK (preview LIKE 'data:image/jpeg;base64,%' AND length(preview) <= 700000),
  scope text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','changes','rejected')),
  reviewer text,
  reviewer_id text,
  reviewed_at timestamptz,
  note text,
  hold_reason text,
  submitted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX creative_desk_proposals_status_idx ON public.creative_desk_proposals (status, submitted_at DESC, id);
CREATE INDEX creative_desk_proposals_client_idx ON public.creative_desk_proposals (client_id, status, submitted_at DESC);

CREATE TABLE public.creative_desk_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  proposal_id uuid NOT NULL REFERENCES public.creative_desk_proposals(id),
  kind text NOT NULL CHECK (kind IN ('submitted','decision','receipt')),
  stage text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT '',
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX creative_desk_events_proposal_idx ON public.creative_desk_events (proposal_id, id DESC);

CREATE TABLE public.creative_desk_snapshot (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  as_of timestamptz NOT NULL,
  accounts jsonb NOT NULL,
  sources jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.creative_desk_worker (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_contact_at timestamptz NOT NULL DEFAULT now(),
  last_action text
);

CREATE TABLE public.creative_desk_nonces (
  nonce uuid PRIMARY KEY,
  action text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX creative_desk_nonces_received_idx ON public.creative_desk_nonces (received_at);

-- New proposals always start pending, stamped by the server.
CREATE FUNCTION public.creative_desk_proposal_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.status := 'pending';
  NEW.reviewer := NULL;
  NEW.reviewer_id := NULL;
  NEW.reviewed_at := NULL;
  NEW.note := NULL;
  NEW.submitted_at := now();
  RETURN NEW;
END $$;

-- The creative never changes; a decision is written once, with server time.
CREATE FUNCTION public.creative_desk_proposal_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF (NEW.id, NEW.client_id, NEW.client, NEW.digest, NEW.version, NEW.headline, NEW.primary_text, NEW.cta,
      NEW.disclosure, NEW.rationale, NEW.source_url, NEW.format, NEW.preview, NEW.scope, NEW.submitted_at)
     IS DISTINCT FROM
     (OLD.id, OLD.client_id, OLD.client, OLD.digest, OLD.version, OLD.headline, OLD.primary_text, OLD.cta,
      OLD.disclosure, OLD.rationale, OLD.source_url, OLD.format, OLD.preview, OLD.scope, OLD.submitted_at) THEN
    RAISE EXCEPTION 'creative_desk: a submitted creative cannot be edited';
  END IF;
  IF OLD.status <> 'pending' THEN
    IF (NEW.status, NEW.reviewer, NEW.reviewer_id, NEW.reviewed_at, NEW.note)
       IS DISTINCT FROM (OLD.status, OLD.reviewer, OLD.reviewer_id, OLD.reviewed_at, OLD.note) THEN
      RAISE EXCEPTION 'creative_desk: a decision cannot be changed';
    END IF;
  ELSIF NEW.status <> 'pending' THEN
    IF coalesce(NEW.reviewer, '') = '' OR coalesce(NEW.reviewer_id, '') = '' THEN
      RAISE EXCEPTION 'creative_desk: a decision needs a named reviewer';
    END IF;
    NEW.reviewed_at := now();
  ELSIF (NEW.reviewer, NEW.reviewer_id, NEW.reviewed_at, NEW.note)
        IS DISTINCT FROM (OLD.reviewer, OLD.reviewer_id, OLD.reviewed_at, OLD.note) THEN
    RAISE EXCEPTION 'creative_desk: review fields are set only by a decision';
  END IF;
  RETURN NEW;
END $$;

-- History is written in the same transaction as the change it records.
CREATE FUNCTION public.creative_desk_proposal_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.creative_desk_events (proposal_id, kind, stage, actor)
    VALUES (NEW.id, 'submitted', 'pending', 'workstation');
  ELSIF OLD.status = 'pending' AND NEW.status <> 'pending' THEN
    INSERT INTO public.creative_desk_events (proposal_id, kind, stage, detail, actor)
    VALUES (NEW.id, 'decision', NEW.status, coalesce(NEW.note, ''), NEW.reviewer);
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.creative_desk_stamp_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.received_at := now();
  RETURN NEW;
END $$;

CREATE FUNCTION public.creative_desk_stamp_worker() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.last_contact_at := now();
  RETURN NEW;
END $$;

CREATE TRIGGER creative_desk_proposal_insert BEFORE INSERT ON public.creative_desk_proposals
  FOR EACH ROW EXECUTE FUNCTION public.creative_desk_proposal_insert();
CREATE TRIGGER creative_desk_proposal_guard BEFORE UPDATE ON public.creative_desk_proposals
  FOR EACH ROW EXECUTE FUNCTION public.creative_desk_proposal_guard();
CREATE TRIGGER creative_desk_proposal_history AFTER INSERT OR UPDATE ON public.creative_desk_proposals
  FOR EACH ROW EXECUTE FUNCTION public.creative_desk_proposal_history();
CREATE TRIGGER creative_desk_stamp_snapshot BEFORE INSERT OR UPDATE ON public.creative_desk_snapshot
  FOR EACH ROW EXECUTE FUNCTION public.creative_desk_stamp_snapshot();
CREATE TRIGGER creative_desk_stamp_worker BEFORE INSERT OR UPDATE ON public.creative_desk_worker
  FOR EACH ROW EXECUTE FUNCTION public.creative_desk_stamp_worker();

REVOKE ALL ON FUNCTION
  public.creative_desk_proposal_insert(), public.creative_desk_proposal_guard(),
  public.creative_desk_proposal_history(), public.creative_desk_stamp_snapshot(),
  public.creative_desk_stamp_worker()
FROM PUBLIC, anon, authenticated;

-- Service role only, and only what the function needs (no deleting creatives or history).
REVOKE ALL ON public.creative_desk_proposals, public.creative_desk_events, public.creative_desk_snapshot,
  public.creative_desk_worker, public.creative_desk_nonces FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.creative_desk_proposals, public.creative_desk_snapshot, public.creative_desk_worker TO service_role;
GRANT SELECT, INSERT ON public.creative_desk_events TO service_role;
GRANT SELECT, INSERT, DELETE ON public.creative_desk_nonces TO service_role;

ALTER TABLE public.creative_desk_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creative_desk_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creative_desk_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creative_desk_worker ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creative_desk_nonces ENABLE ROW LEVEL SECURITY;

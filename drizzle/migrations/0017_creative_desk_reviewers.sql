-- Creative Desk reviewer trust: a pinned reviewer roster and one-time release
-- codes for decisions that could lead to spend. Only creative_desk_* objects are
-- changed; agency_members and clients are read, never written.

CREATE TABLE public.creative_desk_reviewers (
  member_id uuid PRIMARY KEY,
  name text NOT NULL CHECK (name <> ''),
  role text NOT NULL CHECK (lower(role) IN ('admin','owner')),
  pinned_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.creative_desk_release_keys (
  proposal_id uuid PRIMARY KEY REFERENCES public.creative_desk_proposals(id),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  reviewer_id uuid NOT NULL REFERENCES public.creative_desk_reviewers(member_id),
  code_hash text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX creative_desk_release_keys_reviewer_idx ON public.creative_desk_release_keys (reviewer_id);

-- Seeded once, here. Anyone added or promoted later is never a desk reviewer.
INSERT INTO public.creative_desk_reviewers (member_id, name, role)
SELECT id, name, role FROM public.agency_members
 WHERE lower(role) IN ('admin','owner') AND created_at < '2027-01-02T07:03:18Z';

DO $$
BEGIN
  IF (SELECT count(*) FROM public.creative_desk_reviewers) <> 2 THEN
    RAISE EXCEPTION 'creative_desk: expected exactly two pre-existing reviewers';
  END IF;
END $$;

CREATE FUNCTION public.creative_desk_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'creative_desk: % cannot be changed', TG_TABLE_NAME;
END $$;

CREATE TRIGGER creative_desk_reviewers_fixed BEFORE INSERT OR UPDATE OR DELETE ON public.creative_desk_reviewers
  FOR EACH ROW EXECUTE FUNCTION public.creative_desk_immutable();
CREATE TRIGGER creative_desk_reviewers_no_truncate BEFORE TRUNCATE ON public.creative_desk_reviewers
  FOR EACH STATEMENT EXECUTE FUNCTION public.creative_desk_immutable();
CREATE TRIGGER creative_desk_release_keys_fixed BEFORE UPDATE OR DELETE ON public.creative_desk_release_keys
  FOR EACH ROW EXECUTE FUNCTION public.creative_desk_immutable();
CREATE TRIGGER creative_desk_release_keys_no_truncate BEFORE TRUNCATE ON public.creative_desk_release_keys
  FOR EACH STATEMENT EXECUTE FUNCTION public.creative_desk_immutable();

-- A pinned reviewer counts only while their member record still has the same
-- name and the same role. Renamed, re-roled or deleted members drop out.
CREATE FUNCTION public.creative_desk_eligible_reviewers() RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT r.member_id, r.name
    FROM public.creative_desk_reviewers r
    JOIN public.agency_members m ON m.id = r.member_id AND m.name = r.name AND m.role = r.role
   ORDER BY r.member_id;
$$;

-- Registers the verifier for one pending media plan version. Never a decision.
-- SECURITY DEFINER so that no API role needs any access to the verifier table.
CREATE FUNCTION public.creative_desk_register_release_key(
  p_id uuid, p_digest text, p_reviewer_id uuid, p_code_hash text, p_expires_at timestamptz
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_p public.creative_desk_proposals%ROWTYPE;
  v_k public.creative_desk_release_keys%ROWTYPE;
BEGIN
  SELECT * INTO v_p FROM public.creative_desk_proposals WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_p.digest IS DISTINCT FROM p_digest THEN RETURN 'digest_conflict'; END IF;
  IF v_p.status <> 'pending' THEN RETURN 'not_pending'; END IF;
  IF v_p.scope !~* '^\s*MEDIA PLAN' THEN RETURN 'not_media_plan'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.creative_desk_eligible_reviewers() e WHERE e.id = p_reviewer_id) THEN
    RETURN 'reviewer_not_eligible';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = v_p.client_id AND lower(c.status::text) = 'active') THEN
    RETURN 'client_not_active';
  END IF;
  IF p_expires_at IS NULL OR p_expires_at <= now() OR p_expires_at > now() + interval '4 hours' THEN
    RETURN 'expiry_invalid';
  END IF;

  SELECT * INTO v_k FROM public.creative_desk_release_keys WHERE proposal_id = p_id;
  IF FOUND THEN
    IF (v_k.digest, v_k.reviewer_id, v_k.code_hash, v_k.expires_at)
       IS NOT DISTINCT FROM (p_digest, p_reviewer_id, p_code_hash, p_expires_at) THEN
      RETURN 'registered';
    END IF;
    RETURN 'release_key_conflict';
  END IF;

  INSERT INTO public.creative_desk_release_keys (proposal_id, digest, reviewer_id, code_hash, expires_at)
  VALUES (p_id, p_digest, p_reviewer_id, p_code_hash, p_expires_at);
  RETURN 'registered';
END $$;

-- The only way a creative leaves pending. Everything is checked under a row lock
-- in one transaction: exact version, pinned reviewer, holds, client and, for
-- anything that is not review only, that reviewer's unexpired release code.
CREATE FUNCTION public.creative_desk_decide(
  p_id uuid, p_digest text, p_decision text, p_note text, p_reviewer_id uuid, p_code_hash text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_p public.creative_desk_proposals%ROWTYPE;
  v_k public.creative_desk_release_keys%ROWTYPE;
  v_name text;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approved','changes','rejected') THEN
    RAISE EXCEPTION 'creative_desk: unknown decision';
  END IF;
  SELECT * INTO v_p FROM public.creative_desk_proposals WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_p.digest IS DISTINCT FROM p_digest THEN RETURN 'digest_conflict'; END IF;
  IF v_p.status <> 'pending' THEN RETURN 'already_decided'; END IF;
  SELECT e.name INTO v_name FROM public.creative_desk_eligible_reviewers() e WHERE e.id = p_reviewer_id;
  IF v_name IS NULL THEN RETURN 'reviewer_not_allowed'; END IF;

  IF p_decision = 'approved' THEN
    IF v_p.hold_reason IS NOT NULL THEN RETURN 'on_hold'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = v_p.client_id AND lower(c.status::text) = 'active') THEN
      RETURN 'on_hold';
    END IF;
    IF left(v_p.scope, 11) <> 'REVIEW ONLY' THEN
      IF p_code_hash IS NULL THEN RETURN 'release_code_required'; END IF;
      SELECT * INTO v_k FROM public.creative_desk_release_keys WHERE proposal_id = p_id;
      IF NOT FOUND OR v_k.digest <> p_digest OR v_k.reviewer_id <> p_reviewer_id THEN
        RETURN 'release_unavailable';
      END IF;
      IF v_k.expires_at <= now() THEN RETURN 'release_code_expired'; END IF;
      IF v_k.code_hash <> p_code_hash THEN RETURN 'release_code_wrong'; END IF;
    END IF;
  END IF;

  UPDATE public.creative_desk_proposals
     SET status = p_decision, note = p_note, reviewer = v_name, reviewer_id = p_reviewer_id::text
   WHERE id = p_id AND status = 'pending';
  RETURN 'decided';
END $$;

REVOKE ALL ON FUNCTION
  public.creative_desk_immutable(), public.creative_desk_eligible_reviewers(),
  public.creative_desk_register_release_key(uuid, text, uuid, text, timestamptz),
  public.creative_desk_decide(uuid, text, text, text, uuid, text)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.creative_desk_eligible_reviewers(),
  public.creative_desk_register_release_key(uuid, text, uuid, text, timestamptz),
  public.creative_desk_decide(uuid, text, text, text, uuid, text)
TO service_role;

-- The roster is read-only; the verifiers are reachable only through the two functions.
REVOKE ALL ON public.creative_desk_reviewers, public.creative_desk_release_keys
FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.creative_desk_reviewers TO service_role;

-- The function's own role can now change only a proposal's hold, not its decision.
REVOKE UPDATE ON public.creative_desk_proposals FROM service_role;
GRANT UPDATE (hold_reason) ON public.creative_desk_proposals TO service_role;

ALTER TABLE public.creative_desk_reviewers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creative_desk_release_keys ENABLE ROW LEVEL SECURITY;

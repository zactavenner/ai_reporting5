// Live huddle assist: turns what was said about ONE client into a short summary
// and proposed tasks. Never writes tasks — a person approves each one in the UI.
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3";
import { callOpenRouterJSON } from "../_shared/openrouter.ts";
import { verifyDashboardToken, readDashboardToken } from "../_shared/dashboardToken.ts";

const Body = z.object({
  client_id: z.string().uuid(),
  transcript: z.string().max(20000).default(""),
});

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const raw = await req.json().catch(() => ({}));
    const token = readDashboardToken(req, raw);
    const member = token ? await verifyDashboardToken(token) : null;
    if (!member) return json({ error: "Sign in to the dashboard first" }, 401);
    const parsed = Body.safeParse(raw);
    if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
    const { client_id, transcript } = parsed.data;

    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const [{ data: client }, { data: offers }, { data: assign }, { data: members }] = await Promise.all([
      db.from("clients").select("id,name,status").eq("id", client_id).maybeSingle(),
      db.from("client_offers").select("title,fund_name,offer_type,raise_amount,min_investment,targeted_returns,hold_period,target_investor,tax_advantages,description,is_primary,pitch_deck_url")
        .eq("client_id", client_id).order("is_primary", { ascending: false }).limit(3),
      db.from("client_assignments").select("account_manager,media_buyer,setter").eq("client_id", client_id).maybeSingle(),
      db.from("agency_members").select("id,name,role"),
    ]);
    if (!client) return json({ error: "Client not found" }, 404);

    const offerText = (offers || []).map((o: any) =>
      `${o.is_primary ? "[PRIMARY] " : ""}${o.title || o.fund_name}: ` +
      Object.entries(o).filter(([k, v]) => v && !["title", "is_primary", "pitch_deck_url"].includes(k)).map(([k, v]) => `${k}=${String(v).slice(0, 300)}`).join("; ")
    ).join("\n") || "No offer on file.";
    const team = (members || []).map((m: any) => m.name).join(", ");
    const owners = assign ? `Account manager: ${assign.account_manager || "-"}; Media buyer: ${assign.media_buyer || "-"}; Setter: ${assign.setter || "-"}` : "No owners set";

    const { data } = await callOpenRouterJSON<{ summary: string; offer_check: string; tasks: { title: string; assignee: string }[] }>([
      { role: "system", content:
        "You assist an ad agency's daily huddle. From the live transcript about ONE client, return JSON " +
        '{"summary": string (2-4 short sentences: status, decisions, risks), "offer_check": string (one sentence: does what was said match the primary offer facts? flag mismatches; never say "guaranteed" — use "targeted returns"), ' +
        '"tasks": [{"title": short imperative action item actually committed to in the transcript, "assignee": exact team member name or ""}]}. ' +
        "Only include tasks clearly stated or agreed. Max 6. Pick assignee from names mentioned; otherwise the most relevant owner (ads → media buyer, calls → setter, client comms → account manager)." },
      { role: "user", content: `Client: ${client.name}\nOwners: ${owners}\nTeam: ${team}\nOffers:\n${offerText}\n\nTranscript:\n${transcript || "(nothing said yet)"}` },
    ], { temperature: 0.2 });

    const byName = new Map((members || []).map((m: any) => [String(m.name).toLowerCase(), m]));
    const fallback = assign?.account_manager ? byName.get(String(assign.account_manager).toLowerCase()) : null;
    const tasks = (data.tasks || []).slice(0, 6).filter((t) => t?.title).map((t) => {
      const m: any = byName.get(String(t.assignee || "").toLowerCase()) ||
        (members || []).find((x: any) => t.assignee && String(x.name).toLowerCase().startsWith(String(t.assignee).toLowerCase().split(" ")[0])) || fallback;
      return { title: String(t.title).slice(0, 200), assignee_id: m?.id ?? null, assignee_name: m?.name ?? null };
    });
    return json({ summary: data.summary || "", offer_check: data.offer_check || "", tasks });
  } catch (e) {
    console.error("huddle-client-assist", e);
    return json({ error: "AI summary unavailable right now" }, 500);
  }
});

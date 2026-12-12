import { materializeCanonicalCrm, reportingRemediationAllowed } from '../_shared/reportingIntegrity.ts';
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders as sdkCorsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { authorizeOperator } from '../_shared/operatorAuth.ts';
import { z } from 'npm:zod@3';

const corsHeaders = { ...sdkCorsHeaders,
  'Access-Control-Allow-Headers': `${sdkCorsHeaders['Access-Control-Allow-Headers']}, x-dashboard-token` };

declare const EdgeRuntime: { waitUntil: (promise: Promise<any>) => void } | undefined;

/**
 * Reporting 5.0 — daily_metrics is now a MATERIALISATION of public.v_daily_funnel_day.
 *
 * Rules (all enforced in SQL, see normalize_appointment_status / call_is_showed /
 * call_is_eligible / lead_quality_normalize):
 *  - leads               → leads.created_at, America/Los_Angeles buckets
 *  - calls (booked)      → calls.booked_at ONLY (never scheduled_at)
 *  - showed / no-show    → calls.scheduled_at, and only a real showed/completed CRM status
 *  - show rate           → showed / eligible (past, not cancelled/rescheduled/invalid)
 *  - commitments         → funded_investors.committed_at with commitment_amount > 0
 *  - funded              → funded_investors.funded_at with is_verified_funded AND funded_amount > 0
 *  - spend/impressions/clicks/ctr → public.ad_spend_daily (source of truth)
 *
 * Legacy daily_metrics columns are all still written so existing consumers keep working.
 */

const laToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date());

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  let body: any = {};
  try { body = await req.json(); } catch { /* defaults below */ }

  const auth = await authorizeOperator(req, supabase, createClient, body);
  if (!auth.ok) return new Response(JSON.stringify(auth), { status: auth.status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  const parsed = z.object({client_id:z.string().uuid().optional(),clientId:z.string().uuid().optional(),
    start_date:z.string().date().optional(),startDate:z.string().date().optional(),
    end_date:z.string().date().optional(),endDate:z.string().date().optional()}).safeParse(body);
  if (!parsed.success) return new Response(JSON.stringify({error:'Invalid client or reporting dates'}),
    {status:400,headers:{...corsHeaders,'Content-Type':'application/json'}});

  const clientId: string | null = body.client_id || body.clientId || null;
  const yesterday = addDays(laToday(), -1);
  const startDate: string = body.start_date || body.startDate || yesterday;
  const endDate: string = body.end_date || body.endDate || yesterday;
  if (startDate > endDate) return new Response(JSON.stringify({error:'Start date must not follow end date'}),
    {status:400,headers:{...corsHeaders,'Content-Type':'application/json'}});

  console.log(`[recalculate-daily-metrics] ${startDate} → ${endDate}, client: ${clientId || "all"}`);

  let clientsQuery = supabase.from("clients").select("id, name").eq("status", "active");
  if (clientId) clientsQuery = supabase.from("clients").select("id, name").eq("id", clientId);
  const { data: clients, error: clientsError } = await clientsQuery;

  if (clientsError || !clients) {
    return new Response(JSON.stringify({ success: false, error: clientsError?.message || "Failed to fetch clients" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const targetedClients = clients.filter(reportingRemediationAllowed);
  const excludedClients = clients.filter(client => !reportingRemediationAllowed(client));
  if (!targetedClients.length && excludedClients.length) return new Response(JSON.stringify({
    success:true,skipped:true,reason:'Client excluded from targeted reporting remediation; records unchanged',
    totalUpdated:0,excludedClients:excludedClients.map(client=>client.name),
  }),{headers:{...corsHeaders,'Content-Type':'application/json'}});

  const doRecalc = async () => {
    const summary: Array<{ clientId: string; name: string; daysUpdated: number; errors: string[] }> = [];

    for (const client of targetedClients) {
      const materialized = await materializeCanonicalCrm(supabase, client.id, startDate, endDate, true);
      summary.push({ clientId: client.id, name: client.name, ...materialized });
    }

    const totalUpdated = summary.reduce((s, c) => s + c.daysUpdated, 0);
    const totalErrors = summary.reduce((s, c) => s + c.errors.length, 0);
    return { success: totalErrors === 0, summary, totalUpdated, totalErrors, startDate, endDate,
      targetedClients:targetedClients.length,excludedClients:excludedClients.map(client=>client.name) };
  };

  const dayCount = Math.round(
    (new Date(`${endDate}T00:00:00Z`).getTime() - new Date(`${startDate}T00:00:00Z`).getTime()) / 86400000,
  ) + 1;
  const isLargeRange = dayCount > 14 || (clients.length > 3 && dayCount > 7);

  if (isLargeRange && typeof EdgeRuntime !== "undefined") {
    EdgeRuntime.waitUntil(doRecalc());
    return new Response(JSON.stringify({
      success: true, background: true,
      message: `Recalculation started for ${targetedClients.length} client(s) over ${dayCount} days (${startDate} → ${endDate})`,
      excludedClients:excludedClients.map(client=>client.name),
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }

  const result = await doRecalc();
  return new Response(JSON.stringify(result), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
});

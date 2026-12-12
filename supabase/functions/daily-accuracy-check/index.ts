import { compareReportingDays, completeReportRows, reportingCheckWindow, reportingRemediationAllowed } from '../_shared/reportingIntegrity.ts';
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders as sdkCorsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { authorizeOperator } from '../_shared/operatorAuth.ts';
import { z } from 'npm:zod@3';

const corsHeaders = { ...sdkCorsHeaders,
  'Access-Control-Allow-Headers': `${sdkCorsHeaders['Access-Control-Allow-Headers']}, x-dashboard-token` };

interface Discrepancy {
  clientId: string;
  clientName: string;
  date: string;
  metricType: string;
  expected: number;
  actual: number;
  diff: number;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, supabaseKey);

  const input = await req.json().catch(() => ({}));
  const auth = await authorizeOperator(req, supabase, createClient, input);
  if (!auth.ok) return new Response(JSON.stringify(auth), { status: auth.status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  const parsed = z.object({mode:z.enum(['daily','weekly','monthly']).optional(),
    startDate:z.string().date().optional(),endDate:z.string().date().optional()}).safeParse(input);
  if (!parsed.success || Boolean(parsed.data.startDate) !== Boolean(parsed.data.endDate)
    || (parsed.data.startDate && parsed.data.endDate && parsed.data.startDate > parsed.data.endDate)) {
    return new Response(JSON.stringify({error:'Provide a valid mode and ordered startDate/endDate pair'}),
      {status:400,headers:{...corsHeaders,'Content-Type':'application/json'}});
  }

  let startDate: string;
  let endDate: string;
  let mode = "daily"; // daily | weekly | monthly

  try {
    const body = parsed.data;
    mode = body.mode || "daily";

    if (body.startDate && body.endDate) {
      startDate = body.startDate;
      endDate = body.endDate;
    } else if (mode === "weekly") {
      // Last 7 days
      ({ startDate, endDate } = reportingCheckWindow(mode));
    } else if (mode === "monthly") {
      // Full current month up to yesterday
      ({ startDate, endDate } = reportingCheckWindow(mode));
    } else {
      // Default: yesterday only
      ({ startDate, endDate } = reportingCheckWindow(mode));
    }
  } catch {
    ({ startDate, endDate } = reportingCheckWindow(mode));
  }

  console.log(`[daily-accuracy-check] Mode: ${mode}, range: ${startDate} to ${endDate}`);

  // Get all active clients
  const { data: clients, error: clientsError } = await supabase
    .from("clients")
    .select("id, name")
    .eq("status", "active");

  if (clientsError || !clients) {
    return new Response(JSON.stringify({ success: false, error: "Failed to fetch clients" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const discrepancies: Discrepancy[] = [];
  const autoFixedClients = 0; // Audit observations never prove a historical repair.
  const clientsNeedingFix: Set<string> = new Set();

  const unknownClients: Array<{ clientName: string; reason: string }> = [];
  const targetedClients = clients.filter(reportingRemediationAllowed);
  for (const client of targetedClients) {
    try {
      const [source, stored] = await Promise.all([
        completeReportRows(() => supabase.from('v_daily_funnel_day').select('*').eq('client_id', client.id)
          .gte('date', startDate).lte('date', endDate).order('date')),
        completeReportRows(() => supabase.from('daily_metrics').select('*').eq('client_id', client.id)
          .gte('date', startDate).lte('date', endDate).order('date')),
      ]);
      if (!source.length) {
        unknownClients.push({ clientName: client.name, reason: 'No canonical source days; stored history unchanged' });
        continue;
      }
      const fields = { leads: 'leads_total', calls: 'discovery_booked', showed_calls: 'discovery_showed',
        reconnect_calls: 'reconnect_booked', reconnect_showed: 'reconnect_showed', commitments: 'commitments', funded_investors: 'funded_count' };
      const logs: any[] = [];
      const compared = compareReportingDays(source, stored, fields);
      if (compared.unknownDates.length) unknownClients.push({ clientName: client.name,
        reason: `${compared.unknownDates.length} dates have incomplete source/stored evidence; history unchanged` });
      for (const { date, metric, expected, actual } of compared.checks) {
        if (expected === actual) continue;
        clientsNeedingFix.add(client.id);
        discrepancies.push({ clientId: client.id, clientName: client.name, date, metricType: metric, expected, actual, diff: expected - actual });
        logs.push({ client_id: client.id, check_date: date, metric_type: metric,
          expected_count: expected, actual_count: actual, discrepancy: expected - actual, auto_fixed: false });
      }
      if (logs.length) {
        const { error } = await supabase.from('sync_accuracy_log').insert(logs);
        if (error) throw error;
      }
      // Independent upstream evidence and retained previous values are required
      // for a repair. A comparison against another local view is audit-only.
    } catch (error) {
      unknownClients.push({ clientName: client.name, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  console.log(
    `[daily-accuracy-check] Complete: ${discrepancies.length} discrepancies across ${clientsNeedingFix.size} clients, ${autoFixedClients} auto-fixed`
  );

  return new Response(
    JSON.stringify({
      success: true,
      auditOnly: true,
      completeEvidence: unknownClients.length === 0,
      mode,
      startDate,
      endDate,
      discrepanciesFound: discrepancies.length,
      clientsWithIssues: clientsNeedingFix.size,
      autoFixedClients,
      targetedClients: targetedClients.length,
      excludedClients: clients.length - targetedClients.length,
      discrepancies,
      unknownClients,
    }),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
});

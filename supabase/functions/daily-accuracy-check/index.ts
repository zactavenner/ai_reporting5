import { completeReportRows, materializeCanonicalCrm, reportDate, shiftReportDate } from '../_shared/reportingIntegrity.ts';
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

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

  let startDate: string;
  let endDate: string;
  let mode = "daily"; // daily | weekly | monthly

  try {
    const body = await req.json();
    mode = body.mode || "daily";

    if (body.startDate && body.endDate) {
      startDate = body.startDate;
      endDate = body.endDate;
    } else if (mode === "weekly") {
      // Last 7 days
      const end = new Date();
      end.setUTCDate(end.getUTCDate() - 1);
      const start = new Date(end);
      start.setUTCDate(start.getUTCDate() - 6);
      startDate = reportDate(start);
      endDate = reportDate(end);
    } else if (mode === "monthly") {
      // Full current month up to yesterday
      const end = new Date();
      end.setUTCDate(end.getUTCDate() - 1);
      const start = new Date(end.getUTCFullYear(), end.getUTCMonth(), 1);
      startDate = reportDate(start);
      endDate = reportDate(end);
    } else {
      // Default: yesterday only
      const d = new Date();
      d.setUTCDate(d.getUTCDate() - 1);
      startDate = reportDate(d);
      endDate = startDate;
    }
  } catch {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - 1);
    startDate = reportDate(d);
    endDate = startDate;
  }

  console.log(`[daily-accuracy-check] Mode: ${mode}, range: ${startDate} to ${endDate}`);

  // Get all active clients
  const { data: clients, error: clientsError } = await supabase
    .from("clients")
    .select("id, name")
    .in("status", ["active", "onboarding"]);

  if (clientsError || !clients) {
    return new Response(JSON.stringify({ success: false, error: "Failed to fetch clients" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const discrepancies: Discrepancy[] = [];
  let autoFixedClients = 0;
  const clientsNeedingFix: Set<string> = new Set();

  const unknownClients: Array<{ clientName: string; reason: string }> = [];
  for (const client of clients) {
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
      const storedByDate = new Map(stored.map(row => [row.date, row]));
      const fields = { leads: 'leads_total', calls: 'discovery_booked', showed_calls: 'discovery_showed',
        reconnect_calls: 'reconnect_booked', reconnect_showed: 'reconnect_showed', commitments: 'commitments', funded_investors: 'funded_count' };
      const logs: any[] = [];
      for (const row of source) {
        const old = storedByDate.get(row.date);
        if (!old) { clientsNeedingFix.add(client.id); continue; }
        for (const [metric, column] of Object.entries(fields)) {
          if (old[metric] == null || row[column] == null) continue; // Missing is unknown, not zero.
          const expected = Number(row[column]), actual = Number(old[metric]);
          if (expected === actual) continue;
          clientsNeedingFix.add(client.id);
          discrepancies.push({ clientId: client.id, clientName: client.name, date: row.date, metricType: metric, expected, actual, diff: expected - actual });
          logs.push({ client_id: client.id, check_date: row.date, metric_type: metric,
            expected_count: expected, actual_count: actual, discrepancy: expected - actual, auto_fixed: false });
        }
      }
      if (logs.length) {
        const { error } = await supabase.from('sync_accuracy_log').insert(logs);
        if (error) throw error;
      }
      if (clientsNeedingFix.has(client.id)) {
        const fixed = await materializeCanonicalCrm(supabase, client.id, startDate, endDate);
        if (fixed.errors.length) unknownClients.push({ clientName: client.name, reason: fixed.errors.join('; ') });
        else autoFixedClients++;
      }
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
      mode,
      startDate,
      endDate,
      discrepanciesFound: discrepancies.length,
      clientsWithIssues: clientsNeedingFix.size,
      autoFixedClients,
      discrepancies,
      unknownClients,
    }),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
});

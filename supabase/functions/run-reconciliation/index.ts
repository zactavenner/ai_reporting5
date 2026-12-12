import { completeReportRows, reportDate, shiftReportDate } from '../_shared/reportingIntegrity.ts';
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceKey);

    // Create a new run
    const { data: run, error: runErr } = await supabase
      .from("reconciliation_runs")
      .insert({
        run_date: new Date().toISOString().split("T")[0],
        status: "running",
        started_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (runErr) throw runErr;

    // Get all active clients
    const { data: clients, error: clientErr } = await supabase
      .from("clients")
      .select("id, name")
      .eq("status", "active");

    if (clientErr) throw clientErr;

    let totalChecks = 0;
    let mismatchesFound = 0;
    const items: any[] = [];

    const today = shiftReportDate(reportDate(new Date()), -1);
    const thirtyDaysAgo = shiftReportDate(today, -29);
    const unknownClients: string[] = [];

    for (const client of clients || []) {
      const [canonical, daily] = await Promise.all([
        completeReportRows(() => supabase.from('v_daily_funnel_day').select('*').eq('client_id', client.id)
          .gte('date', thirtyDaysAgo).lte('date', today).order('date')),
        completeReportRows(() => supabase.from('daily_metrics').select('*').eq('client_id', client.id)
          .gte('date', thirtyDaysAgo).lte('date', today).order('date')),
      ]);
      if (!canonical.length || !daily.length) { unknownClients.push(client.name); continue; }
      const checks = [
        ['Leads (30d)', 'leads', 'leads_total'], ['Calls (30d)', 'calls', 'discovery_booked'],
        ['Showed (30d)', 'showed_calls', 'discovery_showed'], ['Committed (30d)', 'commitments', 'commitments'],
        ['Funded Investors (30d)', 'funded_investors', 'funded_count'],
      ];
      if (canonical.some(row => Number(row.spend_rows) > 0)) checks.push(['Ad Spend (30d)', 'ad_spend', 'spend']);
      for (const [label, storedKey, sourceKey] of checks) {
        const actual = daily.reduce((sum, row) => sum + Number(row[storedKey] || 0), 0);
        const expected = canonical.reduce((sum, row) => sum + Number(row[sourceKey] || 0), 0);
        const delta = Math.abs(actual - expected);
        const percent = expected ? delta / Math.abs(expected) * 100 : delta ? 100 : 0;
        const mismatch = delta > 0.01;
        totalChecks++;
        if (mismatch) mismatchesFound++;
        items.push({ run_id: run.id, client_id: client.id, metric_name: label,
          source_name: 'v_daily_funnel_day', dashboard_value: actual, source_value: expected,
          delta, delta_percent: Number(percent.toFixed(2)), is_mismatch: mismatch });
      }
    }

    // Insert items
    if (items.length > 0) {
      const { error: itemErr } = await supabase
        .from("reconciliation_items")
        .insert(items);
      if (itemErr) throw itemErr;
    }

    // Update run status
    await supabase
      .from("reconciliation_runs")
      .update({
        status: "completed",
        total_checks: totalChecks,
        mismatches_found: mismatchesFound,
        finished_at: new Date().toISOString(),
      })
      .eq("id", run.id);

    return new Response(
      JSON.stringify({
        success: true,
        runId: run.id,
        totalChecks,
        mismatchesFound,
        unknownClients,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error: any) {
    console.error("Reconciliation error:", error);
    return new Response(
      JSON.stringify({ success: false, error: error.message }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});

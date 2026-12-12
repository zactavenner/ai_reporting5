import { compareReportingDays, completeReportRows, reportingRemediationAllowed, reportDate, shiftReportDate } from '../_shared/reportingIntegrity.ts';
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders as sdkCorsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { authorizeOperator } from '../_shared/operatorAuth.ts';

const corsHeaders = { ...sdkCorsHeaders,
  'Access-Control-Allow-Headers': `${sdkCorsHeaders['Access-Control-Allow-Headers']}, x-dashboard-token` };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceKey);

    const auth = await authorizeOperator(req, supabase, createClient);
    if (!auth.ok) return new Response(JSON.stringify(auth), { status: auth.status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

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

    const targetedClients = (clients || []).filter(reportingRemediationAllowed);
    for (const client of targetedClients) {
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
      // Spend coverage needs every enabled account; a sparse local spend view
      // cannot certify the client total, so this CRM comparison omits spend.
      const compared = compareReportingDays(canonical, daily, Object.fromEntries(checks.map(([, storedKey, sourceKey]) => [storedKey, sourceKey])));
      if (compared.unknownDates.length) unknownClients.push(`${client.name}: ${compared.unknownDates.length} dates lack complete evidence`);
      for (const [label, storedKey, sourceKey] of checks) {
        const supported = compared.checks.filter(row => row.metric === storedKey);
        if (!supported.length) continue;
        const actual = supported.reduce((sum, row) => sum + row.actual, 0);
        const expected = supported.reduce((sum, row) => sum + row.expected, 0);
        const delta = Math.abs(actual - expected);
        const percent = expected ? delta / Math.abs(expected) * 100 : delta ? 100 : 0;
        // Offsetting errors on separate dates still mean unstable date buckets.
        const mismatchedDays = supported.filter(row => Math.abs(row.actual - row.expected) > 0.01).length;
        const mismatch = mismatchedDays > 0;
        totalChecks++;
        if (mismatch) mismatchesFound++;
        items.push({ run_id: run.id, client_id: client.id, metric_name: label,
          source_name: 'v_daily_funnel_day', dashboard_value: actual, source_value: expected,
          delta, delta_percent: Number(percent.toFixed(2)), is_mismatch: mismatch,
          notes: `${supported.length} supported dates; ${mismatchedDays} mismatched dates; ${compared.unknownDates.length} dates with incomplete evidence; comparison is not proof of repair` });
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
    const { error: finishError } = await supabase
      .from("reconciliation_runs")
      .update({
        status: "completed",
        total_checks: totalChecks,
        mismatches_found: mismatchesFound,
        finished_at: new Date().toISOString(),
      })
      .eq("id", run.id);
    if (finishError) throw finishError;

    return new Response(
      JSON.stringify({
        success: true,
        completeEvidence: unknownClients.length === 0,
        runId: run.id,
        totalChecks,
        mismatchesFound,
        unknownClients,
        targetedClients: targetedClients.length,
        excludedClients: (clients || []).length - targetedClients.length,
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

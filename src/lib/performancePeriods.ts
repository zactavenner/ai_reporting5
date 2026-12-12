/** Group only daily rows inside the requested range. Boundary weeks must not
 * disappear because their Monday belongs to the previous year. */
export function performancePeriod(date: string, granularity: 'daily' | 'weekly' | 'monthly'): string {
  if (granularity === 'monthly') return date.slice(0, 7) + '-01';
  if (granularity === 'daily') return date;
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  return d.toISOString().slice(0, 10);
}

export function groupPerformanceRows<T extends { period_start: string; [key: string]: any }>(rows: T[], granularity: 'daily' | 'weekly' | 'monthly'): Array<T & { cpl: number; ctr: number }> {
  const fields = ['ad_spend','impressions','clicks','leads','spam_leads','calls','showed_calls','reconnect_calls','reconnect_showed','commitments','commitment_dollars','funded_count','funded_dollars'];
  const grouped = new Map<string, T>();
  for (const row of rows) {
    const key = performancePeriod(row.period_start, granularity);
    const acc: Record<string, any> = grouped.get(key) || { ...row, period_start: key, ...Object.fromEntries(fields.map(f => [f, 0])) };
    for (const field of fields) acc[field] = Number(acc[field]) + Number(row[field] || 0);
    grouped.set(key, acc as T);
  }
  return [...grouped.values()].sort((a,b) => a.period_start.localeCompare(b.period_start)).map(row => {
    const ratio = (a: number, b: number, scale = 1) => b > 0 ? a / b * scale : 0;
    return { ...row, ctr: ratio(row.clicks,row.impressions,100), cpl: ratio(row.ad_spend,row.leads),
      dollar_per_call: ratio(row.ad_spend,row.calls), dollar_per_show: ratio(row.ad_spend,row.showed_calls),
      show_pct: ratio(row.showed_calls,row.calls,100), cpa: ratio(row.ad_spend,row.funded_count),
      cost_of_capital_pct: ratio(row.ad_spend,row.funded_dollars,100) };
  });
}
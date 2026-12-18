// InjuryPro's scheduled report and contact sync already materialize the
// Pacific-day SQL view. A second writer grouping timestamps by UTC day
// can overwrite those totals and bypass the historical reduction check.
export async function refreshCalendarMetrics(
  clientId: string,
  legacyRefresh: (id: string) => Promise<void>,
) {
  if (clientId === 'a6212f58-0f1d-4d6a-9c1a-0e67163bb6a8') return;
  await legacyRefresh(clientId);
}

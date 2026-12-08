export interface SheetDailyMetric {
  date: string;
  ad_spend: number;
  impressions: number;
  clicks: number;
  ctr: number;
  leads: number;
  spam_leads: number;
  calls: number;
  showed_calls: number;
  commitments: number;
  commitment_dollars: number;
  funded_investors: number;
  funded_dollars: number;
  reconnect_calls: number;
  reconnect_showed: number;
}

export type SheetMetricMapping = {
  columns?: Record<string, string>;
  tabs?: Record<string, string>;
};

export type SheetMetricPart = {
  title: string;
  daily: SheetDailyMetric[];
};

export const SHEET_NUMERIC_FIELDS = [
  'ad_spend',
  'impressions',
  'clicks',
  'leads',
  'spam_leads',
  'calls',
  'showed_calls',
  'commitments',
  'commitment_dollars',
  'funded_investors',
  'funded_dollars',
  'reconnect_calls',
  'reconnect_showed',
] as const;

type NumericField = typeof SHEET_NUMERIC_FIELDS[number];

const FIELD_TAB_KEY: Record<NumericField, string | null> = {
  ad_spend: 'ad_spend',
  impressions: 'ad_spend',
  clicks: 'ad_spend',
  leads: 'leads',
  spam_leads: 'bad_leads',
  calls: 'discovery_calls',
  showed_calls: 'showed_calls',
  commitments: 'commitments',
  commitment_dollars: 'commitments',
  funded_investors: 'funded_investors',
  funded_dollars: 'funded_investors',
  reconnect_calls: 'reconnect_calls',
  reconnect_showed: 'reconnect_showed',
};

const STANDARD_TAB_TITLES: Record<string, string> = {
  ad_spend: 'fb spend',
  leads: 'leads',
  bad_leads: 'bad leads',
  discovery_calls: 'discovery call',
  showed_calls: 'discovery call outcomes',
  reconnect_calls: 'reconnect call',
  reconnect_showed: 'reconnect call showed',
  commitments: 'committed investors',
  funded_investors: 'funded investors',
};

/** Exact standard-template tabs are authoritative even before settings are saved. */
export function resolveSheetTabMapping(
  fetchedTitles: string[],
  explicitMapping: Record<string, string> = {},
): Record<string, string> {
  const resolved = { ...explicitMapping };
  const exactTitles = new Map(fetchedTitles.map((title) => [title.trim().toLowerCase(), title]));
  for (const [key, standardTitle] of Object.entries(STANDARD_TAB_TITLES)) {
    if (resolved[key]) continue;
    const exact = exactTitles.get(standardTitle);
    if (exact) resolved[key] = exact;
  }
  return resolved;
}

export function emptySheetDaily(date: string): SheetDailyMetric {
  return {
    date,
    ad_spend: 0,
    impressions: 0,
    clicks: 0,
    ctr: 0,
    leads: 0,
    spam_leads: 0,
    calls: 0,
    showed_calls: 0,
    commitments: 0,
    commitment_dollars: 0,
    funded_investors: 0,
    funded_dollars: 0,
    reconnect_calls: 0,
    reconnect_showed: 0,
  };
}

/** Accept both the legacy flat column mapping and the saved { columns, tabs } shape. */
export function splitSheetMetricMapping(
  mapping: unknown,
  legacyTabMapping?: unknown,
): { columns: Record<string, string>; tabs: Record<string, string> } {
  const input = mapping && typeof mapping === 'object' && !Array.isArray(mapping)
    ? mapping as Record<string, unknown>
    : {};
  const legacyTabs = legacyTabMapping && typeof legacyTabMapping === 'object' && !Array.isArray(legacyTabMapping)
    ? legacyTabMapping as Record<string, unknown>
    : {};
  const rawColumns = input.columns && typeof input.columns === 'object' && !Array.isArray(input.columns)
    ? input.columns as Record<string, unknown>
    : input;
  const rawTabs = input.tabs && typeof input.tabs === 'object' && !Array.isArray(input.tabs)
    ? input.tabs as Record<string, unknown>
    : legacyTabs;

  const strings = (value: Record<string, unknown>) => Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0),
  );
  return { columns: strings(rawColumns), tabs: strings(rawTabs) };
}

/**
 * A daily tab can contain several campaigns for one date. Sum those rows within
 * the tab before comparing tabs; taking MAX here would silently discard spend.
 */
export function sumSheetRowsWithinTab(rows: SheetDailyMetric[]): SheetDailyMetric[] {
  const byDate = new Map<string, SheetDailyMetric>();
  for (const row of rows) {
    const acc = byDate.get(row.date) ?? emptySheetDaily(row.date);
    for (const field of SHEET_NUMERIC_FIELDS) acc[field] += Number(row[field]) || 0;
    byDate.set(row.date, acc);
  }
  return [...byDate.values()]
    .map((row) => ({
      ...row,
      ctr: row.impressions > 0 ? (row.clicks / row.impressions) * 100 : 0,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Explicit tab mappings are authoritative for their KPI. Other tabs cannot
 * contribute that field, and a missing mapped tab never falls back silently.
 * Unmapped fields retain the legacy MAX-across-tabs de-duplication behavior.
 */
export function mergeSheetMetricParts(
  parts: SheetMetricPart[],
  tabMapping: Record<string, string> = {},
): { daily: SheetDailyMetric[]; partsByTab: SheetMetricPart[] } {
  const partsByTab = parts.map((part) => ({
    title: part.title,
    daily: sumSheetRowsWithinTab(part.daily),
  }));
  const byDate = new Map<string, SheetDailyMetric>();

  for (const part of partsByTab) {
    for (const row of part.daily) {
      const acc = byDate.get(row.date) ?? emptySheetDaily(row.date);
      byDate.set(row.date, acc);
      for (const field of SHEET_NUMERIC_FIELDS) {
        const tabKey = FIELD_TAB_KEY[field];
        const mappedTab = tabKey ? tabMapping[tabKey] : undefined;
        if (mappedTab && mappedTab !== part.title) continue;
        acc[field] = Math.max(acc[field], Number(row[field]) || 0);
      }
      acc.ctr = acc.impressions > 0 ? (acc.clicks / acc.impressions) * 100 : 0;
    }
  }

  return {
    daily: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    partsByTab,
  };
}

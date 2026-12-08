// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  emptySheetDaily,
  mergeSheetMetricParts,
  resolveSheetTabMapping,
  splitSheetMetricMapping,
  sumSheetRowsWithinTab,
  type SheetDailyMetric,
} from '../../supabase/functions/_shared/sheetMetricAggregation';

function row(date: string, values: Partial<SheetDailyMetric>): SheetDailyMetric {
  return { ...emptySheetDaily(date), ...values };
}

describe('sheet metric aggregation', () => {
  it('sums every same-day campaign row instead of keeping only the largest', () => {
    const result = sumSheetRowsWithinTab([
      row('2026-09-03', { ad_spend: 10.25, impressions: 100, clicks: 4 }),
      row('2026-09-03', { ad_spend: 20.5, impressions: 200, clicks: 6 }),
      row('2026-09-04', { ad_spend: 7 }),
    ]);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      date: '2026-09-03',
      ad_spend: 30.75,
      impressions: 300,
      clicks: 10,
    });
    expect(result[0].ctr).toBeCloseTo(10 / 3);
    expect(result[1].ad_spend).toBe(7);
  });

  it('uses mapped KPI tabs and never mixes Meta lead totals into CRM lead rows', () => {
    const result = mergeSheetMetricParts([
      {
        title: 'FB Spend',
        daily: [
          row('2026-11-16', { ad_spend: 200, leads: 9 }),
          row('2026-11-16', { ad_spend: 257.15, leads: 8 }),
        ],
      },
      { title: 'Leads', daily: [row('2026-11-16', { leads: 9 })] },
      { title: 'Discovery Call', daily: [row('2026-11-16', { calls: 4 })] },
      { title: 'Discovery Call Outcomes', daily: [row('2026-11-16', { showed_calls: 3 })] },
      { title: 'Committed Investors', daily: [row('2026-11-16', { commitments: 2, commitment_dollars: 100000 })] },
      { title: 'Funded Investors', daily: [row('2026-11-16', { funded_investors: 1, funded_dollars: 50000 })] },
    ], {
      ad_spend: 'FB Spend',
      leads: 'Leads',
      discovery_calls: 'Discovery Call',
      commitments: 'Committed Investors',
      funded_investors: 'Funded Investors',
    });

    expect(result.daily).toHaveLength(1);
    expect(result.daily[0]).toMatchObject({
      ad_spend: 457.15,
      leads: 9,
      calls: 4,
      showed_calls: 3,
      commitments: 2,
      commitment_dollars: 100000,
      funded_investors: 1,
      funded_dollars: 50000,
    });
  });

  it('fails closed when a mapped KPI tab has no usable rows', () => {
    const result = mergeSheetMetricParts([
      { title: 'FB Spend', daily: [row('2026-12-01', { ad_spend: 100, leads: 12 })] },
    ], { leads: 'Leads' });

    expect(result.daily[0].ad_spend).toBe(100);
    expect(result.daily[0].leads).toBe(0);
  });

  it('retains MAX de-duplication across tabs for unmapped fields', () => {
    const result = mergeSheetMetricParts([
      { title: 'Q4 Leads', daily: [row('2026-12-01', { leads: 4 })] },
      { title: 'Leads Archive', daily: [row('2026-12-01', { leads: 4 })] },
    ]);

    expect(result.daily[0].leads).toBe(4);
  });

  it('prefers exact standard-template record tabs without fuzzy title matching', () => {
    const mapping = resolveSheetTabMapping(['FB Spend', 'Leads', 'Discovery Call', 'Committed Investors']);
    const result = mergeSheetMetricParts([
      { title: 'FB Spend', daily: [row('2026-11-01', { ad_spend: 100, leads: 286 })] },
      { title: 'Leads', daily: [row('2026-11-01', { leads: 143 })] },
      { title: 'Discovery Call', daily: [row('2026-11-01', { calls: 91 })] },
      { title: 'Committed Investors', daily: [row('2026-11-01', { commitments: 4 })] },
    ], mapping);

    expect(mapping).toMatchObject({
      ad_spend: 'FB Spend',
      leads: 'Leads',
      discovery_calls: 'Discovery Call',
      commitments: 'Committed Investors',
    });
    expect(result.daily[0]).toMatchObject({ ad_spend: 100, leads: 143, calls: 91, commitments: 4 });
    expect(resolveSheetTabMapping(['FB Spend', 'Q4 Leads']).leads).toBeUndefined();
  });

  it('reads saved tab and column mappings while supporting the legacy flat shape', () => {
    expect(splitSheetMetricMapping({
      columns: { ad_spend: 'Ad Spend' },
      tabs: { leads: 'Leads', ad_spend: 'FB Spend' },
    })).toEqual({
      columns: { ad_spend: 'Ad Spend' },
      tabs: { leads: 'Leads', ad_spend: 'FB Spend' },
    });
    expect(splitSheetMetricMapping({ ad_spend: 'Spend' }, { leads: 'Leads' })).toEqual({
      columns: { ad_spend: 'Spend' },
      tabs: { leads: 'Leads' },
    });
  });
});

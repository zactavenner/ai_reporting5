import { describe, expect, it } from 'vitest';
import { groupPerformanceRows, performancePeriod } from '../lib/performancePeriods';

describe('historical periods', () => {
  it('keeps January events in a week whose Monday is in the prior year', () => {
    expect(performancePeriod('2026-01-01', 'weekly')).toBe('2025-12-29');
    expect(groupPerformanceRows([{ period_start:'2026-01-01', ad_spend:100, leads:2 }], 'weekly')[0].ad_spend).toBe(100);
  });
  it('derives ratios from summed numerators and denominators', () => {
    const days = [{ period_start:'2026-12-01',ad_spend:100,leads:1,clicks:10,impressions:100 }, { period_start:'2026-12-02',ad_spend:100,leads:9,clicks:5,impressions:900 }];
    const [month] = groupPerformanceRows(days,'monthly');
    expect(month.ad_spend).toBe(200);
    expect(month.leads).toBe(10);
    expect(month.cpl).toBe(20);
    expect(month.ctr).toBe(1.5);
    expect(groupPerformanceRows(days,'weekly').reduce((s,r)=>s+r.ad_spend,0)).toBe(200);
  });
});
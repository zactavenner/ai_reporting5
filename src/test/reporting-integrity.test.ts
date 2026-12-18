import { refreshCalendarMetrics } from '../../supabase/functions/sync-calendar-appointments/metrics';
import { describe, expect, it } from 'vitest';
import { canonicalCrmPatch, compareReportingDays, completeMetaPages, completeReportRows, historicalReduction, materializeCanonicalCrm, metaLeadCount, preserveCapitalHistory, reportDate, reportingCheckWindow, reportingMetaAccounts, reportingRemediationAllowed, shiftReportDate } from '../../supabase/functions/_shared/reportingIntegrity';

const row = { client_id:'A',date:'2026-12-01',leads_total:2,leads_bad:0,discovery_booked:3,discovery_eligible:1,discovery_showed:1,reconnect_booked:0,reconnect_showed:0,commitments:1,commitment_dollars:50000,funded_count:0,funded_dollars:0 };
function store(source: any[], old: any[], auditFails = false) {
  const state = { metrics: old, writes: 0, audits: [] as any[] };
  const sb = { from(table: string) {
    let action = 'read', payload: any;
    const result = () => {
      if (table === 'clients') return { data: { id:'A',ghl_sync_status:'healthy',hubspot_sync_status:'disconnected' }, error:null };
      if (table === 'sync_logs' && action === 'insert') return { data: auditFails ? null : {id:'audit'}, error:auditFails ? new Error('audit failed') : null };
      if (table === 'daily_metrics' && action === 'upsert') {
        for (const p of payload) {
          const existing = state.metrics.find(m=>m.date===p.date);
          if (existing) Object.assign(existing,p); else state.metrics.push(p);
        }
        state.writes++; return {error:null};
      }
      return {data:table==='v_daily_funnel_day'?source:table==='daily_metrics'?state.metrics:[],error:null};
    };
    const q: any = {
      select:()=>q,eq:()=>q,gte:()=>q,lte:()=>q,order:()=>q,
      range:async(from:number,to:number)=>{const r=result();return {...r,data:Array.isArray(r.data)?r.data.slice(from,to+1):r.data};},single:async()=>result(),
      insert:(p:any)=>{action='insert';payload=p;state.audits.push(p);return q;},
      upsert:(p:any)=>{action='upsert';payload=p;return q;},update:()=>q,
      then:(resolve:any,reject:any)=>Promise.resolve(result()).then(resolve,reject),
    };return q;
  }};
  return {sb,state};
}
describe('reporting integrity', () => {
  it('continues after short server-capped pages until a verified empty read', async () => {
    const rows=[1,2,3,4,5];const offsets:number[]=[];
    const result=await completeReportRows(()=>({range:async(from:number)=>{offsets.push(from);return {data:rows.slice(from,from+2),error:null};}}),1000);
    expect(result).toEqual(rows);expect(offsets).toEqual([0,2,4,5]);
  });
  it.each(['Downsteam Fund', 'Downstream Fund', 'JJ Dental', 'NorthStrive®', 'retireatlas.com'])('leaves %s out of targeted remediation', name => {
    expect(reportingRemediationAllowed({name})).toBe(false);
  });
  it('keeps AMT and dynamically discovered active clients eligible', () => {
    expect(reportingRemediationAllowed({name:'AMT Capital Fund 3'})).toBe(true);
    expect(reportingRemediationAllowed({name:'New active client'})).toBe(true);
  });
  it('marks missing evidence unknown and retains offsetting date-bucket discrepancies', () => {
    const result = compareReportingDays([{date:'2026-12-01',leads_total:2},{date:'2026-12-02',leads_total:3}],
      [{date:'2026-12-01',leads:3},{date:'2026-12-02',leads:2},{date:'2026-12-03',leads:9}], {leads:'leads_total'});
    expect(result.unknownDates).toEqual(['2026-12-03']);
    expect(result.checks.filter(r => r.expected !== r.actual)).toHaveLength(2);
    expect(result.checks.reduce((s,r)=>s+r.expected-r.actual,0)).toBe(0);
  });
  it('uses local midnight and DST-aware calendar dates', () => {
    expect(reportDate('2026-01-01T07:59:59Z')).toBe('2025-12-31');
    expect(reportDate('2026-01-01T08:00:00Z')).toBe('2026-01-01');
    expect(reportDate('2026-03-08T09:59:59Z')).toBe('2026-03-08');
    expect(reportDate('2026-03-08T10:00:00Z')).toBe('2026-03-08');
    expect(shiftReportDate('2026-03-08',1)).toBe('2026-03-09');
  });
  it('anchors monthly and weekly audit windows on the local yesterday, including month boundaries', () => {
    expect(reportingCheckWindow('monthly',new Date('2026-12-01T00:00:00Z'))).toEqual({startDate:'2026-11-01',endDate:'2026-11-29'});
    expect(reportingCheckWindow('monthly',new Date('2026-12-01T08:00:00Z'))).toEqual({startDate:'2026-11-01',endDate:'2026-11-30'});
    expect(reportingCheckWindow('weekly',new Date('2026-03-09T07:00:00Z'))).toEqual({startDate:'2026-03-02',endDate:'2026-03-08'});
  });
  it('reads all pages and rejects an incomplete subsequent page', async () => {
    const build = () => ({ range: async (from: number) => from === 0 ? { data:[1,2],error:null } : from === 2 ? {data:[3],error:null} : {data:[],error:null} });
    expect(await completeReportRows(build,2)).toEqual([1,2,3]);
    await expect(completeReportRows(() => ({range:async (from:number)=>from===0?{data:[1,2]}:{error:new Error('failed page')}}),2)).rejects.toThrow('failed page');
  });
  it('preserves canonical event dates, separates commitment from received funding, and never writes marketing', () => {
    const patch = canonicalCrmPatch(row);
    expect(patch.date).toBe('2026-12-01');
    expect(patch.calls).toBe(3); expect(patch.showed_calls).toBe(1);
    expect(patch.commitment_dollars).toBe(50000); expect(patch.funded_dollars).toBe(0);
    expect(patch).not.toHaveProperty('ad_spend');
  });
  it('rejects an unknown canonical count instead of converting null to zero', () => {
    expect(()=>canonicalCrmPatch({...row,leads_total:null})).toThrow('Incomplete canonical metric');
  });
  it('counts a Meta lead once when aliases overlap', () => {
    expect(metaLeadCount([{action_type:'lead',value:'12'},{action_type:'onsite_conversion.lead_grouped',value:'12'},{action_type:'leadgen.other',value:'12'}])).toBe(12);
  });
  it('keeps historical funding when the current stage changes and never uses creation date as commitment date', () => {
    expect(preserveCapitalHistory({funded_amount:50000,commitment_amount:50000,funded_at:'2026-10-01T12:00:00Z',committed_at:'2026-09-01T12:00:00Z'}, {isFunded:false,isCommitted:true,amount:75000,closeDate:'2026-12-01T12:00:00Z'})).toEqual({funded_amount:50000,commitment_amount:75000,funded_at:'2026-10-01T12:00:00Z',committed_at:'2026-09-01T12:00:00Z'});
    expect(preserveCapitalHistory(null,{isFunded:false,isCommitted:true,amount:100000})).toEqual({funded_amount:0,commitment_amount:100000,funded_at:null,committed_at:null});
  });
  it('honors explicit account exclusions and preserves legacy-only accounts', () => {
    const c = {id:'A',meta_ad_account_id:'act_1',meta_ad_account_ids:['2','3']};
    expect(reportingMetaAccounts(c,[{client_id:'A',provider:'meta',provider_account_id:'1',rollup_enabled:false},{client_id:'A',provider:'meta',provider_account_id:'2',rollup_enabled:true},{client_id:'B',provider:'meta',provider_account_id:'4'}])).toEqual(['2','3']);
  });
  it('follows every Meta page and deduplicates repeated campaign IDs', async () => {
    let calls = 0;
    const read = async () => new Response(JSON.stringify(++calls === 1 ? {data:[{campaign_id:'1',spend:'10'}],paging:{next:'https://graph.facebook.com/v21.0/act_1/insights?after=next'}} : {data:[{campaign_id:'1',spend:'10'},{campaign_id:'2',spend:'20'}]}));
    const rows = await completeMetaPages(new URL('https://graph.facebook.com/v21.0/act_1/insights'),read);
    expect(calls).toBe(2);expect(rows.reduce((s,r)=>s+Number(r.spend),0)).toBe(30);
  });
  it('rejects a failed Meta page rather than returning partial history', async () => {
    let calls = 0;
    await expect(completeMetaPages(new URL('https://graph.facebook.com/v21.0/act_1/insights'),async()=> ++calls===1 ? new Response(JSON.stringify({data:[{campaign_id:'1'}],paging:{next:'https://graph.facebook.com/v21.0/act_1/insights?after=next'}})) : new Response('provider unavailable',{status:503}))).rejects.toThrow('[503]');
  });
  it('does not write history when a canonical read fails', async () => {
    const writes: string[]=[];
    const sb = {from:(table:string)=>{writes.push(table);return {select:()=>({eq:()=>({gte:()=>({lte:()=>({order:()=>({range:async()=>({error:new Error('read failed')})})})})})})}}};
    const result=await materializeCanonicalCrm(sb,'A','2026-12-01','2026-12-02');
    expect(result.errors).toEqual(['read failed']);expect(writes).toEqual(['v_daily_funnel_day']);
  });
  it('retains previous values and repeated sync is idempotent without erasing spend', async () => {
    const {sb,state}=store([row],[{...canonicalCrmPatch(row),leads:1,ad_spend:999}]);
    expect((await materializeCanonicalCrm(sb,'A','2026-12-01','2026-12-02')).daysUpdated).toBe(1);
    expect(state.metrics[0].ad_spend).toBe(999);
    expect(JSON.parse(state.audits[0].error_message).previous[0].leads).toBe(1);
    expect((await materializeCanonicalCrm(sb,'A','2026-12-01','2026-12-02')).daysUpdated).toBe(0);
    expect(state.writes).toBe(1);
  });
  it('does not replace a known historical day with missing upstream data', async () => {
    const {sb,state}=store([],[{client_id:'A',date:'2026-12-01',leads:42,ad_spend:900}]);
    expect((await materializeCanonicalCrm(sb,'A','2026-12-01','2026-12-02')).daysUpdated).toBe(0);
    expect(state.metrics[0].leads).toBe(42);expect(state.writes).toBe(0);
  });
  it('refuses a mutation if its retained audit cannot be saved', async () => {
    const {sb,state}=store([row],[{...canonicalCrmPatch(row),leads:1}],true);
    expect((await materializeCanonicalCrm(sb,'A','2026-12-01','2026-12-02')).errors).toEqual(['audit failed']);
    expect(state.metrics[0].leads).toBe(1);expect(state.writes).toBe(0);
  });
  it('withholds downward history corrections until upstream completeness is verified', async () => {
    expect(historicalReduction({leads:42},{leads:2})).toBe(true);
    const {sb,state}=store([row],[{...canonicalCrmPatch(row),leads:42}]);
    const result=await materializeCanonicalCrm(sb,'A','2026-12-01','2026-12-02');
    expect(result.errors[0]).toContain('withheld');expect(state.metrics[0].leads).toBe(42);expect(state.writes).toBe(0);
  });
});


describe('calendar metric ownership', () => {
  it('keeps both calendar refresh paths from overwriting InjuryPro Pacific counts', async () => {
    const writes: string[] = [];
    const legacy = async (id: string) => { writes.push(id); };
    const ipc = 'a6212f58-0f1d-4d6a-9c1a-0e67163bb6a8';
    const booked = '2026-11-29T01:28:01Z';
    expect(reportDate(booked)).toBe('2026-11-28');
    expect(booked.split('T')[0]).toBe('2026-11-29');
    await refreshCalendarMetrics(ipc, legacy);
    await refreshCalendarMetrics(ipc, legacy);
    expect(writes).toEqual([]);
    await refreshCalendarMetrics('other-client', legacy);
    expect(writes).toEqual(['other-client']);
  });
});

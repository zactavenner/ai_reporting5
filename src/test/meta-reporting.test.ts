import { beforeEach, describe, expect, it } from 'vitest';
import { assertMetaReportingTarget, createMetaReportingReader, metaExpiryState, metaFailureStatus, metaRetryDelay, verifyCampaignSpend } from '../../supabase/functions/_shared/metaReporting';
const client={id:'client-a',meta_ad_account_id:'123',meta_access_token:'fake-expired'};
const target=new URL('https://graph.facebook.com/v21.0/act_123/insights');
const db={from(table:string){const q:any={select:()=>q,eq:()=>q,order:()=>q,range:async()=>({data:[],error:null}),maybeSingle:async()=>({data:null,error:null}),insert:async()=>({error:null})};return q;}};
beforeEach(()=>{(globalThis as any).Deno={env:{get:(k:string)=>({META_ADS_API_KEY:'fake-connection',LOVABLE_API_KEY:'fake-key'} as any)[k]}};});
describe('scoped Meta reporting',()=>{
 it('verifies account and campaign daily totals without inventing missing spend rows',()=>{
  const rows=[{date_start:'2026-12-01',campaign_id:'one',spend:'4.25'},{date_start:'2026-12-01',campaign_id:'two',spend:'5.75'}];
  expect(verifyCampaignSpend([{date_start:'2026-12-01',spend:'10'}],rows)).toEqual(rows);
  expect(verifyCampaignSpend([],[])).toEqual([]);
  expect(()=>verifyCampaignSpend([{date_start:'2026-12-01',spend:'11'}],rows)).toThrow('disagreement');
  expect(()=>verifyCampaignSpend([{date_start:'2026-12-01',spend:'10'}],[...rows,rows[0]])).toThrow('Duplicate');
 });
 it('warns seven days before expiry and never calls missing expiry non-expiring',()=>{
  const now=Date.parse('2026-12-12T00:00:00Z');
  expect(metaExpiryState(null,now)).toBe('unknown');
  expect(metaExpiryState('2026-12-19T00:00:00Z',now)).toBe('expires_soon');
  expect(metaExpiryState('2026-12-20T00:00:00Z',now)).toBe('valid');
  expect(metaExpiryState('2026-12-11T00:00:00Z',now)).toBe('expired');
 });
 it('rejects foreign accounts, hosts, and mutation targets',()=>{
  expect(()=>assertMetaReportingTarget(target,['123'])).not.toThrow();
  for(const u of ['https://graph.facebook.com/v21.0/act_456/insights','https://evil.example/v21.0/act_123/insights','https://graph.facebook.com/v21.0/act_123/leadgen_forms']) expect(()=>assertMetaReportingTarget(new URL(u),['123'])).toThrow();
 });
 it('reads real expiry metadata once per credential without returning credential material',async()=>{
  let debugCalls=0;
  const reader=await createMetaReportingReader(db,client,'test',{inspectExpiry:true,fetcher:async u=>{
   if(String(u).includes('debug_token')){debugCalls++;return new Response(JSON.stringify({data:{expires_at:1800000000}}),{status:200});}
   return new Response('{"data":[]}',{status:200});
  }});
  await reader.fetch(target);await reader.fetch(target);
  expect(debugCalls).toBe(1);expect(reader.expiresAt).toBe(new Date(1800000000*1000).toISOString());
  expect(JSON.stringify(reader.evidence)).not.toContain('fake-expired');
 });
 it('does not retry invalid authentication or permissions',()=>{
  expect(metaFailureStatus(401,{error:{code:190}})).toBe('reauthorization_required');
  expect(metaRetryDelay(401,{error:{code:190}},null,0)).toBeNull();
  expect(metaRetryDelay(403,{error:{code:200}},null,0)).toBeNull();
 });
 it('honors cooldown and bounds transient retry',()=>{
  expect(metaRetryDelay(429,{},'7',0)).toBe(7000);
  expect(metaRetryDelay(429,{},'60',0)).toBeNull();
  expect(metaRetryDelay(429,{},null,0)).toBeNull();
  expect(metaRetryDelay(503,{},null,0)).toBe(1000);
 });
 it('falls back once to authorized connection and does not reuse failed credential on later dates',async()=>{
  const calls:string[]=[];
  const reader=await createMetaReportingReader(db,client,'test',{fetcher:async u=>{
   calls.push(String(u));return String(u).includes('connector-gateway') ? new Response('{"data":[]}',{status:200}) : new Response('{"error":{"code":190}}',{status:401});
  }});
  await reader.fetch(target);await reader.fetch(target);
  expect(calls.filter(u=>u.includes('graph.facebook.com'))).toHaveLength(1);
  expect(calls.filter(u=>u.includes('connector-gateway'))).toHaveLength(2);
  expect(reader.source).toBe('meta_connection');
  expect(JSON.stringify(reader.evidence)).not.toContain('fake-');
 });
 it('fails closed without fabricated zero rows when all credentials fail',async()=>{
  const reader=await createMetaReportingReader(db,client,'test',{fetcher:async()=>new Response('{"error":{"code":190}}',{status:401})});
  await expect(reader.fetch(target)).rejects.toThrow('verified history preserved');
 });
 it('retries a temporary failure once and keeps provider cooldown',async()=>{
  let n=0;const waits:number[]=[];
  const reader=await createMetaReportingReader(db,client,'test',{fetcher:async()=>++n===1 ? new Response('{}',{status:503}) : new Response('{"data":[]}',{status:200}),sleep:async ms=>{waits.push(ms);}});
  await reader.fetch(target);expect(n).toBe(2);expect(waits).toEqual([1000]);
 });
});

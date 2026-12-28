/** Incident-scoped, audited positive-spend repair. No sheet/source-record writes. */
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders as sdkCors } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3';
import { authorizeOperator } from '../_shared/operatorAuth.ts';
import { createMetaReportingReader, verifyCampaignSpend } from '../_shared/metaReporting.ts';
import { completeMetaPages, completeReportRows, metaLeadCount, reportingRemediationAllowed } from '../_shared/reportingIntegrity.ts';
const corsHeaders={...sdkCors,'Access-Control-Allow-Headers':`${sdkCors['Access-Control-Allow-Headers']}, x-dashboard-token`};
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...corsHeaders,'Content-Type':'application/json'}});
const schema=z.object({client_id:z.string().uuid(),from:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),to:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),apply:z.boolean().default(false),reason:z.enum(['historical','rolling']).default('historical'),internal_secret:z.string().optional()});
Deno.serve(async req=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:corsHeaders});
  if(req.method!=='POST')return json({error:'method_not_allowed'},405);
  const parsed=schema.safeParse(await req.json().catch(()=>null));
  if(!parsed.success)return json({error:'invalid_input'},400);
  const body=parsed.data;
  const span=(Date.parse(body.to)-Date.parse(body.from))/86400000;
  if(!Number.isFinite(span)||span<0||span>30||body.to>=new Date().toISOString().slice(0,10))return json({error:'completed_31_day_window_required'},400);
  const sb=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const internal=Deno.env.get('INTERNAL_FUNCTION_PASSWORD');
  if(!internal || body.internal_secret!==internal){const auth=await authorizeOperator(req,sb,createClient,body);if(!auth.ok)return json({error:auth.error},auth.status);}
  const {data:client,error}=await sb.from('clients').select('id,name,status,meta_ad_account_id,meta_ad_account_ids,meta_access_token,meta_system_user_token').eq('id',body.client_id).single();
  if(error||!client||client.status!=='active')return json({error:'active_client_required'},404);
  if(!reportingRemediationAllowed(client))return json({skipped:true,reason:'excluded_client'});
  try{
    const reader=await createMetaReportingReader(sb,client,'meta-reporting-backfill');
    if(!reader.accounts.length)throw new Error('No mapped accounts');
    const payload:any[]=[];
    for(const id of reader.accounts){
      const base=new URL(`https://graph.facebook.com/v21.0/act_${id}/insights`);
      base.searchParams.set('time_range',JSON.stringify({since:body.from,until:body.to}));base.searchParams.set('time_increment','1');base.searchParams.set('limit','500');base.searchParams.set('fields','date_start,spend');
      const accountDays=await completeMetaPages(base,u=>reader.fetch(u),'date_start');
      base.searchParams.set('level','campaign');base.searchParams.set('fields','date_start,campaign_id,campaign_name,spend,impressions,clicks,reach,frequency,ctr,cpm,cpc,actions');
      const campaignDays=await completeMetaPages(base,u=>reader.fetch(u),['date_start','campaign_id']);
      for(const r of verifyCampaignSpend(accountDays,campaignDays)){
        if(r.date_start<body.from||r.date_start>body.to)throw new Error('Meta returned an out-of-range date');
        const leads=metaLeadCount(r.actions);
        payload.push({client_id:client.id,client_name:client.name,ad_account_id:`act_${id}`,date:r.date_start,campaign_id:String(r.campaign_id),campaign_name:r.campaign_name||'',spend:Number(r.spend),impressions:Number(r.impressions||0),clicks:Number(r.clicks||0),leads,reach:Number(r.reach||0),frequency:Number(r.frequency||0),ctr:Number(r.ctr||0),cpm:Number(r.cpm||0),cpc:Number(r.cpc||0),cost_per_lead:leads>0?Number(r.spend)/leads:null});
      }
    }
    // Complete all mapped-account source reads before any mutation.
    const previous=await completeReportRows(()=>sb.from('ad_spend_daily').select('*').eq('client_id',client.id).gte('date',body.from).lte('date',body.to).order('id'));
    const key=(r:any)=>`${r.ad_account_id.replace(/^act_/,'')}:${r.date}:${r.campaign_id}`;
    const byKey=new Map(previous.map(r=>[key(r),r]));
    const proposed=payload.filter(p=>{const old=byKey.get(key(p));return !old||(body.reason==='rolling'?['spend','impressions','clicks','leads']:Object.keys(p)).some(k=>p[k]!==old[k]&&!(typeof p[k]==='number'&&Number(p[k])===Number(old[k])));});
    if(!body.apply)return json({client_name:client.name,from:body.from,to:body.to,accounts:reader.accounts.length,verified_rows:payload.length,proposed_rows:proposed.length,dry_run:true});
    let written=0;
    const auditIds:string[]=[];
    for(let offset=0;offset<proposed.length;offset+=100){
      const batch=proposed.slice(offset,offset+100);
      const {data:audit,error:auditError}=await sb.from('sync_logs').insert({client_id:client.id,sync_type:'reporting_meta_spend_repair',status:'in_progress',records_synced:0,error_message:JSON.stringify({incident_key:body.reason==='rolling'?'meta-reporting-rolling-reconcile':'meta-reporting-campaign-backfill-2026-12-12',from:body.from,to:body.to,accounts:reader.accounts,source:reader.source,verified_against:'Complete account daily and campaign daily Meta insights',previous:batch.map(p=>byKey.get(key(p))||{client_id:client.id,ad_account_id:p.ad_account_id,date:p.date,campaign_id:p.campaign_id,absent:true}),proposed:batch})}).select('id').single();
      if(auditError||!audit)throw new Error('Repair audit unavailable; history preserved');
      auditIds.push(audit.id);
      const {error:writeError}=await sb.from('ad_spend_daily').upsert(batch.map(p=>({...p,synced_at:new Date().toISOString()})),{onConflict:'client_id,ad_account_id,campaign_id,date'});
      if(writeError)throw new Error('Audited spend write failed');
      written+=batch.length;
      const {error:markError}=await sb.from('sync_logs').update({status:'success',records_synced:batch.length,completed_at:new Date().toISOString()}).eq('id',audit.id).eq('client_id',client.id);
      if(markError)throw new Error('Spend saved with retained audit; completion marker unavailable');
    }
    const after=await completeReportRows(()=>sb.from('ad_spend_daily').select('*').eq('client_id',client.id).gte('date',body.from).lte('date',body.to).order('id'));
    const afterMap=new Map(after.map(r=>[key(r),r]));
    const verified=proposed.filter(p=>Number(afterMap.get(key(p))?.spend)===p.spend).length;
    return json({client_name:client.name,from:body.from,to:body.to,accounts:reader.accounts.length,source:reader.source,verified_rows:payload.length,written_rows:written,readback_rows:verified,audit_ids:auditIds,complete:verified===written});
  }catch(e){return json({error:e instanceof Error?e.message:'Source unavailable; history preserved'},409);}
});

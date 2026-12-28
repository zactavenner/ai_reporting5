import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders as sdkCors } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3';
import { authorizeOperator } from '../_shared/operatorAuth.ts';
import { createMetaReportingReader, metaExpiryState } from '../_shared/metaReporting.ts';
import { completeMetaPages, completeReportRows, reportingRemediationAllowed } from '../_shared/reportingIntegrity.ts';
const corsHeaders={...sdkCors,'Access-Control-Allow-Headers':`${sdkCors['Access-Control-Allow-Headers']}, x-dashboard-token`};
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...corsHeaders,'Content-Type':'application/json'}});
const schema=z.object({client_id:z.string().uuid().optional(),from:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),to:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),internal_secret:z.string().optional()});
Deno.serve(async req=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:corsHeaders});
  if(req.method!=='POST')return json({error:'method_not_allowed'},405);
  const parsed=schema.safeParse(await req.json().catch(()=>null));
  if(!parsed.success)return json({error:'invalid_input'},400);
  const body=parsed.data;
  const span=(Date.parse(body.to)-Date.parse(body.from))/86400000;
  if(!Number.isFinite(span)||span<0||span>366)return json({error:'invalid_date_range'},400);
  const sb=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const internal=Deno.env.get('INTERNAL_FUNCTION_PASSWORD');
  if(!internal || body.internal_secret!==internal){
    const auth=await authorizeOperator(req,sb,createClient,body);
    if(!auth.ok)return json({error:auth.error},auth.status);
  }
  try{
    const clients=await completeReportRows(()=>{
      let q=sb.from('clients').select('id,name,meta_ad_account_id,meta_ad_account_ids,meta_access_token,meta_system_user_token').in('status',['active','onboarding','paused']).order('id');
      if(body.client_id)q=q.eq('id',body.client_id);return q;
    });
    const results=[];
    for(const c of clients.filter(reportingRemediationAllowed)){
      const reader=await createMetaReportingReader(sb,c,'meta-reporting-health',{inspectExpiry:true});
      const accounts=[];
      for(const id of reader.accounts){
        try{
          const account=await reader.fetch(new URL(`https://graph.facebook.com/v21.0/act_${id}?fields=id,name,currency,timezone_name`));
          const info=await account.json();
          const url=new URL(`https://graph.facebook.com/v21.0/act_${id}/insights`);
          url.searchParams.set('fields','date_start,spend,impressions,clicks');
          url.searchParams.set('time_range',JSON.stringify({since:body.from,until:body.to}));
          url.searchParams.set('time_increment','1');url.searchParams.set('limit','500');
          const days=await completeMetaPages(url,u=>reader.fetch(u),'date_start');
          accounts.push({account_id:id,account_name:info.name,currency:info.currency,timezone:info.timezone_name,state:'accessible',source:reader.source,composio:reader.composioState(id),expires_at:reader.expiresAt,expiry_state:metaExpiryState(reader.expiresAt),from:body.from,to:body.to,days,total_spend:days.reduce((s,r)=>s+Number(r.spend),0)});
        }catch(e){accounts.push({account_id:id,state:'unavailable',composio:reader.composioState(id),message:e instanceof Error?e.message:'Source unavailable'});}
      }
      results.push({client_id:c.id,client_name:c.name,accounts,evidence:reader.evidence,complete:reader.accounts.length>0&&accounts.every(a=>a.state==='accessible')});
    }
    return json({composio_configured:Boolean(Deno.env.get('COMPOSIO_API_KEY')),from:body.from,to:body.to,checked_at:new Date().toISOString(),results});
  }catch{return json({error:'reporting_health_unavailable'},500);}
});

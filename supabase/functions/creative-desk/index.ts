// Creative Desk: private review inbox fed by the owner's workstation.
// verify_jwt = false because the workstation has no JWT. Authorization is done in
// the handler: Ed25519 for worker_*, a pinned dashboard reviewer for admin_*.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders as sdkCorsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@4.4.3';
import { authorizeOperator } from '../_shared/operatorAuth.ts';
import { createDeskHandler, makeSchemas, WORKSTATION_PUBLIC_JWK } from '../_shared/creativeDesk/handler.ts';
import { createSupabaseStore } from '../_shared/creativeDesk/store.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

Deno.serve(createDeskHandler({
  store: createSupabaseStore(admin),
  schemas: makeSchemas(z),
  authorize: (req) => authorizeOperator(req, admin, createClient),
  publicJwk: WORKSTATION_PUBLIC_JWK,
  cors: {
    ...sdkCorsHeaders,
    'Access-Control-Allow-Headers': `${sdkCorsHeaders['Access-Control-Allow-Headers']}, x-dashboard-token`,
  },
}));

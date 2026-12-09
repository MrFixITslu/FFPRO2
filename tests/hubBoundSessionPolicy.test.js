import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createFinanceSessionStatusChecker,createFinanceSessionVerifier} from '../server/hubSessionStatus.js';
import {createHubSessionEnforcement} from '../server/hubSessionEnforcement.js';
const identity={hubSessionId:'a'.repeat(64),organizationId:'qa-org',scopedUserId:'qa-user'};
const session={hubManaged:true,hubSessionId:identity.hubSessionId,hubOrganizationId:identity.organizationId,hubUserId:identity.scopedUserId,hubAccessExpiresAt:Date.now()+60000};
test('FFPRO status verification is signed and uncached and denies unavailable Hub',async()=>{
 const secret='synthetic-ffpro-test-key-0123456789';
 let active=true,offline=false,calls=0;
 const check=createFinanceSessionStatusChecker({hubUrl:'http://hub.qa',secret,transport:async(url,options)=>{
  calls++;assert.equal(url.pathname,'/api/platform/session/status');assert.equal(options.redirect,'error');
  assert.deepEqual(JSON.parse(options.body),{product:'ffpro',...identity});
  const hash=createHash('sha256').update(options.body).digest('hex');
  assert.equal(options.headers['x-v79-signature'],createHmac('sha256',secret).update(['POST',url.pathname,options.headers['x-v79-timestamp'],hash].join('\n')).digest('hex'));
  if(offline)throw Error('offline');return {ok:true,json:async()=>({active})};
 }});
 assert.equal(await check(identity),true);active=false;assert.equal(await check(identity),false);
 offline=true;assert.equal(await check(identity),false);
 assert.equal(await check({...identity,hubSessionId:'bad'}),false);assert.equal(calls,3);
});
test('FFPRO bound session verifier denies missing, expired and revoked lineage',async()=>{
 let active=true;
 const verify=createFinanceSessionVerifier(async x=>{assert.deepEqual(x,identity);return active;});
 assert.equal(await verify(session),true);
 for(const s of [null,{...session,hubManaged:false},{...session,hubSessionId:null},{...session,hubAccessExpiresAt:0}])assert.equal(await verify(s),false);
 active=false;assert.equal(await verify(session),false);
 assert.equal(await createFinanceSessionVerifier(async()=>{throw Error('offline')})(session),false);
});
test('FFPRO API denial happens before route access and service paths remain separate',async()=>{
 let active=true;
 const middleware=createHubSessionEnforcement({checkHubSubscription:async()=>true,verifyBoundSession:async()=>active});
 const run=async(path,s=session)=>{let status=200;await middleware({path,session:s,isAuthenticated:()=>true},{status(n){status=n;return this;},json(){}},()=>{});return status;};
 assert.equal(await run('/api/private'),200);active=false;assert.equal(await run('/api/private'),401);
 assert.equal(await run('/api/private',{hubManaged:false}),403);
 assert.equal(await run('/api/health'),200);assert.equal(await run('/api/platform/provision'),200);
 assert.throws(()=>createHubSessionEnforcement({verifyBoundSession:async()=>true}),/requires entitlement/);
});
test('FFPRO wiring validates before provisioning and checks bound lineage on stream heartbeat',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const s=read('server.ts');
 assert.match(s,/V79_FFPRO_SESSION_BINDING_ENABLED/);
 assert.ok(s.indexOf('if(checkHubSession && !await checkHubSession')<s.indexOf('const user=await provisionHubFinanceUser(hubSession)'));
 assert.match(s,/realtimeHub.verifyBoundSession=verifyBoundSession/);
 assert.match(read('server/realtime.js'),/await this.verifyBoundSession\(client.req.session\)/);
});

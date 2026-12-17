import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import {execFileSync} from 'node:child_process';
import express from 'express';
import pg from 'pg';
import {createTiquetFinanceReviewRouter} from '../server/tiquetFinanceReview.js';
import {
  queueTiquetFinanceReviewEvent,
  sweepTiquetFinanceReview,
  deliverTiquetFinanceReview,
  signTiquetFinanceReview
} from '../V79Tiquet/server/tiquetFinanceReviewGateway.js';

const {Pool}=pg;
const enabled=Boolean(process.env.TEST_DATABASE_URL);

function requestHttps(url,init={}) {
  return new Promise((resolve,reject)=>{
    const target=new URL(url);
    const req=https.request({
      hostname:'127.0.0.1',port:Number(target.port),path:target.pathname+target.search,
      method:init.method||'GET',headers:init.headers||{},rejectUnauthorized:false
    },res=>{
      const chunks=[];
      res.on('data',chunk=>chunks.push(chunk));
      res.on('end',()=>resolve({status:res.statusCode,ok:res.statusCode>=200&&res.statusCode<300,
        text:()=>Promise.resolve(Buffer.concat(chunks).toString('utf8'))}));
    });
    req.on('error',reject);
    if(init.signal){
      if(init.signal.aborted){req.destroy(new Error('request aborted'));return;}
      init.signal.addEventListener('abort',()=>req.destroy(new Error('request aborted')),{once:true});
    }
    if(init.body)req.write(init.body);
    req.end();
  });
}

test('Tiquet signed finance-review events persist across the real PostgreSQL-to-FFPRO HTTPS boundary',
  {skip:!enabled},async t=>{
    const admin=new Pool({connectionString:process.env.TEST_DATABASE_URL});
    const suffix=crypto.randomBytes(6).toString('hex');
    const tiquetSchema='tiquet_it_'+suffix;
    const ffproSchema='ffpro_it_'+suffix;
    const tiquet=new Pool({connectionString:process.env.TEST_DATABASE_URL,options:'-c search_path='+tiquetSchema});
    const ffpro=new Pool({connectionString:process.env.TEST_DATABASE_URL,options:'-c search_path='+ffproSchema});
    const secret='cross-app-integration-secret-'+crypto.randomBytes(24).toString('hex');
    const accountId='acct-'+suffix,organizationId='org-'+suffix,jobId='job-'+suffix;
    const projectId=crypto.randomUUID();
    const temp=fs.mkdtempSync(path.join(os.tmpdir(),'v79-finance-review-'));
    const keyPath=path.join(temp,'key.pem'),certPath=path.join(temp,'cert.pem');
    let server;
    t.after(async()=>{
      if(server)await new Promise(resolve=>server.close(resolve));
      await tiquet.end();await ffpro.end();
      await admin.query('DROP SCHEMA IF EXISTS '+tiquetSchema+' CASCADE');
      await admin.query('DROP SCHEMA IF EXISTS '+ffproSchema+' CASCADE');
      await admin.end();
      fs.rmSync(temp,{recursive:true,force:true});
    });

    await admin.query('CREATE SCHEMA '+tiquetSchema);
    await admin.query('CREATE SCHEMA '+ffproSchema);
    await tiquet.query(
      'CREATE TABLE accounts(id TEXT PRIMARY KEY,hub_organization_id TEXT NOT NULL);'+
      'CREATE TABLE jobs(id TEXT NOT NULL,account_id TEXT NOT NULL,financeReviewRevision INTEGER NOT NULL DEFAULT 0,'+
        'financeReviewStatus TEXT NOT NULL DEFAULT \\'clear\\',PRIMARY KEY(account_id,id));'+
      'CREATE TABLE tiquet_planning_outbox(account_id TEXT NOT NULL,job_id TEXT NOT NULL,status TEXT NOT NULL,'+
        'project_id TEXT,PRIMARY KEY(account_id,job_id));'+
      'CREATE TABLE tiquet_finance_review_outbox('+
        'event_id TEXT PRIMARY KEY,account_id TEXT NOT NULL,job_id TEXT NOT NULL,organization_id TEXT NOT NULL,'+
        'project_id TEXT,revision INTEGER NOT NULL,review_status TEXT NOT NULL,'+
        'delivery_status TEXT NOT NULL DEFAULT \\'pending\\',reason TEXT NOT NULL,actor TEXT NOT NULL,'+
        'occurred_at TIMESTAMPTZ NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at TIMESTAMPTZ,'+
        'lease_until TIMESTAMPTZ,delivered_at TIMESTAMPTZ,last_error TEXT,'+
        'UNIQUE(account_id,job_id,revision))'
    );
    await ffpro.query(
      'CREATE TABLE projects(id UUID PRIMARY KEY,data JSONB NOT NULL DEFAULT \\'{}\\'::jsonb,'+
        'version INTEGER NOT NULL DEFAULT 1,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());'+
      'CREATE TABLE tiquet_planning_links('+
        'organization_id TEXT NOT NULL,tiquet_job_id TEXT NOT NULL,project_id UUID NOT NULL REFERENCES projects(id),'+
        'finance_review_status TEXT NOT NULL DEFAULT \\'clear\\',finance_review_revision BIGINT NOT NULL DEFAULT 0,'+
        'finance_review_reason TEXT,finance_review_event_id TEXT,finance_review_occurred_at TIMESTAMPTZ,'+
        'updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),PRIMARY KEY(organization_id,tiquet_job_id,project_id))'
    );
    const {initTiquetFinanceReviewSchema}=await import('../server/tiquetFinanceReview.js');
    await initTiquetFinanceReviewSchema(ffpro);
    await tiquet.query('INSERT INTO accounts(id,hub_organization_id) VALUES($1,$2)',[accountId,organizationId]);
    await tiquet.query('INSERT INTO jobs(id,account_id) VALUES($1,$2)',[jobId,accountId]);
    await tiquet.query("INSERT INTO tiquet_planning_outbox(account_id,job_id,status,project_id) VALUES($1,$2,'sent',$3)",
      [accountId,jobId,projectId]);
    await ffpro.query("INSERT INTO projects(id,data) VALUES($1,$2::jsonb)",[projectId,JSON.stringify({tiquet:{organizationId,jobId}})]);
    await ffpro.query("INSERT INTO tiquet_planning_links(organization_id,tiquet_job_id,project_id) VALUES($1,$2,$3)",
      [organizationId,jobId,projectId]);

    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',keyPath,
      '-out',certPath,'-subj','/CN=localhost','-days','1'],{stdio:'ignore'});
    const app=express();
    app.use(express.json({limit:'32kb'}));
    app.use('/api/gateway/webhooks',createTiquetFinanceReviewRouter({pool:ffpro,secret}));
    server=https.createServer({key:fs.readFileSync(keyPath),cert:fs.readFileSync(certPath)},app);
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const baseUrl='https://127.0.0.1:'+server.address().port;

    const queue=async(status,reason)=>{
      const client=await tiquet.connect();
      try{
        await client.query('BEGIN');
        const result=await queueTiquetFinanceReviewEvent(client,{accountId,jobId,status,reason,actor:'hub-finance-owner'});
        await client.query('COMMIT');return result;
      }catch(error){await client.query('ROLLBACK');throw error;}
      finally{client.release();}
    };
    const sender=async(init)=>requestHttps(init.url,init);
    const sendSigned=async(event)=>{
      const body=JSON.stringify(event),timestamp=String(Date.now());
      const signature=signTiquetFinanceReview(secret,{timestamp,eventId:event.eventId,body});
      return requestHttps(baseUrl+'/api/gateway/webhooks/tiquet/finance-review',{
        method:'POST',headers:{'Content-Type':'application/json','X-Tiquet-Finance-Timestamp':timestamp,
          'X-Tiquet-Finance-Event':event.eventId,'X-Tiquet-Finance-Signature':signature},body
      });
    };

    const first=await queue('review_required','Approved adjustment reduced the qualifying deposit below policy.');
    const sent=await sweepTiquetFinanceReview({db:tiquet,baseUrl,secret,fetchImpl:sender});
    assert.equal(sent.processed,1,'Tiquet outbox must deliver the event');
    const firstOutbox=(await tiquet.query('SELECT delivery_status FROM tiquet_finance_review_outbox WHERE event_id=$1',[first.eventId])).rows[0];
    assert.equal(firstOutbox.delivery_status,'sent');
    let link=(await ffpro.query('SELECT finance_review_status,finance_review_revision,finance_review_reason FROM tiquet_planning_links WHERE organization_id=$1 AND tiquet_job_id=$2',[organizationId,jobId])).rows[0];
    assert.equal(link.finance_review_status,'review_required');
    assert.equal(Number(link.finance_review_revision),1);
    assert.match(link.finance_review_reason,/deposit below policy/);
    let project=(await ffpro.query('SELECT data FROM projects WHERE id=$1',[projectId])).rows[0];
    assert.equal(project.data.tiquet.financeReviewStatus,'review_required');

    const replayRow=(await tiquet.query('SELECT account_id AS "accountId",job_id AS "jobId",organization_id AS "organizationId",project_id AS "projectId",event_id AS "eventId",revision,review_status AS "reviewStatus",reason,occurred_at AS "occurredAt" FROM tiquet_finance_review_outbox WHERE event_id=$1',[first.eventId])).rows[0];
    assert.deepEqual(await deliverTiquetFinanceReview({db:tiquet,baseUrl,secret,fetchImpl:sender,row:replayRow}),{kind:'sent'});
    assert.equal((await ffpro.query('SELECT count(*)::int AS n FROM tiquet_finance_review_events')).rows[0].n,1,
      'same signed event retry must be idempotent');

    const conflict=await sendSigned({eventId:'conflict-'+suffix,revision:1,organizationId,jobId,projectId,
      status:'resolved',reason:'conflicting event at same revision',occurredAt:new Date().toISOString(),source:'tiquet'});
    assert.equal(conflict.status,409,'a different event cannot reuse an existing tenant/job revision');
    const tamperedBody=JSON.stringify({eventId:'tampered-'+suffix,revision:2,organizationId,jobId,projectId,
      status:'resolved',reason:'tampered signature',occurredAt:new Date().toISOString(),source:'tiquet'});
    const tampered=await requestHttps(baseUrl+'/api/gateway/webhooks/tiquet/finance-review',{
      method:'POST',headers:{'Content-Type':'application/json','X-Tiquet-Finance-Timestamp':String(Date.now()),
        'X-Tiquet-Finance-Event':'tampered-'+suffix,'X-Tiquet-Finance-Signature':'0'.repeat(64)},body:tamperedBody
    });
    assert.equal(tampered.status,401,'tampered signatures must be rejected');

    const second=await queue('resolved','Tiquet owner resolution: qualifying deposit restored and evidence recorded.');
    let failOnce=true;
    const flaky=async(init)=>{
      if(failOnce){failOnce=false;return {ok:false,status:503};}
      return sender(init);
    };
    await sweepTiquetFinanceReview({db:tiquet,baseUrl,secret,fetchImpl:flaky});
    let retry=(await tiquet.query('SELECT delivery_status FROM tiquet_finance_review_outbox WHERE event_id=$1',[second.eventId])).rows[0];
    assert.equal(retry.delivery_status,'retry','transient transport failure must remain retryable');
    await tiquet.query("UPDATE tiquet_finance_review_outbox SET next_attempt_at=NOW()-INTERVAL '1 minute' WHERE event_id=$1",[second.eventId]);
    const recovered=await sweepTiquetFinanceReview({db:tiquet,baseUrl,secret,fetchImpl:sender});
    assert.equal(recovered.processed,1,'retry should deliver after the retry window');
    retry=(await tiquet.query('SELECT delivery_status FROM tiquet_finance_review_outbox WHERE event_id=$1',[second.eventId])).rows[0];
    assert.equal(retry.delivery_status,'sent');
    link=(await ffpro.query('SELECT finance_review_status,finance_review_revision FROM tiquet_planning_links WHERE organization_id=$1 AND tiquet_job_id=$2',[organizationId,jobId])).rows[0];
    assert.equal(link.finance_review_status,'resolved');
    assert.equal(Number(link.finance_review_revision),2);
    project=(await ffpro.query('SELECT data FROM projects WHERE id=$1',[projectId])).rows[0];
    assert.equal(project.data.tiquet.financeReviewStatus,'resolved');
    assert.equal((await ffpro.query('SELECT count(*)::int AS n FROM tiquet_finance_review_events')).rows[0].n,2);
  });

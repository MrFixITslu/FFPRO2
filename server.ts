import {installFinanceRetail} from './server/retail/pos-retail-receiver-http-20261211.mjs';
import {createMaterialReceiver} from './server/posMaterialCosts.js';
import {jobFinancialsRouter} from './server/routes/jobFinancials.js';
import { createHubEntitlementChecker } from "./server/hubEntitlementRevalidation.js";
import { createHubSessionEnforcement } from "./server/hubSessionEnforcement.js";
import {createFinanceSessionStatusChecker,createFinanceSessionVerifier} from "./server/hubSessionStatus.js";
import './server/config.js';
import { initPush, startPushScheduler } from './server/push.js';
import express from 'express';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'node:path';
import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import passport from './server/passport.js';
import { canonicalOrigin, production } from './server/config.js';
import { databaseReady, realPool, hasPostgres } from './server/db.js';
import { initializeIntegrationSchema } from './server/database-schema-startup.mjs';
import { initSecuritySchema } from './server/securityStore.js';
import { sameOriginOnly, csrfProtection } from './server/middleware/sameOriginOnly.js';
import { allowedHost } from './server/middleware/allowedHost.js';
import { realtimeHub } from './server/realtime.js';
import { startFundingResearchScheduler } from './server/jobs/fundingScheduler.js';
import authRoutes from './server/routes/auth.js';
import dataRoutes from './server/routes/data.js';
import aiRoutes from './server/routes/ai.js';
import projectsRoutes from './server/routes/projects.js';
import invitesRoutes from './server/routes/invites.js';
import realtimeRoutes from './server/routes/realtime.js';
import gmailRoutes from './server/routes/gmail.js';
import googleCalendarRoutes from './server/routes/googleCalendar.js';
import legalRoutes from './server/routes/legal.js';
import fundingRoutes from './server/routes/funding.js';
import notificationsRoutes from './server/routes/notifications.js';
import filesRoutes from './server/routes/files.js';
import aiNewsRoutes from './server/routes/aiNews.js';
import platformRoutes from './server/routes/platform.js';
import tiquetGatewayRoutes from './server/routes/tiquetGateway.js';
import tiquetPlanningRoutes from './server/routes/tiquetPlanning.js';
import {createTiquetFinanceReviewRouter} from './server/tiquetFinanceReview.js';
import {planningUserRouter,planningGatewayRouter} from './server/routes/tiquetPlanningLifecycle.js';
import tiquetPlanningSharedFilesRoutes from './server/routes/tiquetPlanningSharedFiles.js';
import {sweepPlanningCallbacks} from './server/tiquetPlanningCallbacks.js';
import { initTiquetPlanningSchema } from './server/tiquetPlanningStore.js';
import {startPgDashboard,poolAdapter} from './dashboard-events/postgres-dashboard-outbox.mjs';
import {ensureBusinessVaultSchema} from './server/vaultBusinessScope.js';
import { startPlatformEventPump } from './server/platformEvents.js';
import { consumeHubLaunchTicket, hubPublicUrl, provisionHubFinanceUser } from './server/hubAccess.js';

async function bootstrap() {
  await databaseReady;
  // This PostgreSQL-only integration schema is created before accepting gateway traffic.
  if (realPool) await initializeIntegrationSchema(realPool, initTiquetPlanningSchema, ensureBusinessVaultSchema);
  await initSecuritySchema();
  const retailFinance=await installFinanceRetail({pool:realPool,checkEntitlement:process.env.V79_FFPRO_RETAIL_ENABLED==='1'&&process.env.V79_ENTITLEMENT_RECHECK_ENABLED==='1'?createHubEntitlementChecker({product:'ffpro',hubUrl:process.env.V79_HUB_INTERNAL_URL,secret:process.env.V79_FFPRO_LAUNCH_SECRET}):null});
  if(process.env.V79_DASHBOARD_EVENTS_ENABLED==='1'&&!realPool)throw Error('Dashboard events require PostgreSQL');
  const dashboardProducer=realPool?await startPgDashboard('ffpro',poolAdapter(realPool)):undefined;
  await initPush();
  startPlatformEventPump();
  // Off by default until the dedicated planning callback secret and HTTPS
  // destination are configured. Existing payment gateway is untouched.
  setInterval(() => {
    sweepPlanningCallbacks({
      pool:realPool,
      baseUrl:process.env.TIQUET_PLANNING_CALLBACK_URL,
      secret:process.env.TIQUET_PLANNING_CALLBACK_SECRET
    }).catch(error => console.warn('[Planning Callback] Sweep failed:',error?.code||error?.name||'unknown'));
  },60000).unref();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 1));
  app.use(helmet({ contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"],
    scriptSrc: production ? ["'self'", 'https://cdnjs.cloudflare.com'] : ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https://cdnjs.cloudflare.com'],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdnjs.cloudflare.com'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://cdnjs.cloudflare.com', 'data:'],
    imgSrc: ["'self'", 'data:', 'blob:', 'https://*.googleusercontent.com', 'https://*.fbcdn.net', 'https://images.unsplash.com'],
    connectSrc: ["'self'", ...(production ? [] : ['ws:', 'wss:'])],
    frameAncestors: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"],
    upgradeInsecureRequests: production ? [] : null,
  }}, crossOriginEmbedderPolicy: false }));
  // Log paths only: OAuth codes and recovery tokens must not reach access logs.
  morgan.token('safe-path', req => (req.url || '/').split('?')[0]);
  app.use(morgan(':method :safe-path :status :response-time ms'));
  app.use((req, res, next) => {
    if (production && !allowedHost(req.get('host'), req.path, new URL(canonicalOrigin()).host, process.env.FFPRO_INTERNAL_HOST) && !['/api/live', '/api/health'].includes(req.path)) {
      return res.status(400).json({ error: 'Invalid host.' });
    }
    let requestedPath;
    try { requestedPath=decodeURIComponent(req.path); } catch { return res.sendStatus(404); }
    const developmentBundle=!production && requestedPath.startsWith('/node_modules/.vite/');
    if (requestedPath.startsWith('/server') || requestedPath.startsWith('/build/') || requestedPath.endsWith('/database.json') ||
      (!developmentBundle && /(?:^|\/)\.|\.(?:key|env|sql|sqlite|db|pem|map)$/.test(requestedPath))) return res.sendStatus(404);
    next();
  });
  app.get('/api/live', (_req, res) => res.json({ ok: true }));
  app.get('/api/health', async (_req, res) => {
    try {
      if (realPool) await realPool.query('SELECT 1');
      else if (production) throw new Error('Database unavailable');
      res.json({ ok: true, database: hasPostgres ? 'postgresql' : 'development-only' });
    } catch { res.status(503).json({ ok: false }); }
  });
  app.post('/api/platform/pos/job-cost', express.raw({type:'application/json',limit:'32kb'}),createMaterialReceiver({pool:realPool}));
  if(retailFinance)app.post('/api/platform/pos/retail-finance',express.raw({type:'application/json',limit:'64kb'}),retailFinance);
  app.use(express.json({ limit: '5mb', verify: (req:any,_res,body)=>{ if(req.originalUrl==='/api/platform/workspace-search')req.rawBody=Buffer.from(body); } }));
  app.use(express.urlencoded({ extended: false, limit: '32kb' }));
  const PgStore = connectPgSimple(session);
  app.use(session({
    name: 'ffpro.sid', secret: process.env.SESSION_SECRET!, resave: false, saveUninitialized: false,
    store: realPool ? new PgStore({ pool: realPool, tableName: 'sessions', createTableIfMissing: true }) : undefined,
    cookie: { httpOnly: true, secure: production, sameSite: 'lax', maxAge: 7 * 24 * 60 * 60 * 1000 },
  }) as any);
  app.use(passport.initialize() as any);
  app.use(passport.session() as any);

  const checkHubSubscription = process.env.V79_ENTITLEMENT_RECHECK_ENABLED === "1"
    ? createHubEntitlementChecker({
        product: "ffpro",
        hubUrl: process.env.V79_HUB_INTERNAL_URL,
        secret: process.env.V79_FFPRO_LAUNCH_SECRET,
      }) : null;

  // Hub-created FFPRO sessions are intentionally short-lived so a cancelled
  // subscription or changed entitlement cannot leave a week-long finance session.
  const bindingEnabled=process.env.V79_FFPRO_SESSION_BINDING_ENABLED==="1";
  if(bindingEnabled && (!checkHubSubscription || process.env.V79_ALLOW_LEGACY_AUTH==="1")) throw Error("FFPRO session binding requires Hub-only authentication and entitlement verification");
  const checkHubSession=bindingEnabled ? createFinanceSessionStatusChecker({
    hubUrl:process.env.V79_HUB_INTERNAL_URL,secret:process.env.V79_FFPRO_LAUNCH_SECRET,
  }) : null;
  const verifyBoundSession=checkHubSession ? createFinanceSessionVerifier(checkHubSession) : null;
  realtimeHub.verifyBoundSession=verifyBoundSession;
  app.use(createHubSessionEnforcement({ checkHubSubscription,verifyBoundSession }));

  app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.get('/api/auth/csrf', (req, res) => {
    const current = req.session as any;
    current.csrfToken ||= crypto.randomBytes(32).toString('hex');
    res.json({ csrfToken: current.csrfToken });
  });
  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });
  app.use(['/api/auth/login', '/api/auth/register'], authLimiter);
  const legacyAuthEnabled = process.env.V79_ALLOW_LEGACY_AUTH === '1';

  app.get('/api/platform/start', (_req, res) => {
    const target=new URL(hubPublicUrl());
    target.searchParams.set('return','ffpro');
    res.redirect(302,target.toString());
  });

  app.get('/api/platform/launch', async (req:any, res:any) => {
    const ticket=String(req.query?.ticket || '').trim();
    if(!/^[A-Za-z0-9_-]{32,180}$/.test(ticket)) return res.status(400).send('Invalid V79 Hub launch ticket.');
    try {
      const hubSession=await consumeHubLaunchTicket(ticket);
      if(checkHubSession && !await checkHubSession({
        hubSessionId:hubSession.hubSessionId,organizationId:hubSession.organization?.id,scopedUserId:hubSession.user?.id
      })) throw Error("Verified Hub session required");
      const user=await provisionHubFinanceUser(hubSession);

      await new Promise<void>((resolve,reject)=>{
        req.session.regenerate((err:any)=>err?reject(err):resolve());
      });
      await new Promise<void>((resolve,reject)=>{
        req.login(user,(err:any)=>err?reject(err):resolve());
      });
      const current=req.session as any;
      current.hubManaged=true;
      current.hubOrganizationId=hubSession.organization.id;
      current.hubUserId=hubSession.user.id;
      if(bindingEnabled)current.hubSessionId=hubSession.hubSessionId;
      current.hubRole=hubSession.role;
      current.hubAccessExpiresAt=Date.now()+30*60*1000;
      current.csrfToken=crypto.randomBytes(32).toString('hex');
      current.cookie.maxAge=30*60*1000;

      await new Promise<void>((resolve,reject)=>req.session.save((err:any)=>err?reject(err):resolve()));
      let destination='/';
      const record=hubSession.recordId;
      if(bindingEnabled && realPool && typeof record==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(record)){
        const result=await realPool.query("SELECT p.id FROM projects p JOIN project_members m ON m.project_id=p.id JOIN users o ON o.id=p.owner_id WHERE p.id=$1 AND m.user_id=$2 AND m.role IN ('owner','editor','viewer') AND o.hub_organization_id=$3 AND o.hub_user_id IS NOT NULL",[record,user.id,hubSession.organization.id]);
        if(result.rows.length===1)destination='/?'+new URLSearchParams({tab:'events',project:record}).toString();
      }
      res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
      return res.redirect(302,destination);
    } catch(error:any) {
      console.warn('[V79 Hub] FFPRO launch denied:', error?.message || error);
      const target=new URL(hubPublicUrl());
      target.searchParams.set('return','ffpro');
      target.searchParams.set('error','launch_denied');
      return res.redirect(302,target.toString());
    }
  });

  if(!legacyAuthEnabled) {
    app.use(['/api/auth/login','/api/auth/register','/api/auth/google','/api/auth/facebook','/api/auth/apple','/api/auth/google-token-login'], (_req,res) => {
      return res.status(410).json({
        error:'FFPRO access is managed through V79 Hub.',
        code:'HUB_AUTH_REQUIRED',
        hubUrl:hubPublicUrl(),
      });
    });
  }

  // Apple form_post is not enabled until it can use an isolated SameSite=None state cookie.
  app.use('/api/platform', platformRoutes);
  // Server-to-server Tiquet payment events authenticate with a dedicated
  // shared secret and therefore must be mounted before browser CSRF checks.
  app.use('/api/gateway/webhooks', tiquetGatewayRoutes);
  app.use('/api/gateway/webhooks', tiquetPlanningRoutes);
  app.use('/api/gateway/webhooks', createTiquetFinanceReviewRouter({pool:realPool,secret:process.env.TIQUET_PLANNING_GATEWAY_SECRET||''}));
  app.use('/api/gateway/webhooks', planningGatewayRouter);
  app.use('/api/gateway/webhooks', tiquetPlanningSharedFilesRoutes);
  app.use('/api', sameOriginOnly, csrfProtection);
  app.use('/api/auth', authRoutes);
  app.use('/api/data', dataRoutes);
  app.use('/api/ai', aiRoutes);
  app.use('/api/projects', projectsRoutes);
  app.use('/api/projects', planningUserRouter);
  app.use('/api/projects', jobFinancialsRouter);
  app.use('/api/invites', invitesRoutes);
  app.use('/api/realtime', realtimeRoutes);
  app.use('/api/gmail', gmailRoutes);
  app.use('/api/calendar', googleCalendarRoutes);
  app.use('/api/funding', fundingRoutes);
  app.use('/api/notifications', notificationsRoutes);
  app.use('/api/files', filesRoutes);
  app.use('/api/ai-news', aiNewsRoutes);
  app.use('/api/ai/news', aiNewsRoutes);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
  app.use(legalRoutes);
  if (!production) {
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const dist = path.join(process.cwd(), 'dist');
    app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y' }));
    app.use(express.static(dist, { index: false, maxAge: 0 }));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.use((err: any, _req: any, res: any, _next: any) => {
    console.error('[request]', err.code || err.name || 'Error');
    if (res.headersSent) return res.end();
    const status = Number(err.status || err.statusCode) || 500;
    res.status(status >= 400 && status < 600 ? status : 500).json({ error: status < 500 ? (err.publicMessage || 'Invalid request.') : 'Request failed. Please retry.' });
  });
  const port = process.env.PORT ? Number(process.env.PORT) : (production ? 3010 : 3000);
  const server = app.listen(port, '0.0.0.0', () => console.log(`FFPRO2 running on port ${port}`));
  const pushTimer=startPushScheduler();
  const fundingJob = startFundingResearchScheduler();
  const shutdown = () => {
    if(pushTimer)clearInterval(pushTimer);
    fundingJob?.stop();
    dashboardProducer?.stop();
    realtimeHub.close();
    server.close(async () => { await realPool?.end(); process.exit(0); });
    server.closeIdleConnections();
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
}
bootstrap().catch(error => { console.error('Startup failed:', error.message); process.exit(1); });

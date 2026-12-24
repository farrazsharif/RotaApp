import 'dotenv/config';
import express from 'express';
import http from 'http';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { initSocket } from './lib/socket';
import { errorHandler } from './middleware/errorHandler';
import { broadcastChanges } from './middleware/broadcast';
import { prisma } from './lib/prisma';

import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import shiftRoutes from './routes/shifts';
import timeOffRoutes from './routes/timeOff';
import clockRoutes from './routes/clock';
import reportRoutes from './routes/reports';
import notificationRoutes from './routes/notifications';
import serviceUserRoutes from './routes/serviceUsers';
import siteRoutes from './routes/sites';
import callLogRoutes from './routes/callLogs';
import medicationRoutes from './routes/medications';
import carePlanRoutes from './routes/carePlans';
import likesDislikesRoutes from './routes/likesDislikes';
import servicePlanRoutes from './routes/servicePlans';
import riskAssessmentRoutes from './routes/riskAssessments';
import incidentRoutes from './routes/incidents';
import adminRoutes from './routes/admin';
import pushRoutes from './routes/push';
import familyRoutes from './routes/family';
import familyLinkRoutes from './routes/familyLinks';
import trainingRoutes from './routes/training';
import importantDateRoutes from './routes/importantDates';
import reviewRoutes from './routes/reviews';
import staffSupervisionRoutes from './routes/staffSupervision';
import settingsRoutes from './routes/settings';
import roleRoutes from './routes/roles';
import auditRoutes from './routes/audit';
import funderRoutes from './routes/funders';
import fundingRoutes from './routes/funding';
import invoiceRoutes from './routes/invoices';
import bankHolidayRoutes from './routes/bankHolidays';
import paymentRoutes from './routes/payments';
import billingRoutes from './routes/billing';
import platformRoutes from './routes/platform';
import documentRoutes, { sharedRouter as sharedDocumentRoutes } from './routes/documents';
import financialTransactionRoutes from './routes/financialTransactions';
import supervisionRoutes from './routes/supervision';
import noteRoutes from './routes/notes';
import handoverRoutes from './routes/handovers';
import announcementRoutes from './routes/announcements';
import runRoutes from './routes/runs';
import servicePlanTemplateRoutes from './routes/servicePlanTemplate';
import servicePlanVersionRoutes from './routes/servicePlanVersions';
import carePlanVersionRoutes from './routes/carePlanVersions';
import likesDislikesVersionRoutes from './routes/likesDislikesVersions';
import riskAssessmentVersionRoutes from './routes/riskAssessmentVersions';
import serviceUserNoteRoutes from './routes/serviceUserNotes';
import respiteRoutes from './routes/respite';
import placementRoutes from './routes/placements';
import supportLogRoutes from './routes/supportLog';
import cqcRoutes from './routes/cqc';
import assistantRoutes from './routes/assistant';
import safeguardingRoutes from './routes/safeguarding';
import complaintsRoutes from './routes/complaints';
import capacityRoutes from './routes/capacity';
import chartRoutes from './routes/charts';
import policyRoutes from './routes/policies';
import governanceRoutes from './routes/governance';
import { backfillAllCompanyRoles } from './lib/defaultRoles';
import { normalizeVisitNames } from './lib/normalizeVisitNames';
import { ensureServiceUserColumns } from './lib/ensureColumns';
import { topUpPermanentSeries } from './lib/topUpPermanentSeries';
import { rebuildReviewDueAt } from './lib/reviewDue';
import { backfillOrgCodes } from './lib/orgCode';
import { authLimiter } from './middleware/rateLimit';
import { resolveOrgCode } from './controllers/publicController';
import { handleWebhook } from './controllers/billingController';
import { startShiftReminders } from './lib/shiftReminders';

const app = express();
const server = http.createServer(app);

// Behind Render's proxy — trust the first hop so req.ip is the real client IP
// (needed for correct rate-limiting) and HTTPS is detected for secure cookies.
app.set('trust proxy', 1);

// Security headers. CSP is left off here (this is a JSON API; CSP belongs on the
// web frontends), and resource policy is cross-origin so the frontends on their
// own domains can read API responses. Keeps HSTS, no-sniff, clickjacking and
// referrer protections.
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

initSocket(server);

// Explicitly-configured origins (env) plus local dev ports.
const allowedOrigins = [
  process.env.CLIENT_URL,
  process.env.CARER_APP_URL,
  process.env.FAMILY_PORTAL_URL,
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  // Capacitor native carer app: iOS serves the web layer from
  // capacitor://localhost, Android from https://localhost. Without these the
  // app's API calls are blocked by CORS and show as a generic login failure.
  'capacitor://localhost',
  'https://localhost',
].filter(Boolean) as string[];

// Allow the manager app, carer app and family portal — all served from
// *.caremid.co.uk — plus the apex domain, regardless of which subdomain each
// ends up on. This keeps CORS working when a frontend moves domains (as the
// app did to portal.caremid.co.uk) without needing an env change per deploy.
const CAREMID_HOST = /^https:\/\/([a-z0-9-]+\.)*caremid\.co\.uk$/;

app.use(cors({
  origin(origin, callback) {
    // Same-origin / non-browser requests (curl, health checks) send no Origin.
    if (!origin) return callback(null, true);
    const ok = allowedOrigins.includes(origin) || CAREMID_HOST.test(origin);
    callback(null, ok);
  },
  credentials: true,
}));

// Gzip every response. API payloads are JSON (the schedule especially), which
// compresses ~75-85% — a big cut in egress bandwidth for a small CPU cost.
app.use(compression());

// Stripe webhook must receive the RAW body for signature verification, so it is
// mounted before the JSON body parser.
app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), handleWebhook);

// Raised from the 100kb default: bulk actions (e.g. "publish all") can post a
// large array of shift ids, and photo/signature data URLs can be sizeable.
app.use(express.json({ limit: '10mb' }));

// Broadcast every successful write to the acting company's open sessions, so
// all managers/staff see live data without refreshing. Mounted before the
// routes; it reads req.user (set by each router's auth) when the response ends.
app.use(broadcastChanges);

// Health check that also verifies database connectivity, so uptime monitors
// (e.g. UptimeRobot) go red on a DB outage, not just a web-server crash.
// Deployed git commit (Render sets RENDER_GIT_COMMIT); short form for readability.
// Lets a deploy be verified externally — /health shows which commit is live.
const COMMIT = (process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || 'unknown').slice(0, 7);

app.get('/health', async (_req, res) => {
  // Which optional integrations this process actually came up with. Keys are
  // read once at module load, so "the key is in Render" and "the running
  // process has it" are different facts - and without this, telling them apart
  // meant reading a logged-in user's network tab. Booleans only: whether a
  // feature is on, never anything about the credential itself.
  const features = {
    assistant: !!process.env.ANTHROPIC_API_KEY,
    storage: !!process.env.R2_ACCESS_KEY_ID,
    email: !!(process.env.BREVO_API_KEY || process.env.SMTP_HOST),
  };
  // Memory and uptime, because the host only says "exceeded its memory limit"
  // AFTER it has killed the process, by which point the evidence is gone. With
  // these two, the shape is readable from outside: rss climbing steadily across
  // polls is a leak or genuine load, a jump between two polls is one expensive
  // request, and an uptime that keeps resetting is a restart loop. Numbers
  // about this process only — nothing about the data it holds.
  const mem = process.memoryUsage();
  const memory = {
    rssMb: Math.round(mem.rss / 1048576),
    heapUsedMb: Math.round(mem.heapUsed / 1048576),
    heapTotalMb: Math.round(mem.heapTotal / 1048576),
    externalMb: Math.round(mem.external / 1048576),
    uptimeMin: Math.round(process.uptime() / 60),
  };
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', db: 'ok', commit: COMMIT, features, memory, timestamp: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'error', db: 'down', commit: COMMIT, features, memory, timestamp: new Date().toISOString() });
  }
});

// Public, unauthenticated: the carer types a company code on first launch and
// has nowhere to log in to until this answers. Rate-limited like the other
// pre-auth routes so it cannot be hammered.
app.get('/api/public/org/:code', authLimiter, resolveOrgCode);

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/shifts', shiftRoutes);
app.use('/api/time-off', timeOffRoutes);
app.use('/api/clock', clockRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/service-users', serviceUserRoutes);
app.use('/api/sites', siteRoutes);
app.use('/api/call-logs', callLogRoutes);
app.use('/api/medications', medicationRoutes);
app.use('/api/care-plans', carePlanRoutes);
app.use('/api/likes-dislikes', likesDislikesRoutes);
app.use('/api/service-plans', servicePlanRoutes);
app.use('/api/risk-assessments', riskAssessmentRoutes);
app.use('/api/incidents', incidentRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/family', familyRoutes);
app.use('/api/family-links', familyLinkRoutes);
app.use('/api/training', trainingRoutes);
app.use('/api/important-dates', importantDateRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/staff-supervision', staffSupervisionRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/funders', funderRoutes);
app.use('/api/funding', fundingRoutes);
app.use('/api/invoices', invoiceRoutes);
app.use('/api/bank-holidays', bankHolidayRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/platform', platformRoutes);
app.use('/api/documents', documentRoutes);
// The carer-facing view of a client's shared documents. Family reach the same
// handlers through /api/family instead - see routes/family.ts.
app.use('/api/shared-documents', sharedDocumentRoutes);
app.use('/api/financial-transactions', financialTransactionRoutes);
app.use('/api/supervision', supervisionRoutes);
app.use('/api/notes', noteRoutes);
app.use('/api/handovers', handoverRoutes);
app.use('/api/announcements', announcementRoutes);
app.use('/api/runs', runRoutes);
app.use('/api/service-plan-template', servicePlanTemplateRoutes);
app.use('/api/service-plan-versions', servicePlanVersionRoutes);
app.use('/api/care-plan-versions', carePlanVersionRoutes);
app.use('/api/likes-dislikes-versions', likesDislikesVersionRoutes);
app.use('/api/risk-assessment-versions', riskAssessmentVersionRoutes);
app.use('/api/service-user-notes', serviceUserNoteRoutes);
app.use('/api/respite', respiteRoutes);
app.use('/api/placements', placementRoutes);
app.use('/api/support-log', supportLogRoutes);
app.use('/api/cqc', cqcRoutes);
app.use('/api/assistant', assistantRoutes);
app.use('/api/safeguarding', safeguardingRoutes);
app.use('/api/complaints', complaintsRoutes);
app.use('/api/capacity', capacityRoutes);
app.use('/api/charts', chartRoutes);
app.use('/api/policies', policyRoutes);
app.use('/api/governance', governanceRoutes);

app.use(errorHandler);

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => {
  console.log(`Caremid API running on http://localhost:${PORT}`);
  const transport = process.env.BREVO_API_KEY ? 'Brevo API (HTTPS)' : process.env.SMTP_HOST ? 'SMTP' : 'console (no email configured)';
  console.log(`Email transport: ${transport}`);
  startShiftReminders();
  backfillAllCompanyRoles(prisma).catch((e) => console.error('Role backfill failed:', e));
  normalizeVisitNames(prisma).catch((e) => console.error('Visit-name normalisation failed:', e));
  // Ensure the new columns exist first, then top up permanent recurring visits.
  ensureServiceUserColumns(prisma)
    // Fill in the cached review dates from the blobs they come from. Batched,
    // idempotent, and a no-op once every row already agrees.
    .then(() => rebuildReviewDueAt(prisma))
    // Every company needs a code before the app can ask for one.
    .then(() => backfillOrgCodes(prisma))
    .then(() => topUpPermanentSeries(prisma))
    .catch((e) => console.error('Column guard / permanent top-up failed:', e));
  // Keep permanent visits rolling forward while the server stays up.
  setInterval(() => {
    topUpPermanentSeries(prisma).catch((e) => console.error('Permanent top-up failed:', e));
  }, 24 * 60 * 60 * 1000);
});

// Safety net: keep the server alive if a controller's promise rejects without
// being forwarded to the error handler (Express 4 does not auto-catch async throws).
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
});

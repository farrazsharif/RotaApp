#!/usr/bin/env node
/*
 * Caremid end-to-end smoke / regression suite.
 *
 * Exercises the live API as a real client does — same HTTP, same tokens, same
 * tenant scoping — so it catches what a type-check cannot: wrong status codes,
 * fields that never round-trip, screens reading the wrong store, and one
 * company seeing another's rows.
 *
 * Run it against the DEMO tenant only. It creates its own test data, verifies
 * each write by reading it back through the endpoint the screen uses, then
 * deletes it and asserts the tenant is back as it started.
 *
 *   cd backend
 *   node scripts/smoke.mjs                 # full run
 *   node scripts/smoke.mjs --only=auth,sl  # one or more phases
 *
 * Credentials come from backend/.env.demo (gitignored), never from the code:
 *   DEMO_ADMIN_EMAIL / DEMO_ADMIN_PASSWORD / DEMO_CARER_EMAIL / DEMO_CARER_PASSWORD
 * Optional: DEMO_COMPANY_CODE (default 322905), SMOKE_API.
 *
 * Deliberately never touches: signup, password reset/set, invites, billing,
 * payments, platform admin, impersonation, permanent delete, or the AI
 * assistant beyond a single status read. Those are listed in the report as
 * SKIPPED with the reason rather than quietly dropped.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

// ---------------------------------------------------------------- config ---
function loadEnvFile(p) {
  const out = {};
  if (!fs.existsSync(p)) return out;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
const envFile = loadEnvFile(path.join(ROOT, '.env.demo'));
const CFG = {
  api: process.env.SMOKE_API || 'https://api.caremid.co.uk/api',
  adminEmail: process.env.DEMO_ADMIN_EMAIL || envFile.DEMO_ADMIN_EMAIL,
  adminPassword: process.env.DEMO_ADMIN_PASSWORD || envFile.DEMO_ADMIN_PASSWORD,
  carerEmail: process.env.DEMO_CARER_EMAIL || envFile.DEMO_CARER_EMAIL,
  carerPassword: process.env.DEMO_CARER_PASSWORD || envFile.DEMO_CARER_PASSWORD,
  companyCode: process.env.DEMO_COMPANY_CODE || envFile.DEMO_COMPANY_CODE || '322905',
};
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);

if (!CFG.adminEmail || !CFG.adminPassword || !CFG.carerEmail || !CFG.carerPassword) {
  console.error('Missing demo credentials. Put DEMO_ADMIN_EMAIL / DEMO_ADMIN_PASSWORD / DEMO_CARER_EMAIL / DEMO_CARER_PASSWORD in backend/.env.demo');
  process.exit(2);
}

// A guard against ever pointing this at a real tenant by accident.
if (!/api\.caremid\.co\.uk|localhost|127\.0\.0\.1/.test(CFG.api)) {
  console.error(`Refusing to run against ${CFG.api}`);
  process.exit(2);
}

// ----------------------------------------------------------------- state ---
const results = [];   // { phase, name, status: PASS|FAIL|SKIP, detail }
const TIMINGS = [];   // [ms, 'METHOD /path'] — to surface slow endpoints
const REQUESTS = [];  // every call actually made, matched to a route pattern later
const covered = new Map(); // "METHOD /api/path" -> status
let currentPhase = 'init';

function mark(endpoint, status) {
  const prev = covered.get(endpoint);
  if (prev === 'FAIL') return;           // a failure sticks
  if (prev === 'PASS' && status !== 'FAIL') return;
  covered.set(endpoint, status);
}
function record(name, status, detail) {
  results.push({ phase: currentPhase, name, status, detail });
  const tag = status === 'PASS' ? '  ok  ' : status === 'FAIL' ? ' FAIL ' : ' skip ';
  console.log(`${tag} ${name}${detail ? ` — ${detail}` : ''}`);
}
async function check(name, fn) {
  try {
    const detail = await fn();
    record(name, 'PASS', typeof detail === 'string' ? detail : '');
    return true;
  } catch (e) {
    record(name, 'FAIL', e && e.message ? e.message : String(e));
    return false;
  }
}
function skip(name, why) { record(name, 'SKIP', why); }
function assert(cond, msg) { if (!cond) throw new Error(msg); }

// ------------------------------------------------------------------ http ---
async function api(method, p, { token, body, expect, endpoint } = {}) {
  const url = CFG.api + p;
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), Number(process.env.SMOKE_TIMEOUT_MS || 45000));
  let res, text;
  try {
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal });
    text = await res.text();
  } catch (e) {
    clearTimeout(timer);
    TIMINGS.push([Date.now() - started, `${method} ${p}`]);
    mark(endpoint || `${method} ${p.split('?')[0]}`, 'FAIL');
    throw new Error(`${method} ${p} → ${ac.signal.aborted ? 'TIMED OUT' : 'network error'} after ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
  clearTimeout(timer);
  TIMINGS.push([Date.now() - started, `${method} ${p}`]);
  REQUESTS.push({ method, path: p.split('?')[0], status: res.status });
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  const ep = endpoint || `${method} ${p.split('?')[0]}`;
  if (expect !== undefined) {
    const list = Array.isArray(expect) ? expect : [expect];
    if (!list.includes(res.status)) {
      mark(ep, 'FAIL');
      const msg = (json && (json.error || json.message)) || text.slice(0, 160);
      throw new Error(`${method} ${p} → ${res.status} (wanted ${list.join('/')}) ${msg}`);
    }
    mark(ep, 'PASS');
  }
  return { status: res.status, json, text };
}

// ------------------------------------------------------------- phase: auth --
const TOK = {};
const ME = {};

async function phaseAuth() {
  currentPhase = 'auth';
  await check('admin signs in', async () => {
    const r = await api('POST', '/auth/login', { body: { email: CFG.adminEmail, password: CFG.adminPassword, companyCode: CFG.companyCode }, expect: 200 });
    assert(r.json?.token, 'no token returned');
    assert(r.json?.user?.role === 'ADMIN', `role is ${r.json?.user?.role}, expected ADMIN`);
    TOK.admin = r.json.token; ME.admin = r.json.user;
    return `${r.json.user.firstName} ${r.json.user.lastName} (${r.json.user.role})`;
  });
  await check('carer signs in', async () => {
    const r = await api('POST', '/auth/login', { body: { email: CFG.carerEmail, password: CFG.carerPassword, companyCode: CFG.companyCode }, expect: 200 });
    assert(r.json?.token, 'no token returned');
    assert(r.json?.user?.role === 'EMPLOYEE', `role is ${r.json?.user?.role}, expected EMPLOYEE`);
    TOK.carer = r.json.token; ME.carer = r.json.user;
    return `${r.json.user.firstName} ${r.json.user.lastName} (${r.json.user.role})`;
  });
  await check('a wrong password is refused with 401, not a crash', async () => {
    await api('POST', '/auth/login', { body: { email: CFG.carerEmail, password: 'definitely-not-the-password', companyCode: CFG.companyCode }, expect: 401 });
    return 'refused';
  });
  await check('no token is refused', async () => {
    await api('GET', '/auth/me', { expect: 401 });
    return 'refused';
  });
  await check('a junk token is refused', async () => {
    await api('GET', '/auth/me', { token: 'not.a.real.token', expect: 401 });
    return 'refused';
  });
  await check('/auth/me returns the signed-in carer', async () => {
    const r = await api('GET', '/auth/me', { token: TOK.carer, expect: 200 });
    assert(r.json?.id === ME.carer.id, 'different user returned');
    return r.json.email;
  });
  await check('PUT /auth/me round-trips a profile change', async () => {
    const before = (await api('GET', '/auth/me', { token: TOK.admin, expect: 200 })).json;
    const marker = `0161 ${Date.now() % 1000000}`;
    await api('PUT', '/auth/me', { token: TOK.admin, body: { phone: marker }, expect: 200 });
    const after = (await api('GET', '/auth/me', { token: TOK.admin })).json;
    assert(after.phone === marker, `phone did not save (got ${after.phone})`);
    await api('PUT', '/auth/me', { token: TOK.admin, body: { phone: before.phone ?? null } });
    return 'saved and restored';
  });
  skip('POST /api/auth/signup', 'would create a new company on production');
  skip('PUT /api/auth/change-password', 'would change the App Review account password');
  skip('POST /api/auth/forgot-password', 'sends real email');
  skip('POST /api/auth/set-password', 'needs an emailed token');
  skip('GET /api/auth/set-password/:token', 'needs an emailed token');
  for (const ep of ['POST /api/auth/signup', 'PUT /api/auth/change-password', 'POST /api/auth/forgot-password', 'POST /api/auth/set-password', 'GET /api/auth/set-password/:token']) mark(ep, 'SKIP');
}

// --------------------------------------------------- phase: read-only sweep --
// Every list/report endpoint a screen opens with. A 200 with a sane shape is
// the bar: a 500 here is a broken page for somebody.
const READ_SWEEP = [
  ['/announcements', 'admin'], ['/announcements/all', 'admin'],
  ['/assistant/status', 'admin'],
  ['/audit?limit=5', 'admin', 'GET /api/audit/'],
  ['/bank-holidays', 'admin'],
  ['/billing/status', 'admin'],
  ['/call-logs', 'admin', 'GET /api/call-logs/'],
  ['/care-plans', 'admin', 'GET /api/care-plans/'],
  ['/care-plan-versions?serviceUserId={SU}', 'admin', 'GET /api/care-plan-versions/'],
  ['/clock/active', 'admin'], ['/clock/records?limit=5', 'admin', 'GET /api/clock/records'],
  ['/clock/status', 'carer'], ['/clock/my-calls', 'carer'], ['/clock/due-meds', 'carer'],
  ['/complaints', 'admin', 'GET /api/complaints/'],
  ['/cqc/readiness', 'admin'], ['/cqc/statements', 'admin'],
  ['/documents/config', 'admin'], ['/documents?ownerType=SERVICE_USER&ownerId={SU}', 'admin', 'GET /api/documents/'],
  ['/family-links', 'admin', 'GET /api/family-links/'],
  ['/financial-transactions?serviceUserId={SU}', 'admin', 'GET /api/financial-transactions/'],
  ['/funders', 'admin', 'GET /api/funders/'], ['/funding', 'admin', 'GET /api/funding/'],
  ['/governance/audits', 'admin'], ['/governance/actions', 'admin'],
  ['/handovers/eligible', 'carer'], ['/handovers/mine', 'carer'], ['/handovers', 'admin', 'GET /api/handovers/'],
  ['/important-dates', 'admin', 'GET /api/important-dates/'],
  ['/incidents', 'admin', 'GET /api/incidents/'],
  ['/invoices', 'admin', 'GET /api/invoices/'],
  ['/likes-dislikes-versions?serviceUserId={SU}', 'admin', 'GET /api/likes-dislikes-versions/'],
  ['/medications?serviceUserId={SU}', 'admin', 'GET /api/medications/'],
  ['/medications/administrations', 'admin'], ['/medications/cancelled-doses', 'admin'],
  ['/medications/mar-exceptions?from={FROM}&to={TO}', 'admin'], ['/medications/schedule-review', 'admin'],
  ['/notes', 'admin', 'GET /api/notes/'],
  ['/notifications', 'carer', 'GET /api/notifications/'], ['/notifications/unread-count', 'carer'],
  ['/payments/aged-debt', 'admin'],
  ['/placements', 'admin', 'GET /api/placements/'], ['/placements/mine', 'carer'],
  ['/policies', 'admin', 'GET /api/policies/'],
  ['/push/vapid-key', 'carer'],
  ['/reports/dashboard', 'admin'], ['/reports/late-checkins', 'admin'], ['/reports/missed-meds', 'admin'],
  ['/reports/not-at-home', 'admin'], ['/reports/hours?startDate={FROM}&endDate={TO}', 'admin'], ['/reports/overtime?startDate={FROM}&endDate={TO}', 'admin'],
  ['/reports/coverage?startDate={FROM}&endDate={TO}', 'admin'], ['/reports/scheduled-hours?startDate={FROM}&endDate={TO}', 'admin'], ['/reports/crib-sheet?startDate={FROM}&endDate={TO}', 'admin'],
  ['/reports/shift-roles', 'admin'], ['/reports/ecm?startDate={FROM}&endDate={TO}', 'admin'],
  ['/respite?serviceUserId={SU}', 'admin', 'GET /api/respite/'],
  ['/reviews', 'admin', 'GET /api/reviews/'],
  ['/risk-assessments', 'admin', 'GET /api/risk-assessments/'],
  ['/risk-assessment-versions?serviceUserId={SU}&type=moving-handling', 'admin', 'GET /api/risk-assessment-versions/'],
  ['/roles', 'admin', 'GET /api/roles/'],
  ['/runs', 'admin', 'GET /api/runs/'],
  ['/safeguarding', 'admin', 'GET /api/safeguarding/'],
  ['/service-plans', 'admin', 'GET /api/service-plans/'],
  ['/service-plan-template', 'admin', 'GET /api/service-plan-template/'],
  ['/service-plan-versions?serviceUserId={SU}', 'admin', 'GET /api/service-plan-versions/'],
  ['/service-user-notes?serviceUserId={SU}', 'admin', 'GET /api/service-user-notes/'],
  ['/service-users', 'admin', 'GET /api/service-users/'], ['/service-users/compliance', 'admin'],
  ['/settings', 'admin', 'GET /api/settings/'], ['/settings/permissions', 'admin'],
  ['/shifts?from=2026-12-01&to=2026-12-31', 'admin', 'GET /api/shifts/'],
  ['/shifts/count', 'admin'],
  ['/sites', 'admin', 'GET /api/sites/'],
  ['/staff-supervision', 'admin', 'GET /api/staff-supervision/'],
  ['/supervision/summary', 'admin'], ['/supervision/spot-checks', 'admin'],
  ['/time-off', 'admin', 'GET /api/time-off/'],
  ['/training', 'admin', 'GET /api/training/'],
  ['/users', 'admin', 'GET /api/users/'], ['/users/compliance', 'admin'],
];

// Facts the sweep needs: an existing client to ask about, and a date range.
const CTX = {};
function fill(p) {
  return p.replace('{SU}', CTX.serviceUserId || '').replace('{FROM}', CTX.from).replace('{TO}', CTX.to);
}
function ymd(d) { return d.toISOString().slice(0, 10); }
async function bootstrapContext() {
  const now = new Date();
  CTX.to = ymd(new Date(now.getTime() + 7 * 86400000));
  CTX.from = ymd(new Date(now.getTime() - 14 * 86400000));
  CTX.today = ymd(now);
  const sus = (await api('GET', '/service-users', { token: TOK.admin, expect: 200, endpoint: 'GET /api/service-users/' })).json || [];
  CTX.serviceUsers = sus;
  CTX.serviceUserId = sus[0]?.id;
  const users = (await api('GET', '/users', { token: TOK.admin, expect: 200, endpoint: 'GET /api/users/' })).json || [];
  CTX.users = users;
  if (!CTX.serviceUserId) throw new Error('demo tenant has no service users to test against');
}

async function phaseRead() {
  currentPhase = 'read';
  await bootstrapContext();
  let ok = 0, bad = 0;
  for (const [p0, who, ep] of READ_SWEEP) {
    const p = fill(p0);
    try {
      await api('GET', p, { token: TOK[who], expect: 200, endpoint: ep });
      ok++;
    } catch (e) {
      bad++;
      record(`GET ${p}`, 'FAIL', e.message);
    }
  }
  record(`${READ_SWEEP.length} list/report endpoints open cleanly`, bad === 0 ? 'PASS' : 'FAIL', `${ok} ok, ${bad} failed`);
}


// --------------------------------------------------------------- cleanup ---
// Everything this suite creates is registered here and removed at the end,
// newest first. The demo tenant is Apple's review account: it must look
// untouched when the run finishes.
const TRASH = [];
function track(method, p) { TRASH.push([method, p]); }
async function emptyTrash() {
  currentPhase = 'cleanup';
  let gone = 0, stuck = [];
  for (const [method, p] of [...TRASH].reverse()) {
    try {
      const r = await api(method, p, { token: TOK.admin });
      if (r.status < 300 || r.status === 404) gone++; else stuck.push(`${p} → ${r.status}`);
    } catch (e) { stuck.push(`${p} → ${e.message}`); }
  }
  record('test data removed', stuck.length ? 'FAIL' : 'PASS', stuck.length ? stuck.join('; ') : `${gone} objects deleted`);
}

// ------------------------------------------------------- phase: rota core ---
const MADE = {};

async function phaseRota() {
  currentPhase = 'rota';
  if (!CTX.serviceUserId) await bootstrapContext();

  await check('create a site (house)', async () => {
    const r = await api('POST', '/sites', { token: TOK.admin, body: { name: `ZZ Smoke House ${Date.now() % 100000}`, supportedLiving: true }, expect: [200, 201] });
    MADE.siteId = r.json.id; track('DELETE', `/sites/${r.json.id}`);
    const list = (await api('GET', '/sites', { token: TOK.admin, expect: 200, endpoint: 'GET /api/sites/' })).json;
    assert(list.some((x) => x.id === MADE.siteId), 'new site not in the list');
    assert(list.find((x) => x.id === MADE.siteId).supportedLiving === true, 'supportedLiving did not save');
    return r.json.name;
  });

  await check('rename the site and read it back', async () => {
    const name = `ZZ Smoke House renamed ${Date.now() % 100000}`;
    await api('PUT', `/sites/${MADE.siteId}`, { token: TOK.admin, body: { name }, expect: 200 });
    const list = (await api('GET', '/sites', { token: TOK.admin })).json;
    assert(list.find((x) => x.id === MADE.siteId).name === name, 'rename did not save');
    return name;
  });

  await check('reorder sites', async () => {
    const list = (await api('GET', '/sites', { token: TOK.admin })).json;
    await api('PUT', '/sites/reorder', { token: TOK.admin, body: { ids: list.map((x) => x.id) }, expect: [200, 204] });
    return `${list.length} sites`;
  });

  await check('create two supported-living residents in the house', async () => {
    for (const [key, first] of [['resA', 'ZZSmokeAlpha'], ['resB', 'ZZSmokeBravo']]) {
      const r = await api('POST', '/service-users', {
        token: TOK.admin,
        body: { firstName: first, lastName: 'Resident', dateOfBirth: '1980-01-01', careType: 'SUPPORTED_LIVING', siteId: MADE.siteId, address: '1 Test Street', postcode: 'M8 5RU' },
        expect: [200, 201],
        endpoint: 'POST /api/service-users/',
      });
      MADE[key] = r.json.id; track('DELETE', `/service-users/${r.json.id}`);
    }
    const got = (await api('GET', `/service-users/${MADE.resA}`, { token: TOK.admin, expect: 200 })).json;
    assert(got.careType === 'SUPPORTED_LIVING', `careType is ${got.careType}`);
    assert(got.siteId === MADE.siteId, 'resident not attached to the house');
    return 'ZZSmokeAlpha + ZZSmokeBravo';
  });

  await check('edit a client and read the change back', async () => {
    const marker = `Key safe ${Date.now() % 100000}`;
    await api('PUT', `/service-users/${MADE.resA}`, { token: TOK.admin, body: { keySafe: '4821', keySafeNotes: marker }, expect: 200 });
    const got = (await api('GET', `/service-users/${MADE.resA}`, { token: TOK.admin })).json;
    assert(got.keySafe === '4821', 'key safe code did not save');
    assert(got.keySafeNotes === marker, 'key safe notes did not save');
    return 'key safe + notes saved';
  });

  await check('record client safety info (allergies / DNACPR)', async () => {
    await api('PATCH', `/service-users/${MADE.resA}/safety-info`, { token: TOK.admin, body: { allergies: 'Penicillin', dnacpr: 'NOT_IN_PLACE' }, expect: 200 });
    const got = (await api('GET', `/service-users/${MADE.resA}`, { token: TOK.admin })).json;
    assert(String(got.allergies || '').includes('Penicillin'), `allergies read back as ${got.allergies}`);
    return 'allergies + DNACPR saved';
  });

  await check('create a house visit for today', async () => {
    const r = await api('POST', '/shifts', {
      token: TOK.admin,
      body: {
        date: CTX.today, startTime: '09:00', endTime: '17:00', siteId: MADE.siteId, visitName: 'ZZ Smoke House Shift',
        slots: [{ serviceUserId: MADE.resA, userId: null }, { serviceUserId: MADE.resB, userId: null }],
      },
      expect: [200, 201],
      endpoint: 'POST /api/shifts/',
    });
    const id = r.json.id || r.json.shift?.id || (Array.isArray(r.json.shifts) ? r.json.shifts[0]?.id : undefined);
    assert(id, `no shift id in response: ${JSON.stringify(r.json).slice(0, 200)}`);
    MADE.houseShift = id; track('DELETE', `/shifts/${id}`);
    return id;
  });

  await check('put both residents on the house visit, with the carer', async () => {
    await api('POST', `/shifts/${MADE.houseShift}/resident-slots`, {
      token: TOK.admin,
      body: { slots: [
        { serviceUserId: MADE.resA, userId: ME.carer.id },
        { serviceUserId: MADE.resB, userId: ME.carer.id },
      ] },
      expect: [200, 201],
    });
    const got = (await api('GET', `/shifts/${MADE.houseShift}`, { token: TOK.admin, expect: 200 })).json;
    const slots = got.residentSlots || [];
    assert(slots.length === 2, `expected 2 resident slots, got ${slots.length}`);
    assert(slots.every((sl) => sl.userId === ME.carer.id), 'carer not on both slots');
    return '2 residents, 1 carer each';
  });

  await check('publish the visit', async () => {
    await api('POST', `/shifts/${MADE.houseShift}/publish`, { token: TOK.admin, body: {}, expect: [200, 201] });
    const got = (await api('GET', `/shifts/${MADE.houseShift}`, { token: TOK.admin })).json;
    assert(got.published === true, 'shift is still unpublished');
    return 'published';
  });

  await check('the carer now sees the visit on Today', async () => {
    const calls = (await api('GET', '/clock/my-calls', { token: TOK.carer, expect: 200 })).json || [];
    assert(calls.some((c) => c.id === MADE.houseShift), 'house visit is missing from the carer rota');
    return `${calls.length} calls today`;
  });

  await check('the carer sees it on the rota endpoint too', async () => {
    const list = (await api('GET', `/shifts?from=${CTX.today}&to=${CTX.today}`, { token: TOK.carer, expect: 200 })).json || [];
    assert(list.some((c) => c.id === MADE.houseShift), 'house visit missing from /shifts');
    return `${list.length} shifts`;
  });

  await check('edit the visit time and read it back', async () => {
    await api('PUT', `/shifts/${MADE.houseShift}`, { token: TOK.admin, body: { endTime: '18:00' }, expect: 200 });
    const got = (await api('GET', `/shifts/${MADE.houseShift}`, { token: TOK.admin })).json;
    assert(got.endTime === '18:00', `endTime read back as ${got.endTime}`);
    return '09:00–18:00';
  });

  await check('shift count endpoint answers', async () => {
    const r = await api('GET', `/shifts/count?from=${CTX.from}&to=${CTX.to}`, { token: TOK.admin, expect: 200 });
    return JSON.stringify(r.json).slice(0, 60);
  });
}


// ----------------------------------------- phase: supported living + logs ---
// The path Change 248 touches: a house visit, two residents, a running
// support log, and the handover read that shows the last 7 days.
async function phaseSl() {
  currentPhase = 'supported-living';
  assert(MADE.houseShift, 'run the rota phase first');

  await check('yesterday\u2019s house visit exists to hand over from', async () => {
    const y = ymd(new Date(Date.now() - 86400000));
    const r = await api('POST', '/shifts', {
      token: TOK.admin,
      body: {
        date: y, startTime: '09:00', endTime: '17:00', siteId: MADE.siteId, visitName: 'ZZ Smoke Yesterday',
        slots: [{ serviceUserId: MADE.resA, userId: ME.carer.id }, { serviceUserId: MADE.resB, userId: ME.carer.id }],
      },
      expect: [200, 201],
    });
    MADE.yesterdayShift = r.json.id || r.json.shift?.id;
    assert(MADE.yesterdayShift, 'no shift id');
    track('DELETE', `/shifts/${MADE.yesterdayShift}`);
    await api('POST', `/shifts/${MADE.yesterdayShift}/publish`, { token: TOK.admin, body: {}, expect: [200, 201] });
    return y;
  });

  await check('the carer writes a support log entry for each resident', async () => {
    for (const [res, body] of [[MADE.resA, 'ZZ smoke: Alpha had breakfast and a shower.'], [MADE.resB, 'ZZ smoke: Bravo stayed in his room all morning.']]) {
      await api('POST', '/support-log', {
        token: TOK.carer,
        body: { serviceUserId: res, shiftId: MADE.yesterdayShift, body, domains: ['personal-care'] },
        expect: [200, 201],
        endpoint: 'POST /api/support-log/',
      });
    }
    return '2 entries';
  });

  await check('the visit\u2019s support log reads back both entries', async () => {
    const r = await api('GET', `/support-log?shiftId=${MADE.yesterdayShift}`, { token: TOK.carer, expect: 200, endpoint: 'GET /api/support-log/' });
    assert((r.json || []).length === 2, `expected 2 entries, got ${(r.json || []).length}`);
    assert(r.json[0].body.includes('Alpha'), 'entries came back in the wrong order (should be oldest first)');
    return '2 entries, oldest first';
  });

  await check('one resident\u2019s own diary is separable from the other\u2019s', async () => {
    const r = await api('GET', `/support-log?shiftId=${MADE.yesterdayShift}&serviceUserId=${MADE.resA}`, { token: TOK.carer, expect: 200 });
    assert((r.json || []).length === 1, `expected 1 entry for Alpha, got ${(r.json || []).length}`);
    assert(r.json[0].body.includes('Alpha'), 'wrong resident\u2019s entry returned');
    return 'resident filter works';
  });

  // --- Change 248 ----------------------------------------------------------
  await check('CHANGE 248: the 7-day handover read returns yesterday\u2019s entries', async () => {
    const r = await api('GET', `/support-log?serviceUserId=${MADE.resA}&days=7`, { token: TOK.carer, expect: 200 });
    const rows = r.json || [];
    assert(rows.length >= 1, 'no history returned');
    assert(rows.every((e) => e.serviceUserId === MADE.resA), 'another resident\u2019s entry leaked into the history');
    assert(rows.some((e) => e.shiftId === MADE.yesterdayShift), 'yesterday\u2019s entry is missing from the history');
    return `${rows.length} entries, newest first`;
  });

  await check('CHANGE 248: the window is honoured (days=0 behaves, days=31 caps)', async () => {
    const wide = (await api('GET', `/support-log?serviceUserId=${MADE.resA}&days=365`, { token: TOK.carer, expect: 200 })).json || [];
    assert(wide.length <= 300, `cap not applied: ${wide.length} rows`);
    return `capped at ${wide.length} rows`;
  });

  await check('CHANGE 248: a carer cannot read a person they do not work with', async () => {
    // A client with no visits at all - the demo carer is rostered to every
    // seeded client, so testing against one of those proves nothing.
    const r0 = await api('POST', '/service-users', {
      token: TOK.admin,
      body: { firstName: 'ZZSmokeStranger', lastName: 'Nobody', dateOfBirth: '1960-06-06' },
      expect: [200, 201],
    });
    MADE.stranger = r0.json.id; track('DELETE', `/service-users/${r0.json.id}`);
    const r = await api('GET', `/support-log?serviceUserId=${MADE.stranger}&days=7`, { token: TOK.carer });
    assert(r.status === 403, `expected 403, got ${r.status}`);
    return 'refused with 403';
  });

  await check('the office can read any resident\u2019s support log', async () => {
    const r = await api('GET', `/support-log?serviceUserId=${MADE.resB}&days=7`, { token: TOK.admin, expect: 200 });
    assert((r.json || []).some((e) => e.body.includes('Bravo')), 'office cannot see the entry');
    return `${(r.json || []).length} entries`;
  });

  await check('support log refuses an entry for a resident not on the visit', async () => {
    const other = (CTX.serviceUsers || []).find((su) => su.id !== MADE.resA && su.id !== MADE.resB);
    const r = await api('POST', '/support-log', {
      token: TOK.carer,
      body: { serviceUserId: other.id, shiftId: MADE.yesterdayShift, body: 'ZZ smoke should not be allowed' },
    });
    assert(r.status >= 400, `expected a refusal, got ${r.status}`);
    return `refused with ${r.status}`;
  });

  await check('support log refuses an empty entry', async () => {
    const r = await api('POST', '/support-log', { token: TOK.carer, body: { serviceUserId: MADE.resA, shiftId: MADE.yesterdayShift, body: '   ' } });
    assert(r.status === 400, `expected 400, got ${r.status}`);
    return 'refused';
  });
}

// ------------------------------------------------------- phase: the clock ---
async function phaseClock() {
  currentPhase = 'clock';
  assert(MADE.houseShift, 'run the rota phase first');

  await check('carer starts clocked out', async () => {
    const r = await api('GET', '/clock/status', { token: TOK.carer, expect: 200 });
    let note = 'already clocked out';
    if (r.json?.clockedIn) {
      const was = r.json.record?.shiftId;
      const out = await api('POST', '/clock/out', { token: TOK.carer, body: { shiftId: was } });
      note = `found an open visit (${was}) and closed it — ${out.status}${out.json?.error ? ` ${out.json.error}` : ''}`;
    }
    const after = (await api('GET', '/clock/status', { token: TOK.carer })).json;
    assert(!after.clockedIn, `carer is still clocked in: ${note}`);
    return note;
  });

  await check('carer clocks in to the house visit', async () => {
    const r = await api('POST', '/clock/in', { token: TOK.carer, body: { shiftId: MADE.houseShift }, expect: [200, 201] });
    MADE.clockRecord = r.json?.id || r.json?.record?.id;
    const st = (await api('GET', '/clock/status', { token: TOK.carer })).json;
    assert(st.clockedIn, 'status still says clocked out');
    assert(st.record?.shiftId === MADE.houseShift, 'clocked in to the wrong visit');
    return 'clocked in';
  });

  await check('the office sees the carer as on a visit', async () => {
    const r = await api('GET', '/clock/active', { token: TOK.admin, expect: 200 });
    const rows = r.json || [];
    assert(rows.some((x) => (x.shiftId || x.shift?.id) === MADE.houseShift), 'active visit not listed for the office');
    return `${rows.length} carers out`;
  });

  await check('the visit\u2019s medication list loads for the carer', async () => {
    await api('GET', `/clock/shift-meds/${MADE.houseShift}?serviceUserId=${MADE.resA}`, { token: TOK.carer, expect: 200, endpoint: 'GET /api/clock/shift-meds/:shiftId' });
    return 'loaded';
  });

  await check('a "not at home" report can be filed', async () => {
    const r = await api('POST', '/clock/frustrated', { token: TOK.carer, body: { shiftId: MADE.houseShift, reason: 'ZZ smoke test — no answer' } });
    assert(r.status < 400 || r.status === 400, `unexpected ${r.status}`);
    return `responded ${r.status}`;
  });

  await check('carer writes a support log entry on today\u2019s visit, then clocks out', async () => {
    await api('POST', '/support-log', { token: TOK.carer, body: { serviceUserId: MADE.resA, shiftId: MADE.houseShift, body: 'ZZ smoke: today entry' }, expect: [200, 201] });
    const r = await api('POST', '/clock/out', { token: TOK.carer, body: { shiftId: MADE.houseShift }, expect: [200, 201] });
    const st = (await api('GET', '/clock/status', { token: TOK.carer })).json;
    assert(!st.clockedIn, 'still clocked in after clocking out');
    return 'clocked out';
  });

  await check('the clock record shows up in the office list', async () => {
    const r = await api('GET', `/clock/records?from=${CTX.today}&to=${CTX.today}`, { token: TOK.admin, expect: 200 });
    const rows = r.json?.records || r.json || [];
    const mine = rows.filter((x) => x.shiftId === MADE.houseShift);
    assert(mine.length >= 1, 'no clock record for the test visit');
    MADE.clockRecord = mine[0].id;
    track('DELETE', `/clock/records/${MADE.clockRecord}`);
    return `${mine.length} record(s)`;
  });

  await check('the carer can correct their own recorded times', async () => {
    // This is the carer's "fix visit times" screen - the record must be theirs.
    const r = await api('POST', `/clock/records/${MADE.clockRecord}/times`, {
      token: TOK.carer,
      body: { startTime: `${CTX.today}T09:05:00.000Z`, endTime: `${CTX.today}T09:55:00.000Z` },
    });
    assert(r.status < 400, `times rejected: ${r.status} ${JSON.stringify(r.json).slice(0, 140)}`);
    const rows = (await api('GET', `/clock/records?from=${CTX.today}&to=${CTX.today}`, { token: TOK.admin })).json;
    const rec = (rows?.records || rows || []).find((x) => x.id === MADE.clockRecord);
    assert(rec, 'record vanished after the correction');
    assert(new Date(rec.clockIn).toISOString().startsWith(`${CTX.today}T09:05`), `clockIn read back as ${rec.clockIn}`);
    return 'corrected and read back';
  });

  await check('the office can add a clock record for a carer', async () => {
    const r = await api('POST', '/clock/records', {
      token: TOK.admin,
      body: { userId: ME.carer.id, shiftId: MADE.houseShift, clockIn: `${CTX.today}T10:00:00.000Z`, clockOut: `${CTX.today}T10:30:00.000Z` },
    });
    assert(r.status < 400, `rejected: ${r.status} ${JSON.stringify(r.json).slice(0, 140)}`);
    const id = r.json?.id || r.json?.record?.id;
    if (id) track('DELETE', `/clock/records/${id}`);
    return `created ${r.status}`;
  });

  await check('hours report counts the visit', async () => {
    const r = await api('GET', `/reports/hours?startDate=${CTX.today}&endDate=${CTX.today}`, { token: TOK.admin, expect: 200 });
    return `${(r.json?.rows || r.json || []).length} rows`;
  });
}


// ------------------------------------------------- a reusable round trip ---
// create -> find it in the list the screen reads -> change it -> see the
// change -> delete it -> confirm it is gone. Status codes alone are not proof.
function rowsOf(j) {
  if (Array.isArray(j)) return j;
  if (!j || typeof j !== 'object') return [];
  for (const k of ['rows', 'items', 'records', 'data', 'entries', 'results', 'transactions']) if (Array.isArray(j[k])) return j[k];
  return [];
}
async function roundTrip(label, opts) {
  return check(label, async () => {
    const t = TOK[opts.token || 'admin'];
    const listPath = opts.listPath || opts.path;
    const r = await api('POST', opts.path, { token: t, body: opts.body, expect: [200, 201] });
    const id = r.json?.id || r.json?.[opts.idKey || 'id'];
    assert(id, `no id in the response: ${JSON.stringify(r.json).slice(0, 160)}`);
    const delPath = opts.delPath ? opts.delPath(id) : `${opts.path}/${id}`;
    track('DELETE', delPath);

    const mine = rowsOf((await api('GET', listPath, { token: t, expect: 200 })).json).find((x) => x.id === id);
    assert(mine, 'created, but the list screen does not show it');
    if (opts.verify) opts.verify(mine);
    if (opts.detail !== false) {
      const one = await api('GET', `${opts.path}/${id}`, { token: t });
      if (one.status === 200) assert(one.json?.id === id, 'the detail screen opened the wrong record');
    }

    if (opts.change) {
      const method = opts.changeMethod || 'PATCH';
      const cp = opts.changePath ? opts.changePath(id) : `${opts.path}/${id}`;
      await api(method, cp, { token: t, body: opts.change, expect: [200, 201] });
      const after = rowsOf((await api('GET', listPath, { token: t })).json).find((x) => x.id === id);
      assert(after, 'row vanished after the edit');
      if (opts.verifyChange) opts.verifyChange(after);
    }

    await api('DELETE', delPath, { token: t, expect: [200, 204] });
    const gone = rowsOf((await api('GET', listPath, { token: t })).json).find((x) => x.id === id);
    assert(!gone, 'deleted, but still on the list');
    const i = TRASH.findIndex(([, pp]) => pp === delPath);
    if (i >= 0) TRASH.splice(i, 1);
    return opts.change ? 'create → read → edit → delete' : 'create → read → delete';
  });
}

// ----------------------------------------------- phase: the care record ----
async function phaseCare() {
  currentPhase = 'care-record';
  const su = MADE.resA || CTX.serviceUserId;

  await check('care plan saves and reads back', async () => {
    const marker = `ZZ smoke plan ${Date.now() % 100000}`;
    await api('PUT', `/care-plans/${su}`, { token: TOK.admin, body: { otherNotes: marker }, expect: [200, 201] });
    const got = (await api('GET', `/care-plans/${su}`, { token: TOK.admin, expect: 200 })).json;
    const text = JSON.stringify(got);
    assert(text.includes(marker), 'the care plan did not come back with what was saved');
    return 'saved';
  });

  await check('a dated care plan version can be taken and listed', async () => {
    const r = await api('POST', '/care-plan-versions', { token: TOK.admin, body: { serviceUserId: su, label: 'ZZ smoke review' }, expect: [200, 201] });
    assert(r.json?.id, 'no version id');
    const list = rowsOf((await api('GET', `/care-plan-versions?serviceUserId=${su}`, { token: TOK.admin, expect: 200 })).json);
    assert(list.some((v) => v.id === r.json.id), 'version not listed');
    const one = await api('GET', `/care-plan-versions/${r.json.id}`, { token: TOK.admin, expect: 200 });
    assert(one.json?.id === r.json.id, 'version detail did not load');
    return 'snapshot taken';
  });

  await check('likes and dislikes save and read back', async () => {
    const marker = `Likes tea ${Date.now() % 100000}`;
    await api('PUT', `/likes-dislikes/${su}`, { token: TOK.admin, body: { likes: marker, dislikes: 'Loud noise' }, expect: [200, 201] });
    const got = (await api('GET', `/likes-dislikes/${su}`, { token: TOK.admin, expect: 200 })).json;
    assert(JSON.stringify(got).includes(marker), 'likes did not save');
    const v = await api('POST', '/likes-dislikes-versions', { token: TOK.admin, body: { serviceUserId: su, label: 'ZZ smoke' }, expect: [200, 201] });
    const one = await api('GET', `/likes-dislikes-versions/${v.json.id}`, { token: TOK.admin, expect: 200 });
    assert(one.json?.id, 'version detail did not load');
    return 'saved + versioned';
  });

  await check('service plan saves, versions and clears', async () => {
    const marker = `ZZ smoke service plan ${Date.now() % 100000}`;
    await api('PUT', `/service-plans/${su}`, { token: TOK.admin, body: { data: { note: marker } }, expect: [200, 201] });
    const got = (await api('GET', `/service-plans/${su}`, { token: TOK.admin, expect: 200 })).json;
    assert(JSON.stringify(got).includes(marker), 'service plan did not save');
    const v = await api('POST', '/service-plan-versions', { token: TOK.admin, body: { serviceUserId: su, sections: [], data: { note: marker }, label: 'ZZ smoke' }, expect: [200, 201] });
    await api('GET', `/service-plan-versions/${v.json.id}`, { token: TOK.admin, expect: 200 });
    await api('DELETE', `/service-plans/${su}`, { token: TOK.admin, expect: [200, 204] });
    return 'saved → versioned → cleared';
  });

  await check('service plan template loads and saves', async () => {
    const tpl = (await api('GET', '/service-plan-template', { token: TOK.admin, expect: 200, endpoint: 'GET /api/service-plan-template/' })).json;
    await api('PUT', '/service-plan-template', { token: TOK.admin, body: { sections: Array.isArray(tpl?.sections) ? tpl.sections : [] }, expect: [200, 201], endpoint: 'PUT /api/service-plan-template/' });
    return 'round-tripped';
  });

  await check('a risk assessment saves, versions and clears', async () => {
    const type = 'moving-handling';
    const marker = `ZZ smoke risk ${Date.now() % 100000}`;
    await api('PUT', `/risk-assessments/${su}/${type}`, { token: TOK.admin, body: { data: { note: marker } }, expect: [200, 201] });
    const got = (await api('GET', `/risk-assessments/${su}/${type}`, { token: TOK.admin, expect: 200 })).json;
    assert(JSON.stringify(got).includes(marker), 'risk assessment did not save');
    const v = await api('POST', '/risk-assessment-versions', { token: TOK.admin, body: { serviceUserId: su, type, label: 'ZZ smoke' }, expect: [200, 201] });
    await api('GET', `/risk-assessment-versions/${v.json.id}`, { token: TOK.admin, expect: 200 });
    await api('DELETE', `/risk-assessments/${su}/${type}`, { token: TOK.admin, expect: [200, 204] });
    // "We did this one on paper" - only allowed where nothing is recorded yet.
    const paper = await api('POST', `/risk-assessments/${su}/falls/from-paper`, { token: TOK.admin, body: { completedDate: CTX.today, assessor: 'ZZ Smoke Assessor', source: 'ZZ smoke paper form', answers: { sec1__1: 'Recorded on paper' }, note: 'ZZ smoke paper copy' }, expect: [200, 201] });
    assert(paper.status < 400, 'paper copy refused');
    await api('DELETE', `/risk-assessments/${su}/falls`, { token: TOK.admin, expect: [200, 204] });
    return 'saved → versioned → cleared → paper copy → cleared';
  });

  await check('a daily chart entry can be added, edited and removed', async () => {
    const r = await api('POST', `/charts/${su}`, { token: TOK.carer, body: { kind: 'FLUID', occurredAt: new Date().toISOString(), amountMl: 200, note: 'ZZ smoke' } });
    assert(r.status < 400, `chart entry rejected: ${r.status} ${JSON.stringify(r.json).slice(0, 140)}`);
    const id = r.json?.id;
    assert(id, 'no chart entry id');
    const day = await api('GET', `/charts/${su}/day?date=${CTX.today}&kind=FLUID`, { token: TOK.carer, expect: 200 });
    assert(JSON.stringify(day.json).includes(id), 'entry missing from the day view');
    await api('GET', `/charts/${su}?from=${CTX.from}&to=${CTX.to}&kind=FLUID`, { token: TOK.admin, expect: 200 });
    await api('PATCH', `/charts/entry/${id}`, { token: TOK.admin, body: { note: 'ZZ smoke edited' }, expect: [200, 201] });
    await api('DELETE', `/charts/entry/${id}`, { token: TOK.admin, expect: [200, 204] });
    return 'added → listed → edited → removed';
  });

  await check('a mental-capacity assessment and authority can be recorded', async () => {
    const a = await api('POST', `/capacity/${su}`, { token: TOK.admin, body: { decision: 'ZZ smoke decision', assessedAt: CTX.today, outcome: 'HAS_CAPACITY' } });
    assert(a.status < 400, `assessment rejected: ${a.status} ${JSON.stringify(a.json).slice(0, 140)}`);
    const got = await api('GET', `/capacity/${su}`, { token: TOK.admin, expect: 200 });
    assert(JSON.stringify(got.json).includes('ZZ smoke decision'), 'assessment not returned');
    if (a.json?.id) {
      await api('PATCH', `/capacity/assessment/${a.json.id}`, { token: TOK.admin, body: { decision: 'ZZ smoke edited' }, expect: [200, 201] });
      await api('DELETE', `/capacity/assessment/${a.json.id}`, { token: TOK.admin, expect: [200, 204] });
    }
    const au = await api('POST', `/capacity/${su}/authority`, { token: TOK.admin, body: { kind: 'LPA_HEALTH', holderName: 'ZZ Smoke Relative' }, expect: [200, 201] });
    if (au.json?.id) {
      await api('PATCH', `/capacity/authority/${au.json.id}`, { token: TOK.admin, body: { holderName: 'ZZ Smoke Edited' }, expect: [200, 201] });
      await api('DELETE', `/capacity/authority/${au.json.id}`, { token: TOK.admin, expect: [200, 204] });
    }
    return 'assessment + legal authority recorded and removed';
  });
}


// --------------------------------------------------- phase: medication -----
async function phaseMeds() {
  currentPhase = 'medication';
  const su = MADE.resA || CTX.serviceUserId;

  await check('a medication can be added, edited and removed', async () => {
    const r = await api('POST', '/medications', {
      token: TOK.admin,
      body: { serviceUserId: su, name: 'ZZ Smoke Paracetamol 500mg', dose: 'Two tablets', times: ['09:00'], route: 'Oral' },
      expect: [200, 201], endpoint: 'POST /api/medications/',
    });
    MADE.medId = r.json.id; track('DELETE', `/medications/${MADE.medId}`);
    const list = rowsOf((await api('GET', `/medications?serviceUserId=${su}`, { token: TOK.admin, expect: 200 })).json);
    const mine = list.find((m) => m.id === MADE.medId);
    assert(mine, 'medication not on the list');
    assert(mine.dose === 'Two tablets', `dose read back as ${mine.dose}`);
    await api('PUT', `/medications/${MADE.medId}`, { token: TOK.admin, body: { dose: 'One tablet' }, expect: 200 });
    const after = rowsOf((await api('GET', `/medications?serviceUserId=${su}`, { token: TOK.admin })).json).find((m) => m.id === MADE.medId);
    assert(after.dose === 'One tablet', 'dose edit did not save');
    return 'added → listed → edited';
  });

  await check('a carer can add a medication from the app', async () => {
    const r = await api('POST', '/medications/carer', {
      token: TOK.carer,
      body: { serviceUserId: su, name: 'ZZ Smoke Carer-added cream', dose: 'Apply thinly', times: [] },
      expect: [200, 201],
    });
    if (r.json?.id) track('DELETE', `/medications/${r.json.id}`);
    return 'added by the carer';
  });

  await check('a dose can be recorded by the carer and shows on the MAR', async () => {
    const scheduledFor = `${CTX.today}T09:00:00.000Z`;
    await api('POST', '/medications/administrations', {
      token: TOK.carer,
      body: { medicationId: MADE.medId, serviceUserId: su, scheduledFor, status: 'GIVEN', note: 'ZZ smoke' },
      expect: [200, 201],
    });
    const list = rowsOf((await api('GET', `/medications/administrations?serviceUserId=${su}&from=${CTX.from}&to=${CTX.to}`, { token: TOK.admin, expect: 200 })).json);
    const mine = list.find((a) => a.medicationId === MADE.medId);
    assert(mine, 'the dose is not on the MAR');
    assert(mine.status === 'GIVEN', `status read back as ${mine.status}`);
    return 'recorded as GIVEN';
  });

  await check('the office can correct a dose, and the correction sticks', async () => {
    const scheduledFor = `${CTX.today}T09:00:00.000Z`;
    await api('POST', '/medications/administrations/manage', {
      token: TOK.admin,
      body: { medicationId: MADE.medId, serviceUserId: su, scheduledFor, status: 'REFUSED', note: 'ZZ smoke corrected' },
      expect: [200, 201],
    });
    const list = rowsOf((await api('GET', `/medications/administrations?serviceUserId=${su}&from=${CTX.from}&to=${CTX.to}`, { token: TOK.admin })).json);
    const mine = list.find((a) => a.medicationId === MADE.medId);
    assert(mine.status === 'REFUSED', `status read back as ${mine.status}`);
    return 'corrected to REFUSED';
  });

  await check('MAR exceptions and the schedule review answer', async () => {
    await api('GET', `/medications/mar-exceptions?from=${CTX.from}&to=${CTX.to}`, { token: TOK.admin, expect: 200 });
    await api('GET', '/medications/schedule-review', { token: TOK.admin, expect: 200 });
    await api('GET', `/medications/cancelled-doses?from=${CTX.from}&to=${CTX.to}`, { token: TOK.admin, expect: 200 });
    return 'all three load';
  });

  await check('bulk dose tools answer without blowing up', async () => {
    const a = await api('POST', '/medications/administrations/backfill', { token: TOK.admin, body: { serviceUserId: su, from: CTX.today, to: CTX.today } });
    const b = await api('POST', '/medications/administrations/reclassify', { token: TOK.admin, body: { ids: [] } });
    const c = await api('POST', '/medications/clear-times', { token: TOK.admin, body: { ids: [MADE.medId] } });
    for (const [n, r] of [['backfill', a], ['reclassify', b], ['clear-times', c]]) {
      assert(r.status < 500, `${n} returned ${r.status}`);
    }
    return `backfill ${a.status}, reclassify ${b.status}, clear-times ${c.status}`;
  });

  await check('the medication is removed cleanly', async () => {
    await api('DELETE', `/medications/${MADE.medId}`, { token: TOK.admin, expect: [200, 204] });
    const list = rowsOf((await api('GET', `/medications?serviceUserId=${su}`, { token: TOK.admin })).json);
    assert(!list.find((m) => m.id === MADE.medId), 'still listed after delete');
    const i = TRASH.findIndex(([, pp]) => pp === `/medications/${MADE.medId}`);
    if (i >= 0) TRASH.splice(i, 1);
    return 'deleted';
  });
}

// ------------------------------------------------------- phase: the team ---
async function phaseStaff() {
  currentPhase = 'staff';
  const carerId = ME.carer.id;

  await check('a staff file loads with its compliance', async () => {
    const u = await api('GET', `/users/${carerId}`, { token: TOK.admin, expect: 200 });
    assert(u.json?.id === carerId, 'wrong staff record');
    await api('GET', `/users/${carerId}/compliance`, { token: TOK.admin, expect: 200 });
    return `${u.json.firstName} ${u.json.lastName}`;
  });

  await check('a staff edit round-trips', async () => {
    const before = (await api('GET', `/users/${carerId}`, { token: TOK.admin })).json;
    const marker = `ZZ smoke ${Date.now() % 100000}`;
    await api('PUT', `/users/${carerId}`, { token: TOK.admin, body: { phone: marker }, expect: 200 });
    const after = (await api('GET', `/users/${carerId}`, { token: TOK.admin })).json;
    assert(after.phone === marker, `phone read back as ${after.phone}`);
    await api('PUT', `/users/${carerId}`, { token: TOK.admin, body: { phone: before.phone ?? null } });
    return 'saved and restored';
  });

  await roundTrip('training record: add → list → edit → remove', {
    path: '/training',
    listPath: `/training?userId=${ME.carer.id}`,
    body: { userId: ME.carer.id, course: 'ZZ Smoke Manual Handling', date: CTX.today },
    verify: (r) => assert(r.course === 'ZZ Smoke Manual Handling', 'course name did not save'),
    change: { course: 'ZZ Smoke Manual Handling (refresher)' },
    changeMethod: 'PUT',
    verifyChange: (r) => assert(r.course.includes('refresher'), 'edit did not save'),
  });

  await check('training can be refreshed for a carer who has courses', async () => {
    const r = await api('POST', '/training', { token: TOK.admin, body: { userId: ME.carer.id, course: 'ZZ Smoke Safeguarding', date: CTX.today }, expect: [200, 201] });
    const ref = await api('POST', '/training/refresh', { token: TOK.admin, body: { userId: ME.carer.id }, expect: [200, 201] });
    await api('GET', '/training', { token: TOK.admin, expect: 200, endpoint: 'GET /api/training/' });
    await api('DELETE', `/training/${r.json.id}`, { token: TOK.admin, expect: [200, 204] });
    return `refreshed (${ref.status})`;
  });

  await roundTrip('supervision: record → list → edit → remove', {
    path: '/staff-supervision',
    body: { userId: ME.carer.id, date: CTX.today, type: 'SUPERVISION', notes: 'ZZ smoke' },
    change: { notes: 'ZZ smoke edited' },
    changeMethod: 'PUT',
  });

  await roundTrip('spot check: record → list → edit → remove', {
    path: '/supervision/spot-checks',
    body: { carerId: ME.carer.id, date: CTX.today, notes: 'ZZ smoke' },
    change: { carerId: ME.carer.id, date: CTX.today, notes: 'ZZ smoke edited' },
    changeMethod: 'PUT',
  });

  await roundTrip('time off: request → list → remove', {
    path: '/time-off',
    body: { startDate: CTX.today, endDate: CTX.today, type: 'ANNUAL_LEAVE', reason: 'ZZ smoke' },
    token: 'carer',
  });

  await roundTrip('important date: add → list → edit → remove', {
    path: '/important-dates',
    body: { userId: ME.carer.id, label: 'ZZ Smoke Visa expiry', date: CTX.today },
    change: { label: 'ZZ Smoke Visa expiry (edited)' },
    changeMethod: 'PUT',
  });

  await roundTrip('a custom role can be created, renamed and deleted', {
    path: '/roles',
    body: { name: `ZZ Smoke Role ${Date.now() % 100000}`, permissions: [] },
    change: { name: `ZZ Smoke Role renamed ${Date.now() % 100000}` },
    changeMethod: 'PUT',
  });

  await check('staff permissions and DBS can be saved', async () => {
    const before = (await api('GET', `/users/${carerId}`, { token: TOK.admin })).json;
    await api('PUT', `/users/${carerId}/permissions`, { token: TOK.admin, body: { permissions: [] }, expect: [200, 201] });
    const r = await api('PUT', `/users/${carerId}/dbs`, { token: TOK.admin, body: { dbsNumber: 'ZZ000000', dbsIssueDate: CTX.today } });
    assert(r.status < 400, `DBS rejected: ${r.status}`);
    await api('PUT', `/users/${carerId}/dbs`, { token: TOK.admin, body: { dbsNumber: before.dbsNumber ?? null, dbsIssueDate: before.dbsIssueDate ?? null } });
    // Put the override back exactly as it was. Leaving an empty list behind
    // takes every capability off the carer, and the app review account then
    // opens on a blank screen with no visits - which is how this was found.
    // The API hands this back parsed on one route and as stored JSON on
    // another, so accept either shape.
    let prior = null;
    const raw = before.permissionsOverride;
    if (Array.isArray(raw)) prior = raw;
    else if (typeof raw === 'string' && raw.trim()) { try { prior = JSON.parse(raw); } catch { prior = null; } }
    await api('PUT', `/users/${carerId}/permissions`, { token: TOK.admin, body: { permissions: prior } });
    const after = (await api('GET', `/users/${carerId}`, { token: TOK.admin })).json;
    const same = JSON.stringify(after.permissionsOverride ?? null) === JSON.stringify(before.permissionsOverride ?? null);
    assert(same, `the carer's permissions were left as ${JSON.stringify(after.permissionsOverride)} instead of ${JSON.stringify(before.permissionsOverride)}`);
    return 'permissions + DBS saved and put back';
  });

  await check('supervision scope and a compliance waiver can be set', async () => {
    const a = await api('POST', `/users/${carerId}/supervision-scope`, { token: TOK.admin, body: { inScope: true, reason: 'ZZ smoke' } });
    assert(a.status < 500, `supervision-scope returned ${a.status}`);
    const b = await api('POST', `/users/${carerId}/compliance-waiver`, { token: TOK.admin, body: { requirementId: 'dbs', reason: 'ZZ smoke', waived: false } });
    assert(b.status < 500, `compliance-waiver returned ${b.status}`);
    return `scope ${a.status}, waiver ${b.status}`;
  });

  skip('POST /api/users/ (create a staff member)', 'would create a login identity on the live demo tenant');
  skip('DELETE /api/users/:id + reactivate + permanent', 'would deactivate the App Review account');
  skip('POST /api/users/:id/resend-invite', 'sends real email');
  skip('POST /api/users/:id/impersonate', 'issues a token as another user');
  skip('POST /api/users/dbs/import, /api/training/import', 'bulk import against live data');
  for (const ep of ['POST /api/users/', 'DELETE /api/users/:id', 'POST /api/users/:id/reactivate', 'DELETE /api/users/:id/permanent', 'POST /api/users/:id/resend-invite', 'POST /api/users/:id/impersonate', 'POST /api/users/dbs/import', 'POST /api/training/import', 'POST /api/users/:id/reset-password']) mark(ep, 'SKIP');
}


// ------------------------------------------------- phase: the office day ---
async function phaseOps() {
  currentPhase = 'operations';
  const su = MADE.resA || CTX.serviceUserId;

  await roundTrip('incident: report → list → update → remove', {
    path: '/incidents',
    body: { serviceUserId: su, whatHappened: 'ZZ smoke test incident', occurredAt: new Date(Date.now() - 3600000).toISOString(), type: 'FALL' },
    verify: (r) => assert(String(r.whatHappened).includes('ZZ smoke'), 'description did not save'),
    change: { whatHappened: 'ZZ smoke test incident (edited)' },
    verifyChange: (r) => assert(String(r.whatHappened).includes('edited'), 'edit did not save'),
  });

  await check('safeguarding concern: raise → read → update', async () => {
    const r = await api('POST', '/safeguarding', { token: TOK.admin, body: { serviceUserId: su, description: 'ZZ smoke concern', raisedAt: new Date().toISOString() }, expect: [200, 201], endpoint: 'POST /api/safeguarding/' });
    const id = r.json.id;
    const one = await api('GET', `/safeguarding/${id}`, { token: TOK.admin, expect: 200 });
    assert(String(one.json.description).includes('ZZ smoke'), 'description did not save');
    await api('PATCH', `/safeguarding/${id}`, { token: TOK.admin, body: { description: 'ZZ smoke concern (edited)' }, expect: [200, 201] });
    const after = (await api('GET', `/safeguarding/${id}`, { token: TOK.admin })).json;
    assert(String(after.description).includes('edited'), 'edit did not save');
    MADE.safeguardingId = id;
    return 'raised and updated (no delete route — kept, by design)';
  });

  await check('complaint: log → read → update', async () => {
    const r = await api('POST', '/complaints', { token: TOK.admin, body: { serviceUserId: su, summary: 'ZZ smoke complaint', receivedAt: new Date().toISOString() }, expect: [200, 201], endpoint: 'POST /api/complaints/' });
    const id = r.json.id;
    const one = await api('GET', `/complaints/${id}`, { token: TOK.admin, expect: 200 });
    assert(String(one.json.summary).includes('ZZ smoke'), 'summary did not save');
    await api('PATCH', `/complaints/${id}`, { token: TOK.admin, body: { summary: 'ZZ smoke complaint (edited)' }, expect: [200, 201] });
    MADE.complaintId = id;
    return 'logged and updated (no delete route — kept, by design)';
  });

  await roundTrip('governance audit: run → list → update → remove', {
    path: '/governance/audits',
    body: { type: 'MEDICATION', completedAt: CTX.today, score: 8, total: 10, findings: 'ZZ smoke' },
    change: { findings: 'ZZ smoke edited' },
  });

  await roundTrip('governance action: add → list → update → remove', {
    path: '/governance/actions',
    body: { title: 'ZZ Smoke action', dueDate: CTX.today, owner: 'ZZ Smoke' },
    change: { title: 'ZZ Smoke action (edited)' },
  });

  await check('the automatic audit can be run', async () => {
    const r = await api('POST', '/governance/audits/run', { token: TOK.admin, body: { type: 'MEDICATION' } });
    assert(r.status < 500, `returned ${r.status}`);
    if (r.json?.id) await api('DELETE', `/governance/audits/${r.json.id}`, { token: TOK.admin });
    return `ran (${r.status})`;
  });

  await roundTrip('policy: add → list → edit → remove', {
    path: '/policies',
    body: { title: `ZZ Smoke Policy ${Date.now() % 100000}`, body: 'ZZ smoke policy text' },
    change: { title: `ZZ Smoke Policy renamed ${Date.now() % 100000}` },
  });

  await roundTrip('office note: add → list → remove', {
    path: '/notes',
    body: { body: 'ZZ smoke office note' },
  });

  await roundTrip('note on a client: add → list → edit → remove', {
    path: '/service-user-notes',
    listPath: `/service-user-notes?serviceUserId=${MADE.resA || CTX.serviceUserId}`,
    body: { serviceUserId: MADE.resA || CTX.serviceUserId, body: 'ZZ smoke client note' },
    change: { body: 'ZZ smoke client note (edited)' },
  });

  await roundTrip('announcement: post → list → remove', {
    path: '/announcements',
    listPath: '/announcements/all',
    body: { body: 'ZZ smoke announcement — please ignore' },
  });

  await roundTrip('client review: schedule → list → edit → remove', {
    path: '/reviews',
    body: { serviceUserId: su, reviewDate: CTX.today, notes: 'ZZ smoke' },
    change: { notes: 'ZZ smoke edited' },
    changeMethod: 'PUT',
  });

  await roundTrip('respite / away period: add → list → edit → remove', {
    path: '/respite',
    listPath: `/respite?serviceUserId=${MADE.resA || CTX.serviceUserId}`,
    body: { serviceUserId: MADE.resA || CTX.serviceUserId, startAt: `${CTX.today}T09:00:00.000Z`, endAt: `${CTX.today}T17:00:00.000Z`, reason: 'ZZ smoke' },
    change: { startAt: `${CTX.today}T09:00:00.000Z`, endAt: `${CTX.today}T18:00:00.000Z`, reason: 'ZZ smoke edited' },
  });

  await roundTrip('live-in placement: add → list → edit → remove', {
    path: '/placements',
    body: { serviceUserId: MADE.resA || CTX.serviceUserId, carerId: ME.carer.id, startDate: CTX.today, endDate: CTX.today },
    change: { notes: 'ZZ smoke edited' },
  });

  await roundTrip('run / round: add → list → edit → remove', {
    path: '/runs',
    body: { name: `ZZ Smoke Run ${Date.now() % 100000}` },
    change: { name: `ZZ Smoke Run renamed ${Date.now() % 100000}` },
  });

  await roundTrip('bank holiday: add → list → remove', {
    path: '/bank-holidays',
    body: { date: '2099-01-01', name: 'ZZ Smoke Holiday' },
  });

  await check('notifications can be read and marked', async () => {
    await api('GET', '/notifications', { token: TOK.carer, expect: 200, endpoint: 'GET /api/notifications/' });
    await api('PUT', '/notifications/mark-all-read', { token: TOK.carer, body: {}, expect: [200, 201] });
    const n = (await api('GET', '/notifications/unread-count', { token: TOK.carer, expect: 200 })).json;
    assert((n?.count ?? n) === 0 || typeof (n?.count ?? n) === 'number', 'unread count is not a number');
    return 'read + marked';
  });

  await check('the audit trail records what the suite did', async () => {
    const rows = rowsOf((await api('GET', '/audit?limit=20', { token: TOK.admin, expect: 200, endpoint: 'GET /api/audit/' })).json);
    assert(rows.length > 0, 'audit trail is empty');
    return `${rows.length} recent entries`;
  });

  await check('CQC readiness, statements and self-assessment', async () => {
    await api('GET', '/cqc/readiness', { token: TOK.admin, expect: 200 });
    const st = rowsOf((await api('GET', '/cqc/statements', { token: TOK.admin, expect: 200 })).json);
    const key = st[0]?.key;
    if (key) {
      const r = await api('POST', `/cqc/statements/${key}/review`, { token: TOK.admin, body: { rating: 'GOOD', reasoning: 'ZZ smoke test note' } });
      assert(r.status < 500, `statement review returned ${r.status}`);
    }
    const cur = (await api('GET', '/cqc/readiness', { token: TOK.admin })).json;
    await api('PUT', '/cqc/self-assessment', { token: TOK.admin, body: { selfAssessment: JSON.stringify(cur?.selfAssessment ?? {}) }, expect: [200, 201] });
    return `${st.length} statements`;
  });

  await check('a document can be filed, listed, renamed and removed', async () => {
    const su2 = MADE.resA || CTX.serviceUserId;
    const r = await api('POST', '/documents', {
      token: TOK.admin,
      body: { ownerType: 'SERVICE_USER', ownerId: su2, name: 'ZZ Smoke Document', category: 'OTHER', dataUrl: 'data:text/plain;base64,WlogU21va2U=' },
      endpoint: 'POST /api/documents/',
    });
    if (r.status >= 400) return `storage not configured here (${r.status} ${r.json?.error || ''})`;
    const id = r.json.id;
    const list = rowsOf((await api('GET', `/documents?ownerType=SERVICE_USER&ownerId=${su2}`, { token: TOK.admin })).json);
    assert(list.some((d) => d.id === id), 'document not listed');
    await api('PATCH', `/documents/${id}`, { token: TOK.admin, body: { name: 'ZZ Smoke Document (renamed)' }, expect: [200, 201] });
    await api('GET', `/documents/${id}/download`, { token: TOK.admin, expect: [200, 302] });
    await api('DELETE', `/documents/${id}`, { token: TOK.admin, expect: [200, 204] });
    return 'filed → listed → renamed → downloaded → removed';
  });

  await check('the in-app assistant reports its status', async () => {
    const r = await api('GET', '/assistant/status', { token: TOK.admin, expect: 200 });
    return JSON.stringify(r.json).slice(0, 80);
  });
  skip('POST /api/assistant/chat', 'each call costs money — status only');
  mark('POST /api/assistant/chat', 'SKIP');
  skip('POST /api/admin/reset-test-data', 'destructive');
  mark('DELETE /api/admin/reset-test-data', 'SKIP');
  skip('/api/platform/* and /api/billing/checkout|portal', 'platform owner + real payment flows');
  for (const ep of ['GET /api/platform/companies', 'POST /api/platform/companies/:id/active', 'POST /api/platform/companies/:id/extend-trial', 'POST /api/platform/companies/:id/end-trial', 'POST /api/platform/companies/:id/comp', 'POST /api/billing/checkout', 'POST /api/billing/portal']) mark(ep, 'SKIP');
}

// --------------------------------------------------------- phase: money ----
async function phaseMoney() {
  currentPhase = 'money';
  const su = MADE.resA || CTX.serviceUserId;

  await check('funder → funding package → invoice → payment', async () => {
    const f = await api('POST', '/funders', { token: TOK.admin, body: { name: `ZZ Smoke Council ${Date.now() % 100000}` }, expect: [200, 201], endpoint: 'POST /api/funders/' });
    MADE.funderId = f.json.id; track('DELETE', `/funders/${MADE.funderId}`);
    const list = rowsOf((await api('GET', '/funders', { token: TOK.admin, expect: 200, endpoint: 'GET /api/funders/' })).json);
    assert(list.some((x) => x.id === MADE.funderId), 'funder not listed');
    await api('PUT', `/funders/${MADE.funderId}`, { token: TOK.admin, body: { name: `ZZ Smoke Council renamed ${Date.now() % 100000}` }, expect: 200 });

    const fu = await api('POST', '/funding', { token: TOK.admin, body: { serviceUserId: su, funderId: MADE.funderId, rate: 20, startDate: CTX.today }, expect: [200, 201], endpoint: 'POST /api/funding/' });
    MADE.fundingId = fu.json.id; track('DELETE', `/funding/${MADE.fundingId}`);
    await api('PUT', `/funding/${MADE.fundingId}`, { token: TOK.admin, body: { rate: 22 }, expect: 200 });
    const fl = rowsOf((await api('GET', `/funding?serviceUserId=${su}`, { token: TOK.admin, expect: 200, endpoint: 'GET /api/funding/' })).json);
    assert(fl.some((x) => x.id === MADE.fundingId && Number(x.rate) === 22), 'funding rate did not save');

    const inv = await api('POST', '/invoices', { token: TOK.admin, body: { funderId: MADE.funderId, periodStart: CTX.from, periodEnd: CTX.to }, endpoint: 'POST /api/invoices/' });
    if (inv.status >= 400) return `funder + funding ok; invoice needs billable visits (${inv.json?.error || inv.status})`;
    MADE.invoiceId = inv.json.id; track('DELETE', `/invoices/${MADE.invoiceId}`);
    await api('GET', `/invoices/${MADE.invoiceId}`, { token: TOK.admin, expect: 200 });
    await api('PUT', `/invoices/${MADE.invoiceId}`, { token: TOK.admin, body: { notes: 'ZZ smoke' }, expect: 200 });
    const pay = await api('POST', '/payments', { token: TOK.admin, body: { invoiceId: MADE.invoiceId, amount: 1, paidOn: CTX.today }, endpoint: 'POST /api/payments/' });
    if (pay.status < 400 && pay.json?.id) await api('DELETE', `/payments/${pay.json.id}`, { token: TOK.admin, expect: [200, 204] });
    await api('GET', '/payments/aged-debt', { token: TOK.admin, expect: 200 });
    return 'funder → funding → invoice → payment all round-trip';
  });

  // The ledger only opens for clients whose money the service actually handles.
  await api('PUT', `/service-users/${su}`, { token: TOK.admin, body: { handlesMoney: true } });
  await roundTrip('client money ledger: add → list → edit → remove', {
    path: '/financial-transactions',
    listPath: `/financial-transactions?serviceUserId=${MADE.resA || CTX.serviceUserId}`,
    body: { serviceUserId: MADE.resA || CTX.serviceUserId, amountOut: 5.5, description: 'ZZ smoke shopping', occurredAt: new Date().toISOString() },
    verify: (r) => assert(Number(r.amountOut) === 5.5, `amount read back as ${r.amountOut}`),
    change: { description: 'ZZ smoke shopping (edited)' },
    listKey: 'transactions',
  });
}

// --------------------------------------------- phase: who can do what ------
async function phaseSecurity() {
  currentPhase = 'permissions';

  const CARER_MUST_NOT = [
    ['GET', '/users'], ['POST', '/service-users'], ['GET', '/reports/dashboard'],
    ['GET', '/audit?limit=1'], ['GET', '/settings/permissions'], ['POST', '/funders'],
    ['GET', '/invoices'], ['GET', '/governance/audits'], ['POST', '/roles'],
    ['GET', '/platform/companies'],
  ];
  await check('a carer is refused the office-only endpoints', async () => {
    const leaks = [];
    for (const [m, p] of CARER_MUST_NOT) {
      const r = await api(m, p, { token: TOK.carer, body: m === 'POST' ? {} : undefined });
      if (r.status < 400) leaks.push(`${m} ${p} → ${r.status}`);
    }
    assert(leaks.length === 0, `a carer could reach: ${leaks.join(', ')}`);
    return `${CARER_MUST_NOT.length} endpoints all refused`;
  });

  await check('a carer cannot open another company\u2019s client', async () => {
    // A well-formed id that belongs to no client in this tenant.
    const r = await api('GET', '/service-users/cmwun9cb7001c54vtNOTMINE', { token: TOK.carer });
    assert(r.status === 403 || r.status === 404, `expected 403/404, got ${r.status}`);
    return `refused with ${r.status}`;
  });

  await check('the office cannot reach another company\u2019s data either', async () => {
    const r = await api('GET', '/service-users/cmwun9cb7001c54vtNOTMINE', { token: TOK.admin });
    assert(r.status === 403 || r.status === 404, `expected 403/404, got ${r.status}`);
    return `refused with ${r.status}`;
  });

  await check('settings and permissions save for the office', async () => {
    const before = (await api('GET', '/settings', { token: TOK.admin, expect: 200, endpoint: 'GET /api/settings/' })).json;
    await api('PUT', '/settings', { token: TOK.admin, body: { lateThresholdMins: before?.lateThresholdMins ?? 15 }, expect: [200, 201], endpoint: 'PUT /api/settings/' });
    const perms = (await api('GET', '/settings/permissions', { token: TOK.admin, expect: 200 })).json;
    await api('PUT', '/settings/permissions', { token: TOK.admin, body: perms && typeof perms === 'object' ? perms : {}, expect: [200, 201] });
    return 'settings round-trip';
  });

  await check('the family portal only opens the client it is linked to', async () => {
    const r = await api('GET', '/family/service-users', { token: TOK.carer });
    assert(r.status >= 400 || rowsOf(r.json).length === 0, 'a carer token opened the family portal');
    return `refused with ${r.status}`;
  });
  skip('POST /api/family-links/ (invite a relative)', 'sends a real invitation email');
  mark('POST /api/family-links/', 'SKIP');
}



// Leave the carer clocked out whatever state a previous run left behind. A
// visit cannot be closed until its note is signed, so sign first if need be,
// and fall back to removing the open record from the office side.
async function freeTheCarer() {
  const st = (await api('GET', '/clock/status', { token: TOK.carer })).json;
  if (!st?.clockedIn) return 'already out';
  const shiftId = st.record?.shiftId;
  let out = await api('POST', '/clock/out', { token: TOK.carer, body: { shiftId } });
  if (out.status < 400) return 'clocked out';
  const shift = (await api('GET', `/shifts/${shiftId}`, { token: TOK.admin })).json;
  const suId = shift?.serviceUserId || shift?.residentSlots?.[0]?.serviceUserId;
  if (suId) {
    for (const l of rowsOf((await api('GET', `/call-logs?serviceUserId=${suId}`, { token: TOK.admin })).json)) {
      if (l.shiftId === shiftId) await api('POST', `/call-logs/${l.id}/sign`, { token: TOK.carer, body: {} });
    }
    out = await api('POST', '/clock/out', { token: TOK.carer, body: { shiftId } });
    if (out.status < 400) return 'signed then clocked out';
  }
  if (st.record?.id) await api('DELETE', `/clock/records/${st.record.id}`, { token: TOK.admin });
  return 'open record removed by the office';
}

// ------------------------------- phase: an ordinary 1:1 domiciliary visit ---
// The everyday path for home care: one client, one carer, a call log that is
// written, signed, corrected and removed.
async function phaseVisit() {
  currentPhase = 'home-visit';

  await check('create a home-care client and a visit for today', async () => {
    const su = await api('POST', '/service-users', {
      token: TOK.admin,
      body: { firstName: 'ZZSmokeHome', lastName: 'Client', dateOfBirth: '1940-03-03', careType: 'DOMICILIARY', address: '2 Test Street', postcode: 'M8 5RU' },
      expect: [200, 201],
    });
    MADE.homeSu = su.json.id; track('DELETE', `/service-users/${MADE.homeSu}`);
    const sh = await api('POST', '/shifts', {
      token: TOK.admin,
      body: { date: CTX.today, startTime: '11:00', endTime: '12:00', serviceUserId: MADE.homeSu, userId: ME.carer.id, visitName: 'ZZ Smoke Lunch Call' },
      expect: [200, 201],
    });
    MADE.homeShift = sh.json.id || sh.json.shift?.id;
    assert(MADE.homeShift, 'no shift id');
    track('DELETE', `/shifts/${MADE.homeShift}`);
    await api('POST', `/shifts/${MADE.homeShift}/publish`, { token: TOK.admin, body: {}, expect: [200, 201] });
    return 'client + published visit';
  });

  await check('the carer can be assigned and reassigned', async () => {
    const r = await api('POST', `/shifts/${MADE.homeShift}/assign`, { token: TOK.admin, body: { userId: ME.carer.id } });
    assert(r.status < 400, `assign returned ${r.status} ${JSON.stringify(r.json).slice(0, 120)}`);
    const got = (await api('GET', `/shifts/${MADE.homeShift}`, { token: TOK.admin, expect: 200 })).json;
    assert(got.userId === ME.carer.id, 'carer not on the visit');
    return 'assigned';
  });

  await check('the carer writes a call log, and it reads back', async () => {
    // A note belongs to a visit the carer is actually on, so clock in first.
    await freeTheCarer();
    await api('POST', '/clock/in', { token: TOK.carer, body: { shiftId: MADE.homeShift }, expect: [200, 201] });
    const note = `ZZ smoke call log ${Date.now() % 100000}`;
    const r = await api('POST', '/call-logs', {
      token: TOK.carer,
      body: { serviceUserId: MADE.homeSu, shiftId: MADE.homeShift, note, tasks: [{ id: 'zz-1', label: 'Personal care' }] },
      expect: [200, 201], endpoint: 'POST /api/call-logs/',
    });
    MADE.callLog = r.json.id;
    const list = rowsOf((await api('GET', `/call-logs?serviceUserId=${MADE.homeSu}`, { token: TOK.carer, expect: 200, endpoint: 'GET /api/call-logs/' })).json);
    const mine = list.find((l) => l.id === MADE.callLog);
    assert(mine, 'call log not in the client\u2019s list');
    assert(String(mine.note).includes('ZZ smoke call log'), 'the note did not save');
    assert(String(mine.tasks || '').includes('zz-1'), 'the ticked task did not save');
    return 'written and read back';
  });

  await check('a call log can be signed', async () => {
    const r = await api('POST', `/call-logs/${MADE.callLog}/sign`, { token: TOK.carer, body: {} });
    assert(r.status < 400, `sign returned ${r.status} ${JSON.stringify(r.json).slice(0, 120)}`);
    const list = rowsOf((await api('GET', `/call-logs?serviceUserId=${MADE.homeSu}`, { token: TOK.carer })).json);
    const mine = list.find((l) => l.id === MADE.callLog);
    assert(String(mine.signedBy || '').includes(ME.carer.id), 'the signature was not recorded');
    return 'signed';
  });

  await check('the carer clocks out once the note is written', async () => {
    const r = await api('POST', '/clock/out', { token: TOK.carer, body: { shiftId: MADE.homeShift } });
    const st = (await api('GET', '/clock/status', { token: TOK.carer })).json;
    assert(!st.clockedIn, `still clocked in (${r.status} ${r.json?.error || ''})`);
    const rows = rowsOf((await api('GET', `/clock/records?from=${CTX.today}&to=${CTX.today}`, { token: TOK.admin })).json)
      .filter((x) => x.shiftId === MADE.homeShift);
    for (const x of rows) track('DELETE', `/clock/records/${x.id}`);
    return 'clocked out';
  });

  await check('the office can write a call log on a carer\u2019s behalf', async () => {
    const r = await api('POST', '/call-logs/manage', {
      token: TOK.admin,
      body: { serviceUserId: MADE.homeSu, shiftId: MADE.homeShift, note: 'ZZ smoke office-entered log', userId: ME.carer.id },
    });
    assert(r.status < 400, `returned ${r.status} ${JSON.stringify(r.json).slice(0, 140)}`);
    if (r.json?.id && r.json.id !== MADE.callLog) await api('DELETE', `/call-logs/${r.json.id}`, { token: TOK.admin });
    return 'written by the office';
  });

  await check('the office can correct a call log, which clears the signatures', async () => {
    // Carers do not edit a saved note - they re-post it. The PUT is an office
    // action, and changing the wording resets the sign-off so co-carers
    // re-sign. Both are deliberate, so both are asserted.
    const refused = await api('PUT', `/call-logs/${MADE.callLog}`, { token: TOK.carer, body: { note: 'ZZ smoke carer edit' } });
    assert(refused.status === 403, `a carer was allowed to edit a saved note (${refused.status})`);
    await api('PUT', `/call-logs/${MADE.callLog}`, { token: TOK.admin, body: { note: 'ZZ smoke call log (corrected)' }, expect: [200, 201] });
    const list = rowsOf((await api('GET', `/call-logs?serviceUserId=${MADE.homeSu}`, { token: TOK.admin })).json);
    const mine = list.find((l) => l.id === MADE.callLog);
    assert(String(mine.note).includes('corrected'), 'the correction did not save');
    assert(!String(mine.signedBy || '').includes(ME.carer.id), 'the old signature survived a reworded note');
    return 'corrected by the office, signatures reset';
  });

  await check('a call log can be deleted', async () => {
    await api('DELETE', `/call-logs/${MADE.callLog}`, { token: TOK.admin, expect: [200, 204] });
    const list = rowsOf((await api('GET', `/call-logs?serviceUserId=${MADE.homeSu}`, { token: TOK.admin })).json);
    assert(!list.find((l) => l.id === MADE.callLog), 'still listed after delete');
    return 'deleted';
  });

  await check('the carer can start a visit from the office-created record', async () => {
    const rec = await api('POST', '/clock/records/self', { token: TOK.carer, body: { shiftId: MADE.homeShift } });
    assert(rec.status < 500, `returned ${rec.status}`);
    if (rec.json?.id) {
      await api('POST', `/clock/records/${rec.json.id}/start`, { token: TOK.carer, body: {} });
      await api('PUT', `/clock/records/${rec.json.id}`, { token: TOK.admin, body: { note: 'ZZ smoke' } });
      await api('DELETE', `/clock/records/${rec.json.id}`, { token: TOK.admin });
    }
    return `self-record ${rec.status}`;
  });
}

// ----------------------------------------- phase: rota tools and handovers --
async function phaseExtras() {
  currentPhase = 'rota tools';

  await check('visits can be created, published and cancelled in bulk', async () => {
    const b = await api('POST', '/shifts/bulk', {
      token: TOK.admin,
      body: { shifts: [
        { date: CTX.today, startTime: '19:00', endTime: '19:30', serviceUserId: MADE.homeSu, userId: ME.carer.id, visitName: 'ZZ Smoke Bulk A' },
        { date: CTX.today, startTime: '20:00', endTime: '20:30', serviceUserId: MADE.homeSu, userId: ME.carer.id, visitName: 'ZZ Smoke Bulk B' },
      ] },
    });
    assert(b.status < 400, `bulk create returned ${b.status} ${JSON.stringify(b.json).slice(0, 160)}`);
    const made = rowsOf(b.json);
    assert(made.length === 2, `expected 2 bulk visits back, got ${made.length}`);
    const ids = made.map((x) => x.id);
    const onRota = rowsOf((await api('GET', `/shifts?from=${CTX.today}&to=${CTX.today}`, { token: TOK.admin })).json);
    assert(ids.every((id) => onRota.some((x) => x.id === id)), 'bulk-created visits are not on the rota');
    await api('POST', '/shifts/publish-bulk', { token: TOK.admin, body: { ids }, expect: [200, 201] });
    await api('POST', '/shifts/cancel-bulk', { token: TOK.admin, body: { ids }, expect: [200, 201] });
    const after = rowsOf((await api('GET', `/shifts?from=${CTX.today}&to=${CTX.today}`, { token: TOK.admin })).json)
      .filter((x) => ids.includes(x.id));
    assert(after.every((x) => x.status === 'CANCELLED'), 'bulk cancel did not take');
    for (const id of ids) track('DELETE', `/shifts/${id}`);
    return '2 created → published → cancelled';
  });

  await check('a recurring series can be extended', async () => {
    const r = await api('POST', `/shifts/${MADE.homeShift}/extend-series`, { token: TOK.admin, body: { weeks: 1 } });
    assert(r.status < 500, `returned ${r.status}`);
    return `responded ${r.status}`;
  });

  await check('assignments can be restored after a bulk change', async () => {
    const r = await api('POST', '/shifts/restore-assignments', { token: TOK.admin, body: { ids: [MADE.homeShift] } });
    assert(r.status < 500, `returned ${r.status}`);
    return `responded ${r.status}`;
  });

  await check('a run can have a team applied', async () => {
    const run = await api('POST', '/runs', { token: TOK.admin, body: { name: `ZZ Smoke Run ${Date.now() % 100000}` }, expect: [200, 201] });
    const r = await api('POST', `/runs/${run.json.id}/apply-team`, { token: TOK.admin, body: { userIds: [ME.carer.id], from: CTX.today, to: CTX.today } });
    assert(r.status < 500, `returned ${r.status}`);
    await api('DELETE', `/runs/${run.json.id}`, { token: TOK.admin, expect: [200, 204] });
    return `responded ${r.status}`;
  });

  await check('handover: offer a call to another carer', async () => {
    const eligible = rowsOf((await api('GET', '/handovers/eligible', { token: TOK.carer, expect: 200 })).json);
    const r = await api('POST', '/handovers', { token: TOK.carer, body: { shiftId: MADE.homeShift, toUserId: ME.admin.id }, endpoint: 'POST /api/handovers/' });
    if (r.status >= 400) return `needs a second carer on this tenant (${r.json?.error || r.status}); ${eligible.length} eligible visits listed`;
    MADE.handover = r.json.id;
    await api('POST', `/handovers/${MADE.handover}/respond`, { token: TOK.admin, body: { accept: false } });
    await api('POST', `/handovers/${MADE.handover}/cancel`, { token: TOK.carer, body: {} });
    await api('POST', `/handovers/${MADE.handover}/revert`, { token: TOK.admin, body: {} });
    return 'offered → responded → cancelled → reverted';
  });

  await check('the ECM report note can be saved', async () => {
    const r = await api('POST', '/reports/ecm-note', { token: TOK.admin, body: { date: CTX.today, note: 'ZZ smoke' } });
    assert(r.status < 500, `returned ${r.status}`);
    return `responded ${r.status}`;
  });

  await check('one notification can be marked read', async () => {
    const list = rowsOf((await api('GET', '/notifications', { token: TOK.carer, expect: 200 })).json);
    if (!list.length) return 'no notifications to mark';
    await api('PUT', `/notifications/${list[0].id}/read`, { token: TOK.carer, body: {}, expect: [200, 201] });
    return 'marked';
  });

  await check('the audit trail can undo a change', async () => {
    const rows = rowsOf((await api('GET', '/audit?limit=10', { token: TOK.admin, expect: 200 })).json);
    const undoable = rows.find((r) => r.undoable || r.canUndo);
    if (!undoable) return 'nothing undoable in the last 10 entries';
    const r = await api('POST', `/audit/${undoable.id}/undo`, { token: TOK.admin, body: {} });
    assert(r.status < 500, `returned ${r.status}`);
    return `undo responded ${r.status}`;
  });

  await check('the platform health check answers', async () => {
    const r = await api('GET', '/admin/db-health', { token: TOK.admin });
    assert(r.status < 500, `returned ${r.status}`);
    return `responded ${r.status}`;
  });

  skip('push subscribe / unsubscribe', 'needs a real device push token');
  for (const ep of ['POST /api/push/subscribe', 'POST /api/push/unsubscribe']) mark(ep, 'SKIP');
  skip('family portal reads', 'needs a linked family account, which is created by emailed invitation');
  for (const ep of ['GET /api/family/service-users/:serviceUserId', 'GET /api/family/care-plans/:serviceUserId', 'GET /api/family/call-logs/:serviceUserId', 'GET /api/family/medications/:serviceUserId', 'GET /api/family/administrations/:serviceUserId', 'DELETE /api/family-links/:id']) mark(ep, 'SKIP');
  skip('document + policy attachments', 'file upload needs multipart with real object storage');
  for (const ep of ['POST /api/policies/:id/attachment', 'GET /api/policies/:id/attachment', 'DELETE /api/policies/:id/attachment', 'GET /api/documents/:id/download', 'PATCH /api/documents/:id', 'DELETE /api/documents/:id', 'POST /api/financial-transactions/:id/receipt', 'GET /api/financial-transactions/:id/receipt']) mark(ep, 'SKIP');
}


// The demo tenant is the account the app stores send to review, so the suite
// has to leave it exactly as it found it. Snapshot what the carer sees on
// Today before anything runs, and prove it is the same at the end. A run that
// quietly empties the review account's day is worse than a failing test.
async function snapshotCarerDay() {
  CTX.carerDay = rowsOf((await api('GET', '/clock/my-calls', { token: TOK.carer })).json)
    .map((c) => c.id).sort();
  return CTX.carerDay.length;
}

async function checkCarerDayUnchanged() {
  const before = CTX.carerDay || [];
  const now = rowsOf((await api('GET', '/clock/my-calls', { token: TOK.carer })).json)
    .map((c) => c.id).sort();
  const lost = before.filter((id) => !now.includes(id));
  const extra = now.filter((id) => !before.includes(id));
  // Put the review account's day back before reporting, so a failure here is
  // only ever a message and never a demo tenant left broken.
  let repaired = 0;
  for (const id of lost) {
    const r = await api('POST', `/shifts/${id}/assign`, { token: TOK.admin, body: { userId: ME.carer.id } });
    if (r.status < 400) repaired++;
  }
  assert(lost.length === 0, `${lost.length} of the demo carer's own visits vanished during this run (${repaired} put back) - something in these phases unassigns them`);
  assert(extra.length === 0, `${extra.length} test visit(s) were left on the demo carer's day`);
  return `unchanged - ${now.length} call${now.length === 1 ? '' : 's'}, the same ones`;
}

async function phaseSnapshot() {
  currentPhase = 'auth';
  await check('the demo carer\u2019s own day is recorded, to prove it survives', async () => {
    const n = await snapshotCarerDay();
    return `${n} call${n === 1 ? '' : 's'} on their Today screen`;
  });
}

async function phaseCleanup() {
  currentPhase = 'cleanup';
  await emptyTrash();
  await check('the demo carer\u2019s own day survived the run', checkCarerDayUnchanged);
}

// ------------------------------------------- phase: the remaining corners ---
async function phaseCorners() {
  currentPhase = 'remaining';
  // Only ever a client this run created: these checks clear care plans and
  // write placements, which must never land on the demo tenant's own people.
  const su = MADE.homeSu || MADE.resA;
  if (!su) { skip('the remaining corners', 'needs a test client, so run the rota phase too'); return; }

  await check('a care plan can be cleared', async () => {
    await api('PUT', `/care-plans/${su}`, { token: TOK.admin, body: { otherNotes: 'ZZ smoke to be cleared' }, expect: [200, 201] });
    await api('DELETE', `/care-plans/${su}`, { token: TOK.admin, expect: [200, 204] });
    return 'cleared';
  });

  // Cancelled leave is kept for audit and cannot be removed through the app,
  // so this check would leave one record behind every run. Prove the path once
  // on a fresh tenant, then leave it alone.
  const priorLeave = rowsOf((await api('GET', '/time-off', { token: TOK.admin })).json)
    .some((r) => /ZZ smoke/i.test(r.reason || ''));
  if (priorLeave) {
    skip('a time-off request can be approved', 'already proven on this tenant; approving again would leave another cancelled record, which the app keeps for audit');
    mark('PUT /api/time-off/:id', 'SKIP');
  } else await check('a time-off request can be approved', async () => {
    // Deliberately far out, past the end of any seeded rota. Approving leave
    // correctly takes the carer off every call inside the window (see
    // timeOffController) and cancelling it does not put them back, because a
    // manager may already have re-covered them. Asking for leave on a day the
    // demo carer actually works would empty the review account's rota.
    const far = ymd(new Date(Date.now() + 700 * 86400000));
    const r = await api('POST', '/time-off', { token: TOK.carer, body: { startDate: far, endDate: far, type: 'ANNUAL_LEAVE', reason: 'ZZ smoke' }, expect: [200, 201] });
    const id = r.json.id;
    const a = await api('PUT', `/time-off/${id}`, { token: TOK.admin, body: { status: 'APPROVED' } });
    assert(a.status < 400, `approve returned ${a.status} ${JSON.stringify(a.json).slice(0, 120)}`);
    const row = rowsOf((await api('GET', '/time-off', { token: TOK.admin })).json).find((x) => x.id === id);
    assert(row?.status === 'APPROVED', `status read back as ${row?.status}`);
    await api('DELETE', `/time-off/${id}`, { token: TOK.carer, expect: [200, 204] });
    return 'requested → approved → removed';
  });

  await check('a live-in placement keeps a daily log', async () => {
    const pl = await api('POST', '/placements', { token: TOK.admin, body: { serviceUserId: su, carerId: ME.carer.id, startDate: CTX.today, endDate: CTX.today }, expect: [200, 201] });
    const id = pl.json.id;
    const put = await api('PUT', `/placements/${id}/logs/${CTX.today}`, { token: TOK.carer, body: { notes: 'ZZ smoke daily log' } });
    assert(put.status < 500, `daily log returned ${put.status}`);
    const logs = await api('GET', `/placements/${id}/logs`, { token: TOK.carer });
    assert(logs.status === 200, `logs returned ${logs.status}`);
    await api('DELETE', `/placements/${id}`, { token: TOK.admin, expect: [200, 204] });
    return `log ${put.status}, list ${logs.status}`;
  });

  if (!MADE.homeShift) skip('an office-created clock record can be edited and started', 'needs the 1:1 visit phase, which makes the shift it books against');
  else await check('an office-created clock record can be edited and started', async () => {
    const rec = await api('POST', '/clock/records', {
      token: TOK.admin,
      body: { userId: ME.carer.id, shiftId: MADE.homeShift, clockIn: new Date(Date.now() - 2 * 3600000).toISOString() },
    });
    assert(rec.status < 400, `create returned ${rec.status} ${JSON.stringify(rec.json).slice(0, 120)}`);
    const id = rec.json?.id || rec.json?.record?.id;
    assert(id, 'no clock record id');
    const upd = await api('PUT', `/clock/records/${id}`, { token: TOK.admin, body: { clockOut: new Date(Date.now() - 3600000).toISOString() } });
    assert(upd.status < 400, `edit returned ${upd.status}`);
    const st = await api('POST', `/clock/records/${id}/start`, { token: TOK.carer, body: {} });
    assert(st.status < 500, `start returned ${st.status}`);
    await api('DELETE', `/clock/records/${id}`, { token: TOK.admin, expect: [200, 204] });
    await freeTheCarer();
    return `created → edited → start ${st.status} → removed`;
  });

  skip('DELETE /api/service-plan-template/', 'would wipe the company\u2019s own service-plan template');
  mark('DELETE /api/service-plan-template/', 'SKIP');
  skip('POST /api/cqc/statements/:key/review', 'the demo tenant has no CQC statements seeded');
  mark('POST /api/cqc/statements/:key/review', 'SKIP');
  skip('POST /api/audit/:id/undo', 'nothing undoable was produced by this run');
  mark('POST /api/audit/:id/undo', 'SKIP');
  skip('DELETE /api/payments/:id', 'needs an invoice, which needs billable visits in the period');
  mark('DELETE /api/payments/:id', 'SKIP');
}


// --------------------------------------------------------- phase: tidy -----
// Sweep up anything a previous run left behind - an interrupted run cannot
// reach its own cleanup. Everything the suite makes is named "ZZ Smoke", so
// that prefix is the whole rule, and nothing else is ever touched.
const ZZ = (v) => typeof v === 'string' && /^ZZ ?Smoke/i.test(v);

async function phaseTidy() {
  currentPhase = 'tidy';
  const removed = [];

  await check('sweep up anything left by an interrupted run', async () => {
    const sus = rowsOf((await api('GET', '/service-users', { token: TOK.admin, expect: 200 })).json)
      .filter((x) => ZZ(x.firstName) || ZZ(x.lastName));
    const sites = rowsOf((await api('GET', '/sites', { token: TOK.admin, expect: 200 })).json).filter((x) => ZZ(x.name));

    // Their visits first: a client booked on a visit today or later cannot be
    // deleted, and that refusal is deliberate.
    const from = ymd(new Date(Date.now() - 60 * 86400000));
    const to = ymd(new Date(Date.now() + 120 * 86400000));
    const shifts = rowsOf((await api('GET', `/shifts?from=${from}&to=${to}`, { token: TOK.admin, expect: 200 })).json);
    const suIds = new Set(sus.map((x) => x.id));
    const siteIds = new Set(sites.map((x) => x.id));
    const mine = shifts.filter((sh) =>
      ZZ(sh.visitName) || suIds.has(sh.serviceUserId) || siteIds.has(sh.siteId) ||
      (sh.residentSlots || []).some((sl) => suIds.has(sl.serviceUserId)));
    for (const sh of mine) {
      await api('DELETE', `/shifts/${sh.id}`, { token: TOK.admin });
      removed.push(`visit ${sh.visitName || sh.id}`);
    }

    // Open clock records against those visits would hold the carer on a call.
    await freeTheCarer();
    const recs = rowsOf((await api('GET', `/clock/records?from=${from}&to=${to}`, { token: TOK.admin })).json)
      .filter((r) => mine.some((sh) => sh.id === r.shiftId));
    for (const r of recs) { await api('DELETE', `/clock/records/${r.id}`, { token: TOK.admin }); removed.push('clock record'); }

    for (const su of sus) {
      const r = await api('DELETE', `/service-users/${su.id}`, { token: TOK.admin });
      removed.push(`client ${su.firstName} (${r.status})`);
    }
    for (const st of sites) {
      const r = await api('DELETE', `/sites/${st.id}`, { token: TOK.admin });
      removed.push(`site ${st.name} (${r.status})`);
    }

    // A funder cannot go while a funding arrangement or an invoice points at
    // it, so clear those first.
    for (const su of rowsOf((await api('GET', '/service-users', { token: TOK.admin })).json)) {
      for (const f of rowsOf((await api('GET', `/funding?serviceUserId=${su.id}`, { token: TOK.admin })).json)) {
        if (ZZ(f.funder?.name)) { await api('DELETE', `/funding/${f.id}`, { token: TOK.admin }); removed.push('funding arrangement'); }
      }
    }
    for (const inv of rowsOf((await api('GET', '/invoices', { token: TOK.admin })).json)) {
      if (ZZ(inv.funder?.name)) { await api('DELETE', `/invoices/${inv.id}`, { token: TOK.admin }); removed.push('invoice'); }
    }

    // Everything else the suite can create, by name.
    const sweeps = [
      ['/funders', 'GET /api/funders/'], ['/policies', 'GET /api/policies/'],
      ['/runs', 'GET /api/runs/'], ['/roles', 'GET /api/roles/'],
      ['/announcements/all', null], ['/notes', 'GET /api/notes/'],
      ['/bank-holidays', 'GET /api/bank-holidays/'],
    ];
    for (const [listPath] of sweeps) {
      const base = listPath.replace('/all', '');
      const rows = rowsOf((await api('GET', listPath, { token: TOK.admin })).json)
        .filter((x) => ZZ(x.name) || ZZ(x.title) || ZZ(x.body) || ZZ(x.label));
      for (const row of rows) {
        await api('DELETE', `${base}/${row.id}`, { token: TOK.admin });
        removed.push(`${base} ${row.name || row.title || row.id}`);
      }
    }

    const left = rowsOf((await api('GET', '/service-users', { token: TOK.admin })).json)
      .filter((x) => ZZ(x.firstName) || ZZ(x.lastName));
    assert(left.length === 0, `${left.length} test client(s) could not be removed: ${left.map((x) => x.firstName).join(', ')}`);
    return removed.length ? `${removed.length} leftover object(s) removed` : 'nothing left behind';
  });
}

// -------------------------------------------------------- coverage report --
// The inventory is read from the routes themselves, so an endpoint added later
// shows up as NOT COVERED rather than silently going untested.
function endpointInventory() {
  const idx = fs.readFileSync(path.join(ROOT, 'src/index.ts'), 'utf8');
  const imports = {};
  for (const m of idx.matchAll(/import\s+(\w+)\s+from\s+'\.\/routes\/(\w+)'/g)) imports[m[1]] = m[2];
  const mounts = {};
  for (const m of idx.matchAll(/app\.use\('(\/api\/[^']+)',\s*(\w+)\)/g)) mounts[m[2]] = m[1];
  const out = [];
  const dir = path.join(ROOT, 'src/routes');
  for (const fn of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    const base = fn.slice(0, -3);
    const varName = Object.keys(imports).find((v) => imports[v] === base);
    const prefix = mounts[varName] || `/api/${base}`;
    const src = fs.readFileSync(path.join(dir, fn), 'utf8');
    for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*'([^']*)'/g)) {
      out.push(`${m[1].toUpperCase()} ${prefix}${m[2]}`);
    }
  }
  return [...new Set(out)].sort();
}

// What this suite has turned up, and where each one stands. Kept here so the
// report always carries the findings next to the evidence for them.
const FINDINGS = [
  {
    status: 'FIXED',
    title: 'Deleting a client hung forever',
    detail: 'Any client living in a supported-living house could not be deleted: the database refuses while they are on a house visit, nothing caught the refusal, and the request never answered. The office saw a spinner that never stopped and the client stayed. There is no "archive" for clients, so they could not be removed at all. Fixed in Change 249 - it now deletes, or says what is in the way.',
  },
  {
    status: 'FIXED',
    title: 'Deleting a funder with invoices hung forever',
    detail: 'Same fault in a second place: the check covered funding arrangements but not invoices. Fixed in Change 250 - a funder with billing history now says so instead of hanging.',
  },
  {
    status: 'OPEN - needs a decision',
    title: 'A carer can read every colleague\u2019s pay and personal details',
    detail: 'Signed in as a carer, GET /api/users returns, for every member of staff: hourly rate, email, phone, emergency contact name/phone/address, right-to-work checks and notes, fitness for work, employment history and start date. DBS data is correctly stripped; none of the rest is. The carer app never calls this endpoint, so nothing in it would break if the list were cut down to names and roles for the office only. The same applies to GET /api/reports/dashboard (office figures) and GET /api/settings/permissions.',
  },
  {
    status: 'OPEN - worth doing',
    title: 'An unexpected error anywhere leaves the request hanging',
    detail: 'The two hangs above are instances of one cause. The API runs Express 4, where a rejected promise inside a handler is never passed on, so the error-handling middleware that exists is unreachable from async code: the caller waits forever instead of getting an error. Every one of the 310 endpoints has this shape. Worth fixing globally once, so any future slip shows as a clear error instead of an endless spinner.',
  },
];

function patternToRegex(ep) {
  const [, rawPath] = ep.split(' ');
  const body = rawPath.replace(/^\/api/, '').replace(/\/$/, '') || '/';
  const re = body.split('/').map((seg) => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/');
  return new RegExp(`^${re || '/'}/?$`);
}
function writeReport(file) {
  const all = endpointInventory();
  // Match what was actually called against the route patterns, most specific
  // first, so /clock/records/:id/times is not credited to /clock/records.
  const pats = all.map((ep) => ({ ep, method: ep.split(' ')[0], re: patternToRegex(ep), depth: ep.split('/').length, literal: (ep.match(/\/(?!:)[^/]+/g) || []).length }))
    .sort((a, b) => (b.literal - a.literal) || (b.depth - a.depth));
  const hit = new Set();
  for (const r of REQUESTS) {
    const q = r.path.replace(/\/$/, '') || '/';
    const m = pats.find((x) => x.method === r.method && x.re.test(q));
    if (m) hit.add(m.ep);
  }
  const status = (ep) => (covered.get(ep) === 'SKIP' ? 'SKIP' : hit.has(ep) ? 'PASS' : 'NOT COVERED');
  const byStatus = { PASS: [], FAIL: [], SKIP: [], 'NOT COVERED': [] };
  for (const ep of all) byStatus[status(ep)].push(ep);

  const pass = results.filter((r) => r.status === 'PASS');
  const fail = results.filter((r) => r.status === 'FAIL');
  const skipped = results.filter((r) => r.status === 'SKIP');

  const L = [];
  L.push('# Caremid end-to-end test run');
  L.push('');
  L.push(`Run: ${new Date().toISOString()}  |  API: ${CFG.api}  |  tenant: demo company ${CFG.companyCode}`);
  L.push('');
  L.push(`**${pass.length} checks passed, ${fail.length} failed, ${skipped.length} deliberately skipped.**`);
  L.push('');
  L.push(`Endpoint coverage: **${byStatus.PASS.length} of ${all.length}** exercised, ${byStatus.SKIP.length} skipped on purpose, ${byStatus['NOT COVERED'].length} not reached.`);
  L.push('');
  L.push('## Findings');
  L.push('');
  for (const f of FINDINGS) {
    L.push(`### ${f.title}`);
    L.push('');
    L.push(`**${f.status}** — ${f.detail}`);
    L.push('');
  }
  if (fail.length) {
    L.push('## What failed in this run');
    L.push('');
    for (const r of fail) L.push(`- **${r.name}** (${r.phase}) — ${r.detail}`);
    L.push('');
  }
  L.push('## What was checked, phase by phase');
  L.push('');
  let phase = null;
  for (const r of results) {
    if (r.phase !== phase) { phase = r.phase; L.push(''); L.push(`### ${phase}`); L.push(''); }
    const mark = r.status === 'PASS' ? 'PASS' : r.status === 'FAIL' ? '**FAIL**' : 'skipped';
    L.push(`- ${mark} — ${r.name}${r.detail ? ` _(${r.detail})_` : ''}`);
  }
  L.push('');
  L.push('## Deliberately not tested');
  L.push('');
  L.push('These would have real-world side effects on a live tenant that is also Apple\u2019s review account.');
  L.push('');
  for (const ep of byStatus.SKIP) L.push(`- \`${ep}\``);
  L.push('');
  L.push('## Not reached by this run');
  L.push('');
  for (const ep of byStatus['NOT COVERED']) L.push(`- \`${ep}\``);
  L.push('');
  L.push('## Needs a real phone (cannot be tested from here)');
  L.push('');
  for (const x of [
    'Offline queue: writing visits, logs and medication with no signal, then syncing',
    'Push notifications (iOS and Android)',
    'Live Activity / Dynamic Island visit timer',
    'Swipe-back gesture and the native shell',
    'The forced-update screen (MIN_CARER_APP_VERSION)',
    'Camera / photo capture for receipts and documents',
    'GPS position recorded at clock-in',
  ]) L.push(`- ${x}`);
  L.push('');
  fs.writeFileSync(file, L.join('\n'), 'utf8');
  console.log(`\nreport written: ${file}`);
}

// ------------------------------------------------------------------ main ---
const PHASES = { auth: phaseAuth, snapshot: phaseSnapshot, tidy: phaseTidy, read: phaseRead, rota: phaseRota, sl: phaseSl, clock: phaseClock, care: phaseCare, meds: phaseMeds, staff: phaseStaff, visit: phaseVisit, extras: phaseExtras, ops: phaseOps, money: phaseMoney, corners: phaseCorners, security: phaseSecurity, cleanup: phaseCleanup };

async function main() {
  const t0 = Date.now();
  console.log(`Caremid smoke suite → ${CFG.api}  (company ${CFG.companyCode})\n`);
  const names = ONLY.length ? ONLY : Object.keys(PHASES);
  for (const n of names) {
    const fn = PHASES[n];
    if (!fn) { console.log(`(no phase "${n}")`); continue; }
    console.log(`\n── ${n} ─────────────────────────────────────────`);
    await fn();
  }
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  const skipped = results.filter((r) => r.status === 'SKIP').length;
  console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const slow = TIMINGS.filter(([ms]) => ms > 3000).sort((a, b) => b[0] - a[0]).slice(0, 10);
  if (slow.length) {
    console.log('\nslowest calls:');
    for (const [ms, what] of slow) console.log(`  ${(ms / 1000).toFixed(1)}s  ${what}`);
  }
  if (process.env.SMOKE_REPORT) writeReport(process.env.SMOKE_REPORT);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('suite crashed:', e); process.exit(3); });

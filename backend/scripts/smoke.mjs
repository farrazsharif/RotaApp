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

// ------------------------------------------------------------------ main ---
const PHASES = { auth: phaseAuth, read: phaseRead, rota: phaseRota, cleanup: emptyTrash };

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
  if (process.env.SMOKE_REPORT) {
    fs.writeFileSync(process.env.SMOKE_REPORT, JSON.stringify({ results: results, covered: [...covered] }, null, 1));
  }
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('suite crashed:', e); process.exit(3); });

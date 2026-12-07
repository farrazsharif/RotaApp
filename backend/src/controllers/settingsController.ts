import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth';
import { PERMISSIONS, getEffectivePermissions, sanitisePermissions, clearPermissionCache } from '../middleware/permissions';
import { logAudit } from '../lib/audit';
import { getTenant } from '../lib/tenantContext';
import { normaliseRequirements } from '../lib/staffCompliance';

// The company whose settings we're reading/writing. The tenant extension scopes
// every query, but upsert/create still need the companyId value explicitly.
function currentCompanyId(): string {
  const id = getTenant()?.companyId;
  if (!id) throw new Error('No company in scope');
  return id;
}

// Returns the org settings for the current company, creating the default row on
// first access. Keyed by companyId (one settings row per company).
async function upsertOrgSettings(update: Record<string, unknown> = {}) {
  const companyId = currentCompanyId();
  return prisma.orgSettings.upsert({
    where: { companyId },
    update,
    create: { companyId, ...update },
  });
}

// Returns the permission definitions plus the current effective role map, so
// the UI can both render the matrix and gate its own controls.
export async function getPermissions(_req: AuthRequest, res: Response) {
  const permissions = await getEffectivePermissions();
  res.json({ definitions: PERMISSIONS, permissions });
}

export async function updatePermissions(req: AuthRequest, res: Response) {
  const clean = sanitisePermissions((req.body as { permissions?: unknown })?.permissions);
  await upsertOrgSettings({ permissions: JSON.stringify(clean) });
  clearPermissionCache();
  await logAudit(req, 'PERMISSIONS_UPDATED', 'Role permission matrix');
  const permissions = await getEffectivePermissions();
  res.json({ definitions: PERMISSIONS, permissions });
}

// Returns the org settings, creating the default row on first access.
export async function getOrgSettings(_req: AuthRequest, res: Response) {
  const settings = await upsertOrgSettings();
  res.json(settings);
}

// Convenience for other controllers that need a setting (e.g. invite expiry,
// overtime threshold) without duplicating the upsert.
export async function loadOrgSettings() {
  return upsertOrgSettings();
}

// Merge course names into the company's training-course catalogue (incoming
// order first, then any existing courses not already present). Used by the
// training-matrix importer so imported columns appear in the picker/matrix.
export async function ensureTrainingCourses(courses: string[]): Promise<void> {
  const settings = await upsertOrgSettings();
  let current: string[] = [];
  try {
    const a = JSON.parse((settings as { trainingCourses?: string | null }).trainingCourses || '[]');
    if (Array.isArray(a)) current = a.filter((x): x is string => typeof x === 'string');
  } catch { /* ignore malformed */ }
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const c of [...courses, ...current]) {
    const t = (c || '').trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(t);
  }
  if (merged.length) await upsertOrgSettings({ trainingCourses: JSON.stringify(merged) });
}

const STRING_FIELDS = ['companyName', 'logo', 'address', 'phone', 'email', 'cqcProviderId', 'icoNumber', 'timezone', 'defaultRole', 'safeguardingLeadId', 'safeguardingContacts', 'minCarerAppVersion'] as const;
const NUMBER_FIELDS = ['defaultHourlyRate', 'overtimeThreshold', 'inviteExpiryDays'] as const;
const BOOLEAN_FIELDS = ['handoversEnabled', 'callLogTasksEnabled'] as const;

// Clean the carer-app visit checklist into a stored JSON string: array of
// { id, label, phrase?, detail? }. Anything malformed is dropped. Accepts either
// an array or a JSON-string of one (the Settings form sends a stringified list).
function normalizeCallLogTasks(raw: unknown): string {
  let arr: unknown = raw;
  if (typeof arr === 'string') {
    try { arr = JSON.parse(arr); } catch { return '[]'; }
  }
  if (!Array.isArray(arr)) return '[]';
  const clean = arr
    .filter((t) => t && typeof t === 'object' && typeof (t as any).label === 'string' && String((t as any).label).trim())
    .slice(0, 100)
    .map((t: any, i: number) => ({
      id: String(t.id || `task-${i}`).slice(0, 60),
      label: String(t.label).trim().slice(0, 80),
      ...(t.phrase && String(t.phrase).trim() ? { phrase: String(t.phrase).trim().slice(0, 160) } : {}),
      ...(t.detail ? { detail: true } : {}),
    }));
  return JSON.stringify(clean);
}

// Clean the editable staff-file compliance checklist into a stored JSON string.
// Accepts an array or a JSON-string of one. An empty array is stored as '[]',
// which the reader treats as "use the built-in defaults".
function normalizeStaffFileRequirements(raw: unknown): string {
  let arr: unknown = raw;
  if (typeof arr === 'string') {
    try { arr = JSON.parse(arr); } catch { return '[]'; }
  }
  if (!Array.isArray(arr)) return '[]';
  return JSON.stringify(normaliseRequirements(arr));
}

// Clean the editable training-course list into a stored JSON string: an array
// of non-empty course names, trimmed, de-duplicated (case-insensitive), capped.
function normalizeTrainingCourses(raw: unknown): string {
  let arr: unknown = raw;
  if (typeof arr === 'string') {
    try { arr = JSON.parse(arr); } catch { return '[]'; }
  }
  if (!Array.isArray(arr)) return '[]';
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const v of arr) {
    const name = String(v ?? '').trim().slice(0, 80);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(name);
    if (clean.length >= 100) break;
  }
  return JSON.stringify(clean);
}

export async function updateOrgSettings(req: AuthRequest, res: Response) {
  const body = req.body as Record<string, unknown>;
  const data: Record<string, unknown> = {};

  if (body.callLogTasks !== undefined) {
    data.callLogTasks = normalizeCallLogTasks(body.callLogTasks);
  }

  if (body.trainingCourses !== undefined) {
    data.trainingCourses = normalizeTrainingCourses(body.trainingCourses);
  }

  if (body.staffFileRequirements !== undefined) {
    data.staffFileRequirements = normalizeStaffFileRequirements(body.staffFileRequirements);
  }

  for (const key of STRING_FIELDS) {
    if (body[key] !== undefined) {
      // companyName can't be blanked; the rest may be cleared to null.
      if (key === 'companyName') data[key] = String(body[key]) || 'Caremid';
      else data[key] = body[key] ? String(body[key]) : null;
    }
  }
  for (const key of NUMBER_FIELDS) {
    if (body[key] !== undefined) {
      const n = Number(body[key]);
      data[key] = Number.isFinite(n) ? n : 0;
    }
  }
  for (const key of BOOLEAN_FIELDS) {
    if (body[key] !== undefined) data[key] = !!body[key];
  }

  // Express 4 does not catch an async throw, so without this a failed write
  // never answers at all: the browser sits on "Saving..." for ever and the
  // person has no idea whether it worked. A 500 they can see beats silence.
  try {
    const settings = await upsertOrgSettings(data);
    await logAudit(req, 'SETTINGS_UPDATED', 'Organisation settings', Object.keys(data).join(', '));
    res.json(settings);
  } catch (e) {
    console.error('[settings] update failed:', e);
    res.status(500).json({ error: 'Could not save those settings. Nothing has been changed.' });
  }
}

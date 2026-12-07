import { Response } from 'express';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth';
import { Role } from '../constants';
import { createPasswordSetupToken, portalUrlForRole, setPasswordLink } from './authController';
import { sendEmail, setPasswordEmail } from '../lib/email';
import { isScoped, staffInScope, staffScopeOr } from '../lib/scope';
import { logAudit } from '../lib/audit';
import { capabilitiesFor, sanitiseCapabilityList, userHasPermission } from '../middleware/permissions';
import { evaluateCompliance, parseRequirements, parseWaivers, ComplianceInput, ComplianceWaiver } from '../lib/staffCompliance';
import { loadOrgSettings } from './settingsController';

const userSelect = {
  id: true, email: true, firstName: true, lastName: true, role: true,
  hourlyRate: true, phone: true, photo: true, active: true, serviceAccount: true, createdAt: true,
  customRoleId: true, permissionsOverride: true,
  customRole: { select: { id: true, name: true, baseType: true, permissions: true } },
  sites: { select: { id: true, name: true, color: true } },
  emergencyContactName: true, emergencyContactPhone: true, emergencyContactRelation: true, emergencyContactAddress: true,
  staffType: true,
  staffRole: true,
  rightToWorkCheckedAt: true,
  rightToWorkCheckedBy: true,
  rightToWorkMethod: true,
  rightToWorkDocument: true,
  rightToWorkNote: true,
  fitForWork: true,
  employmentHistory: true,
  dbsCertificateNo: true, dbsPositionApplied: true, dbsDateOfIssue: true, dbsRiskLevel: true, dbsIssuedBy: true,
  dbsAppointingManager: true, dbsOffenceDisclosed: true, dbsOffenceDate: true, dbsNotes: true,
  employmentStartDate: true, supervisionExempt: true, supervisionExemptReason: true,
};

// DBS fields carried on userSelect. They're sensitive (criminal-record data),
// so they're stripped from any response to a non-administrator — only the
// admin-only DBS screens ever see them.
const DBS_KEYS = [
  'dbsCertificateNo', 'dbsPositionApplied', 'dbsDateOfIssue', 'dbsRiskLevel', 'dbsIssuedBy',
  'dbsAppointingManager', 'dbsOffenceDisclosed', 'dbsOffenceDate', 'dbsNotes',
] as const;
function stripDbs<T extends Record<string, unknown>>(u: T): T {
  const copy = { ...u };
  for (const k of DBS_KEYS) delete (copy as Record<string, unknown>)[k];
  return copy;
}

// Parse a user's stored permission override (JSON array) or null if unset.
function parseOverride(raw: string | null | undefined): string[] | null {
  if (raw == null) return null;
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : null; } catch { return null; }
}

// Resolves an optional custom-role id to a base account type, so an assigned
// role keeps a consistent base `role`. Throws a 400-style marker on bad id.
async function resolveCustomRole(customRoleId: string | null | undefined) {
  if (!customRoleId) return null;
  const role = await prisma.customRole.findUnique({ where: { id: customRoleId } });
  return role; // null if not found — caller decides how to handle
}

// Normalises a siteIds array from the request, and — for a scoped caller —
// restricts it to sites they themselves belong to (can't grant access to a
// site they can't see).
function requestedSiteIds(req: AuthRequest, siteIds: unknown): string[] {
  const list = Array.isArray(siteIds) ? siteIds.filter((x): x is string => typeof x === 'string') : [];
  return isScoped(req.user) ? list.filter((id) => req.user!.siteIds!.includes(id)) : list;
}

export async function listUsers(req: AuthRequest, res: Response) {
  const { role, active } = req.query;
  const where: Record<string, unknown> = {};
  // Family-member accounts are managed via the dedicated family-access UI,
  // not the staff list, so they're hidden unless explicitly requested.
  if (role) where.role = role;
  else where.role = { not: Role.FAMILY_MEMBER };
  if (active !== undefined) where.active = active === 'true';
  // A scoped viewer sees staff sharing one of their sites, staff who belong to
  // no site (org-wide, per the staff form), and themselves.
  if (isScoped(req.user)) {
    where.OR = staffScopeOr(req.user);
  }
  const users = await prisma.user.findMany({ where, select: userSelect, orderBy: [{ firstName: 'asc' }] });
  // An outstanding setup token on an inactive account means the person was
  // invited but hasn't chosen a password yet — surfaced as "Pending".
  const tokens = await prisma.passwordSetupToken.findMany({
    where: { userId: { in: users.map((u) => u.id) } },
    select: { userId: true },
  });
  const invited = new Set(tokens.map((t) => t.userId));
  const canDbs = await userHasPermission(req, 'manage_dbs');
  res.json(users.map((u) => ({ ...(canDbs ? u : stripDbs(u)), pendingSetup: !u.active && invited.has(u.id) })));
}

export async function getUser(req: AuthRequest, res: Response) {
  if (!(await staffInScope(req.user, req.params.id))) {
    return res.status(404).json({ error: 'User not found' });
  }
  const user = await prisma.user.findUnique({ where: { id: req.params.id }, select: userSelect });
  if (!user) return res.status(404).json({ error: 'User not found' });
  const token = await prisma.passwordSetupToken.findFirst({ where: { userId: user.id }, select: { id: true } });
  // Effective capabilities (per-person override > custom role > base matrix) and
  // the raw override, so the staff page can show and edit per-person permissions.
  const override = parseOverride(user.permissionsOverride);
  const roleCaps = (() => { try { return user.customRole ? JSON.parse(user.customRole.permissions) as string[] : null; } catch { return null; } })();
  // Full admins (base ADMIN, no custom role) always resolve to full access —
  // a stale per-person override never reduces them (see authController.getMe).
  const effective = user.role === 'ADMIN' && !user.customRole ? null : (override ?? roleCaps);
  const capabilities = await capabilitiesFor(user.role as Role, effective);
  const { permissionsOverride, customRole, ...rest } = user;
  const body = (await userHasPermission(req, 'manage_dbs')) ? rest : stripDbs(rest);
  res.json({ ...body, customRole: customRole ? { id: customRole.id, name: customRole.name, baseType: customRole.baseType } : null, permissionsOverride: override, capabilities, pendingSetup: !user.active && !!token });
}

// PUT /api/users/:id/permissions — set (or clear) this person's per-person
// permission override. Body { permissions: string[] | null }. Null reverts them
// to their role. Not allowed on full admins (they must stay full).
export async function setUserPermissions(req: AuthRequest, res: Response) {
  if (!(await staffInScope(req.user, req.params.id))) {
    return res.status(404).json({ error: 'User not found' });
  }
  const target = await prisma.user.findUnique({ where: { id: req.params.id }, select: { role: true, firstName: true, lastName: true } });
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.role === Role.ADMIN) {
    return res.status(400).json({ error: "Admins keep full access — set custom permissions on managers and staff instead." });
  }
  const raw = (req.body as { permissions?: unknown }).permissions;
  const value = raw == null ? null : JSON.stringify(sanitiseCapabilityList(raw));
  await prisma.user.update({ where: { id: req.params.id }, data: { permissionsOverride: value } });
  await logAudit(req, 'PERMISSIONS_UPDATED', `${target.firstName} ${target.lastName}`, value == null ? 'Reverted to role permissions' : 'Custom per-person permissions set');
  const user = await prisma.user.findUnique({ where: { id: req.params.id }, select: userSelect });
  const override = parseOverride(user!.permissionsOverride);
  const roleCaps = (() => { try { return user!.customRole ? JSON.parse(user!.customRole.permissions) as string[] : null; } catch { return null; } })();
  const capabilities = await capabilitiesFor(user!.role as Role, override ?? roleCaps);
  res.json({ permissionsOverride: override, capabilities });
}

// Builds a userId -> { category: count } map of documents held, for the given
// staff ids. Used by both compliance endpoints.
export async function docCountsByUser(userIds: string[]): Promise<Map<string, Record<string, number>>> {
  const map = new Map<string, Record<string, number>>();
  if (userIds.length === 0) return map;
  const docs = await prisma.document.findMany({
    where: { ownerType: 'USER', ownerId: { in: userIds } },
    select: { ownerId: true, category: true },
  });
  for (const d of docs) {
    if (!d.category) continue;
    let counts = map.get(d.ownerId);
    if (!counts) { counts = {}; map.set(d.ownerId, counts); }
    counts[d.category] = (counts[d.category] || 0) + 1;
  }
  return map;
}

// GET /api/users/compliance — staff-file completeness for every in-scope active
// staff member, so the Staff list can flag anyone with missing documents.
export interface StaffFileRow {
  userId: string;
  name: string;
  complete: boolean;
  present: number;
  total: number;
  missing: string[];
}

/**
 * Every staff file scored against the configured Reg 19 checklist.
 *
 * Shared by the Compliance screen and the recruitment-file audit, so the two
 * cannot drift: an audit that scores a file differently from the page the
 * manager is reading is worse than no audit at all.
 */
export async function staffFileCompliance(extraWhere: Record<string, unknown> = {}): Promise<StaffFileRow[]> {
  const users = await prisma.user.findMany({
    where: {
      role: { not: Role.FAMILY_MEMBER },
      active: true,
      // A service account has no staff file to be incomplete.
      serviceAccount: false,
      ...extraWhere,
    },
    select: {
      id: true, firstName: true, lastName: true, photo: true, fitForWork: true,
      emergencyContactName: true, staffType: true, staffRole: true,
      rightToWorkCheckedAt: true, complianceWaivers: true,
    },
    orderBy: [{ lastName: 'asc' }],
  });
  const ids = users.map((u) => u.id);
  const [counts, training, settings] = await Promise.all([
    docCountsByUser(ids),
    prisma.training.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _count: { _all: true } }),
    loadOrgSettings(),
  ]);
  const requirements = parseRequirements(settings.staffFileRequirements);
  const trainCount = new Map(training.map((t) => [t.userId, t._count._all]));

  return users.map((u) => {
    const input: ComplianceInput = {
      photo: u.photo,
      fitForWork: u.fitForWork,
      emergencyContactName: u.emergencyContactName,
      docCounts: counts.get(u.id) || {},
      trainingCount: trainCount.get(u.id) || 0,
      staffType: (u.staffType as 'LOCAL' | 'OVERSEAS') || 'LOCAL',
      staffRole: (u.staffRole as 'CARE' | 'OFFICE') || 'CARE',
      rightToWorkCheckedAt: u.rightToWorkCheckedAt,
      waivers: parseWaivers(u.complianceWaivers),
    };
    const r = evaluateCompliance(input, requirements);
    return {
      userId: u.id,
      name: `${u.firstName} ${u.lastName}`.replace(/\s+/g, ' ').trim(),
      complete: r.complete,
      present: r.present,
      total: r.total,
      missing: r.missing,
    };
  });
}

export async function staffComplianceSummary(req: AuthRequest, res: Response) {
  const extra: Record<string, unknown> = {};
  if (isScoped(req.user)) extra.OR = staffScopeOr(req.user);
  const rows = await staffFileCompliance(extra);
  res.json(rows.map(({ userId, complete, present, total, missing }) => ({ userId, complete, present, total, missing })));
}

// GET /api/users/:id/compliance — the full checklist breakdown for one staff
// member (used by the Compliance tab on their file).
// Mark one staff-file check as not required for this person, or clear that.
// A reason is mandatory: an unexplained waiver is just a hidden gap, and the
// point of recording it is that an inspector can see the decision and who made
// it. Posting with no reason removes the waiver.
/**
 * Mark a staff member in or out of scope for supervision and spot checks.
 *
 * An owner who delivers no care, or a registered manager supervised by the
 * provider rather than by the service, is not in the population those checks
 * measure — and counting them reports a structure as a failure.
 *
 * A reason is required to take somebody out, because this is the kind of
 * exemption that should be explainable years later. Putting them back needs
 * nothing: widening a compliance check is never the risky direction.
 */
export async function setSupervisionScope(req: AuthRequest, res: Response) {
  const { exempt, reason } = req.body ?? {};
  if (!(await staffInScope(req.user, req.params.id))) {
    return res.status(404).json({ error: 'Staff member not found' });
  }
  const user = await prisma.user.findUnique({
    where: { id: req.params.id },
    select: { id: true, firstName: true, lastName: true },
  });
  if (!user) return res.status(404).json({ error: 'Staff member not found' });

  const out = exempt === true;
  const text = String(reason || '').trim().slice(0, 300);
  if (out && text.length < 3) {
    return res.status(400).json({ error: 'A reason is required to take somebody out of scope for supervision.' });
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { supervisionExempt: out, supervisionExemptReason: out ? text : null },
    select: { id: true, supervisionExempt: true, supervisionExemptReason: true },
  });
  await logAudit(
    req,
    out ? 'SUPERVISION_SCOPE_REMOVED' : 'SUPERVISION_SCOPE_RESTORED',
    `${user.firstName} ${user.lastName}`.trim(),
    out ? `Not in scope for supervision or spot checks: ${text}` : 'Back in scope for supervision and spot checks.',
  );
  res.json(updated);
}

export async function setComplianceWaiver(req: AuthRequest, res: Response) {
  const { requirementId, reason } = req.body ?? {};
  const id = String(requirementId || '').trim();
  if (!id) return res.status(400).json({ error: 'requirementId is required' });

  if (!(await staffInScope(req.user, req.params.id))) {
    return res.status(404).json({ error: 'Staff member not found' });
  }
  const user = await prisma.user.findUnique({
    where: { id: req.params.id },
    select: { id: true, complianceWaivers: true },
  });
  if (!user) return res.status(404).json({ error: 'Staff member not found' });

  const waivers = parseWaivers(user.complianceWaivers).filter((w) => w.requirementId !== id);

  const text = String(reason || '').trim();
  if (text) {
    const me = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { firstName: true, lastName: true },
    });
    const next: ComplianceWaiver = {
      requirementId: id.slice(0, 60),
      reason: text.slice(0, 300),
      by: `${me?.firstName ?? ''} ${me?.lastName ?? ''}`.trim() || undefined,
      at: new Date().toISOString(),
    };
    waivers.push(next);
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { complianceWaivers: waivers.length ? JSON.stringify(waivers) : null },
  });
  res.json({ ok: true, waivers });
}

export async function staffCompliance(req: AuthRequest, res: Response) {
  if (!(await staffInScope(req.user, req.params.id))) {
    return res.status(404).json({ error: 'User not found' });
  }
  const user = await prisma.user.findUnique({
    where: { id: req.params.id },
    select: { id: true, photo: true, fitForWork: true, emergencyContactName: true, staffType: true, staffRole: true, rightToWorkCheckedAt: true, complianceWaivers: true },
  });
  if (!user) return res.status(404).json({ error: 'User not found' });
  const [counts, trainingCount, settings] = await Promise.all([
    docCountsByUser([user.id]),
    prisma.training.count({ where: { userId: user.id } }),
    loadOrgSettings(),
  ]);
  const result = evaluateCompliance({
    photo: user.photo,
    fitForWork: user.fitForWork,
    emergencyContactName: user.emergencyContactName,
    docCounts: counts.get(user.id) || {},
    trainingCount,
    staffType: (user.staffType as 'LOCAL' | 'OVERSEAS') || 'LOCAL',
    staffRole: (user.staffRole as 'CARE' | 'OFFICE') || 'CARE',
    rightToWorkCheckedAt: user.rightToWorkCheckedAt,
    waivers: parseWaivers(user.complianceWaivers),
  }, parseRequirements(settings.staffFileRequirements));
  res.json(result);
}

export async function createUser(req: AuthRequest, res: Response) {
  const { email, password, firstName, lastName, role, hourlyRate, phone, photo, sendInvite, customRoleId, siteIds, staffType, staffRole, employmentStartDate } = req.body;
  if (!email || !firstName || !lastName) {
    return res.status(400).json({ error: 'email, firstName, lastName required' });
  }
  if (!sendInvite && !password) {
    return res.status(400).json({ error: 'password required unless sending an invite email' });
  }
  const existing = await prisma.user.findUnique({ where: { email: String(email).toLowerCase().trim() } });
  if (existing) return res.status(409).json({ error: 'Email already in use' });

  // A custom role fixes the base account type; otherwise use the provided role.
  const customRole = await resolveCustomRole(customRoleId);
  if (customRoleId && !customRole) return res.status(400).json({ error: 'Unknown role' });
  const baseRole = customRole ? customRole.baseType : (role || Role.EMPLOYEE);

  // Inviting a carer to set their own password: the account still needs
  // *some* password to satisfy the schema, so it gets a random one nobody
  // knows — it's only ever replaced via the emailed set-password link.
  const hashed = await bcrypt.hash(sendInvite ? randomBytes(32).toString('hex') : password, 10);
  const user = await prisma.user.create({
    data: {
      // Must match the login lookup exactly - trim too, or an email saved
      // with a stray space can never be logged in with.
      email: String(email).toLowerCase().trim(),
      password: hashed,
      firstName,
      lastName,
      role: baseRole,
      customRoleId: customRole ? customRole.id : null,
      hourlyRate: hourlyRate ? Number(hourlyRate) : 0,
      phone: phone || null,
      photo: photo || null,
      staffType: staffType === 'OVERSEAS' ? 'OVERSEAS' : 'LOCAL',
      staffRole: staffRole === 'OFFICE' ? 'OFFICE' : 'CARE',
      employmentStartDate: (() => {
        const d = employmentStartDate ? new Date(String(employmentStartDate)) : null;
        return d && !Number.isNaN(d.getTime()) ? d : null;
      })(),
      // Invited users stay inactive (and can't log in) until they set their
      // own password via the emailed link; setPassword flips them active.
      active: sendInvite ? false : true,
      sites: { connect: requestedSiteIds(req, siteIds).map((id) => ({ id })) },
    },
    select: userSelect,
  });

  if (sendInvite) {
    const token = await createPasswordSetupToken(user.id);
    const link = await setPasswordLink(user.role, req.user!.companyId, token);
    sendEmail(user.email, 'Welcome to Caremid — set your password', setPasswordEmail(user.firstName, link));
  }

  await logAudit(req, 'STAFF_CREATED', `${user.firstName} ${user.lastName}`, `${user.email} · ${user.customRole?.name || user.role}`);
  res.status(201).json(user);
}

export async function updateUser(req: AuthRequest, res: Response) {
  if (!(await staffInScope(req.user, req.params.id))) {
    return res.status(404).json({ error: 'User not found' });
  }
  const { email, firstName, lastName, role, hourlyRate, phone, photo, active, customRoleId, siteIds, emergencyContactName, emergencyContactPhone, emergencyContactRelation, emergencyContactAddress, fitForWork, employmentHistory, staffType, staffRole, rightToWorkCheckedAt, rightToWorkCheckedBy, rightToWorkMethod, rightToWorkDocument, rightToWorkNote, serviceAccount, employmentStartDate } = req.body;
  const data: Record<string, unknown> = {};
  // Changing the login email — must stay unique. Only admins may change the
  // email of another admin account.
  if (email !== undefined && String(email).trim()) {
    const normalized = String(email).toLowerCase().trim();
    const target = await prisma.user.findUnique({ where: { id: req.params.id }, select: { role: true } });
    if (target?.role === Role.ADMIN && req.user!.role !== Role.ADMIN) {
      return res.status(403).json({ error: 'Only an admin can change an admin account email' });
    }
    const clash = await prisma.user.findUnique({ where: { email: normalized } });
    if (clash && clash.id !== req.params.id) return res.status(409).json({ error: 'Email already in use' });
    data.email = normalized;
  }
  if (siteIds !== undefined) data.sites = { set: requestedSiteIds(req, siteIds).map((id) => ({ id })) };
  if (firstName !== undefined) data.firstName = firstName;
  if (lastName !== undefined) data.lastName = lastName;
  if (role !== undefined && req.user!.role === Role.ADMIN) data.role = role;
  // Marks a login as a machine's rather than a person's, which takes it out of
  // every count that means "our staff". Admin-only: flipping it on a real
  // employee would quietly remove them from the compliance figures, which is
  // exactly the kind of thing that should need an admin.
  if (serviceAccount !== undefined && req.user!.role === Role.ADMIN) {
    data.serviceAccount = serviceAccount === true;
  }
  if (hourlyRate !== undefined) data.hourlyRate = Number(hourlyRate);
  if (phone !== undefined) data.phone = phone || null;
  if (photo !== undefined) data.photo = photo || null;
  if (staffType !== undefined) data.staffType = staffType === 'OVERSEAS' ? 'OVERSEAS' : 'LOCAL';
  if (staffRole !== undefined) data.staffRole = staffRole === 'OFFICE' ? 'OFFICE' : 'CARE';
  // The day they started, which the supervision grace period reads. Blank
  // clears it, and no date means no grace - see cqcController.
  if (employmentStartDate !== undefined) {
    const d = employmentStartDate ? new Date(String(employmentStartDate)) : null;
    data.employmentStartDate = d && !Number.isNaN(d.getTime()) ? d : null;
  }
  // Right to work check. Clearing the date clears the record, so a check
  // entered by mistake can be undone rather than silently standing.
  if (rightToWorkCheckedAt !== undefined) {
    const d = rightToWorkCheckedAt ? new Date(rightToWorkCheckedAt) : null;
    data.rightToWorkCheckedAt = d && !Number.isNaN(d.getTime()) ? d : null;
  }
  if (rightToWorkCheckedBy !== undefined) data.rightToWorkCheckedBy = String(rightToWorkCheckedBy || '').trim().slice(0, 120) || null;
  if (rightToWorkMethod !== undefined) data.rightToWorkMethod = String(rightToWorkMethod || '').trim().slice(0, 40) || null;
  if (rightToWorkDocument !== undefined) data.rightToWorkDocument = String(rightToWorkDocument || '').trim().slice(0, 120) || null;
  if (rightToWorkNote !== undefined) data.rightToWorkNote = String(rightToWorkNote || '').trim().slice(0, 500) || null;
  if (active !== undefined && req.user!.role === Role.ADMIN) data.active = active;
  // Assigning a custom role also fixes the base account type. Only admins may
  // assign an admin-level role (prevents privilege escalation by managers).
  if (customRoleId !== undefined) {
    if (customRoleId) {
      const cr = await resolveCustomRole(customRoleId);
      if (!cr) return res.status(400).json({ error: 'Unknown role' });
      if (cr.baseType === Role.ADMIN && req.user!.role !== Role.ADMIN) {
        return res.status(403).json({ error: 'Only an admin can assign an admin-level role' });
      }
      data.customRoleId = cr.id;
      data.role = cr.baseType;
    } else {
      data.customRoleId = null;
    }
  }
  if (emergencyContactName !== undefined) data.emergencyContactName = emergencyContactName || null;
  if (emergencyContactPhone !== undefined) data.emergencyContactPhone = emergencyContactPhone || null;
  if (emergencyContactRelation !== undefined) data.emergencyContactRelation = emergencyContactRelation || null;
  if (emergencyContactAddress !== undefined) data.emergencyContactAddress = emergencyContactAddress || null;
  if (fitForWork !== undefined) data.fitForWork = fitForWork ?? null;
  if (employmentHistory !== undefined) data.employmentHistory = employmentHistory ?? null;

  const user = await prisma.user.update({ where: { id: req.params.id }, data, select: userSelect });

  // Record only sensitive changes (skip routine phone/photo/name edits).
  const sensitive = ['email', 'role', 'customRoleId', 'active', 'sites'].filter((k) => k in data);
  if (sensitive.length) {
    await logAudit(req, 'STAFF_UPDATED', `${user.firstName} ${user.lastName}`, `changed ${sensitive.join(', ')}`);
  }
  res.json((await userHasPermission(req, 'manage_dbs')) ? user : stripDbs(user));
}

// Re-sends the welcome / set-password email for someone who was invited but
// hasn't completed setup yet. Issues a fresh token (invalidating older links).
export async function resendInvite(req: AuthRequest, res: Response) {
  if (!(await staffInScope(req.user, req.params.id))) return res.status(404).json({ error: 'User not found' });
  const user = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (user.active) return res.status(400).json({ error: 'This user has already set up their account' });
  await prisma.passwordSetupToken.deleteMany({ where: { userId: user.id } });
  const token = await createPasswordSetupToken(user.id);
  const link = await setPasswordLink(user.role, user.companyId, token);
  sendEmail(user.email, 'Welcome to Caremid — set your password', setPasswordEmail(user.firstName, link));
  await logAudit(req, 'INVITE_RESENT', `${user.firstName} ${user.lastName}`, user.email);
  res.json({ message: 'Invite resent', email: user.email });
}

export async function deleteUser(req: AuthRequest, res: Response) {
  if (!(await staffInScope(req.user, req.params.id))) return res.status(404).json({ error: 'User not found' });
  const u = await prisma.user.update({ where: { id: req.params.id }, data: { active: false }, select: { firstName: true, lastName: true } });
  // Deactivating a never-activated ("Pending setup") account should void the
  // outstanding invite too, otherwise pendingSetup stays true and the person
  // keeps showing as "Pending" instead of "Deactivated".
  await prisma.passwordSetupToken.deleteMany({ where: { userId: req.params.id } });
  await logAudit(req, 'STAFF_DEACTIVATED', `${u.firstName} ${u.lastName}`);
  res.json({ message: 'User deactivated' });
}

export async function reactivateUser(req: AuthRequest, res: Response) {
  if (!(await staffInScope(req.user, req.params.id))) return res.status(404).json({ error: 'User not found' });
  const u = await prisma.user.update({ where: { id: req.params.id }, data: { active: true }, select: { firstName: true, lastName: true } });
  await logAudit(req, 'STAFF_REACTIVATED', `${u.firstName} ${u.lastName}`);
  res.json({ message: 'User reactivated' });
}

export async function permanentDeleteUser(req: AuthRequest, res: Response) {
  const id = req.params.id;
  if (id === req.user!.id) {
    return res.status(400).json({ error: 'You cannot delete your own account' });
  }
  if (!(await staffInScope(req.user, id))) return res.status(404).json({ error: 'User not found' });
  const u = await prisma.user.findUnique({ where: { id }, select: { firstName: true, lastName: true, email: true } });
  // Shifts, time-off, clock records and notifications cascade on user delete
  await prisma.user.delete({ where: { id } });
  await logAudit(req, 'STAFF_DELETED', u ? `${u.firstName} ${u.lastName}` : id, u?.email);
  res.json({ message: 'User deleted' });
}

// ---- DBS record (admin only) -----------------------------------------------

// The DBS fields a staff record carries. Kept in one place so the per-staff
// edit and the bulk import write exactly the same shape.
const DBS_RISK = new Set(['Low', 'Medium', 'High']);

interface DbsFields {
  dbsCertificateNo: string | null;
  dbsPositionApplied: string | null;
  dbsDateOfIssue: Date | null;
  dbsRiskLevel: string | null;
  dbsIssuedBy: string | null;
  dbsAppointingManager: string | null;
  dbsOffenceDisclosed: string | null;
  dbsOffenceDate: Date | null;
  dbsNotes: string | null;
}

// Accepts an ISO string, an existing Date, or a UK "dd/mm/yyyy" text date.
// Returns null for blanks / unparseable values rather than throwing.
function parseFlexibleDate(v: unknown): Date | null {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  const s = String(v).trim();
  if (!s) return null;
  const uk = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (uk) {
    const [, d, m, y] = uk;
    const year = y.length === 2 ? 2000 + Number(y) : Number(y);
    const dt = new Date(Date.UTC(year, Number(m) - 1, Number(d)));
    return isNaN(dt.getTime()) ? null : dt;
  }
  const dt = new Date(s);
  return isNaN(dt.getTime()) ? null : dt;
}

const str = (v: unknown): string | null => {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
};

// Normalise a risk level to Low/Medium/High (title-case), else keep as-is text.
function normRisk(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const t = s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  return DBS_RISK.has(t) ? t : s;
}

function dbsFieldsFromBody(b: Record<string, unknown>): DbsFields {
  return {
    dbsCertificateNo: str(b.dbsCertificateNo ?? b.certificateNo),
    dbsPositionApplied: str(b.dbsPositionApplied ?? b.positionApplied),
    dbsDateOfIssue: parseFlexibleDate(b.dbsDateOfIssue ?? b.dateOfIssue),
    dbsRiskLevel: normRisk(b.dbsRiskLevel ?? b.riskLevel ?? b.risk),
    dbsIssuedBy: str(b.dbsIssuedBy ?? b.issuedBy),
    dbsAppointingManager: str(b.dbsAppointingManager ?? b.appointingManager),
    dbsOffenceDisclosed: str(b.dbsOffenceDisclosed ?? b.offenceDisclosed),
    dbsOffenceDate: parseFlexibleDate(b.dbsOffenceDate ?? b.offenceDate),
    dbsNotes: str(b.dbsNotes ?? b.notes),
  };
}

// Update one staff member's DBS record. Admin-only (gated on the route).
export async function updateUserDbs(req: AuthRequest, res: Response) {
  const target = await prisma.user.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!target) return res.status(404).json({ error: 'Staff member not found' });
  const fields = dbsFieldsFromBody(req.body || {});
  const user = await prisma.user.update({ where: { id: req.params.id }, data: fields as never, select: userSelect });
  await logAudit(req, 'STAFF_DBS_UPDATED', `${user.firstName} ${user.lastName}`, user.email);
  res.json(user);
}

// Match a full name to one active staff member of this company. Normalises
// case and whitespace. Returns the single match, or null when none / ambiguous.
function normName(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

// Bulk import DBS rows from the office spreadsheet. Matches each row's name to a
// staff member; rows with no (single) match are skipped and reported. With
// commit=false it only previews; commit=true writes the matched rows.
// Admin-only (gated on the route).
export async function importDbs(req: AuthRequest, res: Response) {
  const rows = Array.isArray(req.body?.rows) ? (req.body.rows as Record<string, unknown>[]) : null;
  const commit = req.body?.commit === true;
  if (!rows) return res.status(400).json({ error: 'rows[] is required' });

  // All active staff of this company (tenant-scoped), for name matching.
  const staff = await prisma.user.findMany({
    where: { active: true, role: { not: Role.FAMILY_MEMBER } },
    select: { id: true, firstName: true, lastName: true },
  });
  const byName = new Map<string, { id: string; name: string }[]>();
  for (const u of staff) {
    const key = normName(`${u.firstName} ${u.lastName}`);
    const arr = byName.get(key) ?? [];
    arr.push({ id: u.id, name: `${u.firstName} ${u.lastName}` });
    byName.set(key, arr);
  }

  const matched: { name: string; userId: string; userName: string }[] = [];
  const unmatched: string[] = [];
  const ambiguous: string[] = [];
  const toWrite: { id: string; fields: DbsFields }[] = [];

  for (const row of rows) {
    const rawName = str(row.name ?? row.Name);
    if (!rawName) continue;
    const hits = byName.get(normName(rawName)) ?? [];
    if (hits.length === 0) { unmatched.push(rawName); continue; }
    if (hits.length > 1) { ambiguous.push(rawName); continue; }
    matched.push({ name: rawName, userId: hits[0].id, userName: hits[0].name });
    toWrite.push({ id: hits[0].id, fields: dbsFieldsFromBody(row) });
  }

  let updated = 0;
  if (commit && toWrite.length) {
    for (const w of toWrite) {
      await prisma.user.update({ where: { id: w.id }, data: w.fields as never });
      updated += 1;
    }
    await logAudit(req, 'STAFF_DBS_IMPORTED', `${updated} staff`, undefined);
  }

  res.json({
    totalRows: rows.length,
    matchedCount: matched.length,
    unmatchedCount: unmatched.length,
    ambiguousCount: ambiguous.length,
    matched, unmatched, ambiguous,
    committed: commit,
    updated,
  });
}

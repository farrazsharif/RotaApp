import { Response } from 'express';
import { randomUUID } from 'crypto';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth';
import { staffInScope, serviceUserInScope, assignedToClient } from '../lib/scope';
import { getEffectivePermissions, PermissionKey } from '../middleware/permissions';
import { logAudit } from '../lib/audit';
import { Role } from '../constants';
import { storageConfigured, putObject, deleteObject, getDownloadUrl } from '../lib/storage';

type OwnerType = 'USER' | 'SERVICE_USER';

function isOwnerType(v: unknown): v is OwnerType {
  return v === 'USER' || v === 'SERVICE_USER';
}

// An expiry date off the wire: 'YYYY-MM-DD' from a date input, or a full ISO
// string. Undefined means "not supplied, leave it alone"; null or empty means
// "clear it". Anything unparseable is an error rather than a silent drop - a
// date that looks recorded but isn't is worse than no date at all, because
// nobody goes chasing a renewal they believe is already tracked.
type ExpiryRead = { ok: true; value: Date | null | undefined } | { ok: false };
function readExpiry(v: unknown): ExpiryRead {
  if (v === undefined) return { ok: true, value: undefined };
  if (v === null || v === '') return { ok: true, value: null };
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return { ok: false };
  return { ok: true, value: d };
}

// The capability that governs documents of a given owner type.
function manageKeyFor(ownerType: OwnerType): PermissionKey {
  return ownerType === 'SERVICE_USER' ? 'manage_service_users' : 'manage_staff';
}

// Confirms the owner exists and is within the caller's site scope.
async function ownerInScope(req: AuthRequest, ownerType: OwnerType, ownerId: string): Promise<boolean> {
  return ownerType === 'SERVICE_USER'
    ? serviceUserInScope(req.user!, ownerId)
    : staffInScope(req.user!, ownerId);
}

// Whether the caller may see or change documents for this owner type.
//
// Reads are gated on the same capability as writes, deliberately. Until this
// change `ownerInScope` was the ONLY check on reading, and it returns true
// outright for anyone who is not site-scoped - which is every carer, by
// design, and every family member, who has no sites. So any logged-in account
// in the company could list and download any client's folder (safeguarding,
// DoLS, funding) and any colleague's file (DBS certificates, passports).
//
// There is no separate "view" capability to gate on, so the manage key is the
// narrowest honest answer available today.
//
// This shuts carers out of the route completely rather than narrowing it.
// Nothing in the carer app or family portal calls it, so nobody loses a screen.
// When carers are meant to see a document it should come from a separate
// reader that returns only what the office has deliberately shared, and only
// for clients they are actually booked to visit - not from widening this.
async function canManage(req: AuthRequest, ownerType: OwnerType): Promise<boolean> {
  const key = manageKeyFor(ownerType);
  if (req.user!.customPermissions) return req.user!.customPermissions.includes(key);
  const map = await getEffectivePermissions();
  return (map[key] || []).includes(req.user!.role);
}

// A sharing tick off the wire. Only the exact word true shares, because an
// upload arrives as multipart and every field in it is a string: Boolean('false')
// is true, which would turn the safe default into a share on any form that
// sends its unticked boxes.
function sharedFlag(v: unknown): boolean {
  return v === true || v === 'true';
}

const publicSelect = {
  id: true, ownerType: true, ownerId: true, category: true, expiresAt: true,
  visibleToCarers: true, visibleToFamily: true,
  fileName: true, contentType: true, size: true, createdAt: true, uploadedById: true,
};

// GET /api/documents/config — lets the UI show a "storage not set up" notice.
export function documentConfig(_req: AuthRequest, res: Response) {
  res.json({ configured: storageConfigured() });
}

// GET /api/documents?ownerType=&ownerId=
export async function listDocuments(req: AuthRequest, res: Response) {
  const { ownerType, ownerId } = req.query;
  if (!isOwnerType(ownerType) || typeof ownerId !== 'string') {
    return res.status(400).json({ error: 'ownerType and ownerId are required' });
  }
  if (!(await ownerInScope(req, ownerType, ownerId))) {
    return res.status(404).json({ error: 'Not found' });
  }
  if (!(await canManage(req, ownerType))) {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }
  const documents = await prisma.document.findMany({
    where: { ownerType, ownerId },
    orderBy: { createdAt: 'desc' },
    select: publicSelect,
  });
  res.json(documents);
}

// POST /api/documents  (multipart: file + ownerType, ownerId, category)
export async function uploadDocument(req: AuthRequest, res: Response) {
  if (!storageConfigured()) {
    return res.status(503).json({ error: 'Document storage is not set up yet. Add the Cloudflare R2 keys to enable uploads.', code: 'STORAGE_NOT_CONFIGURED' });
  }
  const file = req.file;
  const { ownerType, ownerId, category } = req.body as { ownerType?: string; ownerId?: string; category?: string };
  if (!file) return res.status(400).json({ error: 'No file uploaded' });
  if (!isOwnerType(ownerType) || typeof ownerId !== 'string') {
    return res.status(400).json({ error: 'ownerType and ownerId are required' });
  }
  // Checked before the file reaches R2, so a bad date can't leave an orphaned
  // object in the bucket with no row pointing at it.
  const expiry = readExpiry(req.body.expiresAt);
  if (!expiry.ok) return res.status(400).json({ error: 'Expiry date is not a valid date' });
  if (!(await ownerInScope(req, ownerType, ownerId))) {
    return res.status(404).json({ error: 'Not found' });
  }
  if (!(await canManage(req, ownerType))) {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }

  // Namespaced, unguessable key so objects are isolated per company/owner.
  const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100);
  const storageKey = `${req.user!.companyId}/${ownerType}/${ownerId}/${randomUUID()}-${safeName}`;
  await putObject(storageKey, file.buffer, file.mimetype);

  const doc = await prisma.document.create({
    data: {
      ownerType, ownerId,
      category: category?.trim() || null,
      expiresAt: expiry.value,
      // Forced closed on a staff file whatever the form sent: a DBS certificate
      // or a passport has no audience outside the office, so this does not
      // depend on the UI remembering to hide the boxes.
      visibleToCarers: ownerType === 'SERVICE_USER' && sharedFlag(req.body.visibleToCarers),
      visibleToFamily: ownerType === 'SERVICE_USER' && sharedFlag(req.body.visibleToFamily),
      fileName: file.originalname,
      contentType: file.mimetype,
      size: file.size,
      storageKey,
      uploadedById: req.user!.id,
    },
    select: publicSelect,
  });
  res.status(201).json(doc);
}

// PATCH /api/documents/:id — the expiry date and who the document is shared
// with. The file itself is deliberately immutable: replacing one means a fresh
// upload, so the record of what was held, and from when, always survives.
export async function updateDocument(req: AuthRequest, res: Response) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc) return res.status(404).json({ error: 'Not found' });
  if (!(await ownerInScope(req, doc.ownerType as OwnerType, doc.ownerId))) {
    return res.status(404).json({ error: 'Not found' });
  }
  if (!(await canManage(req, doc.ownerType as OwnerType))) {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }
  const expiry = readExpiry(req.body?.expiresAt);
  if (!expiry.ok) return res.status(400).json({ error: 'Expiry date is not a valid date' });

  const { visibleToCarers, visibleToFamily } = (req.body ?? {}) as {
    visibleToCarers?: unknown; visibleToFamily?: unknown;
  };
  const sharingTouched = visibleToCarers !== undefined || visibleToFamily !== undefined;
  if (expiry.value === undefined && !sharingTouched) {
    return res.status(400).json({ error: 'Nothing to update' });
  }
  if (sharingTouched && doc.ownerType !== 'SERVICE_USER') {
    return res.status(400).json({ error: 'Staff documents are not shared outside the office' });
  }

  // Each tick is left alone unless it was sent, so the UI can change one
  // without having to restate the other.
  const sharing = {
    visibleToCarers: visibleToCarers === undefined ? doc.visibleToCarers : sharedFlag(visibleToCarers),
    visibleToFamily: visibleToFamily === undefined ? doc.visibleToFamily : sharedFlag(visibleToFamily),
  };

  const updated = await prisma.document.update({
    where: { id: doc.id },
    data: {
      ...(expiry.value === undefined ? {} : { expiresAt: expiry.value }),
      ...(sharingTouched ? sharing : {}),
    },
    select: publicSelect,
  });

  if (sharingTouched) {
    const who = (c: boolean, f: boolean) =>
      [c ? 'carers' : null, f ? 'family' : null].filter(Boolean).join(' and ') || 'office only';
    await logAudit(req, 'CHANGED_DOCUMENT_SHARING', doc.fileName,
      `${who(doc.visibleToCarers, doc.visibleToFamily)} -> ${who(sharing.visibleToCarers, sharing.visibleToFamily)}`);
  }
  res.json(updated);
}

// GET /api/documents/:id/download → short-lived signed URL
export async function downloadDocument(req: AuthRequest, res: Response) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc) return res.status(404).json({ error: 'Not found' });
  if (!(await ownerInScope(req, doc.ownerType as OwnerType, doc.ownerId))) {
    return res.status(404).json({ error: 'Not found' });
  }
  if (!(await canManage(req, doc.ownerType as OwnerType))) {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }
  if (!storageConfigured()) {
    return res.status(503).json({ error: 'Document storage is not set up yet.' });
  }
  const url = await getDownloadUrl(doc.storageKey, doc.fileName, req.query.inline === '1');
  res.json({ url });
}

// DELETE /api/documents/:id
export async function deleteDocument(req: AuthRequest, res: Response) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc) return res.status(404).json({ error: 'Not found' });
  if (!(await ownerInScope(req, doc.ownerType as OwnerType, doc.ownerId))) {
    return res.status(404).json({ error: 'Not found' });
  }
  if (!(await canManage(req, doc.ownerType as OwnerType))) {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }
  // Best-effort remove from R2; always drop the DB row so the list stays clean.
  if (storageConfigured()) {
    try { await deleteObject(doc.storageKey); } catch { /* leave the object; row is gone */ }
  }
  await prisma.document.delete({ where: { id: doc.id } });
  res.json({ message: 'Deleted' });
}

// --- The controlled openings -------------------------------------------------
//
// Everything above is office-only, gated on the capability that governs the
// owner. The three handlers below are the only way a document leaves the
// office, and they answer from the STORED row rather than from anything the
// request says, so a guessed id cannot widen what somebody sees.

// May this caller open this document?
async function mayOpenShared(
  req: AuthRequest,
  doc: { ownerType: string; ownerId: string; visibleToCarers: boolean; visibleToFamily: boolean },
): Promise<boolean> {
  // A staff file never leaves the office, whatever the flags somehow say. The
  // upload path forces them closed and PATCH refuses to set them, so this is
  // the third place the same answer is given - deliberately, because it is the
  // one that runs when a row got its flags some other way.
  if (doc.ownerType !== 'SERVICE_USER') return false;
  if (req.user!.role === Role.FAMILY_MEMBER) {
    if (!doc.visibleToFamily) return false;
    return !!(await prisma.familyLink.findUnique({
      where: { userId_serviceUserId: { userId: req.user!.id, serviceUserId: doc.ownerId } },
    }));
  }
  if (!doc.visibleToCarers) return false;
  return assignedToClient(req.user!.id, doc.ownerId);
}

// GET /api/shared-documents?serviceUserId= — what this caller may see for one
// client. An empty list rather than a 403 when there is nothing, so the app can
// simply say so, and so the reply does not tell a carer whether a client they
// are not working with exists.
export async function listSharedDocuments(req: AuthRequest, res: Response) {
  const serviceUserId = req.query.serviceUserId;
  if (typeof serviceUserId !== 'string') {
    return res.status(400).json({ error: 'serviceUserId is required' });
  }
  const family = req.user!.role === Role.FAMILY_MEMBER;
  const allowed = family
    ? !!(await prisma.familyLink.findUnique({
        where: { userId_serviceUserId: { userId: req.user!.id, serviceUserId } },
      }))
    : await assignedToClient(req.user!.id, serviceUserId);
  if (!allowed) return res.json([]);

  const documents = await prisma.document.findMany({
    where: {
      ownerType: 'SERVICE_USER',
      ownerId: serviceUserId,
      ...(family ? { visibleToFamily: true } : { visibleToCarers: true }),
    },
    orderBy: { createdAt: 'desc' },
    // Narrower than publicSelect on purpose: nothing here needs the owner ids,
    // who uploaded it, or the other audience's tick.
    select: { id: true, category: true, fileName: true, contentType: true, size: true, createdAt: true },
  });
  res.json(documents);
}

// GET /api/shared-documents/:id/download — a short-lived signed URL, so a phone
// opens the file without carrying an auth header.
export async function downloadSharedDocument(req: AuthRequest, res: Response) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc || !(await mayOpenShared(req, doc))) return res.status(404).json({ error: 'Not found' });
  if (!storageConfigured()) return res.status(503).json({ error: 'Document storage is not set up yet.' });
  // Worth a line: these are the files the office chose to let outside, and the
  // office-side download still records nothing at all.
  await logAudit(req, 'OPENED_SHARED_DOCUMENT', doc.fileName, `${req.user!.role} opened a shared client document`);
  res.json({ url: await getDownloadUrl(doc.storageKey, doc.fileName, req.query.inline === '1') });
}

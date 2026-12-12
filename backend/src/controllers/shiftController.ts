import { Response } from 'express';
import { randomUUID } from 'crypto';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth';
import { Role } from '../constants';
import { emitToUser, emitToCompany } from '../lib/socket';
import { sendPushToUser } from '../lib/push';
import { isScoped, serviceUserInScope, relatedServiceUserScopeWhere, shiftScopeWhere, shiftInScope } from '../lib/scope';
import { runWithCompany } from '../lib/tenantContext';
import { logAudit } from '../lib/audit';
import { growSeries, loadRespiteLookup } from '../lib/seriesGeneration';

const shiftInclude = {
  user: { select: { id: true, firstName: true, lastName: true, email: true, role: true } },
  coverCarers: { select: { id: true, firstName: true, lastName: true } },
  serviceUser: { select: { id: true, firstName: true, lastName: true, address: true, postcode: true, careType: true, handlesMoney: true, careTasks: true, allergies: true, dnacprStatus: true, communicationNeeds: true, careCharts: true, fluidTargetMl: true, repositionHours: true, keySafe: true, keySafeNotes: true, timeCritical: true, status: true, statusUpdatedAt: true, statusChanges: { select: { status: true, effectiveAt: true }, orderBy: { effectiveAt: 'asc' as const } }, site: { select: { id: true, name: true, color: true, order: true } } } },
  run: { select: { id: true, name: true, color: true } },
  clockRecords: { select: { id: true, userId: true, clockIn: true, clockOut: true } },
  // Supported Living house shifts: who is required for which resident, and who
  // is filling each slot. Empty on every 1:1 visit.
  site: { select: { id: true, name: true, color: true, order: true, supportedLiving: true } },
  residentSlots: {
    select: {
      id: true,
      serviceUserId: true,
      userId: true,
      startTime: true,
      endTime: true,
      serviceUser: { select: { id: true, firstName: true, lastName: true } },
      user: { select: { id: true, firstName: true, lastName: true } },
    },
  },
};

// A house shift is booked against the house, not a resident. Exactly one of
// siteId / serviceUserId is ever set, so this is the single test the rest of
// the code branches on.
function isHouseShift(shift: { siteId?: string | null }): boolean {
  return !!shift.siteId;
}

// Apply a cover-carers change (connect or set) to many shifts without building
// one giant transaction. The many-to-many relation can't be touched by
// updateMany, so it must go per row — but hundreds of rows in a single
// transaction over a remote DB is exactly what timed out. Chunking keeps each
// transaction small and bounded.
async function applyCoverCarersChunked(shiftIds: string[], data: Record<string, unknown>): Promise<void> {
  // Batch the per-shift cover writes into transactions. With the paid, co-located
  // Neon instance (same Frankfurt region as the API, autoscaling to 8 CU) larger
  // batches are comfortable and mean fewer round-trips, so the background fan-out
  // finishes sooner. Kept bounded so a single transaction never grows unwieldy.
  const CHUNK = 100;
  for (let i = 0; i < shiftIds.length; i += CHUNK) {
    const slice = shiftIds.slice(i, i + CHUNK);
    await prisma.$transaction(slice.map((id) => prisma.shift.update({ where: { id }, data })));
  }
}

export async function listShifts(req: AuthRequest, res: Response) {
  const { startDate, endDate, userId, serviceUserId } = req.query;
  const where: Record<string, unknown> = {};

  // "My rota" = a carer viewing their own shifts (the carer app always passes
  // its own userId). Trigger the carer view for EMPLOYEE role OR whenever the
  // requested userId is the caller's own id — so carers with a custom role
  // (whose role isn't the literal 'EMPLOYEE') still get their cover calls.
  const viewingOwn = userId !== undefined && String(userId) === req.user!.id;
  if (req.user!.role === Role.EMPLOYEE || viewingOwn) {
    // Include calls they're the primary carer on AND calls they cover (2nd/3rd
    // carer on a double/triple-up call) — matching the Today screen. Without the
    // cover match, cover calls silently went missing.
    // On a house shift the resident slots ARE the assignment — userId and
    // coverCarers stay null — so a carer's own rota has to match on those too.
    where.OR = [
      { userId: req.user!.id },
      { coverCarers: { some: { id: req.user!.id } } },
      { residentSlots: { some: { userId: req.user!.id } } },
    ];
    // Carers only ever see published shifts — drafts stay manager-only until published.
    where.published = true;
  } else if (userId) {
    // A manager pulling one carer's rota wants their cover calls too, not just
    // the ones they're primary on — includeCover switches to the OR match.
    if (req.query.includeCover === '1' || req.query.includeCover === 'true') {
      where.OR = [
        { userId: String(userId) },
        { coverCarers: { some: { id: String(userId) } } },
        { residentSlots: { some: { userId: String(userId) } } },
      ];
    } else {
      where.userId = userId;
    }
  }

  if (serviceUserId) where.serviceUserId = String(serviceUserId);

  if (startDate || endDate) {
    where.date = {};
    if (startDate) (where.date as Record<string, unknown>).gte = new Date(startDate as string);
    if (endDate) (where.date as Record<string, unknown>).lte = new Date(endDate as string);
  }

  // Scoped managers only see shifts for service users in their sites.
  Object.assign(where, shiftScopeWhere(req.user));

  const shifts = await prisma.shift.findMany({
    where,
    include: shiftInclude,
    orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
  });

  // Attach a `logged` flag per visit, from the point of view of ONE carer.
  //
  // A double/triple-up call has a single SHARED call log: one carer writes the
  // note and every assigned carer signs it (CallLog.signedBy). So "a log row
  // exists for this shift" is NOT the same as "this carer has recorded their
  // visit" — treating them as the same marked the visit green for the second
  // carer the moment the first one wrote the note, and they were never told
  // they still had to record and sign it.
  //
  // So a call log counts for a carer only when they authored it or signed it,
  // which is the same rule the visit screen uses to decide whether they can
  // clock out.
  //
  // Support-log entries (Supported Living) stay shift-wide on purpose: the
  // visit screen lets any carer on the visit clock out once ANY entry exists,
  // and there is no "sign" action for them, so scoping these per author would
  // nag a carer with no way to clear it.
  const ids = shifts.map((s) => s.id);
  // Whose visits these are: the carer themselves, or the one carer a manager
  // asked for. A manager listing everyone has no single subject, and then the
  // old shift-wide meaning is the only sensible one.
  const subjectId =
    req.user!.role === Role.EMPLOYEE || viewingOwn ? req.user!.id : userId ? String(userId) : null;

  let loggedIds = new Set<string>();
  if (ids.length) {
    const [cl, sl] = await Promise.all([
      prisma.callLog.findMany({
        where: { shiftId: { in: ids } },
        select: { shiftId: true, userId: true, signedBy: true },
      }),
      prisma.supportLogEntry.findMany({ where: { shiftId: { in: ids } }, select: { shiftId: true } }),
    ]);

    const signedByMe = (signedBy: string | null) => {
      if (!signedBy || !subjectId) return false;
      try {
        const sigs = JSON.parse(signedBy);
        return Array.isArray(sigs) && sigs.some((s: { userId?: string }) => s?.userId === subjectId);
      } catch {
        return false;
      }
    };

    const callLogIds = cl
      .filter((r) => (subjectId ? r.userId === subjectId || signedByMe(r.signedBy) : true))
      .map((r) => r.shiftId);

    loggedIds = new Set(
      [...callLogIds, ...sl.map((r) => r.shiftId)].filter((x): x is string => !!x),
    );
  }
  res.json(shifts.map((s) => ({ ...s, logged: loggedIds.has(s.id) })));
}

// Total number of (non-cancelled) shifts in an arbitrary date range — powers
// the Schedule page's "count shifts in a date range" tool. Counts in the DB
// rather than shipping rows, so any period can be totalled regardless of what
// the calendar currently has loaded. Respects site-scoping and an optional
// explicit site filter (the Schedule site chips).
export async function countShifts(req: AuthRequest, res: Response) {
  // Manager-only aggregate — carers never see company-wide totals.
  if (req.user!.role === Role.EMPLOYEE) return res.status(403).json({ error: 'Forbidden' });

  const { startDate, endDate, siteIds } = req.query;
  const where: Record<string, unknown> = { status: { not: 'CANCELLED' } };

  // Inclusive day window. Shifts are stored date-only (server-midday), so
  // bracket with UTC day boundaries: from 00:00 on the start day up to (but not
  // including) 00:00 the day after the end day — this captures every shift on
  // the end date whatever time-of-day it was stored at.
  if (startDate || endDate) {
    const date: Record<string, unknown> = {};
    if (startDate) date.gte = new Date(`${String(startDate)}T00:00:00.000Z`);
    if (endDate) {
      const end = new Date(`${String(endDate)}T00:00:00.000Z`);
      end.setUTCDate(end.getUTCDate() + 1);
      date.lt = end;
    }
    where.date = date;
  }

  // Scoped managers only count shifts for service users in their sites.
  Object.assign(where, shiftScopeWhere(req.user));

  // Optional explicit site filter (the Schedule site chips). When the manager
  // is already site-scoped, narrow within that scope rather than widening past it.
  if (siteIds) {
    const ids = String(siteIds).split(',').map((s) => s.trim()).filter(Boolean);
    if (ids.length) {
      // AND the chip filter on, rather than merging it into whatever scope
      // already set — the scope fragment is an OR and a key merge would drop
      // it and widen past the manager's sites. A house shift carries the site
      // itself, a 1:1 visit carries it through its resident, so match either.
      const prior = (where.AND as unknown[]) || [];
      where.AND = [
        ...prior,
        { OR: [{ serviceUser: { siteId: { in: ids } } }, { siteId: { in: ids } }] },
      ];
    }
  }

  const count = await prisma.shift.count({ where });
  res.json({ count });
}

export async function getShift(req: AuthRequest, res: Response) {
  const shift = await prisma.shift.findUnique({ where: { id: req.params.id }, include: shiftInclude });
  if (!shift) return res.status(404).json({ error: 'Shift not found' });
  if (!(await shiftInScope(req.user, shift))) return res.status(404).json({ error: 'Shift not found' });
  res.json(shift);
}

// Parse a 'yyyy-mm-dd' string into a local Date at midday (avoids timezone day-shift).
function parseLocalDate(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

interface Repeat {
  daysOfWeek: number[]; // 0 = Sunday … 6 = Saturday
  endType: 'date' | 'permanent';
  endDate?: string;
}

// Expand a recurring visit into one date per matching weekday up to the end date
// (permanent recurrences are capped at 1 year ahead).
function buildRecurringDates(startStr: string, repeat: Repeat): Date[] {
  const start = parseLocalDate(startStr);
  const end =
    repeat.endType === 'date' && repeat.endDate
      ? parseLocalDate(repeat.endDate)
      : new Date(start.getFullYear() + 1, start.getMonth(), start.getDate(), 12, 0, 0);

  const dates: Date[] = [];
  const cur = new Date(start);
  while (cur <= end) {
    if (repeat.daysOfWeek.includes(cur.getDay())) dates.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return dates.length ? dates : [start];
}

// One requested carer slot on a house shift: which resident it belongs to, and
// optionally who is filling it.
export interface SlotInput {
  serviceUserId: string;
  userId?: string | null;
  // Null means "the visit's own times" - not midnight, not an error.
  startTime?: string | null;
  endTime?: string | null;
}

// HH:MM off the wire. Anything else is dropped rather than stored, because a
// half-parsed time on a rota is worse than no time at all: it reads as fact.
function slotTime(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : null;
}

// Validate the slots asked for against the house they're being booked on.
// Every resident must actually live there, or a visit could be booked for
// someone whose records belong to another house entirely.
async function validateSlots(siteId: string, slots: unknown): Promise<{ ok: SlotInput[] } | { error: string }> {
  if (!Array.isArray(slots) || slots.length === 0) {
    return { error: 'Choose how many carers each resident needs' };
  }
  const cleaned: SlotInput[] = [];
  for (const raw of slots) {
    const su = (raw as SlotInput)?.serviceUserId;
    if (typeof su !== 'string' || !su) return { error: 'Every carer slot must name a resident' };
    const u = (raw as SlotInput)?.userId;
    // Times only mean anything in pairs. One without the other would leave a
    // visit that starts when the carer does and ends when the house does.
    const st = slotTime((raw as SlotInput)?.startTime);
    const en = slotTime((raw as SlotInput)?.endTime);
    const paired = st && en;
    cleaned.push({
      serviceUserId: su,
      userId: typeof u === 'string' && u ? u : null,
      startTime: paired ? st : null,
      endTime: paired ? en : null,
    });
  }
  const residentIds = [...new Set(cleaned.map((c) => c.serviceUserId))];
  const residents = await prisma.serviceUser.findMany({
    where: { id: { in: residentIds }, siteId },
    select: { id: true },
  });
  if (residents.length !== residentIds.length) {
    return { error: 'One of those residents is not at this house' };
  }
  return { ok: cleaned };
}

// How many PEOPLE a house visit needs.
//
// One carer can cover two residents, and each resident has their own line, so
// counting LINES said "Triple cover" on a house staffed by two. That number is
// the funded staffing level and drives the short-staffed warnings, so it was
// marking a properly staffed visit as under-covered - and a warning that cries
// wolf is worse than no warning.
//
// Derived here rather than trusted from the request: the browser can be a
// stale tab, and the API can be called directly. The slots are the truth.
//
// An UNFILLED line counts as one more carer still needed - it is a gap waiting
// to be filled, not a free one.
function houseCover(slotInputs: Array<{ userId?: string | null }>): number {
  const named = new Set(slotInputs.filter((sl) => sl.userId).map((sl) => sl.userId));
  const unfilled = slotInputs.filter((sl) => !sl.userId).length;
  return Math.max(1, named.size + unfilled);
}

export async function createShift(req: AuthRequest, res: Response) {
  const { userId, serviceUserId, siteId, slots, date, startTime, endTime, visitName, cover, coverCarerIds, role, notes, repeat, runId, givesMedication, timeCritical } = req.body;
  if (!date || !startTime || !endTime) {
    return res.status(400).json({ error: 'date, startTime, endTime required' });
  }

  // A HOUSE shift (supported living): booked against the site, with one slot
  // per required carer per resident. Mutually exclusive with a 1:1 visit — the
  // rest of the app decides which kind a shift is purely by which id is set.
  const house = !!siteId;
  let slotInputs: SlotInput[] = [];
  if (house) {
    if (serviceUserId) {
      return res.status(400).json({ error: 'A visit is either for one client or for a whole house, not both' });
    }
    if (isScoped(req.user) && !req.user!.siteIds!.includes(String(siteId))) {
      return res.status(403).json({ error: 'That house is outside your assigned sites' });
    }
    const site = await prisma.site.findUnique({ where: { id: String(siteId) }, select: { id: true } });
    if (!site) return res.status(404).json({ error: 'House not found' });
    const checked = await validateSlots(String(siteId), slots);
    if ('error' in checked) return res.status(400).json({ error: checked.error });
    slotInputs = checked.ok;
  } else {
    if (!serviceUserId) {
      return res.status(400).json({ error: 'A service user (patient) is required' });
    }
    if (!(await serviceUserInScope(req.user, serviceUserId))) {
      return res.status(403).json({ error: 'That service user is outside your assigned sites' });
    }
  }

  const baseData = {
    // On a house shift the slots carry the carers, so the single-carer fields
    // stay empty; the two shapes never mix.
    userId: house ? null : userId || null,
    serviceUserId: house ? null : serviceUserId || null,
    siteId: house ? String(siteId) : null,
    startTime,
    endTime,
    visitName: visitName || null,
    // Kept in step with the slots so everything that reads `cover` (coverage
    // tiles, "needs staff", the carer app's head count) keeps working without
    // knowing about houses.
    cover: house ? houseCover(slotInputs) : Number(cover) || 1,
    role: role || null,
    notes: notes || null,
    givesMedication: givesMedication !== false,
    // undefined/null means inherit the client's flag, so it is passed through
    // rather than coerced - false here would mean "this one is NOT critical",
    // which is a different statement from "ask the client record".
    timeCritical: timeCritical === undefined || timeCritical === null ? null : !!timeCritical,
    runId: runId || null,
    // New shifts start as drafts — carers won't see them until a manager
    // explicitly publishes (see publishShift / publishBulkShifts below).
    published: false,
  };

  const coverConnect = Array.isArray(coverCarerIds) && coverCarerIds.length
    ? { coverCarers: { connect: coverCarerIds.filter(Boolean).map((id: string) => ({ id })) } }
    : {};

  const useRepeat = repeat && Array.isArray(repeat.daysOfWeek) && repeat.daysOfWeek.length > 0;
  const permanent = !!(useRepeat && (repeat as Repeat).endType === 'permanent');
  const dates = useRepeat ? buildRecurringDates(date, repeat as Repeat) : [new Date(date)];
  const seriesId = useRepeat ? randomUUID() : null;
  const hasCoverCarers = Array.isArray(coverCarerIds) && coverCarerIds.filter(Boolean).length > 0;

  const t0 = Date.now();
  let shift;
  let createdCount: number;

  if (dates.length === 1) {
    // A single visit — one insert, with any cover carers connected inline.
    shift = await prisma.shift.create({
      data: { ...baseData, ...coverConnect, seriesId, seriesPermanent: permanent, date: dates[0] },
      include: shiftInclude,
    });
    createdCount = 1;
  } else {
    // Recurring series: bulk-INSERT every occurrence in one query (fast even for
    // a 12-month permanent repeat), then attach cover carers separately in
    // chunks. Doing this as hundreds of individual creates in a single
    // transaction is what previously timed out and rolled the whole save back.
    const ids = dates.map(() => randomUUID());
    await prisma.shift.createMany({
      data: dates.map((d, i) => ({ ...baseData, id: ids[i], seriesId, seriesPermanent: permanent, date: d })),
    });
    createdCount = ids.length;
    if (hasCoverCarers) {
      const connect = coverCarerIds.filter(Boolean).map((id: string) => ({ id }));
      // Attach cover to the first occurrence synchronously (it's the shift we
      // return), then fan the rest out in the background so a large double/triple
      // cover permanent series doesn't hold the request open past the gateway
      // timeout. Sessions reconcile via the data:changed broadcast when it ends.
      await applyCoverCarersChunked([ids[0]], { coverCarers: { connect } });
      const rest = ids.slice(1);
      if (rest.length > 0) {
        const companyId = req.user!.companyId;
        const run = () => applyCoverCarersChunked(rest, { coverCarers: { connect } })
          .then(() => { if (companyId) emitToCompany(companyId, 'data:changed', { resource: '/api/shifts' }); })
          .catch((e) => console.error('createShift cover fan-out failed:', e));
        if (companyId) runWithCompany(companyId, run); else run();
      }
    }
    shift = await prisma.shift.findFirst({ where: { seriesId }, orderBy: { date: 'asc' }, include: shiftInclude });
  }

  // House shifts: one slot row per required carer, on every occurrence. Done
  // with createMany rather than nested writes — a permanent 3-slot series is
  // over a thousand rows, and that as individual creates is exactly what timed
  // out when cover carers were handled that way.
  if (house && shift) {
    const shiftIds = dates.length === 1
      ? [shift.id]
      : (await prisma.shift.findMany({ where: { seriesId }, select: { id: true } })).map((x) => x.id);
    const rows = shiftIds.flatMap((sid) =>
      slotInputs.map((sl) => ({
        id: randomUUID(),
        companyId: req.user!.companyId,
        shiftId: sid,
        serviceUserId: sl.serviceUserId,
        userId: sl.userId,
        startTime: sl.startTime ?? null,
        endTime: sl.endTime ?? null,
      })),
    );
    const CHUNK = 500;
    for (let i = 0; i < rows.length; i += CHUNK) {
      await prisma.shiftResidentSlot.createMany({ data: rows.slice(i, i + CHUNK) });
    }
    shift = await prisma.shift.findUnique({ where: { id: shift.id }, include: shiftInclude });
  }
  if (createdCount > 20) console.log(`[shift] createShift count=${createdCount} cover=${hasCoverCarers} ms=${Date.now() - t0}`);

  // Notify the assigned carer, if one was set (a single summary notification for recurring visits)
  if (!house && userId && shift) {
    const message =
      createdCount > 1
        ? `You have ${createdCount} new shifts scheduled, starting ${new Date(date).toDateString()} (${startTime}–${endTime})`
        : `You have a new shift on ${new Date(date).toDateString()} from ${startTime} to ${endTime}`;
    const notification = await prisma.notification.create({
      data: {
        userId,
        type: 'SHIFT_ASSIGNED',
        title: createdCount > 1 ? 'New Shifts Assigned' : 'New Shift Assigned',
        message,
        data: JSON.stringify({ shiftId: shift.id }),
      },
    });
    emitToUser(userId, 'notification', notification);
  }

  res.status(201).json({ ...shift, createdCount });
}

// Resolve which shifts a series-wide carer change should touch. Matches by the
// visit's identity (patient + name + times + role) rather than the fragile
// hidden seriesId, so old or split series still get every future occurrence.
async function resolveVisitShiftIds(
  shift: { serviceUserId: string | null; visitName: string | null; startTime: string; endTime: string; role: string | null; date: Date },
  scope: string,
  days: number[],
  fromDate?: string,
  toDate?: string,
): Promise<string[]> {
  const visitMatch = {
    serviceUserId: shift.serviceUserId,
    visitName: shift.visitName,
    startTime: shift.startTime,
    endTime: shift.endTime,
    role: shift.role,
    status: { not: 'CANCELLED' as const },
  };
  if (scope === 'range') {
    const from = fromDate ? new Date(`${fromDate}T00:00:00`) : shift.date;
    const to = toDate ? new Date(`${toDate}T23:59:59`) : from;
    const inRange = await prisma.shift.findMany({ where: { ...visitMatch, date: { gte: from, lte: to } }, select: { id: true } });
    return inRange.map((s) => s.id);
  }
  const later = await prisma.shift.findMany({ where: { ...visitMatch, date: { gte: shift.date } }, select: { id: true, date: true } });
  if (scope === 'future') return later.map((s) => s.id);
  if (scope === 'days') {
    // Optional end date: "certain weekdays, from this date until <toDate>".
    const until = toDate ? new Date(`${toDate}T23:59:59`) : null;
    return later
      .filter((s) => days.includes(new Date(s.date).getDay()))
      .filter((s) => !until || new Date(s.date) <= until)
      .map((s) => s.id);
  }
  return [];
}

export async function updateShift(req: AuthRequest, res: Response) {
  const { date, startTime, endTime, visitName, cover, coverCarerIds, role, notes, status, serviceUserId, userId, runId, givesMedication, timeCritical,
    assignScope, assignDays, assignFrom, assignTo } = req.body;
  // Whether this edit should also apply to future occurrences of the same visit.
  const propagate = assignScope === 'days' || assignScope === 'future' || assignScope === 'range';

  if (isScoped(req.user)) {
    const cur = await prisma.shift.findUnique({ where: { id: req.params.id }, select: { serviceUserId: true, siteId: true } });
    if (!cur || !(await shiftInScope(req.user, cur))) return res.status(404).json({ error: 'Shift not found' });
    if (serviceUserId !== undefined && !(await serviceUserInScope(req.user, serviceUserId))) {
      return res.status(403).json({ error: 'That service user is outside your assigned sites' });
    }
  }

  // Capture who's assigned before the update so we can tell, after it,
  // which of them got taken off (this endpoint sets the full assignment
  // each save, so a removal is just "was there before, isn't there now").
  const touchesAssignment = userId !== undefined || Array.isArray(coverCarerIds);
  // The shift's current state — for removal notifications and, crucially, to
  // match sibling visits by their ORIGINAL identity before this edit changes the
  // time/name (matching after the update would find nothing).
  const original = (touchesAssignment || propagate)
    ? await prisma.shift.findUnique({ where: { id: req.params.id }, include: { coverCarers: { select: { id: true } } } })
    : null;
  const before = touchesAssignment ? original : null;

  // Resolve future siblings (same visit) BEFORE the update, so a time/name/etc.
  // change can apply across "certain weekdays" / "all future", not just this call.
  let siblingIds: string[] = [];
  if (propagate && original) {
    const ids = await resolveVisitShiftIds(original, assignScope, Array.isArray(assignDays) ? assignDays.map(Number) : [], assignFrom, assignTo);
    siblingIds = ids.filter((id) => id !== req.params.id);
  }

  const data: Record<string, unknown> = {};
  if (date !== undefined) data.date = new Date(date);
  if (userId !== undefined) data.userId = userId || null;
  if (serviceUserId !== undefined) data.serviceUserId = serviceUserId || null;
  if (startTime !== undefined) data.startTime = startTime;
  if (endTime !== undefined) data.endTime = endTime;
  if (visitName !== undefined) data.visitName = visitName || null;
  if (cover !== undefined) data.cover = Number(cover) || 1;
  if (Array.isArray(coverCarerIds)) {
    data.coverCarers = { set: coverCarerIds.filter(Boolean).map((id: string) => ({ id })) };
  }
  if (role !== undefined) data.role = role;
  if (notes !== undefined) data.notes = notes;
  if (givesMedication !== undefined) data.givesMedication = !!givesMedication;
  if (timeCritical !== undefined) data.timeCritical = timeCritical === null ? null : !!timeCritical;
  if (status !== undefined) data.status = status;
  if (runId !== undefined) data.runId = runId || null;

  const shift = await prisma.shift.update({ where: { id: req.params.id }, data, include: shiftInclude });

  // Apply the edited visit fields to the matched future siblings. The date stays
  // per-occurrence, the patient/identity is fixed, and the carer is propagated
  // separately by the assign step — so only the visit's own details roll forward.
  if (siblingIds.length > 0) {
    const sibData: Record<string, unknown> = {};
    if (startTime !== undefined) sibData.startTime = startTime;
    if (endTime !== undefined) sibData.endTime = endTime;
    if (visitName !== undefined) sibData.visitName = visitName || null;
    if (cover !== undefined) sibData.cover = Number(cover) || 1;
    if (role !== undefined) sibData.role = role;
    if (notes !== undefined) sibData.notes = notes;
    if (givesMedication !== undefined) sibData.givesMedication = !!givesMedication;
    if (timeCritical !== undefined) sibData.timeCritical = timeCritical === null ? null : !!timeCritical;
    if (runId !== undefined) sibData.runId = runId || null;
    if (Object.keys(sibData).length > 0) {
      await prisma.shift.updateMany({ where: { id: { in: siblingIds } }, data: sibData });
    }
  }

  if (shift.userId) {
    const notification = await prisma.notification.create({
      data: {
        userId: shift.userId,
        type: 'SHIFT_UPDATED',
        title: 'Shift Updated',
        message: `Your shift on ${new Date(shift.date).toDateString()} has been updated`,
        data: JSON.stringify({ shiftId: shift.id }),
      },
    });
    emitToUser(shift.userId, 'notification', notification);
  }

  if (before) {
    const beforeIds = [before.userId, ...before.coverCarers.map((c) => c.id)].filter(Boolean) as string[];
    const afterIds = [shift.userId, ...shift.coverCarers.map((c) => c.id)].filter(Boolean) as string[];
    const removedIds = beforeIds.filter((id) => !afterIds.includes(id));
    await notifyCarersRemoved(removedIds.map((carerId) => ({ carerId, shift })));
  }

  res.json(shift);
}

// Build the cancellation billing fields from a request (query for DELETE, body
// for bulk POST). Non-chargeable by default so nothing bills by accident.
function cancelBillingData(src: Record<string, unknown>): {
  status: string; cancelledAt: Date; cancelBillable: boolean;
  cancelChargeType: string | null; cancelChargePercent: number | null;
  cancelChargeAmount: number | null; cancelReason: string | null;
} {
  const billable = src.billable === true || src.billable === '1' || src.billable === 'true';
  const rawType = String(src.chargeType || 'FULL').toUpperCase();
  const chargeType = billable ? (['FULL', 'PERCENT', 'CUSTOM'].includes(rawType) ? rawType : 'FULL') : null;
  const reason = src.reason != null ? String(src.reason).trim() : '';
  return {
    status: 'CANCELLED',
    cancelledAt: new Date(),
    cancelBillable: billable,
    cancelChargeType: chargeType,
    cancelChargePercent: chargeType === 'PERCENT' ? Number(src.chargePercent) || 0 : null,
    cancelChargeAmount: chargeType === 'CUSTOM' ? Number(src.chargeAmount) || 0 : null,
    cancelReason: reason || null,
  };
}

export async function deleteShift(req: AuthRequest, res: Response) {
  // scope: 'one' (default) | 'future' (this + later in series) | 'days' (matching weekdays from this date)
  const scope = String(req.query.scope || 'one');
  const days = String(req.query.days || '')
    .split(',')
    .filter(Boolean)
    .map(Number);
  // Optional end date for the "certain weekdays" scope — blank means onward.
  const until = req.query.until ? new Date(`${String(req.query.until)}T23:59:59`) : null;

  const shift = await prisma.shift.findUnique({ where: { id: req.params.id } });
  if (!shift) return res.status(404).json({ error: 'Shift not found' });
  if (!(await shiftInScope(req.user, shift))) return res.status(404).json({ error: 'Shift not found' });

  let idsToCancel: string[] = [shift.id];

  if (shift.seriesId && scope !== 'one') {
    const laterInSeries = await prisma.shift.findMany({
      where: { seriesId: shift.seriesId, date: { gte: shift.date }, status: { not: 'CANCELLED' } },
      select: { id: true, date: true },
    });
    if (scope === 'future') {
      idsToCancel = laterInSeries.map((s) => s.id);
    } else if (scope === 'days') {
      idsToCancel = laterInSeries
        .filter((s) => days.includes(new Date(s.date).getDay()) && (!until || new Date(s.date) <= until))
        .map((s) => s.id);
    }
  }

  // Readable label for the audit trail: client name + this shift's date.
  const auditSu = shift.serviceUserId
    ? await prisma.serviceUser.findUnique({ where: { id: shift.serviceUserId }, select: { firstName: true, lastName: true } })
    : null;
  const auditWho = auditSu ? `${auditSu.firstName} ${auditSu.lastName}` : 'Visit';
  const auditCount = idsToCancel.length;
  const auditTarget = `${auditWho} · ${new Date(shift.date).toDateString()}${shift.startTime ? ` ${shift.startTime}` : ''}`;
  const auditScope = auditCount > 1 ? ` · ${auditCount} visits (${scope})` : '';

  // Hard delete (?hard=1): the shift was created in error and should be removed
  // entirely — distinct from cancelling, which keeps a CANCELLED record for
  // audit/billing. Refuse if it's already invoiced; that must be cancelled.
  const hard = req.query.hard === '1' || req.query.hard === 'true';
  if (hard) {
    const billed = await prisma.invoiceLine.count({ where: { sourceShiftId: { in: idsToCancel } } });
    if (billed > 0) {
      return res.status(400).json({ error: 'One or more of these visits are already on an invoice — cancel them instead of deleting.' });
    }
    // A visit somebody CLOCKED INTO is not a rota mistake, it is a record of
    // care delivered and hours worked. Deleting it would take the carer's pay
    // and the evidence that the person was visited with it, and neither is
    // ours to remove on a tidy-up. Cancelling keeps the record and marks what
    // happened, which is what that case wants.
    const worked = await prisma.clockRecord.count({ where: { shiftId: { in: idsToCancel } } });
    if (worked > 0) {
      return res.status(400).json({
        error: 'A carer has already clocked into one or more of these visits, so they are a record of care given. Cancel them instead of deleting.',
      });
    }
    // Snapshot the full visit rows (scalars + cover carers) BEFORE deleting, so
    // the delete can be undone from the audit log by re-creating them verbatim.
    const toRestore = await prisma.shift.findMany({
      where: { id: { in: idsToCancel } },
      include: { coverCarers: { select: { id: true } } },
    });
    const undoShifts = toRestore.map((s) => ({
      id: s.id, userId: s.userId, serviceUserId: s.serviceUserId, runId: s.runId,
      seriesId: s.seriesId, seriesPermanent: s.seriesPermanent,
      date: s.date, startTime: s.startTime, endTime: s.endTime, visitName: s.visitName,
      cover: s.cover, role: s.role, notes: s.notes, givesMedication: s.givesMedication,
      ecmNote: s.ecmNote, status: s.status,
      cancelBillable: s.cancelBillable, cancelChargeType: s.cancelChargeType,
      cancelChargePercent: s.cancelChargePercent, cancelChargeAmount: s.cancelChargeAmount,
      cancelReason: s.cancelReason, cancelledAt: s.cancelledAt, published: s.published,
      coverCarerIds: s.coverCarers.map((c) => c.id),
    }));

    // Take the visit's own records with it. Nobody clocked in (guarded above),
    // so anything written against it is a draft or a mistake, and leaving it
    // behind with shiftId NULL is worse than removing it: an orphaned log
    // belongs to no visit anybody can open, and an orphaned clock record still
    // counts towards somebody's hours.
    //
    // Incidents and financial transactions are deliberately NOT removed. They
    // reference a visit but do not belong to it - an accident still happened,
    // and money still moved, whatever became of the rota entry. Those keep the
    // existing SetNull and simply lose the link.
    const [logs, support, charts] = await prisma.$transaction([
      prisma.callLog.deleteMany({ where: { shiftId: { in: idsToCancel } } }),
      prisma.supportLogEntry.deleteMany({ where: { shiftId: { in: idsToCancel } } }),
      prisma.careChartEntry.deleteMany({ where: { shiftId: { in: idsToCancel } } }),
    ]);
    const removed = logs.count + support.count + charts.count;
    // Reminder rows have no FK, so clear them explicitly. Handovers and
    // resident slots cascade.
    await prisma.shiftReminder.deleteMany({ where: { shiftId: { in: idsToCancel } } });
    await prisma.shift.deleteMany({ where: { id: { in: idsToCancel } } });
    if (shift.seriesId && scope === 'future') {
      await prisma.shift.updateMany({ where: { seriesId: shift.seriesId }, data: { seriesPermanent: false } });
    }
    if (shift.userId) {
      const count = idsToCancel.length;
      const message = count > 1 ? `${count} of your shifts have been removed` : `Your shift on ${new Date(shift.date).toDateString()} has been removed`;
      const notification = await prisma.notification.create({
        data: { userId: shift.userId, type: 'SHIFT_REMOVED', title: count > 1 ? 'Shifts Removed' : 'Shift Removed', message, data: JSON.stringify({ shiftId: shift.id }) },
      });
      emitToUser(shift.userId, 'notification', notification);
      await sendPushToUser(shift.userId, { title: notification.title, body: message });
    }
    await logAudit(
      req,
      'SHIFT_DELETED',
      auditTarget,
      `Visit deleted${auditScope}${removed ? ` · ${removed} attached record(s) removed with it` : ''}`,
      { shifts: undoShifts },
    );
    return res.json({ message: 'Deleted', count: idsToCancel.length, deleted: true });
  }

  // Snapshot each visit's pre-cancel status + billing fields BEFORE cancelling,
  // so the cancel can be undone from the audit log (restore the exact prior
  // values). Only these fields change, so they're all we need.
  const beforeCancel = await prisma.shift.findMany({
    where: { id: { in: idsToCancel } },
    select: {
      id: true, date: true, status: true, cancelledAt: true, cancelBillable: true,
      cancelChargeType: true, cancelChargePercent: true, cancelChargeAmount: true, cancelReason: true,
    },
  });

  await prisma.shift.updateMany({ where: { id: { in: idsToCancel } }, data: cancelBillingData(req.query as Record<string, unknown>) });

  // Cancelling the rest of a recurring series ends it — stop the permanent
  // top-up so it doesn't regenerate the future occurrences we just removed.
  if (shift.seriesId && scope === 'future') {
    await prisma.shift.updateMany({ where: { seriesId: shift.seriesId }, data: { seriesPermanent: false } });
  }

  if (shift.userId) {
    const count = idsToCancel.length;
    const notification = await prisma.notification.create({
      data: {
        userId: shift.userId,
        type: 'SHIFT_CANCELLED',
        title: count > 1 ? 'Shifts Cancelled' : 'Shift Cancelled',
        message:
          count > 1
            ? `${count} of your shifts have been cancelled`
            : `Your shift on ${new Date(shift.date).toDateString()} has been cancelled`,
        data: JSON.stringify({ shiftId: shift.id }),
      },
    });
    emitToUser(shift.userId, 'notification', notification);
  }

  const chargeable = req.query.billable === '1' || req.query.billable === 'true';
  await logAudit(req, 'SHIFT_CANCELLED', auditTarget, `Visit cancelled${auditScope}${chargeable ? ' · chargeable' : ''}`, { cancels: beforeCancel });

  res.json({ message: 'Cancelled', count: idsToCancel.length });
}

// Set the resident slots on a house shift: which residents need how many
// carers, and who is filling each.
//
// Replaces the whole set rather than patching rows, because the office edits
// this as one picture ("A needs 2, B needs 1, Sara and Tom on A, Jo on B").
// Diffing rows one at a time would let a half-applied edit leave a house with
// the wrong ratio, which is the one thing this table exists to get right.
//
// scope: 'one' (default) | 'future' | 'days' — same meanings as assignShiftCarer,
// so changing a house's staffing for the rest of a series is one action.
export async function setResidentSlots(req: AuthRequest, res: Response) {
  const { slots, scope, days, fromDate, toDate } = req.body as {
    slots?: unknown; scope?: string; days?: number[]; fromDate?: string; toDate?: string;
  };

  const shift = await prisma.shift.findUnique({ where: { id: req.params.id } });
  if (!shift) return res.status(404).json({ error: 'Shift not found' });
  if (!isHouseShift(shift)) {
    return res.status(400).json({ error: 'This visit is for one client, not a house' });
  }
  if (isScoped(req.user) && !req.user!.siteIds!.includes(shift.siteId!)) {
    return res.status(404).json({ error: 'Shift not found' });
  }

  const checked = await validateSlots(shift.siteId!, slots);
  if ('error' in checked) return res.status(400).json({ error: checked.error });
  const slotInputs = checked.ok;

  const dayList = Array.isArray(days) ? days.map(Number) : [];
  let ids: string[] = [shift.id];
  if (scope && scope !== 'one') {
    ids = await resolveVisitShiftIds(shift, scope, dayList, fromDate, toDate);
  }

  await prisma.shiftResidentSlot.deleteMany({ where: { shiftId: { in: ids } } });
  const rows = ids.flatMap((sid) =>
    slotInputs.map((sl) => ({
      id: randomUUID(),
      companyId: req.user!.companyId,
      shiftId: sid,
      serviceUserId: sl.serviceUserId,
      userId: sl.userId,
      startTime: sl.startTime ?? null,
      endTime: sl.endTime ?? null,
    })),
  );
  const CHUNK = 500;
  for (let i = 0; i < rows.length; i += CHUNK) {
    await prisma.shiftResidentSlot.createMany({ data: rows.slice(i, i + CHUNK) });
  }
  // `cover` mirrors the slot count so everything reading it — coverage tiles,
  // "needs staff", the carer app's head count — keeps working unchanged.
  await prisma.shift.updateMany({ where: { id: { in: ids } }, data: { cover: houseCover(slotInputs) } });

  await logAudit(req, 'SHIFT_SLOTS_SET', shift.visitName || 'House visit', `${slotInputs.length} carer slot(s) across ${ids.length} visit(s)`);
  if (req.user!.companyId) emitToCompany(req.user!.companyId, 'data:changed', { resource: '/api/shifts' });

  const updated = await prisma.shift.findUnique({ where: { id: shift.id }, include: shiftInclude });
  res.json({ message: 'Saved', count: ids.length, shift: updated });
}

// Assign (or clear) a carer across a recurring series.
// scope: 'one' (default) | 'future' (this + later in series) | 'days' (matching weekdays from this date)
export async function assignShiftCarer(req: AuthRequest, res: Response) {
  const { userId, coverCarerIds, scope, days, fromDate, toDate } = req.body as { userId?: string; coverCarerIds?: string[]; scope?: string; days?: number[]; fromDate?: string; toDate?: string };
  const dayList = Array.isArray(days) ? days.map(Number) : [];

  const shift = await prisma.shift.findUnique({ where: { id: req.params.id } });
  if (!shift) return res.status(404).json({ error: 'Shift not found' });
  if (!(await shiftInScope(req.user, shift))) return res.status(404).json({ error: 'Shift not found' });

  const t0 = Date.now();
  let ids: string[] = [shift.id];
  if (scope && scope !== 'one') {
    ids = await resolveVisitShiftIds(shift, scope, dayList, fromDate, toDate);
  }

  // Capture who's assigned on each touched shift before reassigning, so we
  // can tell afterwards who got dropped and notify them individually —
  // different shifts in the series can have had different carers.
  const beforeShifts = await prisma.shift.findMany({
    where: { id: { in: ids } },
    include: { coverCarers: { select: { id: true } } },
  });

  // Assign the primary carer to every matching shift in one query. This is the
  // hot path when assigning to many future shifts (e.g. "certain weekdays") —
  // updating them one-by-one in a transaction made saving take seconds.
  await prisma.shift.updateMany({ where: { id: { in: ids } }, data: { userId: userId || null } });

  const connectSet = Array.isArray(coverCarerIds) ? coverCarerIds.filter(Boolean).map((id) => ({ id })) : null;

  // Set the OPENED shift's cover carers synchronously so the edited call is
  // fully saved by the time we respond.
  if (connectSet && connectSet.length > 0) {
    await applyCoverCarersChunked([shift.id], { coverCarers: { set: connectSet } });
  }

  // Before-state of every touched shift, so the client can offer a one-click
  // Undo (e.g. after unassigning "all future" by mistake). Restored verbatim.
  const undoShifts = beforeShifts.map((s) => ({ id: s.id, userId: s.userId ?? null, coverCarerIds: s.coverCarers.map((c) => c.id) }));

  // Respond as soon as the assignment (and the opened shift's cover) is saved.
  if (ids.length > 20) console.log(`[shift] assignCarer scope=${scope} count=${ids.length} cover=${!!(connectSet && connectSet.length)} primary-ms=${Date.now() - t0}`);
  res.json({ message: 'Assigned', count: ids.length, undo: { shifts: undoShifts } });

  // Fan the cover carers (a per-shift many-to-many that can't be done in a
  // single query) out to the REST of the series in the background, so a large
  // double/triple-cover "all future" assignment can't hold the request open
  // past the gateway timeout. Every session refetches when it finishes via the
  // data:changed broadcast, so the true state always reconciles. Re-wrap in the
  // tenant context so the background writes stay company-scoped.
  const siblingIds = ids.filter((sid) => sid !== shift.id);
  const companyId = req.user!.companyId;
  const runFanout = () =>
    (async () => {
      if (connectSet && connectSet.length > 0) {
        if (siblingIds.length > 0) await applyCoverCarersChunked(siblingIds, { coverCarers: { set: connectSet } });
      } else if (connectSet) {
        // Explicitly clearing cover — only touch shifts that currently have any.
        const withCover = beforeShifts.filter((s) => s.coverCarers.length > 0).map((s) => s.id);
        if (withCover.length > 0) await applyCoverCarersChunked(withCover, { coverCarers: { set: [] } });
      }

      const removals = beforeShifts.flatMap((s) => {
        const beforeIds = [s.userId, ...s.coverCarers.map((c) => c.id)].filter(Boolean) as string[];
        const afterCoverIds = Array.isArray(coverCarerIds) ? coverCarerIds.filter(Boolean) : s.coverCarers.map((c) => c.id);
        const afterIds = [userId, ...afterCoverIds].filter(Boolean) as string[];
        return beforeIds.filter((id) => !afterIds.includes(id)).map((carerId) => ({ carerId, shift: s }));
      });
      await notifyCarersRemoved(removals);

      if (userId) {
        const count = ids.length;
        const notification = await prisma.notification.create({
          data: {
            userId,
            type: 'SHIFT_ASSIGNED',
            title: count > 1 ? 'Shifts Assigned' : 'Shift Assigned',
            message: count > 1
              ? `You have been assigned to ${count} shifts`
              : `You have been assigned to the shift on ${new Date(shift.date).toDateString()}`,
            data: JSON.stringify({ shiftId: shift.id }),
          },
        });
        emitToUser(userId, 'notification', notification);
      }
      if (ids.length > 20) console.log(`[shift] assignCarer fan-out done count=${ids.length} total-ms=${Date.now() - t0}`);
    })()
      .then(() => { if (companyId) emitToCompany(companyId, 'data:changed', { resource: '/api/shifts' }); })
      .catch((e) => console.error('assignCarer background fan-out failed:', e));

  if (companyId) runWithCompany(companyId, runFanout); else runFanout();
}

// Undo an assignment change: put each shift's primary + cover carers back to the
// exact before-state returned by the assign call. Used by the "Undo" button on
// the schedule after a bulk assign/unassign.
export async function restoreShiftAssignments(req: AuthRequest, res: Response) {
  const { shifts } = req.body as { shifts?: { id: string; userId: string | null; coverCarerIds: string[] }[] };
  if (!Array.isArray(shifts) || shifts.length === 0) return res.status(400).json({ error: 'shifts array required' });

  // Only touch shifts in the caller's scope (tenant + site).
  const found = await prisma.shift.findMany({
    where: { id: { in: shifts.map((s) => s.id) } },
    select: { id: true, serviceUserId: true },
  });
  const inScope = new Set<string>();
  for (const f of found) {
    if (await serviceUserInScope(req.user, f.serviceUserId)) inScope.add(f.id);
  }
  const targets = shifts.filter((s) => inScope.has(s.id));
  if (targets.length === 0) return res.status(404).json({ error: 'No matching shifts' });

  // Restore the primary carer, grouped by userId so it's a few updateMany calls.
  const byUser = new Map<string | null, string[]>();
  for (const s of targets) {
    const k = s.userId ?? null;
    (byUser.get(k) ?? byUser.set(k, []).get(k)!).push(s.id);
  }
  for (const [uid, sids] of byUser) {
    await prisma.shift.updateMany({ where: { id: { in: sids } }, data: { userId: uid } });
  }
  // Restore cover carers, grouped by identical cover sets to chunk the m2m writes.
  const byCover = new Map<string, string[]>();
  for (const s of targets) {
    const key = [...s.coverCarerIds].sort().join(',');
    (byCover.get(key) ?? byCover.set(key, []).get(key)!).push(s.id);
  }
  for (const [key, sids] of byCover) {
    const cover = key ? key.split(',').map((id) => ({ id })) : [];
    await applyCoverCarersChunked(sids, { coverCarers: { set: cover } });
  }

  await logAudit(req, 'SHIFT_ASSIGNMENT_RESTORED', `${targets.length} visit${targets.length > 1 ? 's' : ''}`, 'Undo assignment change');
  if (req.user!.companyId) emitToCompany(req.user!.companyId, 'data:changed', { resource: '/api/shifts' });
  res.json({ message: 'Restored', count: targets.length });
}

// Cancel many shifts at once (e.g. everything currently shown on the schedule).
export async function cancelBulkShifts(req: AuthRequest, res: Response) {
  const { ids } = req.body as { ids?: string[] };
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids array required' });
  }

  const result = await prisma.shift.updateMany({
    where: { id: { in: ids }, status: { not: 'CANCELLED' }, ...shiftScopeWhere(req.user) },
    data: cancelBillingData(req.body as Record<string, unknown>),
  });

  if (result.count > 0) {
    await logAudit(req, 'SHIFTS_CANCELLED_BULK', `${result.count} visit${result.count > 1 ? 's' : ''}`, 'Bulk cancel');
  }
  res.json({ message: 'Cancelled', count: result.count });
}

// What may be published. Publishing used to require FULL assignment, which
// meant a carer already named on a double-up could not see it until the second
// carer was found — so nobody could plan their week while the office was still
// filling slots, which on a 94-visit week is most of it.
//
// Now one assigned carer is enough, and the carer app marks a short-staffed
// visit in amber ("another carer still needed") so a half-covered double-up is
// never mistaken for a staffed one. That distinction matters: a carer who
// assumes the second person is coming might attempt a two-person task alone.
//
// A shift with NO carers stays unpublishable. It would be invisible anyway
// (carers only see their own visits), and leaving it draft keeps the publish
// step meaningful for whoever is assigned later.
function isPublishable(shift: {
  userId: string | null;
  cover: number;
  coverCarers: unknown[];
  siteId?: string | null;
  residentSlots?: { userId: string | null }[];
}): boolean {
  // On a house shift the slots are the assignment, so "somebody is on it"
  // means at least one slot is filled.
  if (isHouseShift(shift)) return (shift.residentSlots ?? []).some((sl) => !!sl.userId);
  return !!shift.userId || shift.coverCarers.length > 0;
}

type NotifiableShift = { id: string; date: Date; startTime: string; endTime: string; visitName: string | null };

function singleShiftLine(shift: NotifiableShift): string {
  return `${shift.visitName || 'A call'} on ${new Date(shift.date).toDateString()}, ${shift.startTime}–${shift.endTime}`;
}

// Tell carers they've been taken off shifts they were previously assigned
// to — same in-app + push pairing as the other shift notifications, so it
// disappearing from their rota doesn't happen silently. Takes a flat list
// of (carer, shift) pairs and collapses everything for the same carer into
// one notification, so e.g. reassigning a whole recurring series doesn't
// fire a separate notification per shift.
async function notifyCarersRemoved(removals: { carerId: string; shift: NotifiableShift }[]) {
  const byCarer = new Map<string, NotifiableShift[]>();
  for (const { carerId, shift } of removals) {
    if (!byCarer.has(carerId)) byCarer.set(carerId, []);
    byCarer.get(carerId)!.push(shift);
  }

  await Promise.all(
    [...byCarer.entries()].map(async ([carerId, shifts]) => {
      const message =
        shifts.length > 1
          ? `You've been removed from ${shifts.length} shifts on your rota`
          : `You've been removed from ${singleShiftLine(shifts[0])}`;
      const notification = await prisma.notification.create({
        data: {
          userId: carerId,
          type: 'SHIFT_REMOVED',
          title: 'Removed from Shift',
          message,
          data: JSON.stringify({ shiftIds: shifts.map((s) => s.id) }),
        },
      });
      emitToUser(carerId, 'notification', notification);
      await sendPushToUser(carerId, { title: 'Removed from Shift', body: message });
    })
  );
}

// Tell carers their newly-published shifts are now live on their rota — an
// in-app notification plus a push so they see it even with the app closed.
// Takes every shift published in one action and collapses everything for
// the same carer into a single notification, so publishing a whole batch
// of calls (e.g. "Publish All Shown") doesn't fire one notification per
// shift per carer.
async function notifyShiftsPublished(
  shifts: (NotifiableShift & {
    userId: string | null;
    coverCarers: { id: string }[];
    residentSlots?: { userId: string | null }[];
  })[],
  customMessage?: string,
) {
  const byCarer = new Map<string, NotifiableShift[]>();
  for (const shift of shifts) {
    // On a house shift nobody is in userId/coverCarers — the carers are in the
    // resident slots — so without these the people actually working it would
    // never be told it had been published.
    const carerIds = [
      shift.userId,
      ...shift.coverCarers.map((c) => c.id),
      ...(shift.residentSlots ?? []).map((sl) => sl.userId),
    ].filter(Boolean) as string[];
    // One carer can hold two slots in the same house (both of A's, say), so
    // don't push the same shift at them twice.
    for (const carerId of [...new Set(carerIds)]) {
      if (!byCarer.has(carerId)) byCarer.set(carerId, []);
      byCarer.get(carerId)!.push(shift);
    }
  }

  await Promise.all(
    [...byCarer.entries()].map(async ([carerId, carerShifts]) => {
      const base =
        carerShifts.length > 1
          ? `${carerShifts.length} new shifts have been added to your rota`
          : `${singleShiftLine(carerShifts[0])} has been added to your rota`;
      const message = customMessage ? `${base}\n\n${customMessage}` : base;
      const title = carerShifts.length > 1 ? 'New Shifts on Your Rota' : 'New Shift on Your Rota';
      const notification = await prisma.notification.create({
        data: {
          userId: carerId,
          type: 'SHIFT_PUBLISHED',
          title,
          message,
          data: JSON.stringify({ shiftIds: carerShifts.map((s) => s.id) }),
        },
      });
      emitToUser(carerId, 'notification', notification);
      await sendPushToUser(carerId, {
        title,
        body: message,
        url: carerShifts.length === 1 ? `/call/${carerShifts[0].id}` : '/rota',
      });
    })
  );
}

// Optionally tell the office (admins + managers) that a batch was published —
// a single summary each, with any custom message the publisher added.
async function notifyManagersPublished(count: number, customMessage?: string) {
  const managers = await prisma.user.findMany({
    where: { role: { in: [Role.ADMIN, Role.MANAGER] }, active: true },
    select: { id: true },
  });
  const base = `${count} shift${count === 1 ? '' : 's'} published to the rota`;
  const message = customMessage ? `${base}\n\n${customMessage}` : base;
  await Promise.all(
    managers.map(async (m) => {
      const notification = await prisma.notification.create({
        data: { userId: m.id, type: 'SHIFT_PUBLISHED', title: 'Schedule Published', message, data: '{}' },
      });
      emitToUser(m.id, 'notification', notification);
      await sendPushToUser(m.id, { title: 'Schedule Published', body: message, url: '/schedule' });
    }),
  );
}

// Publish a single draft shift, making it visible to its assigned carer.
export async function publishShift(req: AuthRequest, res: Response) {
  const shift = await prisma.shift.findUnique({
    where: { id: req.params.id },
    include: { coverCarers: { select: { id: true } }, residentSlots: { select: { userId: true } } },
  });
  if (!shift) return res.status(404).json({ error: 'Shift not found' });
  if (!isPublishable(shift)) {
    return res.status(400).json({ error: 'Assign at least one carer before publishing this call' });
  }

  const updated = await prisma.shift.update({
    where: { id: req.params.id },
    data: { published: true },
    include: shiftInclude,
  });
  await notifyShiftsPublished([updated]);
  res.json(updated);
}

// Publish many shifts at once (e.g. everything currently shown on the schedule).
// Shifts with no carer at all are silently skipped rather than erroring, since
// this is meant for "publish everything ready" bulk actions.
export async function publishBulkShifts(req: AuthRequest, res: Response) {
  // notify: 'none' (publish silently) | 'carers' (default) | 'all' (carers +
  // office). message: an optional custom line added to each notification.
  const { ids, notify, message } = req.body as { ids?: string[]; notify?: string; message?: string };
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids array required' });
  }
  const notifyMode = notify === 'none' || notify === 'all' ? notify : 'carers';
  const customMessage = typeof message === 'string' && message.trim() ? message.trim().slice(0, 500) : undefined;

  const candidates = await prisma.shift.findMany({
    where: { id: { in: ids }, published: false, ...shiftScopeWhere(req.user) },
    include: { coverCarers: { select: { id: true } }, residentSlots: { select: { userId: true } } },
  });
  const publishable = candidates.filter(isPublishable);
  const publishableIds = publishable.map((s) => s.id);
  const skipped = candidates.length - publishableIds.length;

  const result = publishableIds.length
    ? await prisma.shift.updateMany({ where: { id: { in: publishableIds } }, data: { published: true } })
    : { count: 0 };

  // Respond as soon as the shifts are published. Fan-out of in-app + push
  // notifications (a network round-trip per carer subscription) runs in the
  // background so a big "publish all" doesn't leave the button spinning —
  // carers' apps already refetch live via the data:changed broadcast. Re-wrap
  // in the tenant context so the background Prisma writes stay company-scoped.
  if (publishable.length && notifyMode !== 'none') {
    const companyId = req.user!.companyId;
    const run = () =>
      (async () => {
        await notifyShiftsPublished(publishable, customMessage);
        if (notifyMode === 'all') await notifyManagersPublished(publishable.length, customMessage);
      })().catch((e) => console.error('Publish notifications failed:', e));
    if (companyId) runWithCompany(companyId, run); else run();
  }

  if (result.count > 0) {
    const details = skipped > 0 ? `${skipped} skipped (not fully staffed)` : undefined;
    await logAudit(req, 'SHIFTS_PUBLISHED_BULK', `${result.count} visit${result.count > 1 ? 's' : ''}`, details);
  }
  res.json({ message: 'Published', count: result.count, skipped });
}

export async function bulkCreateShifts(req: AuthRequest, res: Response) {
  const { shifts } = req.body as { shifts: Array<{ userId: string; date: string; startTime: string; endTime: string; role?: string; notes?: string }> };
  if (!Array.isArray(shifts) || shifts.length === 0) {
    return res.status(400).json({ error: 'shifts array required' });
  }

  const created = await prisma.$transaction(
    shifts.map((s) =>
      prisma.shift.create({
        data: {
          userId: s.userId,
          date: new Date(s.date),
          startTime: s.startTime,
          endTime: s.endTime,
          role: s.role || null,
          notes: s.notes || null,
          published: false,
        },
        include: shiftInclude,
      })
    )
  );

  res.status(201).json(created);
}

// POST /api/shifts/:id/extend-series — lengthen a recurring visit.
//
// A care package gets extended all the time: a week of visits becomes three
// because a discharge was put back. Until now the office had to add every one
// of those visits by hand, which is slow and, worse, easy to get subtly wrong
// - a missed day, a different time, a carer who was on the first week but not
// the rest.
//
// The recurrence is inferred from the visits that already exist, so this
// continues the pattern the series is actually running rather than asking
// anyone to restate it. Shared with the permanent top-up job, so an extended
// series is built exactly like a topped-up one.
export async function extendSeries(req: AuthRequest, res: Response) {
  const shift = await prisma.shift.findUnique({
    where: { id: req.params.id },
    select: {
      id: true, seriesId: true, serviceUserId: true, visitName: true,
      serviceUser: { select: { firstName: true, lastName: true, status: true } },
    },
  });
  if (!shift) return res.status(404).json({ error: 'Shift not found' });
  if (!(await shiftInScope(req.user, shift))) {
    return res.status(404).json({ error: 'Shift not found' });
  }
  if (!shift.seriesId) {
    return res.status(400).json({ error: 'This visit is not part of a recurring series.' });
  }
  if (shift.serviceUser?.status === 'DECEASED' || shift.serviceUser?.status === 'DISCHARGED') {
    return res.status(400).json({ error: 'This client is no longer receiving care, so their visits cannot be extended.' });
  }

  const raw = String((req.body as { until?: unknown })?.until ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return res.status(400).json({ error: 'A date to extend to is required.' });
  }
  const [y, m, d] = raw.split('-').map(Number);
  // Noon-anchored, matching how shift dates are stored, so a timezone offset
  // can never shunt the last day onto the wrong date.
  const target = new Date(y, m - 1, d, 12, 0, 0);
  if (isNaN(target.getTime())) return res.status(400).json({ error: 'That date is not valid.' });

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0);
  if (target <= today) {
    return res.status(400).json({ error: 'Pick a date in the future to extend to.' });
  }
  // A cap, so a mistyped year cannot fill the rota with thousands of visits
  // that then have to be found and removed one by one.
  const maxTarget = new Date(today.getFullYear() + 2, today.getMonth(), today.getDate(), 12, 0, 0);
  if (target > maxTarget) {
    return res.status(400).json({ error: 'Visits can only be extended up to two years ahead.' });
  }

  const inRespite = await loadRespiteLookup(prisma, today);
  const result = await growSeries(prisma, {
    seriesId: shift.seriesId,
    target,
    // A fixed extension, not an open-ended one: it must not make the daily
    // top-up adopt this series and keep generating past the date asked for.
    permanent: false,
    inRespite,
  });

  if (result.created === 0) {
    const why =
      result.reason === 'already-covered'
        ? 'These visits already run to that date.'
        : result.reason === 'all-respite'
        ? 'Every new visit would fall inside a respite period, so none were added.'
        : 'No visits could be added.';
    return res.json({ created: 0, message: why });
  }

  const patient = shift.serviceUser
    ? `${shift.serviceUser.firstName} ${shift.serviceUser.lastName}`
    : 'Visit';
  await logAudit(
    req,
    'SHIFT_SERIES_EXTENDED',
    `${patient} · ${shift.visitName || 'Call'}`,
    `Recurring visit extended to ${raw} — ${result.created} visit${result.created === 1 ? '' : 's'} added`,
  );

  if (req.user!.companyId) emitToCompany(req.user!.companyId, 'data:changed', { resource: '/api/shifts' });
  res.json({ created: result.created, until: raw });
}

import { Response } from 'express';
import { carerIsOnShift, carerShiftsOr, assignmentSelect } from '../lib/shiftAssignment';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth';
import { Role } from '../constants';
import { relatedStaffScopeWhere } from '../lib/scope';
import { logAudit } from '../lib/audit';
import { clientTime } from '../lib/clientTime';
import { ownerShiftIdForDose } from '../lib/doseOwnership';
import { doseSpacing, spacingNote } from '../lib/doseSpacing';
import { isMedDueOn } from '../lib/medSchedule';
import { capabilitiesFor } from '../middleware/permissions';

// The logged-in carer's calls for a given day (default today), ordered by visit time.
// Includes calls where they are the primary carer or an additional cover carer.
export async function myCalls(req: AuthRequest, res: Response) {
  const dateStr = (req.query.date as string) || new Date().toISOString().slice(0, 10);
  const [y, m, d] = dateStr.split('-').map(Number);
  const dayStart = new Date(y, m - 1, d, 0, 0, 0);
  const dayEnd = new Date(y, m - 1, d, 23, 59, 59);
  // Yesterday is pulled in too, then filtered below, so a night call that is
  // still running can appear on today's list. Widening the query is the only
  // way to reach it: whether it is still running depends on comparing its end
  // time with the clock, which is not something the database can answer here.
  const prevStart = new Date(y, m - 1, d - 1, 0, 0, 0);
  const now = new Date();
  const askingAboutToday =
    now.getFullYear() === dayStart.getFullYear() &&
    now.getMonth() === dayStart.getMonth() &&
    now.getDate() === dayStart.getDate();

  const calls = await prisma.shift.findMany({
    where: {
      status: { not: 'CANCELLED' },
      published: true,
      // Must be one of the carer's own calls…
      AND: [
        { OR: carerShiftsOr(req.user!.id) },
        // …and either falls on the requested day, OR the carer is still clocked
        // into it (open clock record). The second clause keeps an overnight shift
        // (e.g. 19:00–07:00 dated yesterday) visible past midnight so the carer
        // can always reach it to clock out — otherwise it vanishes at 00:00 while
        // the clock-out is still pending.
        {
          OR: [
            { date: { gte: prevStart, lte: dayEnd } },
            { clockRecords: { some: { userId: req.user!.id, clockOut: null } } },
          ],
        },
      ],
    },
    include: {
      serviceUser: { select: { id: true, firstName: true, lastName: true, address: true, postcode: true, timeCritical: true } },
      run: { select: { id: true, name: true, color: true } },
      clockRecords: { where: { userId: req.user!.id }, select: { id: true, userId: true, clockIn: true, clockOut: true } },
      // Who else is on the call. Needed because the Today screen works out
      // whether a double-up is short-staffed, and without this list it counted
      // only the primary carer — so every properly staffed double-up was
      // flagged "1 of 2 carers, needs another". A false alarm on a safety
      // warning is worse than no warning: it teaches carers to ignore it.
      coverCarers: { select: { id: true, firstName: true, lastName: true } },
      // A Supported Living house visit is named after the house and carries its
      // carers in the resident slots, so Today needs both to label and count it.
      site: { select: { id: true, name: true, color: true, supportedLiving: true } },
      residentSlots: {
        select: {
          id: true,
          serviceUserId: true,
          userId: true,
          serviceUser: { select: { id: true, firstName: true, lastName: true } },
          user: { select: { id: true, firstName: true, lastName: true } },
        },
      },
    },
    orderBy: [{ startTime: 'asc' }],
  });

  // Keep yesterday out of today's list unless it has earned its place: the
  // carer is still clocked into it, or it is a night call that has not ended
  // yet. A support worker who forgot to clock in at 20:00 could otherwise only
  // reach their own shift through the Rota, because Today showed nothing.
  const mins = (hhmm: string) => {
    const [h, mm] = String(hhmm || '').split(':').map(Number);
    return (h || 0) * 60 + (mm || 0);
  };
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const visible = calls.filter((c: { date: Date; startTime: string; endTime: string; clockRecords?: { clockOut: Date | null }[] }) => {
    if (c.date >= dayStart && c.date <= dayEnd) return true;
    if ((c.clockRecords ?? []).some((r) => !r.clockOut)) return true;
    const overnight = mins(c.endTime) <= mins(c.startTime);
    return askingAboutToday && overnight && nowMins < mins(c.endTime);
  });
  res.json(visible);
}

// Medication doses due during a shift's call window, with their current status.
// `residentId` is only meaningful on a Supported Living house visit, which
// covers several residents and so has no single MAR chart of its own: the carer
// picks a resident and asks for that resident's doses. A 1:1 visit ignores it
// and uses its own client, exactly as before.
async function dueDosesForShift(shiftId: string | null, residentId?: string | null) {
  if (!shiftId) return [];
  const shift = await prisma.shift.findUnique({ where: { id: shiftId } });
  if (!shift) return [];
  // Whose chart this is. A house visit with no resident chosen has nothing to
  // show — deliberately empty rather than guessing at one of them.
  const subjectId = shift.siteId ? residentId || null : shift.serviceUserId;
  if (!subjectId) return [];
  // Personal-care-only visits don't administer medication — hide all doses
  // (scheduled and PRN) so they don't show to, or block, that carer.
  if ((shift as { givesMedication?: boolean }).givesMedication === false) return [];
  const meds = await prisma.medication.findMany({ where: { serviceUserId: subjectId, active: true } });
  const day = shift.date;
  // Overnight visits (e.g. 19:00–07:00) wrap past midnight, so the call window
  // is start→midnight→end. A plain start<=t<=end test is empty for those and
  // would drop every dose (why night-shift meds showed "none due").
  const overnight = shift.endTime < shift.startTime;

  // A dose's scheduled time is a nominal label (GP says "morning" = 08:00), but a
  // visit rarely lines up to the minute — a Morning Call might run 09:00–10:00.
  // A strict "time inside the window" test then drops the morning dose entirely,
  // so carers saw "no medication due". And when a client is visited only once but
  // has meds due later (tea/bed), those doses must still surface on that single
  // visit so the carer can PREPARE them / leave them out for self-administration.
  // So every scheduled dose is assigned to exactly one visit — the visit that
  // will handle it — using this rule:
  //   1. a visit whose window contains the dose time gives it live; else
  //   2. the nearest upcoming visit within grace gives it (slightly early/late); else
  //   3. the last visit BEFORE the dose prepares it (leave-out for later); else
  //   4. the first visit of the day gives it (a dose earlier than any visit).
  // Candidate visits that could own a dose: the same client's calls that day which
  // actually administer meds (exclude cancelled + personal-care-only).
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const lo = new Date(day); lo.setDate(lo.getDate() - 1);
  const hi = new Date(day); hi.setDate(hi.getDate() + 2);
  const targetKey = dayKey(day);
  // Every visit that could own one of this person's doses today: their own 1:1
  // calls, and any house visit covering them. Both have to be in the running or
  // a dose could be offered twice — once on the house visit and once on a 1:1.
  const candidates = (await prisma.shift.findMany({
    where: {
      date: { gte: lo, lt: hi },
      status: { not: 'CANCELLED' },
      OR: [
        { serviceUserId: subjectId },
        { residentSlots: { some: { serviceUserId: subjectId } } },
      ],
    },
    select: { id: true, startTime: true, endTime: true, date: true, givesMedication: true },
  })).filter((s) => dayKey(s.date) === targetKey && (s as { givesMedication?: boolean }).givesMedication !== false);
  // Does this shift own dose time t? (See ownerShiftIdForDose for the rule.)
  const ownsDose = (t: string): boolean => ownerShiftIdForDose(candidates, t) === shift.id;
  const visitYmd = day.toISOString().slice(0, 10);
  const out: Array<{
    medicationId: string; name: string; dose: string | null; route: string | null;
    isBlisterPack: boolean; packContents: string | null; time: string; prn: boolean;
    scheduledFor: string; status: string | null; recordedAt: string | null;
    minGapHours?: number | null; maxPer24h?: number | null;
    spacing?: {
      lastGivenAt: string | null; nextAllowedAt: string | null; tooSoon: boolean;
      givenInLast24h: number; capReached: boolean; note: string | null;
    } | null;
  }> = [];
  for (const med of meds) {
    // Respect a prescribed course window: a short-course med (e.g. a 10-day
    // antibiotic) only appears on visits within its start/end dates — it
    // auto-starts on the start date and auto-stops after the end date.
    const startYmd = med.startDate ? med.startDate.toISOString().slice(0, 10) : null;
    const endYmd = med.endDate ? med.endDate.toISOString().slice(0, 10) : null;
    if (startYmd && visitYmd < startYmd) continue;
    if (endYmd && visitYmd > endYmd) continue;

    // Schedule: a med only appears on visits on the days it's due — either its
    // weekday schedule (e.g. Mon+Thu; empty = every day) or an "every N days"
    // interval counted from its start date. Derived in UTC, matching visitYmd.
    if (!isMedDueOn(med, new Date(`${visitYmd}T00:00:00Z`))) continue;

    let times: string[] = [];
    try { times = JSON.parse(med.times || '[]'); } catch { times = []; }

    // PRN / as-required meds have no set time. Surface one entry per visit
    // (anchored to the visit start for a stable record key) so the carer can
    // record it when actually given. These DO block clock-out: "Not Required"
    // is an answer and takes one tap, a blank tells a reader nothing.
    if (times.length === 0) {
      const [h, mi] = (shift.startTime || '12:00').split(':').map(Number);
      const scheduledFor = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, mi, 0);
      const admin = await prisma.medAdministration.findUnique({
        where: { medicationId_scheduledFor: { medicationId: med.id, scheduledFor } },
      });
      // Where this medicine stands against its prescribed spacing right now.
      // Worked out here rather than in the app so the carer's phone and the
      // office cannot disagree about when the next dose is allowed — and so
      // an old app build cannot simply not know. See lib/doseSpacing.ts.
      const spacing = (med.minGapHours || med.maxPer24h)
        ? doseSpacing(
            { minGapHours: med.minGapHours, maxPer24h: med.maxPer24h },
            (await prisma.medAdministration.findMany({
              where: { medicationId: med.id, recordedAt: { gte: new Date(Date.now() - 48 * 3600_000) } },
              select: { status: true, recordedAt: true, user: { select: { firstName: true, lastName: true } } },
            })).map((a) => ({
              status: a.status,
              recordedAt: a.recordedAt,
              carerName: a.user ? `${a.user.firstName} ${a.user.lastName}` : null,
            })),
          )
        : null;

      out.push({
        medicationId: med.id, name: med.name, dose: med.dose, route: med.route,
        isBlisterPack: med.isBlisterPack, packContents: med.packContents,
        time: '', prn: true, scheduledFor: scheduledFor.toISOString(),
        status: admin?.status ?? null, recordedAt: admin?.recordedAt ? admin.recordedAt.toISOString() : null,
        minGapHours: med.minGapHours ?? null,
        maxPer24h: med.maxPer24h ?? null,
        spacing: spacing && {
          lastGivenAt: spacing.lastGivenAt ? spacing.lastGivenAt.toISOString() : null,
          nextAllowedAt: spacing.nextAllowedAt ? spacing.nextAllowedAt.toISOString() : null,
          tooSoon: spacing.tooSoon,
          givenInLast24h: spacing.givenInLast24h,
          capReached: spacing.capReached,
          note: spacingNote(spacing, { minGapHours: med.minGapHours, maxPer24h: med.maxPer24h }),
        },
      });
      continue;
    }

    for (const t of times) {
      // Show the dose if this visit owns it: inside its window, or the nearest
      // visit for an orphan dose that lands in no window (see ownsDose above).
      if (!ownsDose(t)) continue;
      const [h, mi] = t.split(':').map(Number);
      // On an overnight visit, a dose at/before the end time is after midnight,
      // so it belongs to the next calendar day.
      const dayOffset = overnight && t <= shift.endTime ? 1 : 0;
      const scheduledFor = new Date(day.getFullYear(), day.getMonth(), day.getDate() + dayOffset, h, mi, 0);
      const admin = await prisma.medAdministration.findUnique({
        where: { medicationId_scheduledFor: { medicationId: med.id, scheduledFor } },
      });
      out.push({
        medicationId: med.id, name: med.name, dose: med.dose, route: med.route,
        isBlisterPack: med.isBlisterPack, packContents: med.packContents,
        time: t, prn: false, scheduledFor: scheduledFor.toISOString(), status: admin?.status ?? null,
        recordedAt: admin?.recordedAt ? admin.recordedAt.toISOString() : null,
      });
    }
  }
  return out;
}

/**
 * Every dose this carer is answerable for on one visit.
 *
 * On a 1:1 call that is simply the client's. A HOUSE visit has no client of
 * its own — the people live there and a carer covers one or more of them
 * through resident slots — so dueDosesForShift returns NOTHING unless it is
 * told which resident to look at. Clock-out was calling it without one, so
 * every supported-living visit cleared the medication gate with an empty list:
 * the carer could see the doses on the visit screen and still clock out
 * without touching them.
 *
 * The slots are read from the shift and filtered to this carer, never taken
 * from the request — this is the check that decides whether a clock-out is
 * allowed, so it must not be something the app can talk its way out of.
 */
type DueDose = Awaited<ReturnType<typeof dueDosesForShift>>[number] & { who: string | null };
async function dosesAnsweredFor(shiftId: string | null, userId: string): Promise<DueDose[]> {
  if (!shiftId) return [];
  const shift = await prisma.shift.findUnique({
    where: { id: shiftId },
    select: {
      siteId: true,
      startTime: true,
      endTime: true,
      residentSlots: {
        select: {
          userId: true, serviceUserId: true, startTime: true, endTime: true,
          serviceUser: { select: { firstName: true, lastName: true } },
        },
      },
    },
  });
  if (!shift) return [];
  if (!shift.siteId) return (await dueDosesForShift(shiftId)).map((d) => ({ ...d, who: null }));

  // A carer can hold more than one slot on a house shift, so this is every
  // resident they are covering — named, because "Paracetamol (08:00)" on its
  // own is no use in a house of four.
  const mySlots = shift.residentSlots.filter((sl) => sl.userId === userId);

  // ...and only the doses due while THIS carer is actually in the building.
  //
  // A house visit is one shift spanning the whole day, staffed by carers on
  // staggered shifts. Every dose of that day belongs to the visit, so a carer
  // working 08:00-18:00 was being held at the door by a dose due at 19:50 -
  // one that belongs to the carer coming on after them. The only ways out were
  // to give it nearly two hours early or to record something untrue, and a gate
  // that can only be cleared by falsifying a MAR is worse than no gate.
  //
  // Their own hours, earliest start to latest end across their slots, falling
  // back to the visit's own span when the office hasn't staggered them.
  //
  // The fallback matters as much as the slots. A dose due after the visit ENDS
  // is assigned to it by the leave-out rule in ownerShiftIdForDose — right for
  // a domiciliary client seen once a day, who needs their tea-time tablets put
  // out ready. It is wrong for a supported living house, which is staffed
  // continuously: the dose belongs to the next shift, and nobody should be
  // leaving medicines out unsupervised in a house with a carer in it.
  //
  // If that leaves a dose with no shift to record it, it stands unrecorded on
  // the MAR where the office can see it — which is the honest answer, and tells
  // them the evening cover is missing from the rota.
  const timed = mySlots.filter((sl) => sl.startTime && sl.endTime);
  const window = timed.length
    ? {
        start: timed.reduce((a, b) => (b.startTime! < a ? b.startTime! : a), timed[0].startTime!),
        end: timed.reduce((a, b) => (b.endTime! > a ? b.endTime! : a), timed[0].endTime!),
      }
    : { start: shift.startTime, end: shift.endTime };

  const out: DueDose[] = [];
  for (const slot of mySlots) {
    for (const d of await dueDosesForShift(shiftId, slot.serviceUserId)) {
      // An as-required medicine has no time and belongs to whoever is on duty:
      // "Not Required" is still an answer, and every shift owes one.
      if (d.time && !timeInWindow(d.time, window.start, window.end)) continue;
      out.push({ ...d, who: `${slot.serviceUser.firstName} ${slot.serviceUser.lastName}` });
    }
  }
  return out;
}

/** Is HH:mm inside start→end, wrapping past midnight for a night shift? */
function timeInWindow(time: string, start: string, end: string): boolean {
  const mins = (t: string) => {
    const [h, m] = t.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };
  const t = mins(time), s = mins(start), e = mins(end);
  return e < s ? t >= s || t <= e : t >= s && t <= e;
}

/** How an unrecorded dose is named back to the carer. A PRN has no time. */
const pendingLabel = (d: { name: string; time: string; prn: boolean; who?: string | null }): string => {
  const what = d.prn || !d.time ? `${d.name} (as required)` : `${d.name} (${d.time})`;
  return d.who ? `${d.who} — ${what}` : what;
};

// GET /clock/due-meds — meds due for the carer's active clock-in
export async function dueMeds(req: AuthRequest, res: Response) {
  const record = await prisma.clockRecord.findFirst({
    where: { userId: req.user!.id, clockOut: null },
    orderBy: { clockIn: 'desc' },
  });
  if (!record) return res.json({ doses: [] });
  const doses = await dueDosesForShift(record.shiftId);
  res.json({ doses });
}

// GET /clock/shift-meds/:shiftId — a specific visit's doses (with recorded
// status), independent of clock state, so the carer can still see what was
// given after the call is completed. A carer on the visit may view it; so may
// office/managers (read-only) for oversight, e.g. the Attendance shift-detail
// panel.
export async function shiftMeds(req: AuthRequest, res: Response) {
  const { shiftId } = req.params;
  const residentId = typeof req.query.residentId === 'string' ? req.query.residentId : null;
  const shift = await prisma.shift.findUnique({
    where: { id: shiftId },
    select: { ...assignmentSelect, residentSlots: { select: { userId: true, serviceUserId: true } } },
  });
  if (!shift) return res.json({ doses: [] });
  const onShift = carerIsOnShift(shift, req.user!.id);
  if (!onShift) {
    // Office/managers can view any visit's doses read-only. Gated on schedule-
    // or medication-management capability so an ordinary carer still only sees
    // the visits they're assigned to.
    const caps = await capabilitiesFor(req.user!.role, req.user!.customPermissions);
    const canOversee = caps.includes('manage_schedule') || caps.includes('manage_medications');
    if (!canOversee) return res.status(403).json({ error: 'You are not assigned to this visit' });
  }
  // On a house visit, only a resident the visit actually covers — otherwise a
  // mistyped id would show (and let a carer sign off) someone else's MAR chart.
  if (shift.siteId && residentId && !shift.residentSlots.some((sl) => sl.serviceUserId === residentId)) {
    return res.status(400).json({ error: 'That resident is not on this visit' });
  }
  const doses = await dueDosesForShift(shiftId, residentId);
  res.json({ doses });
}

const CLOCK_IN_INCLUDE = { shift: { include: { serviceUser: { select: { id: true, firstName: true, lastName: true } } } } } as const;

export async function clockIn(req: AuthRequest, res: Response) {
  const { shiftId, at } = req.body;
  const userId = req.user!.id;
  // Doses left unanswered on a visit this clock-in had to auto-close, handed
  // back to the carer with the new record.
  let autoClosed: { shiftId: string | null; pendingMeds: string[] } | null = null;

  // Don't let a stale open record permanently block clocking in. A record is
  // "stale" when it has no call, was left open from a previous day, or its call
  // has already ended — in every one of those cases the carer has moved on, so
  // auto-close it (at the call's scheduled end, or its own clock-in time when
  // there's no call, so no phantom hours) and let the new clock-in proceed. Only
  // a genuinely CURRENT overlapping call (same day, not yet ended) still blocks.
  const existing = await prisma.clockRecord.findFirst({
    where: { userId, clockOut: null },
    include: { shift: { select: { id: true, date: true, endTime: true } } },
  });
  if (existing) {
    if (shiftId && existing.shiftId === shiftId) {
      // A REPLAYED clock-in whose original already landed. This happens when the
      // response was lost rather than the request: the phone sent it, the server
      // recorded it, the reply never arrived, and the app - unable to tell "never
      // got there" from "got there, reply lost" - queued it to try again.
      //
      // The action already succeeded, so saying no to it is wrong. Refusing it
      // sent carers a red "couldn't be sent - tell your manager" over a clock-in
      // that was sitting correctly in the system, which costs a manager's time
      // and teaches carers the warning means nothing. Same idempotent answer as
      // the P2002 race below: hand back the record that already exists.
      // A live clock-in posts only { shiftId } - it has no captured time to
      // send, because it is happening now. So `at` on this endpoint means the
      // outbox is replaying, which makes this work on the app build carers
      // already have rather than waiting for the next release. `replay` is the
      // explicit signal from 1.0.6 on.
      if (req.body?.replay === true || typeof at === 'string') {
        const already = await prisma.clockRecord.findFirst({
          where: { userId, shiftId },
          orderBy: { clockIn: 'desc' },
          include: CLOCK_IN_INCLUDE,
        });
        if (already) return res.status(200).json({ ...already, autoClosed: null });
      }
      // A live double-tap still gets told, because the carer is standing there
      // waiting to find out what happened.
      return res.status(400).json({ error: 'Already clocked in' });
    }
    const nowD = new Date();
    let shiftEnd: Date | null = null;
    if (existing.shift?.endTime) {
      const [eh, em] = String(existing.shift.endTime).split(':').map(Number);
      if (Number.isFinite(eh)) {
        const s = existing.shift;
        shiftEnd = new Date(Date.UTC(s.date.getUTCFullYear(), s.date.getUTCMonth(), s.date.getUTCDate(), eh, em || 0, 0));
      }
    }
    const sameDay =
      existing.clockIn.getFullYear() === nowD.getFullYear() &&
      existing.clockIn.getMonth() === nowD.getMonth() &&
      existing.clockIn.getDate() === nowD.getDate();
    const shiftEnded = shiftEnd != null && shiftEnd <= nowD;
    const resolvable = !existing.shift || !sameDay || shiftEnded;
    if (!resolvable) {
      return res.status(400).json({ error: "You're still clocked in on your current call — clock out of it first." });
    }
    let autoOut = existing.clockIn; // no call → zero duration, no phantom hours
    if (shiftEnd) autoOut = shiftEnd < existing.clockIn ? existing.clockIn : shiftEnd;

    // The hole in compulsory eMAR. Clocking out runs the medication check;
    // this path closed the record without it, so a carer who never clocked
    // out of a finished visit and then clocked into the next one left its
    // doses unanswered, with the visit reading as clocked in AND out.
    //
    // It does not block the new clock-in. The stale visit ended hours ago and
    // the carer is now at somebody else's door — holding them there punishes
    // the wrong client. Instead the unanswered doses are named in the audit
    // entry and handed back to the carer in the clock-in response, because
    // they are the only person who knows what happened, and the visit's doses
    // stay recordable after clock-out.
    const stale = await dosesAnsweredFor(existing.shiftId, userId);
    const unanswered = stale.filter((d) => !d.status);
    await prisma.clockRecord.update({ where: { id: existing.id }, data: { clockOut: autoOut } });
    await logAudit(
      req,
      'CLOCK_RECORD_AUTO_CLOSED',
      'Own clock record',
      'Stale open clock-in auto-closed on next clock-in.' +
        (unanswered.length
          ? ` ${unanswered.length} dose(s) left unrecorded on that visit: ${unanswered.map(pendingLabel).join(', ')}.`
          : ''),
    );
    if (unanswered.length) {
      autoClosed = { shiftId: existing.shiftId, pendingMeds: unanswered.map(pendingLabel) };
    }
  }

  // Carers can only clock in to today's calls — not future or past ones.
  if (shiftId) {
    const shift = await prisma.shift.findUnique({ where: { id: shiftId } });
    if (!shift) return res.status(404).json({ error: 'Shift not found' });
    // Judge this by WHEN THE CARER DID IT, not when their phone managed to send
    // it. An offline clock-in replayed the next morning - no signal on the
    // round, app not reopened until the following shift - was refused here as
    // "not today" and, being a 4xx, dropped by the outbox as permanently bad
    // data. The record was already going to be STORED at the captured time
    // (clientTime, below), so this gate was judging the entry by a different
    // clock than the one it would have been written with.
    const now = clientTime(at);
    const sameDay = (a: Date, b: Date) =>
      a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    const mins = (hhmm: string) => {
      const [h, m] = String(hhmm || '').split(':').map(Number);
      return (h || 0) * 60 + (m || 0);
    };
    // A night call booked 20:00-08:00 is ONE call that happens to cross
    // midnight. Judged purely on its date it stopped being "today" at 00:00,
    // so a support worker still in the house at 6am was told they could only
    // clock in to today's calls - on the call they were in the middle of.
    // It stays clockable until its end time the next morning.
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const overnight = mins(shift.endTime) <= mins(shift.startTime);
    const stillRunning =
      overnight && sameDay(shift.date, yesterday) && now.getHours() * 60 + now.getMinutes() < mins(shift.endTime);
    const isToday = sameDay(shift.date, now) || stillRunning;
    if (!isToday) {
      return res.status(400).json({ error: 'You can only clock in to today\'s calls' });
    }
    if (!shift.published) {
      return res.status(400).json({ error: 'This call has not been published yet' });
    }
  }

  // Create the clock-in. A concurrent double-tap / offline retry can race two
  // creates past the check above; a partial unique index on (userId, shiftId)
  // makes the DB reject the second one (P2002) instead of stranding a duplicate
  // open record. Treat that as idempotent: return the record that already
  // exists for this carer + call. The index is best-effort (see ensureColumns),
  // so if it isn't present the create simply behaves as before.
  try {
    const record = await prisma.clockRecord.create({
      data: { userId, shiftId: shiftId || null, clockIn: clientTime(at) },
      include: CLOCK_IN_INCLUDE,
    });
    return res.status(201).json({ ...record, autoClosed });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && shiftId) {
      const dup = await prisma.clockRecord.findFirst({
        where: { userId, shiftId },
        orderBy: { clockIn: 'desc' },
        include: CLOCK_IN_INCLUDE,
      });
      if (dup) return res.status(200).json({ ...dup, autoClosed });
    }
    throw e;
  }
}

/**
 * The carer got there and could not do the visit: no access, or refused.
 *
 * A "frustrated" call, and deliberately NOT the same as cancelled — cancelled
 * means called off in advance, this means somebody travelled. The council is
 * owed a different answer for each, and a carer standing at a locked door with
 * no way to say so either leaves the visit looking missed, or clocks in and
 * out of a visit that never happened. Both are worse than the truth.
 *
 * Recorded at the door rather than phoned in later, because that is when the
 * carer knows it and when the time is right.
 */
export async function reportFrustrated(req: AuthRequest, res: Response) {
  const { shiftId, reason } = req.body as { shiftId?: string; reason?: string };
  if (!shiftId) return res.status(400).json({ error: 'shiftId required' });

  const shift = await prisma.shift.findUnique({
    where: { id: shiftId },
    include: {
      coverCarers: { select: { id: true } },
      residentSlots: { select: { userId: true } },
    },
  });
  if (!shift) return res.status(404).json({ error: 'Visit not found' });
  if (shift.status === 'CANCELLED') return res.status(400).json({ error: 'This visit is cancelled' });

  // A carer may only report their own visit; the office may report any. House
  // visits carry their carers in the resident slots, so those count as assigned
  // too — otherwise nobody on a supported living house could report one.
  const assigned = shift.userId === req.user!.id
    || shift.coverCarers.some((c) => c.id === req.user!.id)
    || shift.residentSlots.some((s) => s.userId === req.user!.id);
  if (!assigned && req.user!.role === Role.EMPLOYEE) {
    return res.status(403).json({ error: 'You are not assigned to this visit' });
  }

  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { firstName: true, lastName: true },
  });
  const who = user ? `${user.firstName} ${user.lastName}`.trim() : 'a carer';
  const note = (reason || '').trim() || 'No access';
  const updated = await prisma.shift.update({
    where: { id: shiftId },
    // Who said so and when, alongside the reason: this ends up in the ECM
    // return to a council, and an unattributed reason is not evidence.
    data: { frustrated: true, ecmNote: `${note} — reported by ${who} at ${new Date().toISOString()}` },
  });
  res.json(updated);
}

export async function clockOut(req: AuthRequest, res: Response) {
  const record = await prisma.clockRecord.findFirst({
    where: { userId: req.user!.id, clockOut: null },
    orderBy: { clockIn: 'desc' },
  });
  if (!record) return res.status(400).json({ error: 'Not clocked in' });

  // Compulsory eMAR: cannot clock out while any dose due for this call is
  // unrecorded — as-required ones included.
  //
  // A PRN used to be exempt, on the reasoning that it is given only if needed.
  // But that left a blank, and a blank cannot tell a reader whether nobody
  // needed it or nobody asked. "Not Required" is an answer and takes one tap;
  // nothing is not an answer.
  const doses = await dosesAnsweredFor(record.shiftId, req.user!.id);
  const pending = doses.filter((d) => !d.status);
  if (pending.length > 0) {
    return res.status(400).json({
      error: 'Record medication before clocking out',
      pendingMeds: pending.map(pendingLabel),
    });
  }

  // Compulsory visit record before clocking out. Supported-living visits are
  // logged through a running Support Log (there is no call log for them), so
  // require at least one support-log entry for the shift instead. Domiciliary
  // visits require the carer to have written OR signed the shared call log.
  if (record.shiftId) {
    const shift = await prisma.shift.findUnique({
      where: { id: record.shiftId },
      select: { siteId: true, serviceUser: { select: { careType: true } } },
    });
    // A HOUSE visit has no single client - it has a site - so asking its
    // serviceUser for a careType got null and fell through to demanding a call
    // log signature. Supported living is logged in a running Support Log and
    // has no call log at all, so a carer who had written their support log was
    // told to sign something that does not exist for that kind of visit, and
    // could not clock out. A visit against a house IS supported living.
    const supportedLiving = !!shift?.siteId || shift?.serviceUser?.careType === 'SUPPORTED_LIVING';
    if (supportedLiving) {
      // A support log entry is what this SHOULD be, but the shipped carer app
      // decides a visit is supported living from serviceUser.careType - which
      // is null on a house visit - so on 1.0.5 it shows those carers the call
      // log instead. Demanding the one thing their app will not let them write
      // strands them mid-shift with no way out.
      //
      // So either satisfies it until 1.0.6 is on phones: the record of the
      // visit exists, which is the point. Drop the call-log half once the app
      // that writes support logs for house visits is everywhere.
      const entries = await prisma.supportLogEntry.count({ where: { shiftId: record.shiftId } });
      const notes = entries === 0
        ? await prisma.callLog.count({ where: { shiftId: record.shiftId } })
        : 0;
      if (entries === 0 && notes === 0) {
        return res.status(400).json({ error: 'Add a support log entry before clocking out' });
      }
    } else {
      const logs = await prisma.callLog.findMany({
        where: { shiftId: record.shiftId },
        select: { userId: true, signedBy: true },
      });
      const signed = logs.some((l) => {
        if (l.userId === req.user!.id) return true;
        try {
          const sigs = JSON.parse(l.signedBy || '[]');
          return Array.isArray(sigs) && sigs.some((s: { userId?: string }) => s?.userId === req.user!.id);
        } catch { return false; }
      });
      if (!signed) {
        return res.status(400).json({ error: 'Sign the call log before clocking out' });
      }
    }
  }

  // Note: there is no minimum-duration block on clock-out. A visit can be
  // genuinely short (e.g. the client isn't home or has gone to hospital), so the
  // carer must always be able to clock out. If they forgot to clock in, they can
  // still correct their start time via "Adjust start time" beforehand, and short
  // visits are surfaced for review in the ECM report.
  const updated = await prisma.clockRecord.update({
    where: { id: record.id },
    data: { clockOut: clientTime(req.body?.at) },
    include: { shift: { include: { serviceUser: { select: { id: true, firstName: true, lastName: true } } } } },
  });
  res.json(updated);
}

export async function getClockStatus(req: AuthRequest, res: Response) {
  const active = await prisma.clockRecord.findFirst({
    where: { userId: req.user!.id, clockOut: null },
    orderBy: { clockIn: 'desc' },
    include: { shift: { include: { serviceUser: { select: { id: true, firstName: true, lastName: true } } } } },
  });
  res.json({ clockedIn: !!active, record: active || null });
}

// Everyone currently clocked in right now (manager-wide), for the dashboard.
export async function listActiveClockRecords(req: AuthRequest, res: Response) {
  const records = await prisma.clockRecord.findMany({
    where: { clockOut: null, ...relatedStaffScopeWhere(req.user) },
    include: {
      user: { select: { id: true, firstName: true, lastName: true } },
      shift: { include: { serviceUser: { select: { id: true, firstName: true, lastName: true } } } },
    },
    orderBy: { clockIn: 'asc' },
  });
  res.json(records);
}

export async function listClockRecords(req: AuthRequest, res: Response) {
  const { userId, startDate, endDate } = req.query;
  const where: Record<string, unknown> = {};

  if (req.user!.role === Role.EMPLOYEE) {
    where.userId = req.user!.id;
  } else if (userId) {
    where.userId = userId;
  }

  if (startDate || endDate) {
    // A clock record belongs to the day of the VISIT, not the day its clock-in
    // timestamp happens to land in. Shift.date is stored as midnight UTC, but a
    // clock-in carries a real time of day, so for an early-hours visit in BST
    // the two fall on different dates: clocking in at 00:55 for a 01:00 visit
    // on the 19th is 23:55 UTC on the 18th.
    //
    // Filtering on clockIn alone dropped that record from the 19th, and the
    // attendance page - which calls a visit missed when it finds no record for
    // that carer in the window - then reported a visit the carer had actually
    // attended as "Missed".
    const shiftRange: Record<string, unknown> = {};
    const clockRange: Record<string, unknown> = {};
    if (startDate) {
      const from = new Date(`${String(startDate).slice(0, 10)}T00:00:00.000Z`);
      shiftRange.gte = from;
      clockRange.gte = from;
    }
    if (endDate) {
      // The end bound spans the WHOLE final day - a bare date (midnight) would
      // drop every record after 00:00 on the last day, hiding today's clock-ins
      // whenever the range ends "today".
      const to = new Date(`${String(endDate).slice(0, 10)}T23:59:59.999Z`);
      shiftRange.lte = to;
      clockRange.lte = to;
    }
    where.OR = [
      { shift: { date: shiftRange } },
      // A record with no visit attached can only be dated by its clock-in.
      { shiftId: null, clockIn: clockRange },
    ];
  }
  Object.assign(where, relatedStaffScopeWhere(req.user));

  const records = await prisma.clockRecord.findMany({
    where,
    include: {
      user: { select: { id: true, firstName: true, lastName: true } },
      shift: { include: { serviceUser: { select: { id: true, firstName: true, lastName: true } } } },
    },
    orderBy: { clockIn: 'desc' },
  });
  res.json(records);
}

// Carer self-service: correct the actual start and/or end time on your OWN
// clock record — for when you did the visit but forgot to clock in/out and
// recorded it late, so the times would otherwise be wrong (a 30-min visit
// showing as 2 hours, etc.). Bounded so end is after start, nothing is in the
// future, and the window isn't implausibly long.
export async function setClockTimes(req: AuthRequest, res: Response) {
  const { startTime, endTime } = req.body as { startTime?: string; endTime?: string };
  if (!startTime && !endTime) return res.status(400).json({ error: 'startTime or endTime required' });

  const record = await prisma.clockRecord.findUnique({ where: { id: req.params.id } });
  if (!record || record.userId !== req.user!.id) return res.status(404).json({ error: 'Clock record not found' });

  const now = Date.now();
  let newIn = record.clockIn;
  let newOut = record.clockOut ?? null;

  if (startTime) {
    const d = new Date(startTime);
    if (isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid start time' });
    newIn = d;
  }
  if (endTime) {
    const d = new Date(endTime);
    if (isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid end time' });
    newOut = d;
  }

  if (newIn.getTime() > now) return res.status(400).json({ error: 'Start time can’t be in the future' });
  if (newOut) {
    if (newOut.getTime() > now) return res.status(400).json({ error: 'Clock-out time can’t be in the future' });
    if (newOut.getTime() <= newIn.getTime()) return res.status(400).json({ error: 'Clock-out must be after the start time' });
  }
  // Catch date typos — a real forgotten visit is at most a shift-length ago.
  const span = (newOut?.getTime() ?? now) - newIn.getTime();
  if (span > 24 * 60 * 60 * 1000) return res.status(400).json({ error: 'Those times are too far apart' });

  const updated = await prisma.clockRecord.update({
    where: { id: record.id },
    data: { clockIn: newIn, ...(newOut ? { clockOut: newOut } : {}) },
    include: { shift: { include: { serviceUser: { select: { id: true, firstName: true, lastName: true } } } } },
  });
  res.json(updated);
}

export async function updateClockRecord(req: AuthRequest, res: Response) {
  const { clockIn, clockOut } = req.body as { clockIn?: string; clockOut?: string };

  const existing = await prisma.clockRecord.findUnique({
    where: { id: req.params.id },
    include: { user: { select: { id: true, firstName: true, lastName: true } } },
  });
  if (!existing) return res.status(404).json({ error: 'Clock record not found' });

  const data: Record<string, unknown> = {};
  const newIn = clockIn ? new Date(clockIn) : existing.clockIn;
  if (clockIn) {
    if (isNaN(newIn.getTime())) return res.status(400).json({ error: 'Invalid clock-in time' });
    data.clockIn = newIn;
  }
  if (clockOut) {
    const out = new Date(clockOut);
    if (isNaN(out.getTime())) return res.status(400).json({ error: 'Invalid clock-out time' });
    // A manager-set clock-out must be after the clock-in and not in the future.
    if (out.getTime() <= newIn.getTime()) return res.status(400).json({ error: 'Clock-out must be after clock-in' });
    if (out.getTime() > Date.now() + 60_000) return res.status(400).json({ error: 'Clock-out can’t be in the future' });
    data.clockOut = out;
  }
  if (Object.keys(data).length === 0) return res.status(400).json({ error: 'Nothing to update' });

  const record = await prisma.clockRecord.update({
    where: { id: req.params.id },
    data,
    include: { user: { select: { id: true, firstName: true, lastName: true } }, shift: true },
  });

  // Audit trail — a manually-set clock time is a council-facing change.
  const who = `${existing.user.firstName} ${existing.user.lastName}`;
  const wasOpen = !existing.clockOut;
  const parts: string[] = [];
  if (clockIn) parts.push(`clock-in → ${new Date(clockIn).toISOString()}`);
  if (clockOut) parts.push(`${wasOpen ? 'manual clock-out' : 'clock-out'} → ${new Date(clockOut).toISOString()}`);
  await logAudit(req, 'CLOCK_RECORD_EDITED', who, parts.join('; '));

  res.json(record);
}

// Remove an erroneous clock record — e.g. a duplicate created by a double
// clock-in, where one copy is left stranded open and blocks the carer. Deleting
// the phantom is cleaner than force-closing it (which would leave a second bogus
// completed visit inflating hours). Manager-only and audited.
export async function deleteClockRecord(req: AuthRequest, res: Response) {
  const existing = await prisma.clockRecord.findUnique({
    where: { id: req.params.id },
    include: { user: { select: { firstName: true, lastName: true } }, shift: { select: { date: true, startTime: true } } },
  });
  if (!existing) return res.status(404).json({ error: 'Clock record not found' });

  await prisma.clockRecord.delete({ where: { id: existing.id } });

  const who = `${existing.user.firstName} ${existing.user.lastName}`;
  const when = `in ${existing.clockIn.toISOString()}${existing.clockOut ? ` · out ${existing.clockOut.toISOString()}` : ' · (was open)'}`;
  await logAudit(req, 'CLOCK_RECORD_DELETED', who, `clock record removed · ${when}`);

  res.json({ ok: true });
}

// Office backfill of a missed visit — the carer did the call but couldn't
// submit (e.g. no signal), so a manager records their clock in/out after the
// fact. Attributed to the assigned carer and audited.
export async function createClockRecord(req: AuthRequest, res: Response) {
  const { shiftId, userId, clockIn, clockOut } = req.body as { shiftId?: string; userId?: string; clockIn?: string; clockOut?: string };
  if (!shiftId || !clockIn) return res.status(400).json({ error: 'shiftId and clockIn are required' });

  const shift = await prisma.shift.findUnique({
    where: { id: shiftId },
    include: { coverCarers: { select: { id: true } } },
  });
  if (!shift) return res.status(404).json({ error: 'Visit not found' });
  const carerId = userId || shift.userId || shift.coverCarers[0]?.id || null;
  if (!carerId) return res.status(400).json({ error: 'No carer is assigned to this visit' });

  const cin = new Date(clockIn);
  if (isNaN(cin.getTime())) return res.status(400).json({ error: 'Invalid clock-in time' });
  let cout: Date | null = null;
  if (clockOut) {
    cout = new Date(clockOut);
    if (isNaN(cout.getTime())) return res.status(400).json({ error: 'Invalid clock-out time' });
    if (cout.getTime() <= cin.getTime()) return res.status(400).json({ error: 'Clock-out must be after clock-in' });
    if (cout.getTime() > Date.now() + 60_000) return res.status(400).json({ error: 'Clock-out can’t be in the future' });
  }

  // If a record already exists for this shift+carer, update it rather than dupe.
  const existing = await prisma.clockRecord.findFirst({ where: { shiftId, userId: carerId } });
  const record = existing
    ? await prisma.clockRecord.update({ where: { id: existing.id }, data: { clockIn: cin, clockOut: cout }, include: { user: { select: { id: true, firstName: true, lastName: true } }, shift: true } })
    : await prisma.clockRecord.create({ data: { userId: carerId, shiftId, clockIn: cin, clockOut: cout }, include: { user: { select: { id: true, firstName: true, lastName: true } }, shift: true } });

  const who = `${record.user.firstName} ${record.user.lastName}`;
  await logAudit(req, existing ? 'CLOCK_RECORD_EDITED' : 'CLOCK_RECORD_ADDED', who, `office entry · in ${cin.toISOString()}${cout ? ` · out ${cout.toISOString()}` : ''}`);
  res.status(existing ? 200 : 201).json(record);
}

// A carer records a PAST visit they attended but forgot to clock in/out for —
// creating the completed record themselves so it isn't left blank. Restricted
// to their own assigned visits, past days only, and audited as "recorded late"
// so managers can tell it wasn't a live clock-in. Any still-unrecorded visit
// can be caught up on (no time limit) — the carer app surfaces these until done.
export async function createOwnClockRecord(req: AuthRequest, res: Response) {
  const { shiftId, clockIn, clockOut } = req.body as { shiftId?: string; clockIn?: string; clockOut?: string };
  if (!shiftId || !clockIn || !clockOut) {
    return res.status(400).json({ error: 'shiftId, clockIn and clockOut are required' });
  }

  const shift = await prisma.shift.findUnique({
    where: { id: shiftId },
    include: { coverCarers: { select: { id: true } }, residentSlots: { select: { userId: true } } },
  });
  if (!shift) return res.status(404).json({ error: 'Visit not found' });
  if (!shift.published) return res.status(400).json({ error: 'This call has not been published yet' });

  // Only a carer actually on the visit may record it — on a house visit that
  // means holding one of its resident slots.
  const assigned = carerIsOnShift(shift, req.user!.id);
  if (!assigned) return res.status(403).json({ error: 'You are not assigned to this call' });

  // Past days only — today's calls use the normal Clock In.
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (shift.date.getTime() >= startOfToday.getTime()) {
    return res.status(400).json({ error: 'Use Clock In for today\'s calls' });
  }

  // No duplicate — if a record already exists, they should fix its times instead.
  const existing = await prisma.clockRecord.findFirst({ where: { shiftId, userId: req.user!.id } });
  if (existing) return res.status(400).json({ error: 'You already have a record for this visit — use “Fix visit times”.' });

  const cin = new Date(clockIn);
  const cout = new Date(clockOut);
  if (isNaN(cin.getTime()) || isNaN(cout.getTime())) return res.status(400).json({ error: 'Invalid times' });
  const now = Date.now();
  if (cin.getTime() > now + 60_000 || cout.getTime() > now + 60_000) return res.status(400).json({ error: 'Times can’t be in the future' });
  if (cout.getTime() <= cin.getTime()) return res.status(400).json({ error: 'Clock-out must be after clock-in' });
  if (cout.getTime() - cin.getTime() > 24 * 60 * 60 * 1000) return res.status(400).json({ error: 'Those times are too far apart' });
  // Sanity: the recorded times must sit around the visit's day, not weeks off.
  if (Math.abs(cin.getTime() - shift.date.getTime()) > 2 * 24 * 60 * 60 * 1000) {
    return res.status(400).json({ error: 'Those times don’t match this visit’s date' });
  }

  // Compulsory eMAR belongs here too: this route writes a clock-in AND a
  // clock-out in one go, so it is the one way to complete a visit without ever
  // passing the medication gate — and it is precisely the route a carer uses
  // when they forgot to clock in, which is when a dose is most likely to have
  // gone unrecorded.
  //
  // HELD until the carer app that can satisfy it is released. Before 1.0.5 the
  // app will not let a dose be recorded on a visit with no clock record, so
  // enforcing the gate now would leave every carer on 1.0.2 unable to record a
  // forgotten visit at all: no dose without a record, no record without the
  // dose. The deploy reaches phones days before the build does.
  //
  // Turn it on by setting CATCHUP_REQUIRES_MEDS=1 once 1.0.5 is live on both
  // stores, then delete the flag and keep the check.
  if (process.env.CATCHUP_REQUIRES_MEDS === '1') {
    const doses = await dosesAnsweredFor(shiftId, req.user!.id);
    const pending = doses.filter((d) => !d.status);
    if (pending.length > 0) {
      return res.status(400).json({
        error: 'Record medication before saving this visit',
        pendingMeds: pending.map(pendingLabel),
      });
    }
  }

  const record = await prisma.clockRecord.create({
    data: { userId: req.user!.id, shiftId, clockIn: cin, clockOut: cout },
    include: { shift: { include: { serviceUser: { select: { id: true, firstName: true, lastName: true } } } } },
  });

  const me = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { firstName: true, lastName: true } });
  const who = me ? `${me.firstName} ${me.lastName}` : 'A carer';
  await logAudit(req, 'CLOCK_RECORD_ADDED', who, `carer self-recorded (late) · in ${cin.toISOString()} · out ${cout.toISOString()}`);

  res.status(201).json(record);
}

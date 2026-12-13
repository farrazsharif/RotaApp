import type { Shift } from '../types';

// A call is "done" for this carer once they've clocked in and back out of it —
// shift.status itself is never flipped to COMPLETED by the backend.
export function isCallDone(shift: Shift, userId: string | undefined): boolean {
  if (!userId) return false;
  return !!shift.clockRecords?.some((r) => r.userId === userId && r.clockOut);
}

// The hours THIS carer works on a visit.
//
// A house is covered across the day by carers on staggered shifts - one 7am to
// 3pm, another 2pm to 10pm - so the visit's own times describe the house, not
// anybody's shift. Showing a carer the house's span would tell them to be
// there for fifteen hours.
//
// A carer can fill more than one slot on the same house (covering two
// residents), so take the earliest start and the latest end across their own
// slots. Falls back to the visit's times, which is what every 1:1 visit and
// every house slot without its own times uses.
/**
 * A night call that is still running, the morning after.
 *
 * A visit booked 20:00-08:00 is ONE call that happens to cross midnight, but
 * it carries yesterday's date, so from 00:00 the app treated it as a past day:
 * no clock in, "this visit can no longer be clocked in", on a call the carer
 * was still in the middle of. True until its end time the next morning.
 *
 * Mirrors the same rule in the server's clockIn.
 */
export function overnightStillRunning(shift: Shift, now: Date = new Date()): boolean {
  const mins = (hhmm: string) => {
    const [h, m] = String(hhmm || '').split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };
  // end <= start is what makes it overnight (08:00 comes before 20:00).
  if (mins(shift.endTime) > mins(shift.startTime)) return false;
  const d = new Date(shift.date);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const wasYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  return wasYesterday && now.getHours() * 60 + now.getMinutes() < mins(shift.endTime);
}

/**
 * Is this carer actually on this visit?
 *
 * On a HOUSE visit (supported living) the carers are in the resident slots —
 * `userId` and `coverCarers` are both empty — so checking only those two says
 * "not your visit" to every carer on the call. That is how a support worker on
 * a night shift lost the "Record this visit" option entirely: the catch-up
 * route is gated on being assigned, and nobody is assigned on a house visit.
 *
 * Mirrors carerIsOnShift on the server, which has always included the slots.
 */
export function carerIsOnShift(shift: Shift, userId?: string): boolean {
  if (!userId) return false;
  if (shift.userId === userId) return true;
  if ((shift.coverCarers ?? []).some((c) => c.id === userId)) return true;
  return (shift.residentSlots ?? []).some((sl) => sl.userId === userId);
}

export function myTimes(shift: Shift, userId?: string): { startTime: string; endTime: string } {
  const fallback = { startTime: shift.startTime, endTime: shift.endTime };
  if (!shift.siteId || !userId) return fallback;
  const mine = (shift.residentSlots ?? []).filter((sl) => sl.userId === userId && sl.startTime && sl.endTime);
  if (mine.length === 0) return fallback;
  return {
    startTime: mine.reduce((a, b) => (b.startTime! < a ? b.startTime! : a), mine[0].startTime!),
    endTime: mine.reduce((a, b) => (b.endTime! > a ? b.endTime! : a), mine[0].endTime!),
  };
}

// What to call a visit. A Supported Living house visit has no client of its
// own — it covers several residents — so it is named after the house. Reading
// shift.serviceUser directly leaves those showing as "Service user", which
// tells a carer nothing about where they are going.
export function shiftTitle(shift: Shift): string {
  if (shift.siteId) return shift.site?.name || 'House visit';
  const su = shift.serviceUser;
  return su ? `${su.firstName} ${su.lastName}` : 'Service user';
}

// How many carers are actually named on this visit, against how many it needs.
//
// A visit can now reach a carer's rota before every slot is filled, so that
// someone already assigned can plan their week while the office is still
// filling the rest. The cost of that is a double-up can look staffed when it
// isn't, and a carer who assumes the second person is coming might attempt a
// two-person task alone — so anywhere a visit is shown, short staffing is
// called out rather than left to be inferred from a head-count badge.
export function staffing(shift: Shift): { assigned: number; needed: number; short: boolean } {
  // A house visit carries its carers in the resident slots, NOT in userId /
  // coverCarers, both of which are empty on one. Counting only those said
  // "0 of 3 booked so far" on a house that had two carers named on it and
  // listed further up the very same screen.
  //
  // Both figures are derived from the slots rather than read from shift.cover,
  // mirroring houseCover() on the server. A visit saved before that landed
  // still has the old line-count stored against it, and a stored number is
  // only as good as the last time somebody re-saved the visit.
  //
  // One carer covering two residents is one carer; an unfilled line is a gap
  // that still needs somebody.
  const slots = shift.residentSlots ?? [];
  if (shift.siteId && slots.length > 0) {
    const named = new Set(slots.filter((sl) => sl.userId).map((sl) => sl.userId));
    const unfilled = slots.filter((sl) => !sl.userId).length;
    const assigned = named.size;
    const needed = Math.max(1, named.size + unfilled);
    return { assigned, needed, short: assigned < needed };
  }
  const assigned = (shift.userId ? 1 : 0) + (shift.coverCarers?.length ?? 0);
  const needed = shift.cover || 1;
  return { assigned, needed, short: assigned < needed };
}

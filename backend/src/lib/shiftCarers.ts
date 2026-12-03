// Who worked a visit, for how long, and for whom.
//
// A 1:1 visit answers all three directly: shift.userId plus shift.coverCarers
// are the carers, shift.startTime/endTime are everyone's hours, and
// shift.serviceUserId is the client. A Supported Living HOUSE visit answers
// none of them. All three of those fields are null or empty on one, because its
// carers and its clients both live in residentSlots - and a carer on a house
// can work different hours from the house itself.
//
// Every hours report, the ECM submission and the invoice run read those first
// three fields, so on a house visit each found no carer and no client, and each
// went wrong in its own way: carers' hours landed under "Unassigned", the
// council's evidence excluded the visit entirely, and the invoice run could not
// see it at all. One cause, six symptoms - so it is answered once, here.
//
// A carer placed against one resident is not confined to them: on shift they
// cover each other's breaks, and anyone on the house can record for anyone in
// it. The placement says who is FUNDED against whom, which is what a council
// pays on and what makes a 2:1 package evidencable.

export interface SlotLike {
  serviceUserId: string;
  userId: string | null;
  startTime?: string | null;
  endTime?: string | null;
  user?: CarerLike | null;
  serviceUser?: { id?: string; firstName: string; lastName: string } | null;
}

export interface CarerLike {
  id: string;
  firstName: string;
  lastName: string;
  hourlyRate?: number | null;
}

export interface ShiftLike {
  siteId?: string | null;
  serviceUserId?: string | null;
  startTime: string;
  endTime: string;
  cover?: number | null;
  user?: CarerLike | null;
  coverCarers?: CarerLike[];
  residentSlots?: SlotLike[];
  serviceUser?: { id?: string; firstName: string; lastName: string } | null;
}

/** Is this a Supported Living house visit rather than a 1:1 call? */
export function isHouseVisit(shift: ShiftLike): boolean {
  return !!shift.siteId;
}

/** Minutes between two HH:mm times, wrapping past midnight for an overnight. */
export function minutesBetween(start: string, end: string): number {
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  let mins = (eh || 0) * 60 + (em || 0) - ((sh || 0) * 60 + (sm || 0));
  if (mins < 0) mins += 24 * 60;
  return mins;
}

const hoursBetween = (start: string, end: string) => minutesBetween(start, end) / 60;

/**
 * The carers who actually worked this visit, each named once.
 *
 * One carer can hold more than one slot on a house (covering two residents).
 * They are one person who worked one shift, so they appear once here - counting
 * slots would pay them twice over for the same hours.
 */
export function carersOnShift(shift: ShiftLike): CarerLike[] {
  if (isHouseVisit(shift)) {
    const seen = new Map<string, CarerLike>();
    for (const slot of shift.residentSlots ?? []) {
      if (slot.user && !seen.has(slot.user.id)) seen.set(slot.user.id, slot.user);
    }
    return [...seen.values()];
  }
  return [...(shift.user ? [shift.user] : []), ...(shift.coverCarers ?? [])];
}

/**
 * The hours THIS carer worked, which on a house need not be the house's own.
 *
 * A house covered 06:00-22:00 is staffed by carers on staggered shifts, so
 * crediting each of them the house's span would pay a carer sixteen hours for
 * an eight-hour one. Where a carer holds several slots, take the earliest start
 * and the latest end across them - they were in the building once, not twice.
 */
export function carerHours(shift: ShiftLike, carerId: string): { startTime: string; endTime: string } {
  const fallback = { startTime: shift.startTime, endTime: shift.endTime };
  if (!isHouseVisit(shift)) return fallback;
  const mine = (shift.residentSlots ?? []).filter(
    (sl) => sl.userId === carerId && sl.startTime && sl.endTime,
  );
  if (mine.length === 0) return fallback;
  return {
    startTime: mine.reduce((a, b) => (b.startTime! < a ? b.startTime! : a), mine[0].startTime!),
    endTime: mine.reduce((a, b) => (b.endTime! > a ? b.endTime! : a), mine[0].endTime!),
  };
}

/** That carer's own hours on this visit, as a decimal. */
export function carerHoursDecimal(shift: ShiftLike, carerId: string): number {
  const { startTime, endTime } = carerHours(shift, carerId);
  return hoursBetween(startTime, endTime);
}

export interface ClientOnShift {
  id: string;
  firstName: string;
  lastName: string;
}

/**
 * The people being supported on this visit: the one client on a 1:1 call, or
 * every resident listed on a house.
 *
 * Billing and the council both need a visit broken down per person - a funder
 * pays for resident A's care, not for "the house" - so this is what those two
 * fan out over.
 */
export function clientsOnShift(shift: ShiftLike): ClientOnShift[] {
  if (isHouseVisit(shift)) {
    const byResident = new Map<string, ClientOnShift>();
    for (const slot of shift.residentSlots ?? []) {
      if (!slot.serviceUserId || byResident.has(slot.serviceUserId)) continue;
      byResident.set(slot.serviceUserId, {
        id: slot.serviceUserId,
        firstName: slot.serviceUser?.firstName ?? 'Resident',
        lastName: slot.serviceUser?.lastName ?? '',
      });
    }
    return [...byResident.values()];
  }
  if (!shift.serviceUserId) return [];
  return [{
    id: shift.serviceUserId,
    firstName: shift.serviceUser?.firstName ?? '',
    lastName: shift.serviceUser?.lastName ?? '',
  }];
}

/** The carers placed against one resident on a house visit. */
export function carersForResident(shift: ShiftLike, residentId: string): string[] {
  const ids = new Set<string>();
  for (const slot of shift.residentSlots ?? []) {
    if (slot.serviceUserId === residentId && slot.userId) ids.add(slot.userId);
  }
  return [...ids];
}

/**
 * The CARE HOURS delivered to one person on this visit - what a funder pays on
 * and what a commissioned-hours check measures against.
 *
 * A 1:1 visit is its own span times its carer count, which is what billing has
 * always used. On a house it is the sum of that resident's own slots: a
 * resident funded 2:1 across a twelve-hour visit has two slots and so twenty
 * four care hours, which is the figure their council commissioned. Summing the
 * house's carers instead would bill resident A for the carer sitting with B.
 *
 * Here a carer holding two slots for the SAME resident counts twice on purpose,
 * because that is two funded places; carersOnShift dedupes for pay, which is a
 * different question.
 */
export function clientHoursDecimal(shift: ShiftLike, clientId: string): number {
  if (!isHouseVisit(shift)) {
    if (shift.serviceUserId !== clientId) return 0;
    return hoursBetween(shift.startTime, shift.endTime) * Math.max(1, shift.cover || 1);
  }
  let total = 0;
  for (const slot of shift.residentSlots ?? []) {
    if (slot.serviceUserId !== clientId) continue;
    total += slot.startTime && slot.endTime
      ? hoursBetween(slot.startTime, slot.endTime)
      : hoursBetween(shift.startTime, shift.endTime);
  }
  return total;
}

/** The Prisma select the helpers above need. */
export const shiftCarerInclude = {
  user: { select: { id: true, firstName: true, lastName: true } },
  coverCarers: { select: { id: true, firstName: true, lastName: true } },
  residentSlots: {
    select: {
      serviceUserId: true,
      userId: true,
      startTime: true,
      endTime: true,
      user: { select: { id: true, firstName: true, lastName: true } },
      serviceUser: { select: { id: true, firstName: true, lastName: true } },
    },
  },
} as const;

/** As above, plus the pay rate the hours reports price an estimate from. */
export const shiftCarerIncludeWithRates = {
  user: { select: { id: true, firstName: true, lastName: true, hourlyRate: true } },
  coverCarers: { select: { id: true, firstName: true, lastName: true, hourlyRate: true } },
  residentSlots: {
    select: {
      serviceUserId: true,
      userId: true,
      startTime: true,
      endTime: true,
      user: { select: { id: true, firstName: true, lastName: true, hourlyRate: true } },
      serviceUser: { select: { id: true, firstName: true, lastName: true } },
    },
  },
} as const;

/**
 * Match a visit to a SITE, house visits included.
 *
 * Reports filtered a location through the client (serviceUser.siteId), and a
 * house visit has no client - so picking a house hid that house's own visits,
 * the exact opposite of what the filter is for. A visit belongs to a site
 * either because its client lives there, or because it IS that site's visit.
 */
export function siteWhere(siteFilter: string | { in: string[] } | undefined): Record<string, unknown> | null {
  if (!siteFilter) return null;
  return { OR: [{ serviceUser: { siteId: siteFilter } }, { siteId: siteFilter }] };
}

/**
 * Match a visit to one or more CLIENTS, house visits included.
 *
 * A house visit's residents are in its slots, so a plain serviceUserId test
 * misses every one of them - which is why the invoice run reported "no unbilled
 * visits" for a resident whose care is delivered entirely through house visits.
 */
export function carerWhere(ids: string[]): Record<string, unknown> {
  return {
    OR: [
      { userId: { in: ids } },
      { coverCarers: { some: { id: { in: ids } } } },
      { residentSlots: { some: { userId: { in: ids } } } },
    ],
  };
}

export function clientWhere(ids: string[]): Record<string, unknown> {
  return {
    OR: [
      { serviceUserId: { in: ids } },
      { residentSlots: { some: { serviceUserId: { in: ids } } } },
    ],
  };
}

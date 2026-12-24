import { AuthRequest } from '../middleware/auth';
import { prisma } from './prisma';
import { Role } from '../constants';

type ReqUser = AuthRequest['user'];

// A user is site-scoped when they have one or more sites assigned. No sites =
// org-wide access (the default / backwards-compatible behaviour).
//
// Carers (EMPLOYEE) are NEVER treated as site-scoped: a carer's access is
// defined by the shifts they're assigned to, not by branch. A manager can
// cross-assign a carer to a client in another site, so site-scoping the carer
// would hide their own assigned visit (and block opening/clocking/med/logs for
// it). Their own-shift filters already limit them to their assignments.
export function isScoped(user?: ReqUser): boolean {
  if (!user || user.role === Role.EMPLOYEE) return false;
  return !!user.siteIds && user.siteIds.length > 0;
}

// Which clients a site-scoped caller may see: those in one of their sites, and
// those with NO site at all.
//
// The second branch matters because most clients have no site set. Without it a
// manager who holds any site was blocked from every unsited client — he could
// open their file but not save anything, with "This record is outside your
// assigned sites". Leaving a client unsited meant "belongs to no branch", which
// the app then read as "belongs to nobody but an org-wide admin".
export function serviceUserScopeOr(user: ReqUser) {
  return [{ siteId: { in: user!.siteIds } }, { siteId: null }];
}

// Prisma where-fragment for querying service users within scope. Returns {}
// when org-wide so it can be spread into any existing where clause.
export function serviceUserScopeWhere(user?: ReqUser): Record<string, unknown> {
  return isScoped(user) ? { OR: serviceUserScopeOr(user) } : {};
}

// True if the caller may act on this shift. A house shift has no resident, so
// it is in scope when the HOUSE is one of theirs; a 1:1 visit follows its
// resident as before. Without this, every guard written as
// serviceUserInScope(user, shift.serviceUserId) would 404 a scoped manager out
// of every house visit, since that returns false for a missing id.
export async function shiftInScope(
  user: ReqUser,
  shift: { serviceUserId: string | null; siteId?: string | null },
): Promise<boolean> {
  if (!isScoped(user)) return true;
  if (shift.siteId) return user!.siteIds!.includes(shift.siteId);
  return serviceUserInScope(user, shift.serviceUserId);
}

// Where-fragment for SHIFTS specifically. A supported-living house shift has
// no serviceUser at all — it hangs off the house (siteId) — so filtering shifts
// through the serviceUser relation would hide every house shift from a scoped
// manager, including houses that are theirs.
//
// Returned under AND rather than OR so it can be merged into a where that
// already uses OR for something else (the carer's own-rota match does).
export function shiftScopeWhere(user?: ReqUser): Record<string, unknown> {
  if (!isScoped(user)) return {};
  return {
    AND: [
      {
        OR: [
          { serviceUser: { OR: serviceUserScopeOr(user) } },
          { siteId: { in: user!.siteIds } },
        ],
      },
    ],
  };
}

// Where-fragment for models that reference a service user via `serviceUser`
// relation (reviews, call logs, medications…). {} when org-wide.
export function relatedServiceUserScopeWhere(user?: ReqUser): Record<string, unknown> {
  return isScoped(user) ? { serviceUser: { OR: serviceUserScopeOr(user) } } : {};
}

// Which staff a site-scoped caller may see. Three branches, and the middle one
// is the important one:
//
//   1. staff sharing one of the caller's sites — the obvious case;
//   2. staff with NO sites at all — the staff form promises "Leave all
//      unselected for full access to every site", so someone unselected belongs
//      everywhere and must be visible to every manager. Prisma's `some` never
//      matches an empty relation, so without this branch leaving sites blank
//      quietly did the opposite of what the form says: it hid the person from
//      every scoped manager, and from the carer picker when assigning shifts.
//      It also meant a scoped manager who created a carer without ticking a
//      site could never see or edit that record again;
//   3. the caller themselves, who may have no sites in common with anyone.
export function staffScopeOr(user: ReqUser) {
  return [
    { sites: { some: { id: { in: user!.siteIds } } } },
    { sites: { none: {} } },
    { id: user!.id },
  ];
}

// Where-fragment for models referencing staff via a `user` relation (clock
// records) — limits to staff in the caller's scope. {} when org-wide.
export function relatedStaffScopeWhere(user?: ReqUser): Record<string, unknown> {
  return isScoped(user) ? { user: { OR: staffScopeOr(user) } } : {};
}

// True if the given service user is within the caller's scope (always true for
// org-wide users). A service user with no site belongs to no branch and is
// therefore in everyone's scope — see serviceUserScopeOr.
export async function serviceUserInScope(user: ReqUser, serviceUserId?: string | null): Promise<boolean> {
  if (!isScoped(user)) return true;
  if (!serviceUserId) return false;
  const su = await prisma.serviceUser.findUnique({ where: { id: serviceUserId }, select: { siteId: true } });
  if (!su) return false;
  return !su.siteId || user!.siteIds!.includes(su.siteId);
}

// True if the caller may see/act on the given staff member: org-wide callers
// can see everyone; scoped callers see themselves, staff sharing one of their
// sites, and staff who belong to no site (see staffScopeOr).
export async function staffInScope(user: ReqUser, targetUserId: string): Promise<boolean> {
  if (!isScoped(user)) return true;
  if (targetUserId === user!.id) return true;
  const match = await prisma.user.findFirst({
    where: { id: targetUserId, OR: staffScopeOr(user) },
    select: { id: true },
  });
  return !!match;
}

// Is this carer actually working with this client, rather than merely in the
// same branch? Used only by the shared-document reader, which is deliberately
// stricter than serviceUserInScope: that helper is right for a medication
// chart a carer may be sent to cover at short notice, and wrong for a folder
// that can hold safeguarding and DoLS papers.
//
// A shift counts when it covers the client AND has this carer on it. Those are
// two separate questions because of supported living: a house shift carries no
// resident at all (exactly one of serviceUserId / siteId is set), its residents
// hang off ShiftResidentSlot, and the carer may be recorded on the shift or on
// one of its slots. Matching only on Shift.serviceUserId - which is what the
// domiciliary-shaped version of this would do - would therefore find nothing
// for a supported-living house, and every box the office ticked for those
// residents would silently do nothing.
//
// The decision taken on this was house-level, not slot-level: any carer on the
// house shift sees shared documents for every resident in that house, not only
// the one whose slot they are filling. Staff cover a house across the day and
// move between residents, so slot-level scoping would hide a document from
// somebody actively supporting the person in front of them.
//
// Unpublished shifts do not count. A draft rota is manager-only until it is
// published - shiftController hides them from a carer's own rota for exactly
// that reason - so without this a document would open to a carer who has not
// yet been told they have the visit.
//
// Cancelled visits do not count either. Shift.status is NOT NULL with a
// default, so `not` has no nulls to skip here. There is no soft-delete on
// Shift in this repo - shifts are removed outright - so no `deleted` to filter.
export async function assignedToClient(userId: string, serviceUserId: string): Promise<boolean> {
  const client = await prisma.serviceUser.findUnique({
    where: { id: serviceUserId },
    select: { siteId: true },
  });
  if (!client) return false;

  // Which shifts count as covering this client.
  const covers = [
    // A 1:1 or domiciliary visit for them.
    { serviceUserId },
    // A house shift carrying a slot for them.
    { residentSlots: { some: { serviceUserId } } },
    // Any shift on the supported-living house they live in, slot or no slot.
    // The office fills slots only for the residents who need a carer in that
    // period, so a resident can have no slot on a shift that is nonetheless
    // covering their home - and without this branch their ticks would quietly
    // do nothing.
    //
    // `supportedLiving` is load-bearing, not decoration. A client's site is
    // also their BRANCH for domiciliary care, so matching the site alone would
    // let any carer working any visit in a branch reach every client in it.
    ...(client.siteId ? [{ siteId: client.siteId, site: { supportedLiving: true } }] : []),
  ];

  const shift = await prisma.shift.findFirst({
    where: {
      published: true,
      status: { not: 'CANCELLED' },
      AND: [
        { OR: covers },
        // ...and this carer is on it: named, cover, or filling any slot. The
        // same three the carer's own rota matches on.
        { OR: [{ userId }, { coverCarers: { some: { id: userId } } }, { residentSlots: { some: { userId } } }] },
      ],
    },
    select: { id: true },
  });
  return !!shift;
}

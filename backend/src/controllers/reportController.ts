import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth';
import { loadOrgSettings } from './settingsController';
import { isScoped, relatedServiceUserScopeWhere, relatedStaffScopeWhere, staffScopeOr, shiftScopeWhere } from '../lib/scope';
import {
  carersOnShift, carerHours, carerHoursDecimal, clientsOnShift, clientHoursDecimal,
  carersForResident, siteWhere, clientWhere, carerWhere, shiftCarerInclude,
  shiftCarerIncludeWithRates,
} from '../lib/shiftCarers';
import { londonDayStart, londonDayEnd, londonMinutesOfDay } from '../lib/londonTime';
import { dropAwayDoses } from '../lib/awayDoses';

function hoursWorked(clockIn: Date, clockOut: Date | null) {
  if (!clockOut) return 0;
  return (clockOut.getTime() - clockIn.getTime()) / (1000 * 60 * 60);
}

function shiftHours(startTime: string, endTime: string) {
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  let diff = (eh * 60 + em) - (sh * 60 + sm);
  if (diff < 0) diff += 24 * 60;
  return diff / 60;
}

// Inclusive [start, end] range from YYYY-MM-DD query params. Shift dates are
// stored at local noon and clock records carry a real time-of-day, so the end
// bound must span the WHOLE final day — using the bare date (midnight) drops
// everything after 00:00 on the last day, silently losing that day's data.
// A date range covering whole UK days. Reports bucket real timestamps (a
// clock-in carries a time of day), so the bounds have to be London midnights,
// not UTC ones - otherwise an early-hours visit falls into the previous day,
// and at a week boundary into the previous pay week.
function dayRange(startDate: unknown, endDate: unknown) {
  return { start: londonDayStart(startDate), end: londonDayEnd(endDate) };
}

// A site filter that accepts one id or a comma-separated list, for reports that
// let a manager pick several locations at once. Returns a Prisma filter value
// (single or { in: [...] }) or undefined when nothing is selected.
function siteIdFilter(raw: unknown): string | { in: string[] } | undefined {
  if (!raw) return undefined;
  const ids = String(raw).split(',').map((x) => x.trim()).filter(Boolean);
  if (ids.length === 0) return undefined;
  return ids.length === 1 ? ids[0] : { in: ids };
}

// shiftScopeWhere hands its fragment back under AND so it can be merged into a
// where that already uses OR. Pull those clauses out so more can be added
// alongside them without one assignment clobbering the other.
function andClauses(fragment: Record<string, unknown>): Record<string, unknown>[] {
  const a = fragment.AND;
  return Array.isArray(a) ? [...(a as Record<string, unknown>[])] : [];
}

// One or many ids from a single/comma-separated query param (e.g. filter a
// report by several carers at once), or undefined when nothing is selected.
function idList(raw: unknown): string[] | undefined {
  if (!raw) return undefined;
  const ids = String(raw).split(',').map((x) => x.trim()).filter(Boolean);
  return ids.length ? ids : undefined;
}

export async function hoursReport(req: AuthRequest, res: Response) {
  const { startDate, endDate, userId } = req.query;
  if (!startDate || !endDate) return res.status(400).json({ error: 'startDate and endDate required' });

  const { start, end } = dayRange(startDate, endDate);

  const clockWhere: Record<string, unknown> = {
    clockIn: { gte: start, lte: end },
  };
  if (userId) clockWhere.userId = userId;
  Object.assign(clockWhere, relatedStaffScopeWhere(req.user));

  const records = await prisma.clockRecord.findMany({
    where: clockWhere,
    include: { user: { select: { id: true, firstName: true, lastName: true, hourlyRate: true } } },
    orderBy: { clockIn: 'asc' },
  });

  const summary: Record<string, { userId: string; name: string; totalHours: number; totalPay: number; records: number }> = {};
  for (const r of records) {
    const hours = hoursWorked(r.clockIn, r.clockOut);
    if (!summary[r.userId]) {
      summary[r.userId] = {
        userId: r.userId,
        name: `${r.user.firstName} ${r.user.lastName}`,
        totalHours: 0,
        totalPay: 0,
        records: 0,
      };
    }
    summary[r.userId].totalHours += hours;
    summary[r.userId].totalPay += hours * r.user.hourlyRate;
    summary[r.userId].records += 1;
  }

  res.json(Object.values(summary).map((s) => ({
    ...s,
    totalHours: Math.round(s.totalHours * 100) / 100,
    totalPay: Math.round(s.totalPay * 100) / 100,
  })));
}

export async function overtimeReport(req: AuthRequest, res: Response) {
  const { startDate, endDate } = req.query;
  if (!startDate || !endDate) return res.status(400).json({ error: 'startDate and endDate required' });

  const { start, end } = dayRange(startDate, endDate);
  const { overtimeThreshold } = await loadOrgSettings();
  const threshold = overtimeThreshold && overtimeThreshold > 0 ? overtimeThreshold : 40;

  const records = await prisma.clockRecord.findMany({
    where: { clockIn: { gte: start, lte: end }, clockOut: { not: null }, ...relatedStaffScopeWhere(req.user) },
    include: { user: { select: { id: true, firstName: true, lastName: true, hourlyRate: true } } },
  });

  const byUserWeek: Record<string, Record<string, number>> = {};
  for (const r of records) {
    const hours = hoursWorked(r.clockIn, r.clockOut);
    const weekStart = new Date(r.clockIn);
    weekStart.setDate(weekStart.getDate() - weekStart.getDay());
    const weekKey = weekStart.toISOString().split('T')[0];
    if (!byUserWeek[r.userId]) byUserWeek[r.userId] = {};
    byUserWeek[r.userId][weekKey] = (byUserWeek[r.userId][weekKey] || 0) + hours;
  }

  const overtimeResult = [];
  for (const [userId, weeks] of Object.entries(byUserWeek)) {
    const user = records.find((r) => r.userId === userId)?.user;
    for (const [week, hours] of Object.entries(weeks)) {
      if (hours > threshold) {
        overtimeResult.push({
          userId,
          name: user ? `${user.firstName} ${user.lastName}` : userId,
          weekStarting: week,
          regularHours: threshold,
          overtimeHours: Math.round((hours - threshold) * 100) / 100,
          totalHours: Math.round(hours * 100) / 100,
        });
      }
    }
  }

  res.json(overtimeResult);
}

export async function coverageReport(req: AuthRequest, res: Response) {
  const { startDate, endDate } = req.query;
  if (!startDate || !endDate) return res.status(400).json({ error: 'startDate and endDate required' });

  const { start, end } = dayRange(startDate, endDate);

  const shiftWhere: Record<string, unknown> = {
    date: { gte: start, lte: end },
    status: { not: 'CANCELLED' },
    ...relatedServiceUserScopeWhere(req.user),
  };

  const shifts = await prisma.shift.findMany({
    where: shiftWhere,
    include: {
      user: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: { date: 'asc' },
  });

  // Group by date
  const byDate: Record<string, { date: string; scheduledCount: number; scheduledHours: number; shifts: unknown[] }> = {};
  for (const s of shifts) {
    const dateKey = new Date(s.date).toISOString().split('T')[0];
    if (!byDate[dateKey]) {
      byDate[dateKey] = { date: dateKey, scheduledCount: 0, scheduledHours: 0, shifts: [] };
    }
    byDate[dateKey].scheduledCount++;
    byDate[dateKey].scheduledHours += shiftHours(s.startTime, s.endTime);
    byDate[dateKey].shifts.push({
      id: s.id, user: s.user, startTime: s.startTime, endTime: s.endTime, role: s.role, status: s.status,
    });
  }

  res.json(Object.values(byDate));
}

// Hours Scheduled Crib Sheet — per-carer rostered hours by weekday (Mon–Sun) for the period.
export async function scheduledHoursReport(req: AuthRequest, res: Response) {
  const { startDate, endDate, siteId, role, userId, serviceUserId, groupBy } = req.query;
  if (!startDate || !endDate) return res.status(400).json({ error: 'startDate and endDate required' });
  const byClient = groupBy === 'client';

  const { start, end } = dayRange(startDate, endDate);

  const siteFilter = siteIdFilter(siteId);
  const userIds = idList(userId);
  const suIds = idList(serviceUserId);
  const where: Record<string, unknown> = { date: { gte: start, lte: end }, status: { not: 'CANCELLED' } };
  if (role) where.role = role as string;
  // Each of these can match through the client OR the house, so they go in as
  // separate AND clauses — assigned to bare keys they overwrite one another.
  // Scoped users are confined to their sites (overrides any siteId query), via
  // shiftScopeWhere so that house visits at their own sites stay visible.
  const and = andClauses(shiftScopeWhere(req.user));
  if (siteFilter) and.push(siteWhere(siteFilter)!);
  if (suIds) and.push(clientWhere(suIds));
  if (userIds) and.push(carerWhere(userIds));
  if (and.length) where.AND = and;

  const shifts = await prisma.shift.findMany({
    where,
    include: {
      serviceUser: { select: { id: true, firstName: true, lastName: true } },
      site: { select: { name: true } },
      ...shiftCarerIncludeWithRates,
    },
    orderBy: { date: 'asc' },
  });

  type Row = { userId: string; name: string; hourlyRate: number; days: number[]; total: number; visits: number; contracted: number | null };
  const rows: Record<string, Row> = {};
  const ensure = (id: string, name: string, hourlyRate: number): Row => {
    if (!rows[id]) rows[id] = { userId: id, name, hourlyRate, days: [0, 0, 0, 0, 0, 0, 0], total: 0, visits: 0, contracted: null };
    return rows[id];
  };

  // In By-patient mode, seed a row for every in-scope active patient (even those
  // with no scheduled shifts in the range) and attach their contracted weekly
  // hours, so under-provision — a package with hours but nothing on the rota —
  // is visible rather than silently absent.
  if (byClient) {
    // This one queries ServiceUser directly rather than through a shift, so it
    // keeps the service-user scope — shiftScopeWhere above is for the visits.
    const suScope = relatedServiceUserScopeWhere(req.user);
    const suWhere: Record<string, unknown> = { active: true };
    if (siteFilter) suWhere.siteId = siteFilter;
    if (suIds) suWhere.id = { in: suIds };
    if (suScope.serviceUser && typeof suScope.serviceUser === 'object') Object.assign(suWhere, suScope.serviceUser);
    const patients = await prisma.serviceUser.findMany({
      where: suWhere,
      select: { id: true, firstName: true, lastName: true, contractedWeeklyHours: true },
    });
    for (const p of patients) {
      const row = ensure(p.id, `${p.firstName} ${p.lastName}`, 0);
      row.contracted = p.contractedWeeklyHours ?? null;
    }
  }

  for (const s of shifts) {
    const hours = shiftHours(s.startTime, s.endTime);
    const dow = (new Date(s.date).getDay() + 6) % 7; // 0 = Monday … 6 = Sunday

    if (byClient) {
      // One row per patient, measured in CONTACT (carer) hours so it lines up
      // with council-commissioned hours: a double-up visit counts once per carer
      // on the call (two carers on a 1h visit = 2 contact hours). An unassigned
      // visit still counts once so it isn't invisible. This matches how the
      // By-carer view and councils both count double-ups.
      //
      // A house visit is several patients at once, so it contributes to each of
      // their rows on that resident's OWN funded hours. Keyed off serviceUserId
      // alone it collapsed into a single "No client" row, which made
      // under-provision unmeasurable for every supported living resident — the
      // one thing this view exists to show.
      const people = clientsOnShift(s);
      if (people.length === 0) {
        const row = ensure('no-client', 'No client', 0);
        row.days[dow] += hours;
        row.total += hours;
        row.visits += 1;
        continue;
      }
      for (const p of people) {
        const row = ensure(p.id, `${p.firstName} ${p.lastName}`.trim(), 0);
        const contactHours = clientHoursDecimal(s, p.id);
        row.days[dow] += contactHours;
        row.total += contactHours;
        row.visits += 1;
      }
      continue;
    }

    // carersOnShift finds the carers in the resident slots on a house visit,
    // where userId and coverCarers are both empty — without it a house visit's
    // hours all landed on "Unassigned" and its carers were paid for none of it.
    let carers = carersOnShift(s).map((c) => ({
      id: c.id, name: `${c.firstName} ${c.lastName}`.trim(), rate: c.hourlyRate ?? 0,
    }));
    // The shift may have matched because *some* carer on it is the filtered
    // employee, but it can also have other carers — only attribute hours to
    // the one actually being filtered for.
    if (userIds) carers = carers.filter((c) => userIds.includes(c.id));
    const targets = carers.length > 0 ? carers : [{ id: 'unassigned', name: 'Unassigned', rate: 0 }];
    for (const t of targets) {
      const row = ensure(t.id, t.name, t.rate);
      // Their own hours, which on a staggered house are not the visit's.
      const own = t.id === 'unassigned' ? hours : carerHoursDecimal(s, t.id);
      row.days[dow] += own;
      row.total += own;
      row.visits += 1;
    }
  }

  const result = Object.values(rows)
    // In By-patient mode, drop patients that are pure noise (no scheduled hours
    // and no contracted figure); keep anyone with either so under-provision shows.
    .filter((r) => !byClient || r.total > 0 || r.contracted != null)
    .map((r) => ({
      ...r,
      days: r.days.map((h) => Math.round(h * 100) / 100),
      total: Math.round(r.total * 100) / 100,
      estPay: Math.round(r.total * r.hourlyRate * 100) / 100,
    }))
    // Real carers first (alphabetical), Unassigned pinned to the bottom.
    .sort((a, b) => (a.userId === 'unassigned' ? 1 : b.userId === 'unassigned' ? -1 : a.name.localeCompare(b.name)));

  res.json(result);
}

export async function cribSheetReport(req: AuthRequest, res: Response) {
  const { startDate, endDate, siteId, role, userId, serviceUserId } = req.query;
  if (!startDate || !endDate) return res.status(400).json({ error: 'startDate and endDate required' });

  const { start, end } = dayRange(startDate, endDate);

  // Optional filters (Location / Position / Carer / Service User), mirroring the
  // Hours Scheduled report.
  const siteFilter = siteIdFilter(siteId);
  const userIds = idList(userId);
  const suIds = idList(serviceUserId);

  // Every filter here can match a visit through its client OR through its house,
  // so each is its own AND clause rather than a bare key — several of them are
  // OR-shaped internally and would otherwise overwrite one another.
  const where: Record<string, unknown> = {
    date: { gte: start, lte: end },
    status: { not: 'CANCELLED' },
  };
  if (role) where.role = String(role);
  // shiftScopeWhere, not relatedServiceUserScopeWhere: the latter filters
  // through the serviceUser relation, which is null on a house visit, so it hid
  // every house visit from a scoped manager — including houses that are theirs.
  const and = andClauses(shiftScopeWhere(req.user));
  if (siteFilter) and.push(siteWhere(siteFilter)!);
  if (suIds) and.push(clientWhere(suIds));
  if (userIds) and.push(carerWhere(userIds));
  if (and.length) where.AND = and;

  const shifts = await prisma.shift.findMany({
    where,
    include: {
      serviceUser: { select: { id: true, firstName: true, lastName: true, site: { select: { name: true } } } },
      site: { select: { name: true } },
      clockRecords: { select: { userId: true, clockIn: true, clockOut: true } },
      ...shiftCarerInclude,
    },
    orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
  });

  type Row = {
    employee: string;
    position: string;
    serviceUser: string;
    date: string;
    startTime: string;
    endTime: string;
    clockIn: string | null;
    clockOut: string | null;
    totalHours: number;
  };

  const rows: Row[] = [];

  for (const s of shifts) {
    const dateStr = new Date(s.date).toISOString().split('T')[0];
    // A house visit has no client of its own — it covers several — so it is
    // named after the house, the way the carer app names it.
    const suName = s.site?.name
      ?? (s.serviceUser ? `${s.serviceUser.firstName} ${s.serviceUser.lastName}` : '—');
    const position = s.site?.name ?? s.serviceUser?.site?.name ?? '—';

    // carersOnShift reads the resident slots on a house visit, where userId and
    // coverCarers are both empty. Reading only those two put every house
    // visit's hours under "Unassigned" and gave the carers who worked it none.
    let carers = carersOnShift(s);
    // When filtering by carer, only show that carer's row(s) on a double-up.
    if (userIds) carers = carers.filter((c) => userIds.includes(c.id));
    if (userIds && carers.length === 0) continue;

    const targets = carers.length > 0 ? carers : [{ id: 'unassigned', firstName: 'Unassigned', lastName: '' }];

    for (const c of targets) {
      const clock = s.clockRecords.find((cr) => cr.userId === c.id);
      // Their OWN hours. On a house staffed in staggered shifts the visit's
      // span belongs to the house, not to anybody on it.
      const mine = c.id === 'unassigned'
        ? { startTime: s.startTime, endTime: s.endTime }
        : carerHours(s, c.id);
      rows.push({
        employee: c.id === 'unassigned' ? 'Unassigned' : `${c.firstName} ${c.lastName}`.trim(),
        position,
        serviceUser: suName,
        date: dateStr,
        startTime: mine.startTime,
        endTime: mine.endTime,
        clockIn: clock?.clockIn ? new Date(clock.clockIn).toISOString() : null,
        clockOut: clock?.clockOut ? new Date(clock.clockOut).toISOString() : null,
        totalHours: Math.round(shiftHours(mine.startTime, mine.endTime) * 100) / 100,
      });
    }
  }

  res.json(rows);
}

// Distinct shift roles in use, for the Hours Scheduled report's Position filter.
export async function shiftRoles(req: AuthRequest, res: Response) {
  const rows = await prisma.shift.findMany({
    where: { role: { not: null }, ...relatedServiceUserScopeWhere(req.user) },
    select: { role: true },
    distinct: ['role'],
  });
  res.json(rows.map((r) => r.role).filter(Boolean).sort());
}

// Minutes between two HH:mm times (handles overnight).
function minsBetween(start: string, end: string): number {
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  let mins = eh * 60 + em - (sh * 60 + sm);
  if (mins < 0) mins += 24 * 60;
  return mins;
}

// Electronic Call Monitoring: one row per carer-visit with scheduled vs actual
// (clocked) times, so the record submitted to the council reflects what actually
// happened. Short/missed visits are flagged for a documented reason (ecmNote) —
// the times themselves are never altered. Supports an optional `view` filter
// (missed/recorded/short/all) so large companies don't pull the whole list.
export async function ecmReport(req: AuthRequest, res: Response) {
  const { startDate, endDate, siteId, userId, serviceUserId, view } = req.query;
  if (!startDate || !endDate) return res.status(400).json({ error: 'startDate and endDate required' });

  // Use the shared dayRange helper so the end bound spans the WHOLE final day.
  // Using the bare date (midnight) dropped every visit anchored after 00:00 —
  // e.g. recurring calls stored at noon — silently under-counting the report.
  const { start, end } = dayRange(startDate, endDate);
  const where: Record<string, unknown> = {
    date: { gte: start, lte: end },
    status: { not: 'CANCELLED' },
    // ECM only covers committed calls: published and assigned to a carer. This
    // also keeps it fast by excluding the (often thousands of) unassigned drafts.
    published: true,
  };
  const ecmSiteFilter = siteIdFilter(siteId);
  const ecmUserIds = idList(userId);
  const ecmSuIds = idList(serviceUserId);
  const ecmAnd = andClauses(shiftScopeWhere(req.user));
  if (ecmSiteFilter) ecmAnd.push(siteWhere(ecmSiteFilter)!);
  if (ecmSuIds) ecmAnd.push(clientWhere(ecmSuIds));
  // "Assigned to a carer" has to count a house visit's resident slots too. A
  // house visit has no userId and no coverCarers, so it matched NEITHER branch
  // and was dropped from the report altogether — meaning the evidence of
  // delivered care submitted to the council showed nothing at all for a
  // supported living house, however much care was given there.
  ecmAnd.push(
    ecmUserIds
      ? carerWhere(ecmUserIds)
      : {
          OR: [
            { userId: { not: null } },
            { coverCarers: { some: {} } },
            { residentSlots: { some: { userId: { not: null } } } },
          ],
        },
  );
  where.AND = ecmAnd;

  const shifts = await prisma.shift.findMany({
    where,
    include: {
      serviceUser: { select: { firstName: true, lastName: true, site: { select: { name: true } } } },
      site: { select: { name: true } },
      clockRecords: { select: { userId: true, clockIn: true, clockOut: true } },
      ...shiftCarerInclude,
    },
    orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
  });

  const UNASSIGNED = { id: 'unassigned', firstName: 'Unassigned', lastName: '' };
  const rows = [];
  for (const s of shifts) {
    const siteName = s.site?.name ?? s.serviceUser?.site?.name ?? '—';
    let carers = carersOnShift(s);
    if (ecmUserIds) carers = carers.filter((c) => ecmUserIds.includes(c.id));

    // A council's record is per PERSON: which carer attended which service
    // user, and for how long. A 1:1 visit has one client and so one row per
    // carer. A house visit supports several at once, so it becomes one row per
    // resident per carer placed with them — otherwise three residents' care
    // would be evidenced as a single unattributed line, or as nothing at all.
    const pairs: Array<{ clientName: string; carer: { id: string; firstName: string; lastName: string } }> = [];
    if (s.siteId) {
      for (const p of clientsOnShift(s)) {
        const theirs = carers.filter((c) => carersForResident(s, p.id).includes(c.id));
        const name = `${p.firstName} ${p.lastName}`.trim();
        if (theirs.length > 0) for (const c of theirs) pairs.push({ clientName: name, carer: c });
        else if (!ecmUserIds) pairs.push({ clientName: name, carer: UNASSIGNED });
      }
    } else {
      const name = s.serviceUser ? `${s.serviceUser.firstName} ${s.serviceUser.lastName}` : '—';
      const targets = carers.length > 0 ? carers : (ecmUserIds ? [] : [UNASSIGNED]);
      for (const c of targets) pairs.push({ clientName: name, carer: c });
    }

    for (const { clientName, carer: c } of pairs) {
      // The hours THIS carer was booked for, which on a staggered house is not
      // the house's own span — comparing a clock-in against the house's hours
      // would report every carer on it as wildly short or long.
      const booked = c.id === 'unassigned'
        ? { startTime: s.startTime, endTime: s.endTime }
        : carerHours(s, c.id);
      const scheduledMins = minsBetween(booked.startTime, booked.endTime);
      const clock = s.clockRecords.find((cr) => cr.userId === c.id);
      const clockIn = clock?.clockIn ? new Date(clock.clockIn) : null;
      const clockOut = clock?.clockOut ? new Date(clock.clockOut) : null;
      const actualMins = clockIn && clockOut ? Math.round((clockOut.getTime() - clockIn.getTime()) / 60000) : null;
      // A frustrated visit outranks everything else: the carer travelled and
      // could not deliver. Reporting it as "not attended" would tell a council
      // nobody turned up, which is both untrue and the version that counts
      // against the provider.
      const status = s.frustrated ? 'frustrated'
        : !clockIn ? 'not_attended' : !clockOut ? 'no_clock_out' : 'attended';
      const variance = actualMins != null ? actualMins - scheduledMins : null;
      const short = actualMins != null && (actualMins < 15 || variance! <= -10);
      rows.push({
        shiftId: s.id,
        date: new Date(s.date).toISOString().slice(0, 10),
        serviceUser: clientName,
        site: siteName,
        carer: c.id === 'unassigned' ? 'Unassigned' : `${c.firstName} ${c.lastName}`.trim(),
        visitName: s.visitName,
        scheduledStart: booked.startTime,
        scheduledEnd: booked.endTime,
        scheduledMins,
        clockIn: clockIn ? clockIn.toISOString() : null,
        clockOut: clockOut ? clockOut.toISOString() : null,
        actualMins,
        variance,
        status,
        short,
        ecmNote: s.ecmNote ?? '',
      });
    }
  }

  // Optional view filter so big companies don't pull the whole visit list —
  // 'missed' = no clock-in, 'recorded' = clocked in, 'short' = short visits.
  const v = String(view || 'all');
  const out =
    v === 'missed' ? rows.filter((r) => r.status === 'not_attended')
    : v === 'frustrated' ? rows.filter((r) => r.status === 'frustrated')
    : v === 'recorded' ? rows.filter((r) => r.status !== 'not_attended')
    : v === 'short' ? rows.filter((r) => r.short)
    : rows;

  res.json(out);
}

// Save the ECM reason/explanation for a visit. Never touches the clock times.
export async function saveEcmNote(req: AuthRequest, res: Response) {
  const { shiftId, note } = req.body as { shiftId?: string; note?: string };
  if (!shiftId) return res.status(400).json({ error: 'shiftId required' });
  await prisma.shift.update({ where: { id: shiftId }, data: { ecmNote: note || null } });
  res.json({ message: 'ok' });
}

// The individual visits behind the dashboard "Late / missed check-ins" count:
// today's assigned, still-scheduled visits whose start passed 15+ mins ago with
// no clock-in yet.
export async function lateCheckinsList(req: AuthRequest, res: Response) {
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const todayEnd = new Date(todayStart);
  todayEnd.setUTCDate(todayEnd.getUTCDate() + 1);

  const shifts = await prisma.shift.findMany({
    // No userId filter: a Supported Living house visit keeps its carers in
    // resident slots and would be excluded by one, which is why these never
    // reached the page. Unstaffed visits are dropped below instead, by the
    // same staffing rule the tile counts with - otherwise the number on the
    // dashboard and the rows on this page disagree.
    where: { date: { gte: todayStart, lt: todayEnd }, status: 'SCHEDULED', ...relatedServiceUserScopeWhere(req.user) },
    include: {
      user: { select: { firstName: true, lastName: true } },
      coverCarers: { select: { firstName: true, lastName: true } },
      serviceUser: { select: { firstName: true, lastName: true, phone: true } },
      site: { select: { name: true } },
      residentSlots: { select: { userId: true, startTime: true, user: { select: { firstName: true, lastName: true } } } },
      clockRecords: { select: { id: true } },
    },
    orderBy: { startTime: 'asc' },
  });

  const nowMins = londonMinutesOfDay(now);
  const rows = shifts
    .filter((s) => {
      if (staffing(s).assigned === 0) return false; // nobody on it: unassigned, not late
      if (s.clockRecords.length > 0) return false; // someone clocked in
      const start = expectedStartMins(s);
      return start != null && nowMins - start >= 15;
    })
    .map((s) => {
      const start = expectedStartMins(s)!;
      // A house visit names the carers in its slots, and is identified by the
      // house rather than by one resident - there is more than one.
      const carers = s.siteId
        ? s.residentSlots.filter((sl) => sl.user).map((sl) => `${sl.user!.firstName} ${sl.user!.lastName}`)
        : [s.user, ...s.coverCarers].filter(Boolean).map((c) => `${c!.firstName} ${c!.lastName}`);
      return {
        id: s.id,
        startTime: s.startTime,
        endTime: s.endTime,
        visitName: s.visitName,
        serviceUserName: s.siteId
          ? s.site?.name || 'House visit'
          : s.serviceUser ? `${s.serviceUser.firstName} ${s.serviceUser.lastName}` : 'Unknown',
        serviceUserPhone: s.serviceUser?.phone ?? null,
        carers: Array.from(new Set(carers)),
        minutesLate: nowMins - start,
      };
    });

  res.json(rows);
}

// Clients who were out when their carer arrived, grouped by person.
//
// Not at home is deliberately not counted as missed medication - the service
// turned up - but it is not nothing either. Once is a hair appointment. Four
// times in a month is a question: has the call time stopped suiting them, is
// somebody else taking them out, are they going out and not coming back? That
// question only exists when you look at one person over weeks, which is why
// this groups by client and ranks by how often rather than listing doses by
// date like the missed-medication report does.
export async function notAtHomeList(req: AuthRequest, res: Response) {
  const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 180);
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (days - 1)));

  // Away periods are dropped for the same reason they are dropped from the
  // missed count: somebody recorded as out while they were on a ward is
  // explained by the ward, and a welfare list full of explained rows is a
  // welfare list nobody reads.
  const rows = await dropAwayDoses(
    await prisma.medAdministration.findMany({
      where: { status: 'NOT_AT_HOME', scheduledFor: { gte: from }, ...relatedServiceUserScopeWhere(req.user) },
      include: {
        medication: { select: { name: true, dose: true } },
        serviceUser: { select: { id: true, firstName: true, lastName: true } },
        user: { select: { firstName: true, lastName: true } },
      },
      orderBy: { scheduledFor: 'desc' },
    }),
  );

  type Occurrence = { id: string; at: string; doseTime: string; medName: string; medDose: string | null; carerName: string | null; note: string | null };
  const byClient = new Map<string, { serviceUserId: string; serviceUserName: string; count: number; lastAt: string; occurrences: Occurrence[] }>();

  for (const r of rows) {
    const hh = String(r.scheduledFor.getUTCHours()).padStart(2, '0');
    const mm = String(r.scheduledFor.getUTCMinutes()).padStart(2, '0');
    const occurrence: Occurrence = {
      id: r.id,
      at: r.scheduledFor.toISOString(),
      doseTime: `${hh}:${mm}`,
      medName: r.medication.name,
      medDose: r.medication.dose,
      carerName: r.user ? `${r.user.firstName} ${r.user.lastName}` : null,
      note: r.note ?? null,
    };
    const key = r.serviceUserId;
    const held = byClient.get(key);
    if (held) {
      held.count += 1;
      held.occurrences.push(occurrence);
    } else {
      byClient.set(key, {
        serviceUserId: key,
        serviceUserName: `${r.serviceUser.firstName} ${r.serviceUser.lastName}`,
        count: 1,
        // Rows arrive newest first, so the first one seen is the latest.
        lastAt: occurrence.at,
        occurrences: [occurrence],
      });
    }
  }

  // Most often first, then most recent - the order somebody would work down.
  const out = [...byClient.values()].sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt));
  res.json(out);
}

// The missed medications behind the dashboard's "Meds missed today" count —
// which client, which carer, and which visit each missed dose was on.
export async function missedMedsList(req: AuthRequest, res: Response) {
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const todayEnd = new Date(todayStart);
  todayEnd.setUTCDate(todayEnd.getUTCDate() + 1);

  // Doses that fell due while the client was in hospital or away on respite
  // are not missed medication - see lib/awayDoses.ts.
  const missed = await dropAwayDoses(await prisma.medAdministration.findMany({
    where: { status: 'MISSED', scheduledFor: { gte: todayStart, lt: todayEnd }, ...relatedServiceUserScopeWhere(req.user) },
    include: {
      medication: { select: { name: true, dose: true, isBlisterPack: true } },
      serviceUser: { select: { id: true, firstName: true, lastName: true } },
      user: { select: { firstName: true, lastName: true } },
    },
    orderBy: { scheduledFor: 'asc' },
  }));
  if (missed.length === 0) return res.json([]);

  // Pull today's visits for the affected clients so we can name the visit each
  // dose belonged to. The dose isn't stored against a shift, so we match by
  // client + dose time: the visit whose window contains it, else the nearest.
  const serviceUserIds = Array.from(new Set(missed.map((m) => m.serviceUserId)));
  const shifts = await prisma.shift.findMany({
    where: { serviceUserId: { in: serviceUserIds }, date: { gte: todayStart, lt: todayEnd }, status: { not: 'CANCELLED' } },
    include: { user: { select: { firstName: true, lastName: true } }, coverCarers: { select: { firstName: true, lastName: true } } },
  });

  const toMin = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
  const inWindow = (s: { startTime: string; endTime: string }, t: string) =>
    s.endTime < s.startTime ? (t >= s.startTime || t <= s.endTime) : (t >= s.startTime && t <= s.endTime);
  const distToWindow = (s: { startTime: string; endTime: string }, t: string) => {
    if (inWindow(s, t)) return 0;
    const tm = toMin(t), sm = toMin(s.startTime), em = toMin(s.endTime);
    return Math.min(Math.abs(tm - sm), Math.abs(tm - em));
  };

  const rows = missed.map((m) => {
    // Dose time as HH:MM (scheduledFor was built from local components on a UTC host).
    const hh = String(m.scheduledFor.getUTCHours()).padStart(2, '0');
    const mm = String(m.scheduledFor.getUTCMinutes()).padStart(2, '0');
    const doseTime = `${hh}:${mm}`;
    const carerName = m.user ? `${m.user.firstName} ${m.user.lastName}` : null;
    const mine = shifts.filter((s) => s.serviceUserId === m.serviceUserId);
    // Prefer the visit assigned to the carer who marked it missed; then the
    // visit whose window fits the dose time; then the nearest visit.
    const best = [...mine].sort((a, b) => {
      const aCarer = carerName && [a.user, ...a.coverCarers].some((c) => c && `${c.firstName} ${c.lastName}` === carerName) ? 0 : 1;
      const bCarer = carerName && [b.user, ...b.coverCarers].some((c) => c && `${c.firstName} ${c.lastName}` === carerName) ? 0 : 1;
      if (aCarer !== bCarer) return aCarer - bCarer;
      return distToWindow(a, doseTime) - distToWindow(b, doseTime);
    })[0];
    const visitCarers = best ? [best.user, ...best.coverCarers].filter(Boolean).map((c) => `${c!.firstName} ${c!.lastName}`) : [];
    return {
      id: m.id,
      doseTime,
      medName: m.medication.name,
      medDose: m.medication.dose,
      serviceUserName: `${m.serviceUser.firstName} ${m.serviceUser.lastName}`,
      carerName: carerName || (visitCarers[0] ?? null),
      visitName: best?.visitName ?? null,
      visitStart: best?.startTime ?? null,
      visitEnd: best?.endTime ?? null,
      note: m.note ?? null,
    };
  });

  res.json(rows);
}

export interface ComplianceRow {
  id: string;
  userId: string;
  staffName: string;
  kind: 'TRAINING' | 'DATE';
  item: string;
  date: string;
  daysLeft: number;
}

// The single source of truth for "DBS / training expiring".
//
// The dashboard tile and the Expiring compliance page BOTH come from here, so
// the number on the tile is always exactly the number of rows on the page it
// links to. Anything that changes what counts belongs in this function and
// nowhere else.
//
// What counts:
//   - training: the LATEST record per (staff, course) whose expiry has passed
//     or falls within 30 days. Deduped so superseded history records (e.g. the
//     certificate before an annual refresher) are not counted twice. There is
//     no lower bound, so already-expired training stays on the list until it
//     is renewed.
//   - important dates: a staff important date falling between today and 30
//     days out. These are free-text labels typed by the office.
//
// NOT counted: a DBS over three years old. The DBS register works that out
// from the issue date (see frontend lib/dbs.ts) and nothing feeds it back
// here, so a DBS only appears if somebody typed it in as an important date.
export async function expiringComplianceRows(user: AuthRequest['user']): Promise<ComplianceRow[]> {
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const in30 = new Date(now);
  in30.setDate(in30.getDate() + 30);

  const staffScope = relatedStaffScopeWhere(user);

  const [trainingRecords, importantDates] = await Promise.all([
    prisma.training.findMany({
      where: { expiresAt: { not: null }, user: isScoped(user) ? { active: true, OR: staffScopeOr(user) } : { active: true } },
      select: { id: true, userId: true, course: true, expiresAt: true, user: { select: { firstName: true, lastName: true } } },
      orderBy: { date: 'desc' },
    }),
    prisma.importantDate.findMany({
      where: { date: { gte: todayStart, lte: in30 }, ...staffScope },
      select: { id: true, userId: true, label: true, date: true, user: { select: { firstName: true, lastName: true } } },
    }),
  ]);

  const wholeDays = (d: Date) => Math.round((d.getTime() - todayStart.getTime()) / 86_400_000);
  const name = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.replace(/\s+/g, ' ').trim();

  const rows: ComplianceRow[] = [];

  const seen = new Set<string>();
  for (const r of trainingRecords) {
    const k = `${r.userId}::${r.course.toLowerCase()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (!r.expiresAt || r.expiresAt.getTime() > in30.getTime()) continue;
    rows.push({
      id: `training:${r.id}`,
      userId: r.userId,
      staffName: name(r.user),
      kind: 'TRAINING',
      item: r.course,
      date: r.expiresAt.toISOString(),
      daysLeft: wholeDays(r.expiresAt),
    });
  }

  for (const d of importantDates) {
    rows.push({
      id: `date:${d.id}`,
      userId: d.userId,
      staffName: name(d.user),
      kind: 'DATE',
      item: d.label,
      date: d.date.toISOString(),
      daysLeft: wholeDays(d.date),
    });
  }

  // Most overdue first, then soonest due.
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.staffName.localeCompare(b.staffName));
  return rows;
}

export async function expiringComplianceList(req: AuthRequest, res: Response) {
  res.json(await expiringComplianceRows(req.user));
}

// How many carers are actually named on a visit, and how many it needs.
//
// A Supported Living house visit carries its carers in resident slots - one
// slot per required carer per resident - and leaves userId and coverCarers
// empty. A domiciliary visit can also be staffed entirely by cover carers with
// no primary carer. Counting userId alone therefore reports fully staffed
// visits as unassigned, which is what the dashboard used to do.
//
// Same rule as the MCP server's staffing() in mcp-server/src/tools/shifts.ts;
// if one changes, change both.
type StaffingShift = {
  userId?: string | null;
  siteId?: string | null;
  cover?: number | null;
  coverCarers?: unknown[];
  residentSlots?: { userId: string | null; startTime?: string | null }[];
};
function staffing(s: StaffingShift): { assigned: number; needed: number } {
  if (s.siteId) {
    const slots = s.residentSlots ?? [];
    return { assigned: slots.filter((sl) => sl.userId).length, needed: slots.length };
  }
  return { assigned: (s.userId ? 1 : 0) + (s.coverCarers?.length ?? 0), needed: s.cover || 1 };
}

function parseMins(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}

// When somebody should first be on site, for judging lateness.
//
// A house is covered across the day by carers on staggered slot times (7-3 and
// 2-10 on the same house), so measuring the whole visit from its own start
// would call the afternoon carer late from quarter past seven. Take the
// earliest FILLED slot instead: the house is late when nobody has turned up
// for the first slot that should already have started. Null means there is
// nothing to be late for.
function expectedStartMins(s: StaffingShift & { startTime: string }): number | null {
  const base = parseMins(s.startTime);
  if (!s.siteId) return base;
  const filled = (s.residentSlots ?? []).filter((sl) => sl.userId);
  if (filled.length === 0) return null;
  const mins = filled.map((sl) => parseMins(sl.startTime) ?? base).filter((m): m is number => m != null);
  return mins.length ? Math.min(...mins) : base;
}

export async function dashboardStats(req: AuthRequest, res: Response) {
  const now = new Date();
  // Anchor day maths to UTC — shift dates are stored at UTC midnight, so
  // grouping/labelling by UTC date keeps the coverage strip aligned.
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const todayEnd = new Date(todayStart);
  todayEnd.setUTCDate(todayEnd.getUTCDate() + 1);

  // Monday-anchored current week for the coverage strip.
  const weekStart = new Date(todayStart);
  weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
  const weekEndExcl = new Date(weekStart);
  weekEndExcl.setUTCDate(weekEndExcl.getUTCDate() + 7);

  const suScope = relatedServiceUserScopeWhere(req.user);
  const staffScope = relatedStaffScopeWhere(req.user);
  const employeeSiteFilter = isScoped(req.user) ? { OR: staffScopeOr(req.user) } : {};

  const [totalEmployees, pendingTimeOff, weekShifts, todayShifts, todayClock, missedMedRows, complianceRows, openIncidents] = await Promise.all([
    prisma.user.count({ where: { active: true, role: 'EMPLOYEE', ...employeeSiteFilter } }),
    prisma.timeOffRequest.count({ where: { status: 'PENDING', ...staffScope } }),
    prisma.shift.findMany({ where: { date: { gte: weekStart, lt: weekEndExcl }, status: { not: 'CANCELLED' }, ...suScope }, select: { date: true, userId: true, siteId: true, cover: true, coverCarers: { select: { id: true } }, residentSlots: { select: { userId: true } } } }),
    prisma.shift.findMany({ where: { date: { gte: todayStart, lt: todayEnd }, status: { not: 'CANCELLED' }, ...suScope }, select: { id: true, startTime: true, userId: true, status: true, siteId: true, cover: true, coverCarers: { select: { id: true } }, residentSlots: { select: { userId: true, startTime: true } } } }),
    prisma.clockRecord.findMany({ where: { clockIn: { gte: todayStart } }, select: { shiftId: true } }),
    prisma.medAdministration.findMany({ where: { status: 'MISSED', scheduledFor: { gte: todayStart, lt: todayEnd }, ...suScope }, select: { serviceUserId: true, scheduledFor: true } }),
    // Tile and the Expiring compliance page share one list - see expiringComplianceRows.
    expiringComplianceRows(req.user),
    // Anything not closed, scoped exactly as the Incidents list scopes it -
    // a scoped manager sees their own clients' incidents plus the ones with
    // no client that they filed themselves, so the number on the dashboard
    // matches the number on the page they land on.
    prisma.incident.count({
      where: {
        status: { not: 'CLOSED' },
        ...(isScoped(req.user)
          ? { OR: [relatedServiceUserScopeWhere(req.user), { serviceUserId: null, reportedById: req.user!.id }] }
          : {}),
      },
    }),
  ]);

  // Doses that fell due while the client was in hospital or away on respite
  // are not missed medication - see lib/awayDoses.ts.
  const missedMeds = (await dropAwayDoses(missedMedRows)).length;

  const shiftsThisWeek = weekShifts.length;

  // Coverage per weekday: share of visits with a carer assigned.
  const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const coverage = DAY_LABELS.map((label, i) => {
    const day = new Date(weekStart);
    day.setUTCDate(day.getUTCDate() + i);
    const dayStr = day.toISOString().slice(0, 10);
    const forDay = weekShifts.filter((s) => s.date.toISOString().slice(0, 10) === dayStr);
    const filled = forDay.filter((s) => staffing(s).assigned > 0).length;
    return { day: label, date: dayStr, total: forDay.length, filled, pct: forDay.length ? Math.round((filled / forDay.length) * 100) : 100 };
  });

  const visitsToday = { total: todayShifts.length, completed: todayShifts.filter((s) => s.status === 'COMPLETED').length };
  // Nobody on it at all, which is what the tile says. A visit that is merely
  // short of a carer is a different thing and belongs on the schedule, not
  // under a heading that reads "Unassigned".
  const unassignedToday = todayShifts.filter((s) => staffing(s).assigned === 0).length;

  // Late/missed: a staffed, still-scheduled visit whose start passed 15+ mins
  // ago with no clock-in yet.
  //
  // "Staffed" is the full staffing rule, not userId. A Supported Living house
  // visit keeps its carers in resident slots, so testing userId skipped every
  // one of them: a house visit nobody turned up to was never flagged. A visit
  // with nobody on it at all is still skipped - that is not a late carer, it
  // is an unassigned visit, and it has its own tile.
  //
  // One clock-in clears the whole visit, so a house visit where one of three
  // carers has arrived does not show here. That matches how the tile has
  // always treated a double-up and is not made worse by counting slots.
  const clockedShiftIds = new Set(todayClock.map((c) => c.shiftId).filter(Boolean) as string[]);
  const nowMins = londonMinutesOfDay(now);
  const lateCheckins = todayShifts.filter((s) => {
    if (staffing(s).assigned === 0 || s.status !== 'SCHEDULED' || clockedShiftIds.has(s.id)) return false;
    const start = expectedStartMins(s);
    return start != null && nowMins - start >= 15;
  }).length;

  res.json({
    totalEmployees,
    shiftsThisWeek,
    pendingTimeOff,
    visitsToday,
    unassignedToday,
    lateCheckins,
    missedMeds,
    openIncidents,
    expiringCompliance: complianceRows.length,
    coverage,
  });
}

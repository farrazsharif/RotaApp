import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth';
import { getTenant } from '../lib/tenantContext';
import { logAudit } from '../lib/audit';
import { userHasPermission } from '../middleware/permissions';
import { assessStatements, methodology } from '../lib/statementEngine';
import { STATEMENTS_BY_KEY, REVIEWABLE_STATUSES } from '../lib/qualityStatements';
import { dropAwayDoses } from '../lib/awayDoses';
import { reconcileAuditActions } from '../lib/actionReconcile';

// Each automated check maps to a CQC key question and a quality statement /
// regulation, so a red/amber flag is defensible in an inspection.
type CheckStatus = 'red' | 'amber' | 'green' | 'info';
interface CheckItem { id: string; label: string; link?: string }
interface Check {
  id: string;
  title: string;
  statement: string;   // e.g. "Involving people to manage risks · Reg 12"
  status: CheckStatus;
  count: number;       // number failing (0 = all good)
  total: number;       // population size the check ran over
  detail: string;      // one-line human explanation
  items: CheckItem[];  // the failing records (capped)
}
interface KeyQuestionBlock { key: string; label: string; score: number; checks: Check[] }

const KEY_QUESTIONS: { key: string; label: string }[] = [
  { key: 'safe', label: 'Safe' },
  { key: 'effective', label: 'Effective' },
  { key: 'caring', label: 'Caring' },
  { key: 'responsive', label: 'Responsive' },
  { key: 'wellled', label: 'Well-led' },
];

const CAP = 50; // max drill-down items returned per check
const now = () => new Date();
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000);
const daysAhead = (n: number) => new Date(Date.now() + n * 86400000);

/**
 * How much of one check passes, 0..1.
 *
 * A flat green/amber/red mark is too blunt where a check runs over a
 * population: two clients with no one-page profile out of fifty-three is not
 * half a pass, but that is what it scored, and a block holding only two such
 * checks then read 50% while 97% of the records were fine. So a check that
 * measures a population is scored on the share of it that passes.
 *
 * Every check still carries the SAME weight, whatever the size of its
 * population. Weighting by raw record counts instead would let 147 policies
 * drown out two overdue supervisions, which is the same distortion the other
 * way round.
 *
 * Checks with nothing to take a fraction of - an event tally, or a yes/no
 * about the service - keep the flat mark. And a flagged check never rounds to
 * a clean 100%: a red dot beside "100%" reads as a bug, not as nearly there.
 */
function completenessOf(c: Check): number {
  if (c.status === 'green') return 1;
  if (c.total > 0) return Math.min(Math.max(0, c.total - c.count) / c.total, 0.99);
  return c.status === 'amber' ? 0.5 : 0;
}

// Mean completeness across a block; info excluded. Capped at 99 while
// anything in the block is flagged, for the same reason as above - one client
// failing out of fifty-three otherwise rounds the whole block back to 100.
function scoreOf(checks: Check[]): number {
  const scored = checks.filter((c) => c.status !== 'info');
  if (!scored.length) return 100;
  const pct = Math.round((scored.reduce((s, c) => s + completenessOf(c), 0) / scored.length) * 100);
  return scored.every((c) => c.status === 'green') ? pct : Math.min(pct, 99);
}

// The readiness sweep itself, with no Express in it, so the CQC dashboard and
// the in-app assistant read the same numbers rather than two implementations
// that drift apart. Company scope comes from the tenant context, as everywhere.
export async function computeReadiness() {
  // Active caseload (exclude discharged/deceased/inactive) and active care staff.
  const clients = await prisma.serviceUser.findMany({
    where: { active: true, status: { notIn: ['DISCHARGED', 'DECEASED'] } },
    select: { id: true, firstName: true, lastName: true, careType: true, allergies: true, dnacprStatus: true, status: true, profileExempt: true, likesExempt: true },
    orderBy: [{ lastName: 'asc' }],
  });
  const staff = await prisma.user.findMany({
    where: { active: true, role: { not: 'FAMILY_MEMBER' }, platformAdmin: false, serviceAccount: false },
    // role is needed to work out which policies apply to whom.
    select: { id: true, firstName: true, lastName: true, role: true, supervisionExempt: true, employmentStartDate: true, staffRole: true },
    orderBy: [{ lastName: 'asc' }],
  });
  const clientLink = (c: { id: string; firstName: string; lastName: string }): CheckItem => ({ id: c.id, label: `${c.firstName} ${c.lastName}`, link: `/service-users/${c.id}` });
  const staffLink = (s: { id: string; firstName: string; lastName: string }): CheckItem => ({ id: s.id, label: `${s.firstName} ${s.lastName}`, link: `/users/${s.id}` });

  // --- Load supporting data in parallel ---
  const [carePlans, riskRows, likes, reviews, supervisions, spotChecks, trainings, missedMedRows, unassigned, concerns, sgSettings, audits, openActions, policies, capacityRows, authorities, feedback, incidents] = await Promise.all([
    prisma.carePlan.findMany({ select: { serviceUserId: true, reviewDate: true } }),
    prisma.riskAssessment.findMany({ select: { serviceUserId: true, type: true } }),
    prisma.likesDislikes.findMany({ select: { serviceUserId: true } }),
    prisma.review.findMany({ select: { serviceUserId: true, nextReviewDate: true } }),
    prisma.supervision.findMany({ select: { userId: true, nextReviewDate: true } }),
    prisma.spotCheck.findMany({ select: { carerId: true, date: true } }),
    prisma.training.findMany({ select: { userId: true, course: true, date: true, expiresAt: true } }),
    prisma.medAdministration.findMany({ where: { status: 'MISSED', scheduledFor: { gte: daysAgo(30) } }, select: { serviceUserId: true, scheduledFor: true } }),
    prisma.shift.count({ where: { userId: null, status: 'SCHEDULED', date: { gte: now(), lte: daysAhead(7) } } }),
    prisma.safeguardingConcern.findMany({
      where: { status: { not: 'CLOSED' } },
      select: { id: true, kind: true, raisedAt: true, referredToLA: true, laReference: true, personAtRisk: true, serviceUser: { select: { firstName: true, lastName: true } } },
    }),
    prisma.orgSettings.findFirst({ select: { safeguardingLeadId: true } }),
    // Last 12 months only. This measures how the office is handling candour
    // now, not every incident ever filed - and the columns did not exist
    // before this shipped, so older rows would all read as undecided.
    prisma.audit.findMany({
      select: { id: true, type: true, title: true, auditedAt: true, nextDueDate: true, status: true },
      orderBy: { auditedAt: 'desc' },
    }),
    prisma.improvementAction.findMany({
      where: { status: { in: ['OPEN', 'IN_PROGRESS'] } },
      select: { id: true, title: true, dueDate: true, priority: true },
    }),
    prisma.policy.findMany({
      select: { id: true, title: true, reviewDate: true },
    }),
    prisma.capacityAssessment.findMany({
      select: {
        id: true, serviceUserId: true, decision: true, outcome: true, reviewDate: true,
        biDecision: true, deprivationConcern: true, deprivationRaisedAt: true,
      },
    }),
    prisma.legalAuthority.findMany({
      where: { active: true },
      select: { id: true, serviceUserId: true, kind: true, registered: true, evidenceSeen: true },
    }),
    prisma.complaint.findMany({
      where: { receivedAt: { gte: daysAgo(365) } },
      select: {
        id: true, kind: true, reference: true, receivedAt: true, status: true,
        acknowledgedAt: true, respondedAt: true, outcome: true, ombudsmanSignposted: true,
        complainantName: true,
        serviceUser: { select: { firstName: true, lastName: true } },
      },
      orderBy: { receivedAt: 'desc' },
    }),
    prisma.incident.findMany({
      where: { occurredAt: { gte: daysAgo(365) } },
      select: {
        id: true, occurredAt: true, kind: true, status: true,
        candourRequired: true, candourHarm: true, candourToldAt: true, candourWrittenAt: true,
        serviceUser: { select: { firstName: true, lastName: true } },
      },
      orderBy: { occurredAt: 'desc' },
    }),
  ]);

  // Audits and the improvement plan (Reg 17). The loop an inspector follows:
  // are audits happening on a cycle, and did what they found get fixed.
  //
  // The schedule is read from the LATEST audit of each type, because that is
  // the one carrying the next due date. An older one being overdue says
  // nothing once a newer one has been done.
  const latestAuditByType = new Map<string, typeof audits[number]>();
  for (const a of audits) if (!latestAuditByType.has(a.type)) latestAuditByType.set(a.type, a);
  const latestAudits = [...latestAuditByType.values()];
  const auditsDue = latestAudits.filter((a) => a.nextDueDate && a.nextDueDate < now());
  const auditLink = (a: { id: string; type: string; title: string | null }): CheckItem => ({
    id: a.id,
    label: a.title || a.type.replace(/_/g, ' ').toLowerCase(),
    link: '/governance',
  });
  const actionsOverdue = openActions.filter((a) => a.dueDate && a.dueDate < now());
  const actionLink = (a: { id: string; title: string }): CheckItem => ({
    id: a.id, label: a.title, link: '/governance',
  });

  // Policies (Reg 17). The register answers two things: is there one, and is
  // it being kept up. A policy reviewed three years ago is evidence of a
  // policy, not of governance - and one never reviewed at all is the same
  // question with no answer, so both land in the same count.
  const POLICY_REVIEW_MONTHS = 12;
  const policyReviewCutoff = new Date(now().getTime() - POLICY_REVIEW_MONTHS * 30.44 * 86400000);
  const stalePolicies = policies.filter((p) => !p.reviewDate || p.reviewDate < policyReviewCutoff);
  const policyLink = (p: { id: string; title: string }): CheckItem => ({
    id: p.id,
    label: p.title,
    link: '/policies',
  });

  // Mental capacity (Reg 11). Three things that go wrong, in the order they
  // get found: a finding with no best-interest decision behind it, a review
  // date that has passed (capacity returns, and a stale finding is used as if
  // it had not), and an authority nobody has actually looked at.
  const capacityLink = (r: { id: string; serviceUserId: string; decision: string }): CheckItem => {
    const c = clients.find((x) => x.id === r.serviceUserId);
    return {
      id: r.id,
      label: `${c ? `${c.firstName} ${c.lastName}` : 'Client'} - ${r.decision}`,
      link: c ? `/service-users/${c.id}` : undefined,
    };
  };
  const lacking = capacityRows.filter((r) => r.outcome === 'LACKS_CAPACITY');
  const noBestInterest = lacking.filter((r) => !r.biDecision);
  const staleCapacity = capacityRows.filter((r) => r.outcome && r.reviewDate && r.reviewDate < now());
  const dolUnraised = capacityRows.filter((r) => r.deprivationConcern && !r.deprivationRaisedAt);
  const authorityUnchecked = authorities.filter(
    (a) => !a.evidenceSeen || ((a.kind.startsWith('LPA_') || a.kind.startsWith('DEPUTY_')) && !a.registered),
  );
  const authorityLink = (a: { id: string; serviceUserId: string; kind: string }): CheckItem => {
    const c = clients.find((x) => x.id === a.serviceUserId);
    return {
      id: a.id,
      label: `${c ? `${c.firstName} ${c.lastName}` : 'Client'} - ${a.kind.replace(/_/g, ' ').toLowerCase()}`,
      link: c ? `/service-users/${c.id}` : undefined,
    };
  };

  // Complaints (Reg 16). The two clocks an inspector checks - acknowledged,
  // and responded to - plus whether anyone was told they could go further.
  // Working days are approximated as calendar days here: the dashboard is a
  // prompt to go and look, not the record itself.
  const ACK_DAYS = 3;
  const RESPONSE_DAYS = 28;
  const complaints = feedback.filter((f) => f.kind === 'COMPLAINT');
  const compliments = feedback.filter((f) => f.kind === 'COMPLIMENT');
  const complaintLabel = (f: { id: string; reference: string | null; receivedAt: Date; complainantName: string | null; serviceUser: { firstName: string; lastName: string } | null }): CheckItem => ({
    id: f.id,
    label: `${f.reference || f.complainantName || (f.serviceUser ? `${f.serviceUser.firstName} ${f.serviceUser.lastName}` : 'Complaint')}, ${f.receivedAt.toISOString().slice(0, 10)}`,
    link: '/complaints',
  });
  const open = complaints.filter((f) => f.status !== 'CLOSED');
  const ackLate = open.filter((f) => !f.acknowledgedAt && f.receivedAt < daysAgo(ACK_DAYS));
  const respLate = open.filter((f) => !f.respondedAt && f.receivedAt < daysAgo(RESPONSE_DAYS));
  // Closed, not upheld in full, and nobody recorded telling them they could
  // take it to the Ombudsman. New records cannot reach this state - the server
  // refuses the close - so anything here predates that rule or was imported.
  const noSignpost = complaints.filter(
    (f) => f.status === 'CLOSED' && (f.outcome === 'NOT_UPHELD' || f.outcome === 'PARTLY_UPHELD') && !f.ombudsmanSignposted,
  );

  // Duty of candour. Two separate failures: nobody has decided whether it
  // applies, and somebody decided it applies and then did not follow through.
  const incidentLabel = (i: { id: string; occurredAt: Date; kind: string; serviceUser: { firstName: string; lastName: string } | null }): CheckItem => ({
    id: i.id,
    label: `${i.kind.replace('_', ' ').toLowerCase()}${i.serviceUser ? ` - ${i.serviceUser.firstName} ${i.serviceUser.lastName}` : ''}, ${i.occurredAt.toISOString().slice(0, 10)}`,
    link: '/incidents',
  });
  // Only incidents with an actual outcome need the decision: a near miss with
  // nobody harmed does not engage Reg 20, and chasing those would train people
  // to click through the question rather than answer it.
  const candourRelevant = incidents.filter((i) => i.kind !== 'NEAR_MISS');
  const candourUndecided = candourRelevant.filter((i) => i.candourRequired === null);
  const candourOutstanding = incidents.filter(
    (i) => i.candourRequired === true && (!i.candourToldAt || !i.candourWrittenAt),
  );

  // Safeguarding. Three things an inspector tests, in the order they test
  // them: is someone named as responsible, is anything sitting open, and does
  // every referral have the reference that proves it was made.
  const openConcerns = concerns.filter((c) => c.kind === 'CONCERN');
  const openDisclosures = concerns.filter((c) => c.kind === 'WHISTLEBLOWING');
  const stale = openConcerns.filter((c) => c.raisedAt < daysAgo(30));
  const refMissing = openConcerns.filter((c) => c.referredToLA && !c.laReference);
  const concernLabel = (c: { personAtRisk: string | null; serviceUser: { firstName: string; lastName: string } | null }) =>
    c.serviceUser ? `${c.serviceUser.firstName} ${c.serviceUser.lastName}` : c.personAtRisk || 'Unnamed';
  const concernItems = (rows: typeof openConcerns): CheckItem[] =>
    rows.slice(0, CAP).map((c) => ({ id: c.id, label: concernLabel(c), link: '/safeguarding' }));

  const carePlanBy = new Map(carePlans.map((c) => [c.serviceUserId, c]));
  const riskTypesBy = new Map<string, Set<string>>();
  for (const r of riskRows) { if (!riskTypesBy.has(r.serviceUserId)) riskTypesBy.set(r.serviceUserId, new Set()); riskTypesBy.get(r.serviceUserId)!.add(r.type); }
  const hasType = (id: string, type: string) => riskTypesBy.get(id)?.has(type) ?? false;
  const likesSet = new Set(likes.map((l) => l.serviceUserId));

  const latestReview = new Map<string, Date | null>();
  for (const r of reviews) {
    const cur = latestReview.get(r.serviceUserId);
    const d = r.nextReviewDate;
    if (d && (!cur || d > cur)) latestReview.set(r.serviceUserId, d);
    else if (!latestReview.has(r.serviceUserId)) latestReview.set(r.serviceUserId, cur ?? null);
  }
  const latestSup = new Map<string, Date | null>();
  for (const s of supervisions) {
    const cur = latestSup.get(s.userId);
    if (s.nextReviewDate && (!cur || s.nextReviewDate > cur)) latestSup.set(s.userId, s.nextReviewDate);
    else if (!latestSup.has(s.userId)) latestSup.set(s.userId, cur ?? null);
  }
  const latestSpot = new Map<string, Date>();
  for (const s of spotChecks) { const cur = latestSpot.get(s.carerId); if (!cur || s.date > cur) latestSpot.set(s.carerId, s.date); }
  // Expired training, counted the way the Training tab counts it: the LATEST
  // record per course is the one in force, and the older ones are history.
  // Taking any expired row instead made the check permanent - a refresher
  // adds a new record and keeps the old, so a course renewed this morning
  // still left yesterday's expired row behind and the staff member stayed
  // red for ever.
  const latestTraining = new Map<string, Map<string, (typeof trainings)[number]>>();
  for (const t of trainings) {
    const byCourse = latestTraining.get(t.userId) ?? new Map<string, (typeof trainings)[number]>();
    const held = byCourse.get(t.course);
    if (!held || t.date > held.date) byCourse.set(t.course, t);
    latestTraining.set(t.userId, byCourse);
  }
  const expiredTrainingStaff = new Set(
    [...latestTraining.entries()]
      .filter(([, byCourse]) => [...byCourse.values()].some((t) => t.expiresAt && t.expiresAt < now()))
      .map(([userId]) => userId),
  );

  // Build one check from a filter over clients.
  const clientCheck = (id: string, title: string, statement: string, fail: (c: typeof clients[number]) => boolean, redIfAny: boolean, detail: (n: number) => string, pop = clients): Check => {
    const failing = pop.filter(fail);
    const status: CheckStatus = failing.length === 0 ? 'green' : redIfAny ? 'red' : 'amber';
    return { id, title, statement, status, count: failing.length, total: pop.length, detail: detail(failing.length), items: failing.slice(0, CAP).map(clientLink) };
  };
  const staffCheck = (id: string, title: string, statement: string, fail: (s: typeof staff[number]) => boolean, redIfAny: boolean, detail: (n: number) => string): Check => {
    const failing = staff.filter(fail);
    const status: CheckStatus = failing.length === 0 ? 'green' : redIfAny ? 'red' : 'amber';
    return { id, title, statement, status, count: failing.length, total: staff.length, detail: detail(failing.length), items: failing.slice(0, CAP).map(staffLink) };
  };

  /**
   * Supervision and spot checks measure the supervision of people who deliver
   * care. An owner who delivers none, or a registered manager supervised by
   * the provider rather than by the service, is not in that population — and
   * counting them reports a structure as a failure.
   *
   * They are excluded from the count and SAID so in the detail, the same way
   * clients in hospital are named in the service-review check. A number that
   * went down for a reason nobody can see is worse than the one it replaced.
   */
  const inScope = staff.filter((s) => !s.supervisionExempt);
  const outOfScope = staff.length - inScope.length;
  const scopeNote = outOfScope
    ? ` ${outOfScope} staff member(s) are not in scope for supervision (owner, registered manager).`
    : '';

  /**
   * A first supervision is due three months after somebody starts, so a new
   * carer is not overdue on their first day — they are new.
   *
   * It only applies to somebody who has never had one. Once a supervision
   * exists, its own next-review date governs, and a recent start date cannot
   * excuse a review that has already come and gone.
   *
   * And only from a RECORDED start date. createdAt is when the record was
   * made, which for anybody added in a bulk import is long after they
   * actually joined — using it would hand three months' grace to people who
   * have been here for years, which is the one direction this must not fail
   * in. No start date on file, no grace.
   */
  const SUPERVISION_GRACE_MONTHS = 3;
  const withinFirstMonths = (start: Date | null): boolean => {
    if (!start) return false;
    const due = new Date(start);
    due.setMonth(due.getMonth() + SUPERVISION_GRACE_MONTHS);
    return due > now();
  };
  const newStarters = inScope.filter((s) => !latestSup.get(s.id) && withinFirstMonths(s.employmentStartDate)).length;
  const newStarterNote = newStarters
    ? ` ${newStarters} in their first ${SUPERVISION_GRACE_MONTHS} months, so not yet due.`
    : '';
  const supervisedCheck = (id: string, title: string, statement: string, fail: (s: typeof staff[number]) => boolean, redIfAny: boolean, detail: (n: number) => string, over = inScope, note = scopeNote): Check => {
    const failing = over.filter(fail);
    const status: CheckStatus = failing.length === 0 ? 'green' : redIfAny ? 'red' : 'amber';
    return {
      id, title, statement, status,
      count: failing.length, total: over.length,
      detail: detail(failing.length) + note,
      items: failing.slice(0, CAP).map(staffLink),
    };
  };

  // A spot check observes care being delivered, so office-only staff are not in
  // scope for it even though they ARE in scope for supervision. staffRole says
  // which is which: CARE delivers the regulated activity, OFFICE is admin only.
  const observable = inScope.filter((s) => s.staffRole !== 'OFFICE');
  const notObservable = inScope.length - observable.length;
  const observableNote = notObservable
    ? ` ${notObservable} office-based staff member(s) deliver no care, so a spot check does not apply to them.`
    : '';

  const slClients = clients.filter((c) => c.careType === 'SUPPORTED_LIVING');

  // Clients whose package is paused rather than running. A service review is
  // a conversation about care being delivered, so one cannot be held while
  // somebody is in hospital or their package is on hold - and counting it as
  // overdue reports a pause as a governance failure. They stay in every other
  // check: an allergy or a resuscitation status is wanted whatever is
  // happening, and matters more in hospital, not less. The clock restarts the
  // day they come back, because the due date itself has not moved.
  const servicePaused = (c: { status: string }) => c.status === 'HOSPITALISED' || c.status === 'ON_HOLD';
  const receivingCare = clients.filter((c) => !servicePaused(c));
  // Doses that fell due while the client was in hospital or away on respite
  // are not missed medication - the service was not giving them. See
  // lib/awayDoses.ts.
  // Keep the dates, not just the names. The chart a manager opens from here
  // starts on the CURRENT month, and a 30-day window reaches back into the
  // last one - so a name on its own sends them looking at a clean November for
  // a dose that was missed in October, and the check reads as a false alarm.
  const missedMedByClient = new Map<string, Date[]>();
  for (const m of await dropAwayDoses(missedMedRows)) {
    const list = missedMedByClient.get(m.serviceUserId) ?? [];
    list.push(m.scheduledFor);
    missedMedByClient.set(m.serviceUserId, list);
  }
  // scheduledFor is UK wall-clock encoded as UTC - read it back in UTC or the
  // date shifts by the server's offset.
  const doseDay = (d: Date) => `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}`;
  const missedDates = (dates: Date[]): string => {
    const days = [...new Set(dates.sort((a, b) => a.getTime() - b.getTime()).map(doseDay))];
    return days.length <= 3 ? days.join(', ') : `${days.slice(0, 3).join(', ')} +${days.length - 3} more`;
  };

  const safe: Check[] = [
    {
      id: 'safeguarding_lead', title: 'Named safeguarding lead', statement: 'Safeguarding · Reg 13',
      status: sgSettings?.safeguardingLeadId ? 'green' : 'red', count: sgSettings?.safeguardingLeadId ? 0 : 1, total: 1,
      detail: sgSettings?.safeguardingLeadId
        ? 'A safeguarding lead is named for the service.'
        : 'No safeguarding lead is named. Set one in Settings.',
      items: sgSettings?.safeguardingLeadId ? [] : [{ id: 'lead', label: 'Name a safeguarding lead', link: '/settings' }],
    },
    {
      id: 'safeguarding_open', title: 'Safeguarding concerns progressed', statement: 'Safeguarding · Reg 13',
      status: stale.length ? 'amber' : 'green', count: stale.length, total: openConcerns.length,
      detail: stale.length
        ? `${stale.length} safeguarding concern(s) have been open for more than 30 days.`
        : openConcerns.length
          ? `${openConcerns.length} concern(s) open, all raised within the last 30 days.`
          : 'No safeguarding concerns are currently open.',
      items: concernItems(stale),
    },
    {
      id: 'safeguarding_referral_ref', title: 'Referrals evidenced', statement: 'Safeguarding · Reg 13',
      status: refMissing.length ? 'red' : 'green', count: refMissing.length, total: openConcerns.length,
      detail: refMissing.length
        ? `${refMissing.length} concern(s) are marked referred to the local authority with no reference number recorded.`
        : 'Every referred concern carries a local authority reference.',
      items: concernItems(refMissing),
    },
    clientCheck('allergies_recorded', 'Allergies recorded', 'Safe care and treatment · Reg 12',
      (c) => !c.allergies, true, (n) => n ? `${n} active client(s) have no allergy record. Blank is not the same as none - record "None known" where that is the answer.` : 'Every active client has an allergy record.'),
    clientCheck('resuscitation_status', 'Resuscitation status known', 'Planning for the future · Reg 9',
      (c) => !c.dnacprStatus, false, (n) => n ? `${n} active client(s) have no DNACPR or ReSPECT status recorded.` : 'Resuscitation status is recorded for every active client.'),
    clientCheck('risk_assessments', 'Risk assessments in place', 'Involving people to manage risks · Reg 12',
      (c) => (riskTypesBy.get(c.id)?.size ?? 0) === 0, true, (n) => n ? `${n} active client(s) have no risk assessment on record.` : 'Every active client has at least one risk assessment.'),
    {
      id: 'missed_meds', title: 'Medication administration', statement: 'Medicines optimisation · Reg 12',
      status: missedMedByClient.size ? 'red' : 'green', count: missedMedByClient.size, total: clients.length,
      detail: missedMedByClient.size
        ? `Missed medications recorded for ${missedMedByClient.size} client(s) in the last 30 days. The dates are listed below - open that month on the MAR chart, not the current one.`
        : 'No missed medications in the last 30 days.',
      items: [...missedMedByClient.entries()].slice(0, CAP).map(([id, dates]) => {
        const c = clients.find((x) => x.id === id);
        const link = c ? clientLink(c) : { id, label: 'Client' };
        return { ...link, label: `${link.label} - ${missedDates(dates)}` };
      }),
    },
    staffCheck('training_expired', 'Mandatory training current', 'Safe and effective staffing · Reg 18',
      (s) => expiredTrainingStaff.has(s.id), true, (n) => n ? `${n} staff member(s) have expired training.` : 'No expired training on record.'),
  ];

  const effective: Check[] = [
    {
      id: 'capacity_best_interest', title: 'Best-interest decisions recorded', statement: 'Consent to care · Reg 11',
      status: noBestInterest.length ? 'red' : 'green', count: noBestInterest.length, total: lacking.length,
      detail: noBestInterest.length
        ? `${noBestInterest.length} assessment(s) found a person lacks capacity with no best-interest decision recorded. A finding on its own authorises nothing.`
        : lacking.length
          ? 'Every finding that someone lacks capacity has a best-interest decision behind it.'
          : 'No assessment has found that anyone lacks capacity.',
      items: noBestInterest.slice(0, CAP).map(capacityLink),
    },
    {
      id: 'capacity_review', title: 'Capacity assessments in date', statement: 'Consent to care · Reg 11',
      status: staleCapacity.length ? 'amber' : 'green', count: staleCapacity.length, total: capacityRows.length,
      detail: staleCapacity.length
        ? `${staleCapacity.length} capacity assessment(s) are past their review date. Capacity can return, and a stale finding gets used as though it has not.`
        : 'No capacity assessment is overdue a review.',
      items: staleCapacity.slice(0, CAP).map(capacityLink),
    },
    {
      id: 'capacity_deprivation', title: 'Deprivation of liberty raised', statement: 'Consent to care · Reg 11',
      status: dolUnraised.length ? 'red' : 'green', count: dolUnraised.length, total: capacityRows.filter((r) => r.deprivationConcern).length,
      detail: dolUnraised.length
        ? `${dolUnraised.length} arrangement(s) flagged as a possible deprivation of liberty have not been raised with anyone.`
        : 'Every possible deprivation of liberty has been raised.',
      items: dolUnraised.slice(0, CAP).map(capacityLink),
    },
    {
      id: 'legal_authority_evidence', title: 'Authority to decide evidenced', statement: 'Consent to care · Reg 11',
      status: authorityUnchecked.length ? 'amber' : 'green', count: authorityUnchecked.length, total: authorities.length,
      detail: authorityUnchecked.length
        ? `${authorityUnchecked.length} recorded authority(ies) are unregistered, or nobody has recorded seeing the document. An unregistered LPA confers nothing.`
        : authorities.length
          ? 'Every recorded authority has been seen and, where it applies, registered.'
          : 'No attorneys, deputies or advance decisions recorded.',
      items: authorityUnchecked.slice(0, CAP).map(authorityLink),
    },
    clientCheck('care_plan_missing', 'Care plan in place', 'Assessing needs · Reg 9',
      (c) => !carePlanBy.has(c.id), true, (n) => n ? `${n} active client(s) have no care plan.` : 'Every active client has a care plan.'),
    clientCheck('care_plan_review', 'Care plan reviews up to date', 'Assessing needs / Monitoring outcomes · Reg 9',
      (c) => { const p = carePlanBy.get(c.id); return !!p?.reviewDate && p.reviewDate < now(); }, false, (n) => n ? `${n} care plan review(s) are overdue.` : 'No overdue care plan reviews.'),
    clientCheck('consent_contract', 'Consent / contract of care', 'Consent to care and treatment · Reg 11',
      (c) => !hasType(c.id, 'CONTRACT_OF_CARE'), false, (n) => n ? `${n} active client(s) have no contract of care on file.` : 'Every active client has a contract of care.'),
    clientCheck('review_overdue', 'Service reviews up to date', 'Monitoring and improving outcomes · Reg 17',
      (c) => { const d = latestReview.get(c.id); return !!d && d < now(); }, false,
      (n) => {
        const paused = clients.length - receivingCare.length;
        const note = paused ? ` ${paused} client(s) in hospital or on hold are not counted.` : '';
        return (n ? `${n} service review(s) are overdue.` : 'No overdue service reviews.') + note;
      },
      receivingCare),
  ];

  /**
   * Somebody who cannot contribute to their own profile, with nobody able to
   * speak for them, can be taken out of scope on their file - and is then
   * SAID to be, the same way staff out of scope for supervision are. A count
   * that dropped with no visible reason would be worse than the amber it
   * replaced.
   *
   * Likes and dislikes work the same way but are a SEPARATE decision: a
   * carer can usually see what someone enjoys without being told, so being
   * out of scope for a profile does not take you out of scope for these.
   */
  const outNote = (n: number, what: string) =>
    n ? ` ${n} client(s) are not in scope for ${what}, with the reason on their file.` : '';

  const profilePop = clients.filter((c) => !c.profileExempt);
  const profileNote = outNote(clients.length - profilePop.length, 'a profile');

  const likesPop = clients.filter((c) => !c.likesExempt);
  const likesNote = outNote(clients.length - likesPop.length, 'likes & dislikes');

  const caring: Check[] = [
    clientCheck('one_page_profile', 'Person-centred profile', 'Treating people as individuals · Reg 9',
      (c) => !hasType(c.id, 'ONE_PAGE_PROFILE'), false,
      (n) => (n ? `${n} active client(s) have no One-Page Profile.` : 'Every active client has a One-Page Profile.') + profileNote,
      profilePop),
    clientCheck('likes_dislikes', 'Likes & dislikes recorded', 'Independence, choice and control · Reg 9',
      (c) => !likesSet.has(c.id), false,
      (n) => (n ? `${n} active client(s) have no likes & dislikes recorded.` : 'Likes & dislikes recorded for every active client.') + likesNote,
      likesPop),
  ];

  const responsive: Check[] = [
    clientCheck('sl_support_plan', 'Supported-living support plan', 'Person centred care · Reg 9',
      (c) => !hasType(c.id, 'SL_SUPPORT_PLAN'), false, (n) => n ? `${n} supported-living client(s) have no support plan.` : 'Every supported-living client has a support plan.', slClients),
    {
      id: 'complaints', title: 'Complaints log', statement: 'Listening to and involving people · Reg 16',
      status: 'green', count: complaints.length, total: complaints.length,
      detail: complaints.length
        ? `${complaints.length} complaint(s) and ${compliments.length} compliment(s) recorded in the last 12 months.`
        : `No complaints recorded in the last 12 months. ${compliments.length} compliment(s) on record.`,
      items: [],
    },
    {
      id: 'complaints_acknowledged', title: 'Complaints acknowledged promptly', statement: 'Listening to and involving people · Reg 16',
      status: ackLate.length ? 'red' : 'green', count: ackLate.length, total: open.length,
      detail: ackLate.length
        ? `${ackLate.length} open complaint(s) have gone more than ${ACK_DAYS} days without being acknowledged.`
        : 'Every open complaint has been acknowledged in time.',
      items: ackLate.slice(0, CAP).map(complaintLabel),
    },
    {
      id: 'complaints_responded', title: 'Complaints answered', statement: 'Listening to and involving people · Reg 16',
      status: respLate.length ? 'red' : 'green', count: respLate.length, total: open.length,
      detail: respLate.length
        ? `${respLate.length} complaint(s) have been open more than ${RESPONSE_DAYS} days with no response recorded.`
        : 'No complaint has been open longer than ' + RESPONSE_DAYS + ' days without a response.',
      items: respLate.slice(0, CAP).map(complaintLabel),
    },
    {
      id: 'complaints_ombudsman', title: 'Right to escalate explained', statement: 'Listening to and involving people · Reg 16',
      status: noSignpost.length ? 'amber' : 'green', count: noSignpost.length, total: complaints.length,
      detail: noSignpost.length
        ? `${noSignpost.length} closed complaint(s) were not upheld in full with no record that the person was told they could go to the Ombudsman.`
        : 'Everyone whose complaint was not upheld in full was told they could take it further.',
      items: noSignpost.slice(0, CAP).map(complaintLabel),
    },
  ];

  const wellled: Check[] = [
    {
      id: 'speak_up', title: 'Freedom to speak up', statement: 'Freedom to speak up · Well-led',
      status: openDisclosures.filter((c) => c.raisedAt < daysAgo(30)).length ? 'amber' : 'green',
      count: openDisclosures.filter((c) => c.raisedAt < daysAgo(30)).length, total: openDisclosures.length,
      detail: openDisclosures.length
        ? `${openDisclosures.length} whistleblowing disclosure(s) open.`
        : 'No whistleblowing disclosures are currently open.',
      items: openDisclosures.filter((c) => c.raisedAt < daysAgo(30)).slice(0, CAP)
        .map((c) => ({ id: c.id, label: 'Open more than 30 days', link: '/safeguarding' })),
    },
    {
      id: 'unassigned_shifts', title: 'Upcoming visits covered', statement: 'Governance / staffing · Reg 17 & 18',
      status: unassigned > 0 ? 'amber' : 'green', count: unassigned, total: 0,
      detail: unassigned > 0 ? `${unassigned} visit(s) in the next 7 days have no carer assigned.` : 'All visits in the next 7 days are covered.',
      items: unassigned > 0 ? [{ id: 'schedule', label: `${unassigned} unassigned visit(s) — open the schedule`, link: '/schedule' }] : [],
    },
    supervisedCheck('supervision_overdue', 'Staff supervisions up to date', 'Safe and effective staffing · Reg 18',
      (s) => {
        const d = latestSup.get(s.id);
        // Had one: its own next-review date decides, whenever they started.
        if (d !== undefined && d !== null) return d < now();
        return !withinFirstMonths(s.employmentStartDate);
      }, true,
      (n) => (n ? `${n} staff member(s) are overdue (or have no) supervision.` : 'All staff supervisions are up to date.') + newStarterNote),
    {
      id: 'audit_programme', title: 'Care audits carried out', statement: 'Governance · Reg 17',
      status: audits.length === 0 ? 'red' : 'green', count: audits.length, total: audits.length,
      detail: audits.length
        ? `${audits.length} audit(s) recorded, across ${latestAudits.length} area(s).`
        : 'No audits recorded. Reg 17 asks for regular checks on care plans, MAR charts, daily notes, recruitment files and call monitoring.',
      items: [],
    },
    {
      id: 'audit_due', title: 'Audits in date', statement: 'Governance · Reg 17',
      status: auditsDue.length ? 'amber' : 'green', count: auditsDue.length, total: latestAudits.length,
      detail: auditsDue.length
        ? `${auditsDue.length} audit(s) are past the date they were due to run again.`
        : latestAudits.length
          ? 'Every audit area is within its schedule.'
          : 'No audit schedule set.',
      items: auditsDue.slice(0, CAP).map(auditLink),
    },
    {
      id: 'improvement_actions', title: 'Improvement actions on time', statement: 'Governance · Reg 17',
      status: actionsOverdue.length ? 'red' : 'green', count: actionsOverdue.length, total: openActions.length,
      detail: actionsOverdue.length
        ? `${actionsOverdue.length} improvement action(s) are past their due date.`
        : openActions.length
          ? `${openActions.length} action(s) open, none overdue.`
          : 'No improvement actions outstanding.',
      items: actionsOverdue.slice(0, CAP).map(actionLink),
    },
    {
      id: 'policy_library', title: 'Policy register in place', statement: 'Governance · Reg 17',
      status: policies.length === 0 ? 'red' : 'green', count: policies.length, total: policies.length,
      detail: policies.length
        ? `${policies.length} polic${policies.length === 1 ? 'y' : 'ies'} on the register.`
        : 'No policies on the register. Reg 17 asks for the policies the service runs on, with the document and the date it was last reviewed.',
      items: [],
    },
    {
      id: 'policy_review', title: 'Policies reviewed in the last year', statement: 'Governance · Reg 17',
      status: stalePolicies.length ? 'amber' : 'green', count: stalePolicies.length, total: policies.length,
      detail: stalePolicies.length
        ? `${stalePolicies.length} polic${stalePolicies.length === 1 ? 'y has' : 'ies have'} no review recorded in the last ${POLICY_REVIEW_MONTHS} months.`
        : 'Every policy has been reviewed within the last year.',
      items: stalePolicies.slice(0, CAP).map(policyLink),
    },
    supervisedCheck('spot_check_overdue', 'Spot checks up to date', 'Governance · Reg 17',
      // Never checked only counts against the service once the new starter's
      // first three months are up — the same grace supervision gets, and for
      // the same reason.
      (s) => { const d = latestSpot.get(s.id); return d ? d < daysAgo(180) : !withinFirstMonths(s.employmentStartDate); }, false,
      (n) => n ? `${n} care staff have had no spot check in the last 6 months.` : 'Every member of care staff has a recent spot check.',
      observable, scopeNote + observableNote),
    {
      id: 'incidents', title: 'Accidents & incidents register', statement: 'Learning culture · Reg 12 & 17',
      status: 'green', count: incidents.length, total: incidents.length,
      detail: incidents.length
        ? `${incidents.length} accident(s), incident(s) and near miss(es) recorded in the last 12 months.`
        : 'No incidents recorded in the last 12 months.',
      items: [],
    },
    {
      id: 'candour_decision', title: 'Duty of candour considered', statement: 'Duty of candour · Reg 20',
      status: candourUndecided.length ? 'amber' : 'green',
      count: candourUndecided.length, total: candourRelevant.length,
      detail: candourUndecided.length
        ? `${candourUndecided.length} incident(s) in the last 12 months have no duty of candour decision recorded. Deciding it does not apply is also an answer.`
        : candourRelevant.length
          ? 'Duty of candour has been considered on every incident in the last 12 months.'
          : 'No incidents in the last 12 months needed a duty of candour decision.',
      items: candourUndecided.slice(0, CAP).map(incidentLabel),
    },
    {
      id: 'candour_done', title: 'Duty of candour discharged', statement: 'Duty of candour · Reg 20',
      status: candourOutstanding.length ? 'red' : 'green',
      count: candourOutstanding.length, total: incidents.filter((i) => i.candourRequired === true).length,
      detail: candourOutstanding.length
        ? `${candourOutstanding.length} incident(s) where candour applies are missing the notification or the written follow-up.`
        : 'Every incident where candour applies has been notified and followed up in writing.',
      items: candourOutstanding.slice(0, CAP).map(incidentLabel),
    },
  ];

  const blocks: Record<string, Check[]> = { safe, effective, caring, responsive, wellled };
  const keyQuestions: KeyQuestionBlock[] = KEY_QUESTIONS.map((kq) => ({ key: kq.key, label: kq.label, checks: blocks[kq.key], score: scoreOf(blocks[kq.key]) }));
  const allScored = keyQuestions.flatMap((k) => k.checks).filter((c) => c.status !== 'info');
  const overallRaw = Math.round(keyQuestions.reduce((s, k) => s + k.score, 0) / keyQuestions.length);
  const overallScore = allScored.every((c) => c.status === 'green') ? overallRaw : Math.min(overallRaw, 99);

  // Manual self-assessment (stored per company).
  const settings = await prisma.orgSettings.findFirst();
  let selfAssessment: Record<string, unknown> = {};
  if (settings?.cqcSelfAssessment) { try { selfAssessment = JSON.parse(settings.cqcSelfAssessment); } catch { selfAssessment = {}; } }

  return { generatedAt: new Date().toISOString(), overallScore, keyQuestions, selfAssessment };
}

export async function getReadiness(_req: AuthRequest, res: Response) {
  const readiness = await computeReadiness();
  // Anything the service has already put right closes itself here, so the
  // manager is never asked to tick off work the records show finished. Only
  // recompute when something actually closed - otherwise the improvement
  // actions tile would report the count from a moment ago.
  // Express 4 does not catch an async throw, and the page has no error state,
  // so a failure here would spin forever. Reporting beats reconciling.
  let closed = 0;
  try {
    closed = await reconcileAuditActions(async () => readiness.keyQuestions.flatMap((k) => k.checks));
  } catch (err) {
    console.error('Improvement-action reconcile failed:', err);
  }
  res.json(closed ? await computeReadiness() : readiness);
}

/**
 * GET /api/cqc/statements - every CQC quality statement, its automated
 * result, the evidence behind it and any management review.
 *
 * The same readiness object the dashboard renders, grouped by statement, so
 * the dashboard, this view and the exported report cannot show different
 * answers to the same question.
 */
export async function getStatements(req: AuthRequest, res: Response) {
  const readiness = await computeReadiness();
  // Named clients and staff only for those who may already see them.
  const maySeeRecords = await userHasPermission(req, 'manage_cqc');
  const statements = await assessStatements(readiness, maySeeRecords);
  res.json({
    generatedAt: readiness.generatedAt,
    overallScore: readiness.overallScore,
    keyQuestions: readiness.keyQuestions.map((k) => ({ key: k.key, label: k.label, score: k.score })),
    statements,
    methodology: methodology(statements),
    evidenceVisible: maySeeRecords,
  });
}

/**
 * POST /api/cqc/statements/:key/review - record a manager's judgement.
 *
 * Always an INSERT. The previous review is not overwritten, because "what did
 * we say last quarter, and who changed it" is the question Reg 17 asks and a
 * mutable row cannot answer it.
 */
export async function reviewStatement(req: AuthRequest, res: Response) {
  const statement = STATEMENTS_BY_KEY.get(req.params.key);
  if (!statement) return res.status(404).json({ error: 'No such quality statement.' });

  const b = req.body as Record<string, unknown>;
  const status = String(b.status ?? '').trim().toUpperCase();
  if (!REVIEWABLE_STATUSES.includes(status as never)) {
    return res.status(400).json({ error: `status must be one of ${REVIEWABLE_STATUSES.join(', ')}.` });
  }
  const rationale = String(b.rationale ?? '').trim();
  if (!rationale) {
    return res.status(400).json({ error: 'Say why. A rating with no reasoning is not an assessment.' });
  }

  // Keep what the data said at the moment of the decision, so a later
  // divergence is attributable rather than mysterious.
  const readiness = await computeReadiness();
  const assessed = await assessStatements(readiness, false);
  const systemNow = assessed.find((a) => a.key === statement.key)?.systemStatus ?? null;

  const review = await prisma.statementReview.create({
    data: {
      statementKey: statement.key,
      status,
      rationale: rationale.slice(0, 4000),
      evidence: (String(b.evidence ?? '').trim() || null)?.slice(0, 4000) ?? null,
      systemStatusAtReview: systemNow,
      reviewedById: req.user!.id,
    },
  });

  await logAudit(
    req,
    'CQC_STATEMENT_REVIEWED',
    statement.label,
    `assessed as ${status}${systemNow && systemNow !== status ? ` (system says ${systemNow})` : ''}`,
  );
  res.status(201).json(review);
}

export async function saveSelfAssessment(req: AuthRequest, res: Response) {
  const companyId = getTenant()?.companyId;
  if (!companyId) return res.status(400).json({ error: 'No company in scope' });
  let json = '{}';
  const raw = (req.body as { selfAssessment?: unknown }).selfAssessment;
  if (raw !== undefined) {
    const str = typeof raw === 'string' ? raw : JSON.stringify(raw);
    try { JSON.parse(str); json = str; } catch { return res.status(400).json({ error: 'selfAssessment must be valid JSON' }); }
  }
  await prisma.orgSettings.upsert({ where: { companyId }, update: { cqcSelfAssessment: json }, create: { companyId, cqcSelfAssessment: json } });
  res.json({ ok: true });
}

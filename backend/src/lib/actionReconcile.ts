import { prisma } from './prisma';
import { parseRequirements } from './staffCompliance';
import { loadOrgSettings } from '../controllers/settingsController';
import { staffFileCompliance } from '../controllers/userController';

/**
 * Closing an improvement action the service has already put right.
 *
 * An audit run raises one action per failing check. Without this, fixing the
 * thing and closing the action are two separate jobs, and the second one is
 * the one nobody does - so the improvement plan fills up with work that was
 * finished weeks ago and the Reg 17 tile reads red for paperwork rather than
 * for care. The fix is to let the evidence close the action: when the check
 * the action came from reads green, the action closes itself.
 *
 * Three rules keep that honest:
 *
 *  - Only a POSITIVE green closes anything. A check that has disappeared from
 *    the readiness sweep, or a staff-file requirement no longer on the
 *    configured checklist, leaves the action open. Failing to find the
 *    evidence is not the same as finding it.
 *  - Amber is not fixed. Half the clients having a review is not a review.
 *  - Checks that go green because time passed are excluded entirely - see
 *    TIME_WINDOW_CHECKS below.
 *
 * The close is recorded as the system's, not the manager's: evidence says what
 * was observed and when, completedById stays null, and the audit log names
 * "system" as the actor. An inspector should be able to tell which actions a
 * person signed off and which the data did.
 */

export interface ReadinessCheckLite {
  id: string;
  title: string;
  status: string;
}

/**
 * Checks that measure a rolling window, so they turn green when the window
 * moves rather than when anyone acts. An unassigned visit stops being "in the
 * next 7 days" by going unstaffed and passing; a missed dose leaves the
 * 30-day count without its reason ever being recorded. Closing either one
 * automatically would be closing it by the calendar, which is precisely the
 * governance an inspection is testing for. These stay a human decision.
 */
const TIME_WINDOW_CHECKS = new Set(['unassigned_shifts', 'missed_meds']);

/** `Offer Letter — 10 staff`, as buildRecruitmentAudit titles them. */
const STAFF_DOC_TITLE = /^(.+?)\s+—\s+\d+\s+staff$/;

const ukDate = (d: Date) =>
  d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });

/**
 * Closes every open audit-raised action whose finding no longer stands.
 *
 * `loadChecks` is a thunk rather than a value so that the readiness sweep is
 * only paid for when there is something to reconcile, and so this module does
 * not import cqcController - auditRunner already imports it the other way.
 *
 * Returns how many actions were closed; 0 means the caller's view of the
 * improvement plan is still current.
 */
export async function reconcileAuditActions(
  loadChecks: () => Promise<ReadinessCheckLite[]>,
): Promise<number> {
  const open = await prisma.improvementAction.findMany({
    where: { status: { in: ['OPEN', 'IN_PROGRESS'] }, source: 'AUDIT', auditId: { not: null } },
    select: { id: true, title: true, evidence: true },
  });
  if (open.length === 0) return 0;

  const checks = await loadChecks();
  const byTitle = new Map(checks.map((c) => [c.title, c]));

  // Only load the staff-file picture if an action actually needs it.
  const needsStaffFiles = open.some((a) => STAFF_DOC_TITLE.test(a.title));
  let outstandingDocs: Set<string> | null = null;
  let configuredDocs: Set<string> | null = null;
  if (needsStaffFiles) {
    const [rows, settings] = await Promise.all([staffFileCompliance(), loadOrgSettings()]);
    outstandingDocs = new Set(rows.flatMap((r) => r.missing));
    configuredDocs = new Set(parseRequirements(settings.staffFileRequirements).map((r) => r.label));
  }

  const today = ukDate(new Date());
  let closed = 0;

  for (const action of open) {
    let evidence: string | null = null;

    const staffDoc = action.title.match(STAFF_DOC_TITLE);
    if (staffDoc) {
      const item = staffDoc[1].trim();
      // Still on the checklist, and nobody active is short of it.
      if (configuredDocs?.has(item) && outstandingDocs && !outstandingDocs.has(item)) {
        evidence = `Closed automatically on ${today}: no active staff file is missing "${item}".`;
      }
    } else {
      const check = byTitle.get(action.title);
      if (check && check.status === 'green' && !TIME_WINDOW_CHECKS.has(check.id)) {
        evidence = `Closed automatically on ${today}: the "${check.title}" check read green on the CQC readiness screen.`;
      }
    }
    if (!evidence) continue;

    // Anything already written in the evidence box is somebody's working note
    // on an action in progress. Append to it rather than overwrite it.
    const kept = action.evidence?.trim();
    const finalEvidence = kept ? `${kept}\n\n${evidence}` : evidence;

    // Guarded by status so two page loads at once cannot close it twice.
    const { count } = await prisma.improvementAction.updateMany({
      where: { id: action.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      data: { status: 'DONE', evidence: finalEvidence, completedAt: new Date(), completedById: null },
    });
    if (count !== 1) continue;
    closed += 1;

    try {
      await prisma.auditLog.create({
        data: {
          actorId: null,
          actorName: 'system',
          action: 'IMPROVEMENT_ACTION_AUTO_CLOSED',
          target: action.id,
          details: `Action closed by the readiness sweep: ${action.title}`,
        },
      });
    } catch (err) {
      console.error('Auto-close audit log failed:', err);
    }
  }

  return closed;
}

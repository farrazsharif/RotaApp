import { prisma } from './prisma';
import { DEFAULT_REQUIREMENTS, parseRequirements } from './staffCompliance';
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
 *    the readiness sweep leaves its action open. Failing to find the evidence
 *    is not the same as finding it.
 *  - Amber is not fixed. Half the clients having a review is not a review.
 *  - A check that goes green because time passed closes nothing - see
 *    NO_AUTO_CLOSE below.
 *
 * Two kinds of action can never be satisfied on their own terms, and those are
 * withdrawn rather than left to go overdue forever: a live operational measure
 * that should not have been raised as an action at all, and a staff-file
 * requirement the office has since taken off the checklist. Those are set
 * CANCELLED, never DONE, and the evidence says in as many words that the thing
 * was not met - an action nobody can work on must not be counted as one the
 * service completed.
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
 * moves rather than when anyone acts. A missed dose leaves the 30-day count
 * without its reason ever being recorded, so a green reading there is the
 * calendar talking and not the service - and closing an action on it would be
 * exactly the governance an inspection is testing for. The action is real;
 * only closing it is a human decision.
 */
const NO_AUTO_CLOSE = new Set(['missed_meds']);

/**
 * Checks that are a live position rather than a body of work, and so are no
 * longer raised as actions at all (see LIVE_MEASURE_CHECKS in auditRunner).
 * Any raised before that change are withdrawn here: what they described is a
 * different set of visits every week, so no amount of work closes them.
 */
const LIVE_MEASURE_CHECKS = new Set(['unassigned_shifts']);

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
  let storedRequirements = false;
  if (needsStaffFiles) {
    const [rows, settings] = await Promise.all([staffFileCompliance(), loadOrgSettings()]);
    outstandingDocs = new Set(rows.flatMap((r) => r.missing));
    const requirements = parseRequirements(settings.staffFileRequirements);
    configuredDocs = new Set(requirements.map((r) => r.label));
    // parseRequirements falls back to the built-in checklist when nothing is
    // stored, which is right for scoring a file and WRONG as grounds for
    // withdrawing an action: a service whose labels are its own would have
    // every one of its actions read as "no longer a requirement" the moment
    // that setting was cleared or reset. So absence only counts as evidence
    // when the list being compared against is the service's own.
    storedRequirements = requirements !== DEFAULT_REQUIREMENTS;
  }

  const today = ukDate(new Date());
  let closed = 0;

  for (const action of open) {
    let evidence: string | null = null;
    // DONE means the service put it right. CANCELLED means the action itself
    // no longer stands. Conflating the two would flatter the improvement plan.
    let outcome: 'DONE' | 'CANCELLED' = 'DONE';

    const staffDoc = action.title.match(STAFF_DOC_TITLE);
    if (staffDoc) {
      const item = staffDoc[1].trim();
      if (storedRequirements && configuredDocs && !configuredDocs.has(item)) {
        // Renamed or removed in Settings since the audit ran. Nothing can
        // satisfy it as written: the requirement is not measured under this
        // name, so no file can be short of it and none can be shown to hold
        // it either. Withdraw it, and say plainly which it is.
        outcome = 'CANCELLED';
        evidence =
          `Withdrawn automatically on ${today}: "${item}" is no longer one of the staff file ` +
          `requirements under that name, so this action can no longer be worked on or ` +
          `evidenced. It is NOT recorded as met. If the requirement still applies, the next ` +
          `audit will raise it under its current name, against the files that are short of it.`;
      } else if (configuredDocs?.has(item) && outstandingDocs && !outstandingDocs.has(item)) {
        // Still on the checklist, and nobody active is short of it.
        evidence = `Closed automatically on ${today}: no active staff file is missing "${item}".`;
      }
    } else {
      const check = byTitle.get(action.title);
      if (check && LIVE_MEASURE_CHECKS.has(check.id)) {
        outcome = 'CANCELLED';
        evidence =
          `Withdrawn automatically on ${today}: "${check.title}" measures the position right now, ` +
          `not a piece of work, so it is no longer raised as an improvement action. It is NOT ` +
          `recorded as met - it is tracked live on the CQC readiness screen and the schedule, ` +
          `where it is acted on the same day.`;
      } else if (check && check.status === 'green' && !NO_AUTO_CLOSE.has(check.id)) {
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
      data: { status: outcome, evidence: finalEvidence, completedAt: new Date(), completedById: null },
    });
    if (count !== 1) continue;
    closed += 1;

    try {
      await prisma.auditLog.create({
        data: {
          actorId: null,
          actorName: 'system',
          action: outcome === 'CANCELLED'
            ? 'IMPROVEMENT_ACTION_AUTO_WITHDRAWN'
            : 'IMPROVEMENT_ACTION_AUTO_CLOSED',
          target: action.id,
          details: `${outcome === 'CANCELLED' ? 'Action withdrawn' : 'Action closed'}`
            + ` by the readiness sweep: ${action.title}`,
        },
      });
    } catch (err) {
      console.error('Auto-close audit log failed:', err);
    }
  }

  return closed;
}

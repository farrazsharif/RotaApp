/**
 * Clear the duplicate clock records blocking the ClockRecord unique index.
 *
 * There is meant to be one clock record per carer per visit, enforced by a
 * partial unique index on (userId, shiftId). Postgres will not build a unique
 * index over data that already breaks it, so while a single duplicate pair
 * exists the index is skipped at EVERY boot (see ensureColumns.ts) - and the
 * idempotent duplicate-handling in clockIn, which catches the unique violation
 * and hands back the existing record, can never fire. That is how more
 * duplicates get in: the guard meant to stop them is the thing they prevent.
 *
 * The deploy log names only the FIRST pair Postgres trips over, so fixing one
 * by hand in Attendance can leave the index still failing with no sign of how
 * many are left. This lists all of them.
 *
 * Which record is deleted, and which is kept:
 *   - A record with no clock-out, alongside a sibling that HAS one, is the
 *     abandoned half of a double clock-in. That is the one to drop.
 *   - Where several are complete, the EARLIEST clock-in is kept: it is when the
 *     carer actually arrived, and the later row is the retry.
 *   - Where that would discard a longer worked period, the group is reported
 *     and left alone, because that is a payroll decision and not mine. Pass
 *     --force to delete anyway, after you have looked at the hours.
 *
 * Nothing is deleted without --apply. Run the dry run first and read it.
 *
 *   cd backend
 *   npx ts-node --transpile-only scripts/clearDuplicateClockRecords.ts
 *   npx ts-node --transpile-only scripts/clearDuplicateClockRecords.ts --apply
 *
 * DATABASE_URL is read from the environment (backend/.env). It is never
 * written down here and is not printed.
 *
 * Afterwards: redeploy, and confirm the boot log no longer says "ClockRecord
 * unique index guard skipped". From that point duplicates are impossible.
 */

import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const APPLY = process.argv.includes('--apply');
const FORCE = process.argv.includes('--force');

const hhmm = (d: Date) =>
  d.toLocaleString('en-GB', { timeZone: 'Europe/London', dateStyle: 'short', timeStyle: 'short' });

const hours = (a: Date, b: Date | null) =>
  b ? `${Math.round(((b.getTime() - a.getTime()) / 3_600_000) * 100) / 100}h` : 'still open';

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set. Put it in backend/.env and run again.');
    process.exit(1);
  }

  // Every (carer, visit) pair holding more than one clock record. Records with
  // no visit (shiftId NULL) are exempt from the index and so are not duplicates.
  const groups = await prisma.clockRecord.groupBy({
    by: ['userId', 'shiftId'],
    where: { shiftId: { not: null } },
    _count: { _all: true },
    having: { shiftId: { _count: { gt: 1 } } },
  });

  if (groups.length === 0) {
    console.log('No duplicate clock records. The unique index should build on the next deploy.');
    return;
  }

  console.log(`${groups.length} duplicate pair${groups.length === 1 ? '' : 's'} found.\n`);

  let toDelete: string[] = [];
  let heldBack = 0;

  for (const g of groups) {
    const records = await prisma.clockRecord.findMany({
      where: { userId: g.userId, shiftId: g.shiftId },
      orderBy: { clockIn: 'asc' },
      include: {
        user: { select: { firstName: true, lastName: true } },
        shift: {
          select: {
            date: true, startTime: true, endTime: true, visitName: true,
            serviceUser: { select: { firstName: true, lastName: true } },
            site: { select: { name: true } },
          },
        },
      },
    });
    if (records.length < 2) continue;

    const who = `${records[0].user.firstName} ${records[0].user.lastName}`;
    const s = records[0].shift;
    const whose = s?.site?.name
      ?? (s?.serviceUser ? `${s.serviceUser.firstName} ${s.serviceUser.lastName}` : 'no client');
    const when = s ? `${s.date.toISOString().slice(0, 10)} ${s.startTime}-${s.endTime}` : 'unknown visit';

    console.log(`${who} — ${whose} — ${when}${s?.visitName ? ` (${s.visitName})` : ''}`);
    for (const r of records) {
      console.log(`    ${r.id}  in ${hhmm(r.clockIn)}  ${hours(r.clockIn, r.clockOut)}`);
    }

    const complete = records.filter((r) => r.clockOut);
    const open = records.filter((r) => !r.clockOut);

    // The clean case: one real record, plus abandoned open ones beside it.
    if (complete.length === 1 && open.length > 0) {
      toDelete.push(...open.map((r) => r.id));
      console.log(`    -> keep ${complete[0].id}, delete ${open.length} abandoned open record(s)\n`);
      continue;
    }

    // All of them still open: keep the first arrival, drop the retries.
    if (complete.length === 0) {
      toDelete.push(...records.slice(1).map((r) => r.id));
      console.log(`    -> keep the earliest (${records[0].id}), delete ${records.length - 1} retry/retries\n`);
      continue;
    }

    // Several complete records. Keeping the earliest is right when they are the
    // same shift recorded twice, but if a later one covers MORE time then the
    // hours differ and somebody's pay turns on which survives.
    const keep = complete[0];
    const longest = complete.reduce((a, b) =>
      (b.clockOut!.getTime() - b.clockIn.getTime()) > (a.clockOut!.getTime() - a.clockIn.getTime()) ? b : a,
    );
    if (longest.id !== keep.id && !FORCE) {
      heldBack += 1;
      console.log(`    -> HELD BACK: the earliest record is not the longest, so the hours differ.`);
      console.log(`       Check the pay for this visit, then re-run with --force.\n`);
      continue;
    }
    toDelete.push(...records.filter((r) => r.id !== keep.id).map((r) => r.id));
    console.log(`    -> keep ${keep.id}, delete ${records.length - 1} other(s)\n`);
  }

  console.log(`${toDelete.length} record(s) to delete${heldBack ? `, ${heldBack} group(s) held back for review` : ''}.`);

  if (!APPLY) {
    console.log('\nDry run — nothing was deleted. Re-run with --apply once the above looks right.');
    return;
  }
  if (toDelete.length === 0) return;

  const { count } = await prisma.clockRecord.deleteMany({ where: { id: { in: toDelete } } });
  console.log(`Deleted ${count}.`);
  if (heldBack > 0) {
    console.log(`${heldBack} group(s) still block the index — review them and re-run with --force.`);
  } else {
    console.log('Redeploy; the unique index will build and duplicates become impossible.');
  }
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());

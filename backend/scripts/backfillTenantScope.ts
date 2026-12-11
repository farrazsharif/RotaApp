/**
 * Fill in the missing companyId on the five models that were never
 * tenant-scoped, so they can be scoped without hiding anything.
 *
 * Five models carry `companyId String? // tenant scope (app-enforced via
 * Prisma extension)` in the schema but are absent from TENANT_MODELS in
 * src/lib/prisma.ts. The column was added and the model was never listed, so
 * the extension neither stamps companyId on create nor filters reads by it:
 *
 *   SupportLogEntry, RespitePeriod, Placement, LiveInDailyLog, Supervision
 *
 * (OrgCode is also absent and is MEANT to be — a phone looks up its company
 * code before it has a session, so that lookup cannot be tenant-scoped.)
 *
 * Two consequences, one visible and one not:
 *
 *   - Reads are unscoped. GET /api/support-log filters only by shiftId or
 *     serviceUserId, and any authenticated user may call it, so one company's
 *     carer can read another company's entries given an id. Supervisions and
 *     live-in daily logs sit behind their own routes but have the same hole.
 *
 *   - Counting rows by companyId always returns zero. That is how carers lost
 *     their support log: lib/features.ts derives `supportLog` by counting
 *     SupportLogEntry WHERE companyId = the company, got zero forever, and the
 *     carer app used that flag to decide whether to FETCH the entries. They
 *     were written and never shown (Change 234).
 *
 * Adding the models to TENANT_MODELS without this backfill would be worse than
 * leaving them: every existing row has companyId null, so scoped reads would
 * match none of them and years of support logs and supervisions would vanish
 * from the office in one deploy. Backfill first, scope second.
 *
 * Where each row's company comes from — the parent that is already scoped:
 *
 *   SupportLogEntry  -> ServiceUser.companyId  (via serviceUserId)
 *   RespitePeriod    -> ServiceUser.companyId  (via serviceUserId)
 *   Placement        -> ServiceUser.companyId  (via serviceUserId)
 *   LiveInDailyLog   -> ServiceUser.companyId  (via serviceUserId)
 *   Supervision      -> User.companyId         (via userId, the staff member)
 *
 * Nothing is written without --apply. Run the dry run and read it first:
 *
 *   cd backend
 *   npx ts-node --transpile-only scripts/backfillTenantScope.ts
 *   npx ts-node --transpile-only scripts/backfillTenantScope.ts --apply
 *
 * Rows whose parent is missing, or whose parent has no companyId, are COUNTED
 * AND LEFT ALONE. A guessed tenant on a care record is worse than a null one:
 * null is visibly broken, a wrong company is a confidentiality breach that
 * looks fine. Those rows are listed so they can be settled by hand.
 *
 * DATABASE_URL is read from backend/.env. It is never printed.
 *
 * Afterwards: add the five models to TENANT_MODELS and deploy. Re-running this
 * is harmless — it only ever touches rows whose companyId is still null.
 */

import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const APPLY = process.argv.includes('--apply');

type Plan = {
  /** Prisma client property, e.g. prisma.supportLogEntry */
  model: 'supportLogEntry' | 'respitePeriod' | 'placement' | 'liveInDailyLog' | 'supervision';
  label: string;
  /** The column holding the parent id. */
  parentKey: 'serviceUserId' | 'userId';
  /** Which table the parent lives in. */
  parent: 'serviceUser' | 'user';
};

const PLANS: Plan[] = [
  { model: 'supportLogEntry', label: 'SupportLogEntry', parentKey: 'serviceUserId', parent: 'serviceUser' },
  { model: 'respitePeriod', label: 'RespitePeriod', parentKey: 'serviceUserId', parent: 'serviceUser' },
  { model: 'placement', label: 'Placement', parentKey: 'serviceUserId', parent: 'serviceUser' },
  { model: 'liveInDailyLog', label: 'LiveInDailyLog', parentKey: 'serviceUserId', parent: 'serviceUser' },
  { model: 'supervision', label: 'Supervision', parentKey: 'userId', parent: 'user' },
];

async function run() {
  console.log(APPLY ? 'APPLYING changes.\n' : 'DRY RUN — nothing will be written. Use --apply to write.\n');

  let totalFixable = 0;
  let totalOrphan = 0;
  let totalWritten = 0;

  for (const plan of PLANS) {
    const table = (prisma as any)[plan.model];
    const total = await table.count();
    const rows = await table.findMany({
      where: { companyId: null },
      select: { id: true, [plan.parentKey]: true },
    });

    if (rows.length === 0) {
      console.log(`${plan.label}: ${total} rows, none missing a company. Nothing to do.`);
      continue;
    }

    // Resolve every distinct parent in one query rather than one per row.
    const parentIds = [...new Set(rows.map((r: any) => r[plan.parentKey]).filter(Boolean))] as string[];
    const parents = await (prisma as any)[plan.parent].findMany({
      where: { id: { in: parentIds } },
      select: { id: true, companyId: true },
    });
    const companyOf = new Map<string, string | null>(parents.map((p: any) => [p.id, p.companyId]));

    // Group the rows by the company they should belong to.
    const byCompany = new Map<string, string[]>();
    const orphans: { id: string; parentId: string; why: string }[] = [];
    for (const row of rows as any[]) {
      const parentId = row[plan.parentKey];
      if (!parentId) {
        orphans.push({ id: row.id, parentId: '(none)', why: 'row has no parent id' });
        continue;
      }
      if (!companyOf.has(parentId)) {
        orphans.push({ id: row.id, parentId, why: 'parent record no longer exists' });
        continue;
      }
      const companyId = companyOf.get(parentId) || null;
      if (!companyId) {
        orphans.push({ id: row.id, parentId, why: 'parent has no companyId either' });
        continue;
      }
      const list = byCompany.get(companyId) ?? [];
      list.push(row.id);
      byCompany.set(companyId, list);
    }

    const fixable = [...byCompany.values()].reduce((n, l) => n + l.length, 0);
    totalFixable += fixable;
    totalOrphan += orphans.length;

    console.log(`${plan.label}: ${total} rows, ${rows.length} missing a company`);
    for (const [companyId, ids] of byCompany) {
      const company = await prisma.company.findUnique({ where: { id: companyId }, select: { name: true } });
      console.log(`   ${ids.length.toString().padStart(5)} -> ${company?.name ?? '(unknown company)'}`);
    }
    if (orphans.length) {
      console.log(`   ${orphans.length} CANNOT be resolved and are being left alone:`);
      for (const o of orphans.slice(0, 10)) {
        console.log(`     ${o.id}  parent ${o.parentId}  (${o.why})`);
      }
      if (orphans.length > 10) console.log(`     ...and ${orphans.length - 10} more`);
    }

    if (APPLY) {
      for (const [companyId, ids] of byCompany) {
        // Chunked: an id list the width of a whole table is a query that can
        // be refused for its size, and a half-applied model is harder to read
        // than a half-applied chunk.
        for (let i = 0; i < ids.length; i += 500) {
          const slice = ids.slice(i, i + 500);
          const res = await table.updateMany({
            where: { id: { in: slice }, companyId: null },
            data: { companyId },
          });
          totalWritten += res.count;
        }
      }
      console.log(`   written: ${fixable}`);
    }
    console.log('');
  }

  console.log('—'.repeat(60));
  console.log(`resolvable rows: ${totalFixable}`);
  console.log(`left alone:      ${totalOrphan}`);
  if (APPLY) {
    console.log(`rows updated:    ${totalWritten}`);
    console.log('\nNow add these models to TENANT_MODELS in src/lib/prisma.ts and deploy:');
    console.log("  'SupportLogEntry', 'RespitePeriod', 'Placement', 'LiveInDailyLog', 'Supervision'");
    if (totalOrphan > 0) {
      console.log(`\nWARNING: ${totalOrphan} rows still have no company and WILL disappear from`);
      console.log('the office once scoping is on. Settle them before deploying that change.');
    }
  } else {
    console.log('\nNothing was written. Re-run with --apply once the numbers above look right.');
  }
}

run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

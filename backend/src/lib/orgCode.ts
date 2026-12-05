import { randomInt } from 'crypto';

// The six-digit code a carer types on first launch to say which system they
// belong to. See the OrgCode model for why it is digits and not a name.

/** Where this deployment's own companies live. */
export const OWN_API_BASE = process.env.PUBLIC_API_BASE || 'https://api.caremid.co.uk/api';

// 100000-999999: always six digits, never a leading zero to be lost when
// somebody pastes it into a spreadsheet. Drawn with crypto rather than
// Math.random so codes are not predictable from one another - they are issued
// in sequence as companies sign up, and a guessable code is a free hint that a
// company exists.
function candidate(): string {
  return String(randomInt(100000, 1000000));
}

/**
 * Issue a code for a company, or return the one it already has.
 *
 * Idempotent: safe to call on every boot and again at signup. Collisions are
 * retried rather than forced, because a duplicate would send a carer to the
 * wrong company's backend — the one failure here that actually matters.
 */
export async function ensureOrgCode(
  prisma: any,
  company: { id: string; name: string },
  apiBase: string = OWN_API_BASE,
): Promise<string | null> {
  const existing = await prisma.orgCode.findFirst({
    where: { companyId: company.id },
    select: { code: true },
  });
  if (existing) return existing.code;

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = candidate();
    try {
      await prisma.orgCode.create({
        data: { code, companyId: company.id, name: company.name, apiBase },
      });
      return code;
    } catch (e) {
      // P2002 = the code was taken between the check and the write. Try another.
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
  }
  console.error(`Could not issue an org code for ${company.id} after 10 attempts.`);
  return null;
}

/**
 * Give every company a code, and register the other deployment.
 *
 * Additive: it only ever inserts rows, so it is safe to run at every boot while
 * live companies are being served.
 */
export async function backfillOrgCodes(prisma: any): Promise<void> {
  try {
    // Care Solutions Ltd runs on its own deployment with its own database.
    // Caremid hosts the registry for both, so it holds a row it cannot resolve
    // to a tenant of its own — hence companyId null.
    const solutions = process.env.SOLUTIONS_API_BASE || 'https://api.solutions.caremid.co.uk/api';
    const already = await prisma.orgCode.findFirst({ where: { apiBase: solutions }, select: { id: true } });
    if (!already) {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const code = candidate();
        try {
          await prisma.orgCode.create({
            data: { code, companyId: null, name: 'Care Solutions Ltd', apiBase: solutions },
          });
          console.log(`Issued org code ${code} for Care Solutions Ltd.`);
          break;
        } catch (e) {
          if ((e as { code?: string }).code !== 'P2002') throw e;
        }
      }
    }

    const companies = await prisma.company.findMany({ select: { id: true, name: true } });
    for (const c of companies) {
      const before = await prisma.orgCode.findFirst({ where: { companyId: c.id }, select: { id: true } });
      if (before) continue;
      const code = await ensureOrgCode(prisma, c);
      if (code) console.log(`Issued org code ${code} for ${c.name}.`);
    }
  } catch (e) {
    console.error('Org code backfill skipped:', (e as Error).message);
  }
}

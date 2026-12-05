// What the carer app is allowed to show for one company.
//
// There is now ONE carer app serving more than one backend — Apple rejected the
// near-identical second app under Guideline 4.3(a), so the two were merged and
// the carer types a company code on first launch. The app therefore cannot
// assume what exists: a Caremid-only screen calling an endpoint that a
// different deployment has never had would 404 in a carer's face mid-visit.
//
// So every backend states what it has, and the app hides anything not claimed.
// A missing or false flag hides the feature, which means a backend that has not
// been updated yet fails safe rather than fails loud.

export interface CarerFeatures {
  supportedLiving: boolean;
  charts: boolean;
  placements: boolean;
  finance: boolean;
  supportLog: boolean;
  clientSafety: boolean;
  riskAssessments: boolean;
}

/** Nothing claimed. What a caller gets when anything goes wrong. */
export const NO_FEATURES: CarerFeatures = {
  supportedLiving: false,
  charts: false,
  placements: false,
  finance: false,
  supportLog: false,
  clientSafety: false,
  riskAssessments: false,
};

const KEYS = Object.keys(NO_FEATURES) as (keyof CarerFeatures)[];

/** Read a stored blob back, keeping only keys we know and coercing to boolean. */
function parse(raw: unknown): CarerFeatures | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    const out = { ...NO_FEATURES };
    for (const k of KEYS) out[k] = obj[k] === true;
    return out;
  } catch {
    return null;
  }
}

/**
 * Work out, from what this company actually has, which features to claim.
 *
 * Counts only — it reads nothing for writing. Two of the flags are not about
 * the company at all but about the BACKEND: every Caremid tenant has client
 * safety and risk assessments available, because the endpoints exist here. It
 * is Solutions that returns false for those, by having none of it.
 */
async function derive(prisma: any, companyId: string): Promise<CarerFeatures> {
  const any = async (model: string, where: Record<string, unknown>) =>
    (await prisma[model].count({ where: { companyId, ...where } })) > 0;

  const [slSite, slClient, charts, placements, finance, supportLog] = await Promise.all([
    any('site', { supportedLiving: true }),
    any('serviceUser', { careType: 'SUPPORTED_LIVING' }),
    any('serviceUser', { careCharts: { notIn: ['', '[]'] } }),
    any('placement', {}),
    any('financialTransaction', {}),
    any('supportLogEntry', {}),
  ]);

  return {
    supportedLiving: slSite || slClient,
    charts,
    placements,
    finance,
    supportLog,
    clientSafety: true,
    riskAssessments: true,
  };
}

/**
 * This company's features, derived ONCE and then stored.
 *
 * Deliberately not re-derived afterwards. A flag that followed the data would
 * make a screen appear or vanish on a carer's phone because somebody in the
 * office edited a client record, and a carer part-way through a visit should
 * never watch the app change shape around them. The cost is that a company who
 * later takes on supported living needs the flag turning on by hand — a fair
 * trade for a stable screen.
 *
 * Never throws: login must not fail because a flag could not be worked out.
 */
export async function featuresForCompany(prisma: any, companyId: string | null | undefined): Promise<CarerFeatures> {
  if (!companyId) return NO_FEATURES;
  try {
    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: { features: true },
    });
    const stored = parse(company?.features);
    if (stored) return stored;

    const derived = await derive(prisma, companyId);
    await prisma.company.update({
      where: { id: companyId },
      data: { features: JSON.stringify(derived) },
    });
    return derived;
  } catch (e) {
    console.error('Feature flags unavailable, claiming none:', (e as Error).message);
    return NO_FEATURES;
  }
}

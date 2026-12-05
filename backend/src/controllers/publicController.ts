import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';

// Resolve a company code to the backend that company lives on.
//
// Unauthenticated by necessity: the carer types this on first launch, BEFORE
// they have anywhere to log in to. It answers with a name and an API address
// and nothing else — no listing, no search. A wrong code returns exactly the
// same 404 as a well-formed one, so it cannot be used to discover who is on the
// system.
//
// OrgCode is deliberately NOT a tenant model (see lib/prisma.ts), because there
// is no tenant in scope when this runs.
export async function resolveOrgCode(req: Request, res: Response) {
  const raw = typeof req.params.code === 'string' ? req.params.code : '';
  // Trim only. Codes are six digits, and a carer typing one on a phone will
  // paste a stray space long before they get the digits wrong.
  const code = raw.trim();
  if (!/^\d{4,10}$/.test(code)) return res.status(404).json({ error: 'Unknown code' });

  const org = await prisma.orgCode.findFirst({
    where: { code, active: true },
    select: { code: true, name: true, apiBase: true },
  });
  if (!org) return res.status(404).json({ error: 'Unknown code' });

  res.json(org);
}

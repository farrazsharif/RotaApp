// What this carer's backend admits to having.
//
// One app serves more than one care provider now, and they do not run the same
// system: Caremid has supported living, care charts, placements, finance and
// support logs; Caremid Solutions has none of them and no endpoints to serve
// them from. So the backend states what exists and the app hides the rest.
//
// The rule is fail-safe, not fail-loud: ANYTHING not explicitly claimed is
// hidden. A backend that has never heard of feature flags therefore switches
// everything off by saying nothing, which is exactly what should happen — a
// screen calling an endpoint that was never built would 404 in a carer's face
// part-way through a visit.

export interface Features {
  supportedLiving: boolean;
  charts: boolean;
  placements: boolean;
  finance: boolean;
  supportLog: boolean;
  clientSafety: boolean;
  riskAssessments: boolean;
}

export const NO_FEATURES: Features = {
  supportedLiving: false,
  charts: false,
  placements: false,
  finance: false,
  supportLog: false,
  clientSafety: false,
  riskAssessments: false,
};

const KEY = 'carer_features';

/** Keep only keys we know, and treat anything but an explicit true as false. */
export function parseFeatures(raw: unknown): Features {
  if (!raw || typeof raw !== 'object') return NO_FEATURES;
  const obj = raw as Record<string, unknown>;
  const out = { ...NO_FEATURES };
  for (const k of Object.keys(NO_FEATURES) as (keyof Features)[]) out[k] = obj[k] === true;
  return out;
}

/**
 * Stored so the app knows what to show before the first request comes back.
 *
 * Without this, every gated screen would flicker in and then out on each cold
 * start while /auth/me was in flight — and worse, would be briefly visible to
 * a carer whose backend does not have it.
 */
export function storeFeatures(f: Features): void {
  try { localStorage.setItem(KEY, JSON.stringify(f)); } catch { /* ignore */ }
}

export function loadFeatures(): Features {
  try { return parseFeatures(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch { return NO_FEATURES; }
}

export function clearFeatures(): void {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

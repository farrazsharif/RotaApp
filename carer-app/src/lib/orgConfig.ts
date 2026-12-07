// Which backend this phone talks to.
//
// There is one carer app now. Apple rejected the near-identical second one
// under Guideline 4.3(a), so instead of baking an API address in at build time
// the carer types a six-digit company code on first launch and the app looks up
// where that company lives.
//
// Two storage layers on purpose:
//
//   - Capacitor Preferences is the durable one. On iOS it survives an app
//     update and a WebView data clear, which localStorage does not reliably.
//   - localStorage is a synchronous mirror, because axios needs an answer the
//     moment a request is made and Preferences only answers asynchronously.
//
// Preferences is imported lazily so the web/PWA bundle stays free of Capacitor.

const KEY_BASE = 'caremid.apiBase';
const KEY_NAME = 'caremid.orgName';
const KEY_CODE = 'caremid.orgCode';

/**
 * Where a phone that has never been told anything should go.
 *
 * This is the migration guard. Care 24's carers update an app they are already
 * signed into; if it asked them for a code they would be standing at a door at
 * six in the morning unable to get in. So an existing session silently keeps
 * the address it has always used, and only a fresh install or a signed-out app
 * ever sees the code screen.
 */
export const DEFAULT_API_BASE =
  import.meta.env.VITE_API_URL || (import.meta.env.PROD ? 'https://api.caremid.co.uk/api' : '/api');

/** The registry. Always Caremid's, whichever backend the carer ends up on. */
const REGISTRY = import.meta.env.PROD ? 'https://api.caremid.co.uk/api' : '/api';

export interface Org {
  code: string;
  name: string;
  apiBase: string;
}

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

/** Synchronous, for axios. Falls back to the default for an existing session. */
export function currentApiBase(): string {
  return read(KEY_BASE) || DEFAULT_API_BASE;
}

export function currentOrg(): Org | null {
  const apiBase = read(KEY_BASE);
  if (!apiBase) return null;
  return { apiBase, name: read(KEY_NAME) || '', code: read(KEY_CODE) || '' };
}

/**
 * Has this phone been told which company it belongs to?
 *
 * A carer who is already signed in counts as settled even without a stored
 * address — see DEFAULT_API_BASE. Asking them again would be asking a question
 * we already know the answer to.
 */
export function orgIsSettled(): boolean {
  return !!read(KEY_BASE) || !!read('carer_token');
}

// True only inside the native app. Checked via the global Capacitor injects,
// so the web bundle never imports Capacitor at all - matching main.tsx.
function isNativeApp(): boolean {
  try {
    return !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.();
  } catch {
    return false;
  }
}

/**
 * Capacitor Preferences, or null when there is none to use.
 *
 * Returned INSIDE an object, never on its own. Preferences is a Proxy that
 * answers every property access, including `then` — and an async function that
 * returns a thenable is resolved by calling its `.then()`, which on the web
 * throws UNIMPLEMENTED. That rejection happened outside the try below, took
 * startup down with it, and left carers looking at a blank white screen.
 *
 * Skipped entirely on the web, where localStorage is already the durable store.
 */
async function prefs(): Promise<{ api: typeof import('@capacitor/preferences').Preferences } | null> {
  if (!isNativeApp()) return null;
  try {
    const mod = await import('@capacitor/preferences');
    return { api: mod.Preferences };
  } catch {
    return null;
  }
}

export async function setOrg(org: Org): Promise<void> {
  try {
    localStorage.setItem(KEY_BASE, org.apiBase);
    localStorage.setItem(KEY_NAME, org.name);
    localStorage.setItem(KEY_CODE, org.code);
  } catch { /* private mode — Preferences below is still the durable copy */ }
  const p = await prefs();
  if (!p) return;
  await Promise.all([
    p.api.set({ key: KEY_BASE, value: org.apiBase }),
    p.api.set({ key: KEY_NAME, value: org.name }),
    p.api.set({ key: KEY_CODE, value: org.code }),
  ]).catch(() => {});
}

/** Switching organisation. Clears the address, NOT the carer's queued work. */
export async function clearOrg(): Promise<void> {
  for (const k of [KEY_BASE, KEY_NAME, KEY_CODE]) {
    try { localStorage.removeItem(k); } catch { /* ignore */ }
  }
  const p = await prefs();
  if (!p) return;
  await Promise.all([
    p.api.remove({ key: KEY_BASE }),
    p.api.remove({ key: KEY_NAME }),
    p.api.remove({ key: KEY_CODE }),
  ]).catch(() => {});
}

/**
 * Copy the durable value back into the synchronous mirror at startup.
 *
 * iOS can clear WebView storage without touching Preferences, which would
 * otherwise read as "this phone has never been set up" and send a carer back to
 * the code screen for no reason.
 */
export async function hydrateOrg(): Promise<void> {
  if (read(KEY_BASE)) return;
  const p = await prefs();
  if (!p) return;
  try {
    const [base, name, code] = await Promise.all([
      p.api.get({ key: KEY_BASE }),
      p.api.get({ key: KEY_NAME }),
      p.api.get({ key: KEY_CODE }),
    ]);
    if (!base.value) return;
    localStorage.setItem(KEY_BASE, base.value);
    if (name.value) localStorage.setItem(KEY_NAME, name.value);
    if (code.value) localStorage.setItem(KEY_CODE, code.value);
  } catch { /* ignore */ }
}

/**
 * Ask the registry which backend a code belongs to.
 *
 * Deliberately not using the shared axios instance: that one points at whatever
 * this phone has already been told, and the whole point here is that it has not
 * been told anything yet.
 */
export async function lookupCode(code: string): Promise<Org | null> {
  const clean = code.trim();
  if (!/^\d{4,10}$/.test(clean)) return null;
  const res = await fetch(`${REGISTRY}/public/org/${clean}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return null;
  const body = await res.json();
  if (!body?.apiBase) return null;
  return { code: body.code, name: body.name, apiBase: body.apiBase };
}

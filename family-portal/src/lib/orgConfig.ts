// Which backend this phone talks to.
//
// Ported from carer-app/src/lib/orgConfig.ts, deliberately as a copy rather
// than a shared package: the carer app is live on TestFlight and in the stores,
// and refactoring under it to save a file here would risk an app carers depend
// on at six in the morning. The two are expected to drift.
//
// The reason it exists at all is the same reason it exists there. Apple
// rejected a near-identical second carer app under Guideline 4.3(a), so an app
// cannot have its API address baked in at build time and be shipped once per
// company. Instead the person types a code on first launch and the app looks up
// where that company lives.
//
// Two storage layers on purpose:
//
//   - Capacitor Preferences is the durable one. On iOS it survives an app
//     update and a WebView data clear, which localStorage does not reliably.
//   - localStorage is a synchronous mirror, because axios needs an answer the
//     moment a request is made and Preferences only answers asynchronously.
//
// Preferences is imported lazily so the web bundle stays free of Capacitor.
// That matters more here than it did for the carer app: this same code is
// served to families on the live website, which must behave exactly as it did
// before any of this existed.

const KEY_BASE = 'caremid.apiBase';
const KEY_NAME = 'caremid.orgName';
const KEY_CODE = 'caremid.orgCode';

/**
 * Where a browser or phone that has never been told anything should go.
 *
 * On the website this is the only value ever used - there is no code screen
 * there, so every family member keeps the behaviour they have today.
 */
export const DEFAULT_API_BASE =
  import.meta.env.VITE_API_URL || (import.meta.env.PROD ? 'https://api.caremid.co.uk/api' : '/api');

/** The registry. Always Caremid's, whichever backend the family ends up on. */
const REGISTRY = import.meta.env.PROD ? 'https://api.caremid.co.uk/api' : '/api';

export interface Org {
  code: string;
  name: string;
  apiBase: string;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Synchronous, for axios. Falls back to the default for the web and for an
 *  existing session. */
export function currentApiBase(): string {
  return read(KEY_BASE) || DEFAULT_API_BASE;
}

/**
 * Where the live-update socket should connect.
 *
 * Derived from the same base rather than hard-coded, which it was until now.
 * A family on another company's backend would otherwise have sent their token
 * to Caremid's server and then sat looking at a page that never updated.
 */
export function currentSocketUrl(): string {
  const base = currentApiBase();
  // Dev goes through the Vite proxy at '/api'; the socket wants the root.
  if (!/^https?:\/\//i.test(base)) return '/';
  return base.replace(/\/api\/?$/, '');
}

export function currentOrg(): Org | null {
  const apiBase = read(KEY_BASE);
  if (!apiBase) return null;
  return { apiBase, name: read(KEY_NAME) || '', code: read(KEY_CODE) || '' };
}

// True only inside the native app. Checked via the global Capacitor injects,
// so the web bundle never imports Capacitor at all.
export function isNativeApp(): boolean {

  try {
    return !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
      ?.isNativePlatform?.();
  } catch {
    return false;
  }
}

/**
 * Has this device been told which company it belongs to?
 *
 * Always true on the website, which has no code screen and never had one.
 * Inside the app, a family member who is already signed in counts as settled
 * even without a stored address, so an app update never locks anybody out.
 */
export function orgIsSettled(): boolean {
  if (!isNativeApp()) return true;
  return !!read(KEY_BASE) || !!read('family_token');
}

/**
 * Capacitor Preferences, or null when there is none to use.
 *
 * Returned INSIDE an object, never on its own. Preferences is a Proxy that
 * answers every property access, including `then` - and an async function that
 * returns a thenable is resolved by calling its `.then()`, which on the web
 * throws UNIMPLEMENTED. In the carer app that rejection happened outside the
 * try below, took startup down with it, and left people looking at a blank
 * white screen. Kept exactly as it was fixed there.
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
  } catch {
    /* private mode - Preferences below is still the durable copy */
  }
  const p = await prefs();
  if (!p) return;
  await Promise.all([
    p.api.set({ key: KEY_BASE, value: org.apiBase }),
    p.api.set({ key: KEY_NAME, value: org.name }),
    p.api.set({ key: KEY_CODE, value: org.code }),
  ]).catch(() => {});
}

/** Switching organisation. */
export async function clearOrg(): Promise<void> {
  for (const k of [KEY_BASE, KEY_NAME, KEY_CODE]) {
    try {
      localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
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
 * otherwise read as "this phone has never been set up" and send somebody back
 * to the code screen for no reason.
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
  } catch {
    /* ignore */
  }
}

/**
 * Ask the registry which backend a code belongs to.
 *
 * Deliberately not using the shared axios instance: that one points at whatever
 * this device has already been told, and the whole point here is that it has
 * not been told anything yet.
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

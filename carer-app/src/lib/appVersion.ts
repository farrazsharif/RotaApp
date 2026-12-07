// Is this app too old to be used?
//
// Carers do not update apps. A fix can sit in the store for weeks while the
// problem it fixes keeps happening on somebody's phone, and the office has no
// way to tell who is on what. So the backend names the oldest version it will
// accept, and anything below it is stopped at the door.
//
// Native only. The web app updates itself through its service worker and has
// no store to send anyone to.

const KEY_MIN = 'carer_min_app_version';

/** True only inside the native app — the web build never touches Capacitor. */
export function isNativeApp(): boolean {
  try {
    return !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.();
  } catch {
    return false;
  }
}

/**
 * Compare dotted version strings. Returns <0, 0 or >0 like a sort comparator.
 *
 * Missing parts count as zero, so "1.1" and "1.1.0" are the same version, and
 * anything unparseable counts as zero rather than throwing — a malformed
 * minimum must not lock anybody out.
 */
export function compareVersions(a: string, b: string): number {
  const pa = String(a).split('.');
  const pb = String(b).split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const na = Number(pa[i]) || 0;
    const nb = Number(pb[i]) || 0;
    if (na !== nb) return na - nb;
  }
  return 0;
}

/**
 * This build's version, from the NATIVE layer.
 *
 * Deliberately not package.json: the web package version is not the version a
 * carer sees in the store, and the store listing is what they are being asked
 * to update. Returns null on the web, and on any failure — "unknown version"
 * must never be treated as "too old".
 *
 * App.getInfo is a Capacitor proxy: its result is destructured immediately
 * rather than returned, so a proxy can never be mistaken for a promise. That
 * mistake produced a blank white app once already.
 */
export async function nativeVersion(): Promise<string | null> {
  if (!isNativeApp()) return null;
  try {
    const { App } = await import('@capacitor/app');
    const info = await App.getInfo();
    const v = info?.version ? String(info.version).trim() : '';
    return v || null;
  } catch {
    return null;
  }
}

/** Remember the minimum so a cold start knows it before the first response. */
export function storeMinVersion(v: string | null | undefined): void {
  try {
    if (v && String(v).trim()) localStorage.setItem(KEY_MIN, String(v).trim());
    else localStorage.removeItem(KEY_MIN);
  } catch { /* ignore */ }
}

export function loadMinVersion(): string | null {
  try { return localStorage.getItem(KEY_MIN); } catch { return null; }
}

import { idbAll, idbAdd, idbDelete, idbAvailable, REJECTED } from './idb';
import api from './axios';

// Offline outbox. When the phone has no signal, a carer's actions are stored on
// the device with the EXACT moment they happened and replayed, in order, as soon
// as the network is back. The server honours the captured time (see
// backend/src/lib/clientTime.ts), so a 7am visit synced at 2pm is still recorded
// as 7am — right hours on the timesheet, right time on the MAR.
export type OutboxKind =
  | 'clock.in'
  | 'clock.out'
  | 'callLog.create'
  | 'supportLog.create'
  | 'med.record'
  | 'finance.create';

export interface OutboxItem {
  seq?: number; // IndexedDB key — also the FIFO order
  id: string;
  kind: OutboxKind;
  payload: Record<string, unknown>;
  receipt?: Blob; // finance only: the photo, uploaded after the txn is created
  receiptName?: string;
  capturedAt: string; // ISO — when the carer actually did it
}

export interface OutboxFailure {
  id: string;
  kind: OutboxKind;
  capturedAt: string;
  error: string;
}

// What each kind of entry is, in words a carer and a manager both use. The
// banner used to say only "1 saved entry couldn't be sent", which told the
// manager it had gone wrong but not WHAT had gone wrong - so there was nothing
// to re-enter and no way to tell a lost clock-in from a lost MAR record.
export const KIND_LABELS: Record<OutboxKind, string> = {
  'clock.in': 'Clock-in',
  'clock.out': 'Clock-out',
  'callLog.create': 'Call log',
  'supportLog.create': 'Support log entry',
  'med.record': 'Medication record',
  'finance.create': 'Money record',
};

const FAILURES_KEY = 'caremid.outboxFailures';

function newId(): string {
  try { return crypto.randomUUID(); } catch { return `${Date.now()}-${Math.random().toString(16).slice(2)}`; }
}

/* ---------------- subscribers (pending count / badges) ---------------- */
type Listener = () => void;
const listeners = new Set<Listener>();
let cache: OutboxItem[] = [];

export function subscribeOutbox(l: Listener): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
export function pendingItems(): OutboxItem[] { return cache; }
export function pendingCount(): number { return cache.length; }

async function refresh(): Promise<void> {
  if (!idbAvailable()) { cache = []; return; }
  try {
    cache = (await idbAll<OutboxItem>()).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  } catch { cache = []; }
  listeners.forEach((l) => l());
}

/* ---------------- failures the carer should be told about ---------------- */
export function outboxFailures(): OutboxFailure[] {
  try { return JSON.parse(localStorage.getItem(FAILURES_KEY) || '[]'); } catch { return []; }
}
// Dismiss only hides the banner. It does NOT touch the rejected entries
// themselves - those are care records, and the carer tapping "Dismiss" to clear
// a red bar off their rota must not be the act that destroys one.
export function clearOutboxFailures(): void {
  localStorage.removeItem(FAILURES_KEY);
  listeners.forEach((l) => l());
}

/** Refused entries still held on this phone, content and all. */
export function rejectedItems(): Promise<(OutboxItem & { error?: string; rejectedAt?: string })[]> {
  if (!idbAvailable()) return Promise.resolve([]);
  return idbAll<OutboxItem & { error?: string; rejectedAt?: string }>(REJECTED).catch(() => []);
}

async function recordFailure(item: OutboxItem, error: string): Promise<void> {
  const list = outboxFailures();
  list.push({ id: item.id, kind: item.kind, capturedAt: item.capturedAt, error });
  try { localStorage.setItem(FAILURES_KEY, JSON.stringify(list.slice(-50))); } catch { /* ignore */ }
  // Keep the entry itself. The note above is only what the banner needs to say;
  // this is the carer's actual recording - the log text, the dose, the times -
  // and until now it was deleted the moment the server refused it, leaving the
  // office a red bar and nothing to re-enter from.
  try {
    const copy: Record<string, unknown> = { ...item, error, rejectedAt: new Date().toISOString() };
    delete copy.seq; // let the rejected store assign its own key
    await idbAdd(copy, REJECTED);
  } catch { /* the note in localStorage still stands */ }
}

/* ---------------- queueing ---------------- */
export async function enqueue(
  kind: OutboxKind,
  payload: Record<string, unknown>,
  opts?: { receipt?: Blob; receiptName?: string; capturedAt?: string },
): Promise<void> {
  await idbAdd<OutboxItem>({
    id: newId(),
    kind,
    payload,
    capturedAt: opts?.capturedAt || new Date().toISOString(),
    ...(opts?.receipt ? { receipt: opts.receipt, receiptName: opts.receiptName } : {}),
  });
  await refresh();
}

// An axios failure with no response is a network/offline problem — queue it.
// Anything with a response is the server actually answering (e.g. a validation
// error), which must surface to the carer rather than being silently queued.
function isNetworkError(e: unknown): boolean {
  const err = e as { response?: unknown; code?: string };
  return !err?.response;
}

// Send now if we can, otherwise queue. Returns null when it was queued.
export async function sendOrQueue<T>(
  kind: OutboxKind,
  payload: Record<string, unknown>,
  online: () => Promise<T>,
  opts?: { receipt?: Blob; receiptName?: string },
): Promise<T | null> {
  const capturedAt = new Date().toISOString();
  if (idbAvailable() && typeof navigator !== 'undefined' && navigator.onLine === false) {
    await enqueue(kind, payload, { ...opts, capturedAt });
    return null;
  }
  try {
    return await online();
  } catch (e) {
    if (idbAvailable() && isNetworkError(e)) {
      await enqueue(kind, payload, { ...opts, capturedAt });
      return null;
    }
    throw e;
  }
}

/* ---------------- replay ---------------- */
async function send(item: OutboxItem): Promise<void> {
  const at = item.capturedAt;
  const p = item.payload;
  switch (item.kind) {
    case 'clock.in':
      // `replay` marks this as a SECOND attempt at something that may already
      // have landed - the server answers an already-recorded clock-in with the
      // existing record instead of refusing it. A live clock-in never carries
      // this, so a carer double-tapping is still told what happened.
      await api.post('/clock/in', { ...p, at, replay: true });
      return;
    case 'clock.out':
      await api.post('/clock/out', { ...p, at });
      return;
    case 'callLog.create':
      await api.post('/call-logs', { ...p, createdAt: at });
      return;
    case 'supportLog.create':
      await api.post('/support-log', { ...p, createdAt: at });
      return;
    case 'med.record':
      await api.post('/medications/administrations', { ...p, recordedAt: at });
      return;
    case 'finance.create': {
      // The receipt upload needs the id the create returns, so the pair is
      // replayed together rather than queued as two independent actions.
      const r = await api.post<{ id: string }>('/financial-transactions', { ...p, date: p.date || at });
      if (item.receipt && r.data?.id) {
        const form = new FormData();
        form.append('file', item.receipt, item.receiptName || 'receipt.jpg');
        await api.post(`/financial-transactions/${r.data.id}/receipt`, form, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
      }
      return;
    }
  }
}

let flushing = false;

// Replay the queue in order. Stops at the first network/server problem so the
// order is preserved and nothing is lost; a permanently-rejected item is dropped
// (with a note for the carer) so it can't block everything behind it forever.
// Told when a flush actually sent something, so the screens can refetch.
// Deliberately a callback rather than an import of the query client: the
// outbox has no business knowing what a React Query cache is, and wiring it
// the other way round makes this file impossible to test on its own.
let onSynced: (() => void) | null = null;

export async function flushOutbox(): Promise<void> {
  if (flushing || !idbAvailable()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (!localStorage.getItem('carer_token')) return; // logged out — keep queued
  flushing = true;
  try {
    const items = (await idbAll<OutboxItem>()).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    let sent = 0;
    for (const item of items) {
      try {
        await send(item);
        sent += 1;
        if (item.seq !== undefined) await idbDelete(item.seq);
      } catch (e) {
        const err = e as { response?: { status?: number; data?: { error?: string } } };
        const status = err.response?.status;
        // 401 = the session expired, not bad data: keep the item and retry
        // after the carer signs in again. Losing a care record here would be
        // silent data loss, so only a genuine refusal is dropped.
        const permanent =
          !!status && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;
        if (permanent) {
          await recordFailure(item, err.response?.data?.error || `Rejected (${status})`);
          if (item.seq !== undefined) await idbDelete(item.seq);
          continue;
        }
        break; // offline again / server down — retry the rest later
      }
    }
    // An item that has gone is no longer in the queued view, and the server
    // view on screen was fetched before it landed. Without a refetch here the
    // entry simply disappears a few seconds after the carer wrote it — the
    // same "my note was deleted" they reported, arriving later.
    if (sent > 0) onSynced?.();
  } finally {
    flushing = false;
    await refresh();
  }
}

let started = false;

// Wire up replay: on startup, whenever the device comes back online, and on a
// slow timer as a backstop (the 'online' event can be unreliable on mobile).
export function startOutbox(synced?: () => void): void {
  if (started || !idbAvailable()) return;
  started = true;
  onSynced = synced ?? null;
  void refresh().then(() => flushOutbox());
  window.addEventListener('online', () => { void flushOutbox(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void flushOutbox();
  });
  setInterval(() => { void flushOutbox(); }, 30_000);
}

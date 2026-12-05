import api from '../lib/axios';
import { sendOrQueue } from '../lib/outbox';
import type { ClockRecord, DueDose, Shift } from '../types';

export const clockApi = {
  myCalls: (date?: string) =>
    api.get<Shift[]>('/clock/my-calls', { params: date ? { date } : {} }).then((r) => r.data),
  dueMeds: () => api.get<{ doses: DueDose[] }>('/clock/due-meds').then((r) => r.data.doses),
  // A specific visit's doses (with recorded status) regardless of clock state —
  // so meds stay visible for review after the call is completed.
  // residentId is only used on a Supported Living house visit, which has no
  // single chart: the carer picks a resident and gets that resident's doses.
  // The carer got there and could not do the visit: no access, or refused.
  // Distinct from cancelled, which means called off before anyone travelled.
  reportFrustrated: (shiftId: string, reason: string) =>
    api.post('/clock/frustrated', { shiftId, reason }).then((r) => r.data),
  shiftMeds: (shiftId: string, residentId?: string) =>
    api
      .get<{ doses: DueDose[] }>(`/clock/shift-meds/${shiftId}`, { params: residentId ? { residentId } : undefined })
      .then((r) => r.data.doses),
  status: () => api.get<{ clockedIn: boolean; record: ClockRecord | null }>('/clock/status').then((r) => r.data),
  // Offline-capable: queued with the real tap time if there is no signal.
  clockIn: (shiftId?: string) =>
    sendOrQueue('clock.in', shiftId ? { shiftId } : {}, () =>
      api.post<ClockRecord & { autoClosed?: AutoClosedVisit | null }>('/clock/in', shiftId ? { shiftId } : {}).then((r) => r.data)),
  clockOut: () =>
    sendOrQueue('clock.out', {}, () => api.post<ClockRecord>('/clock/out').then((r) => r.data)),
  // Correct the actual start and/or end time on your own record (forgot to
  // clock in/out).
  setTimes: (recordId: string, body: { startTime?: string; endTime?: string }) =>
    api.post<ClockRecord>(`/clock/records/${recordId}/times`, body).then((r) => r.data),
  // Record a PAST visit you forgot to clock in/out for — creates the completed
  // record yourself (own assigned visits, within a 7-day window).
  recordMissed: (shiftId: string, body: { clockIn: string; clockOut: string }) =>
    api.post<ClockRecord>('/clock/records/self', { shiftId, ...body }).then((r) => r.data),
};

// A previous visit this clock-in had to auto-close, with the doses nobody
// answered on it. The carer is the only person who knows what happened, so it
// comes back to them rather than disappearing into the audit log.
export interface AutoClosedVisit {
  shiftId: string | null;
  pendingMeds: string[];
}

export interface ClockOutBlockedError {
  error: string;
  pendingMeds: string[];
}

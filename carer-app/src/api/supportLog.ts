import api from '../lib/axios';
import { sendOrQueue } from '../lib/outbox';

export interface SupportLogEntry {
  id: string;
  serviceUserId: string;
  shiftId?: string | null;
  userId?: string | null;
  userName: string;
  body: string;
  domains: string; // JSON array of domain keys
  createdAt: string;
}

export const supportLogApi = {
  list: (shiftId: string) => api.get<SupportLogEntry[]>('/support-log', { params: { shiftId } }).then((r) => r.data),
  // Recent entries for ONE person across their last few visits — the handover
  // read. `days` is honoured by the server (newest first, capped); the caller
  // filters again so an older backend that ignores it still behaves.
  // `before` anchors the window to the visit being read rather than to now, so
  // opening a past visit shows the week leading up to it. Older servers ignore
  // the parameter and the caller filters again, so nothing breaks either way.
  history: (serviceUserId: string, days = 7, before?: string) =>
    api.get<SupportLogEntry[]>('/support-log', { params: { serviceUserId, days, before } }).then((r) => r.data),
  create: (data: { serviceUserId: string; shiftId?: string; body: string; domains?: string[] }) =>
    sendOrQueue('supportLog.create', data as unknown as Record<string, unknown>, () =>
      api.post<SupportLogEntry>('/support-log', data).then((r) => r.data)),
};

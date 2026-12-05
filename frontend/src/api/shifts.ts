import api from '../lib/axios';
import { Shift } from '../types';

export interface ShiftFilters {
  startDate?: string;
  endDate?: string;
  userId?: string;
  serviceUserId?: string;
  includeCover?: boolean;
}

// Before-state of an assignment change, returned by assignCarer so the client
// can offer a one-click Undo.
export interface AssignUndo {
  shifts: { id: string; userId: string | null; coverCarerIds: string[] }[];
}

// Cancellation billing: a cancelled visit may still be chargeable, priced as
// the full visit, a percentage of it, or a custom flat amount.
export interface CancelBilling {
  billable?: boolean;
  chargeType?: 'FULL' | 'PERCENT' | 'CUSTOM';
  chargePercent?: number;
  chargeAmount?: number;
  reason?: string;
}

// One required carer on a house visit: which resident it belongs to, and who
// is filling it (null while it still needs someone).
export interface ResidentSlotInput {
  serviceUserId: string;
  userId: string | null;
}

export interface CreateShiftData {
  /** Per-visit override of the client's flag. null = inherit. */
  timeCritical?: boolean | null;
  userId?: string | null;
  serviceUserId?: string;
  // Supported Living: book the visit against the HOUSE instead of one resident.
  // siteId and serviceUserId are mutually exclusive — the server rejects both.
  siteId?: string;
  slots?: ResidentSlotInput[];
  date: string;
  startTime: string;
  endTime: string;
  visitName?: string;
  cover?: number;
  coverCarerIds?: string[];
  role?: string;
  notes?: string;
  givesMedication?: boolean;
  runId?: string | null;
  repeat?: {
    daysOfWeek: number[];
    endType: 'date' | 'permanent';
    endDate?: string;
  };
}

export const shiftsApi = {
  // Set a house visit's staffing: which residents need how many carers, and who
  // fills each place. Replaces the whole set, optionally across the series.
  setResidentSlots: (
    id: string,
    body: { slots: ResidentSlotInput[]; scope?: 'one' | 'future' | 'days'; days?: number[]; fromDate?: string; toDate?: string },
  ) => api.post<{ message: string; count: number }>(`/shifts/${id}/resident-slots`, body).then((r) => r.data),
  list: (filters?: ShiftFilters) =>
    api.get<Shift[]>('/shifts', { params: filters }).then((r) => r.data),
  // Total non-cancelled shifts in an arbitrary date range (counted in the DB),
  // optionally restricted to given sites. Powers the Schedule range counter.
  count: (filters: { startDate?: string; endDate?: string; siteIds?: string[] }) =>
    api
      .get<{ count: number }>('/shifts/count', {
        params: {
          startDate: filters.startDate,
          endDate: filters.endDate,
          siteIds: filters.siteIds && filters.siteIds.length ? filters.siteIds.join(',') : undefined,
        },
      })
      .then((r) => r.data),
  get: (id: string) => api.get<Shift>(`/shifts/${id}`).then((r) => r.data),
  create: (data: CreateShiftData) => api.post<Shift>('/shifts', data).then((r) => r.data),
  update: (
    id: string,
    data: Partial<CreateShiftData> & {
      status?: string;
      // Optional series-wide carer propagation, handled in the same request.
      assignScope?: 'one' | 'future' | 'days' | 'range';
      assignDays?: number[];
      assignFrom?: string;
      assignTo?: string;
    },
  ) => api.put<Shift>(`/shifts/${id}`, data).then((r) => r.data),
  // hard: true permanently removes the shift (created-in-error); otherwise it's
  // a cancellation that keeps a CANCELLED record with the billing choice.
  delete: (id: string, opts?: { scope?: 'one' | 'future' | 'days'; days?: number[]; until?: string; hard?: boolean } & CancelBilling) =>
    api
      .delete(`/shifts/${id}`, {
        params: {
          scope: opts?.scope,
          days: opts?.days && opts.days.length ? opts.days.join(',') : undefined,
          until: opts?.until || undefined,
          hard: opts?.hard ? '1' : undefined,
          billable: !opts?.hard && opts?.billable ? '1' : undefined,
          chargeType: !opts?.hard && opts?.billable ? opts?.chargeType : undefined,
          chargePercent: !opts?.hard && opts?.billable && opts?.chargeType === 'PERCENT' ? opts?.chargePercent : undefined,
          chargeAmount: !opts?.hard && opts?.billable && opts?.chargeType === 'CUSTOM' ? opts?.chargeAmount : undefined,
          reason: opts?.reason || undefined,
        },
      })
      .then((r) => r.data),
  bulkCreate: (shifts: CreateShiftData[]) =>
    api.post<Shift[]>('/shifts/bulk', { shifts }).then((r) => r.data),
  cancelBulk: (ids: string[], billing?: CancelBilling) =>
    api.post<{ message: string; count: number }>('/shifts/cancel-bulk', { ids, ...(billing || {}) }).then((r) => r.data),
  publish: (id: string) => api.post<Shift>(`/shifts/${id}/publish`).then((r) => r.data),
  // Lengthen a recurring visit: adds occurrences on the same weekdays, at the
  // same times and with the same carer, from where the series currently ends
  // up to `until`. Returns how many were added - 0 with a message when the
  // series already runs that far, or every new date falls inside respite.
  extendSeries: (id: string, until: string) =>
    api
      .post<{ created: number; until?: string; message?: string }>(`/shifts/${id}/extend-series`, { until })
      .then((r) => r.data),
  publishBulk: (ids: string[], opts?: { notify?: 'none' | 'carers' | 'all'; message?: string }) =>
    api.post<{ message: string; count: number; skipped: number }>('/shifts/publish-bulk', { ids, ...(opts || {}) }).then((r) => r.data),
  assignCarer: (id: string, body: { userId?: string | null; coverCarerIds?: string[]; scope?: 'one' | 'future' | 'days' | 'range'; days?: number[]; fromDate?: string; toDate?: string }) =>
    api.post<{ message: string; count: number; undo?: AssignUndo }>(`/shifts/${id}/assign`, body).then((r) => r.data),
  // Revert a bulk assign/unassign to the before-state returned by assignCarer.
  restoreAssignments: (undo: AssignUndo) =>
    api.post<{ message: string; count: number }>('/shifts/restore-assignments', undo).then((r) => r.data),
};

import api from '../lib/axios';

export interface SharedDocument {
  id: string;
  category?: string | null;
  fileName: string;
  contentType: string;
  size: number;
  createdAt: string;
}

export const sharedDocumentsApi = {
  // Only the documents the office has ticked for carers, and only for clients
  // this carer is actually booked in to visit. Returns an empty list when
  // nothing has been shared.
  list: (serviceUserId: string) =>
    api.get<SharedDocument[]>('/shared-documents', { params: { serviceUserId } }).then((r) => r.data),
  // A short-lived signed link, fetched only when the carer taps the file.
  // Nothing here is cached offline: these are the most sensitive files the
  // app can reach, and the offline store is plain localStorage.
  downloadUrl: (id: string) =>
    api.get<{ url: string }>(`/shared-documents/${id}/download`, { params: { inline: '1' } }).then((r) => r.data.url),
};

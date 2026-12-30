import api from '../lib/axios';

export interface SharedDocument {
  id: string;
  category?: string | null;
  fileName: string;
  contentType: string;
  size: number;
  createdAt: string;
}

// The family half of document sharing. Same two handlers the carer app reaches
// at /shared-documents, mounted under /family and answering only for the
// clients this relative is actually linked to, and only for documents the
// office ticked for FAMILY - a file shared with carers alone is not returned.
export const sharedDocumentsApi = {
  list: (serviceUserId: string) =>
    api.get<SharedDocument[]>('/family/documents', { params: { serviceUserId } }).then((r) => r.data),
  // A short-lived signed link, fetched only when the file is tapped, so the
  // browser can open it without carrying an auth header.
  downloadUrl: (id: string) =>
    api.get<{ url: string }>(`/family/documents/${id}/download`, { params: { inline: '1' } }).then((r) => r.data.url),
};

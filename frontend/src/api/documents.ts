import api from '../lib/axios';

export type DocumentOwnerType = 'USER' | 'SERVICE_USER';

export interface DocumentMeta {
  id: string;
  ownerType: DocumentOwnerType;
  ownerId: string;
  category?: string | null;
  // When the document stops being valid (DBS, passport, visa, insurance).
  // Null for the majority, which never expire.
  expiresAt?: string | null;
  // Who outside the office may see this document. Both false unless somebody
  // ticked a box. Always false on a staff file - the server refuses to set
  // them there, so the UI never offers it.
  visibleToCarers: boolean;
  visibleToFamily: boolean;
  fileName: string;
  contentType: string;
  size: number;
  createdAt: string;
  uploadedById?: string | null;
}

export const documentsApi = {
  config: () => api.get<{ configured: boolean }>('/documents/config').then((r) => r.data),
  list: (ownerType: DocumentOwnerType, ownerId: string) =>
    api.get<DocumentMeta[]>('/documents', { params: { ownerType, ownerId } }).then((r) => r.data),
  upload: (
    ownerType: DocumentOwnerType,
    ownerId: string,
    file: File,
    category?: string,
    expiresAt?: string,
    sharing?: { visibleToCarers?: boolean; visibleToFamily?: boolean },
  ) => {
    const fd = new FormData();
    fd.append('ownerType', ownerType);
    fd.append('ownerId', ownerId);
    if (category) fd.append('category', category);
    if (expiresAt) fd.append('expiresAt', expiresAt);
    // Sent only when ticked. Multipart carries everything as a string and the
    // server shares on the exact word 'true', so an unticked box is best left
    // out altogether rather than sent as 'false'.
    if (sharing?.visibleToCarers) fd.append('visibleToCarers', 'true');
    if (sharing?.visibleToFamily) fd.append('visibleToFamily', 'true');
    fd.append('file', file);
    return api
      .post<DocumentMeta>('/documents', fd, { headers: { 'Content-Type': 'multipart/form-data' } })
      .then((r) => r.data);
  },
  // Set or clear an expiry date on a document already uploaded - most files
  // predate this field, so they need filling in without re-uploading.
  setExpiry: (id: string, expiresAt: string | null) =>
    api.patch<DocumentMeta>(`/documents/${id}`, { expiresAt }).then((r) => r.data),
  // Change who an existing document is shared with, without re-uploading it.
  // Only the tick that moved is sent; the server leaves the other alone.
  setSharing: (id: string, patch: { visibleToCarers?: boolean; visibleToFamily?: boolean }) =>
    api.patch<DocumentMeta>(`/documents/${id}`, patch).then((r) => r.data),
  downloadUrl: (id: string, inline = false) =>
    api.get<{ url: string }>(`/documents/${id}/download`, { params: inline ? { inline: '1' } : {} }).then((r) => r.data.url),
  remove: (id: string) => api.delete(`/documents/${id}`).then((r) => r.data),
};

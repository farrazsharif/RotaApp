import api from '../lib/axios';
import type { User } from '../types';
import type { Features } from '../lib/features';

export const authApi = {
  login: (email: string, password: string) =>
    api.post<{ token: string; user: User; features?: Features; minAppVersion?: string | null }>('/auth/login', { email, password }).then((r) => r.data),
  me: () => api.get<User & { features?: Features; minAppVersion?: string | null }>('/auth/me').then((r) => r.data),
  checkSetPasswordToken: (token: string) =>
    api.get<{ valid: boolean }>(`/auth/set-password/${token}`).then((r) => r.data),
  setPassword: (data: { token: string; password: string }) =>
    api.post<{ message: string }>('/auth/set-password', data).then((r) => r.data),
  forgotPassword: (email: string) =>
    api.post<{ message: string }>('/auth/forgot-password', { email }).then((r) => r.data),
};

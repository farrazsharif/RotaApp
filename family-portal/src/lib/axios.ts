import axios from 'axios';
import { currentApiBase } from './orgConfig';

// NOTE: touch to force a family-portal rebuild on Vercel (its per-folder ignored
// build step skips deploys that don't change this folder).
const api = axios.create({
  // Call the Render API directly in production instead of routing every request
  // through Vercel's /api rewrite — proxied REST counted as a Vercel Edge
  // Request each and was burning the free-tier quota. Dev keeps '/api' so the
  // Vite proxy → localhost:4000 still works.
  // Set per request below, not once here: in the app this depends on the
  // company code the phone was given, which is not known at module load. On
  // the website it resolves to exactly the address it always used.
  baseURL: currentApiBase(),
  headers: { 'Content-Type': 'application/json' },
});

api.interceptors.request.use((config) => {
  // Read it fresh every time, so somebody who has just switched organisation
  // is not still talking to the old backend until they kill the app.
  config.baseURL = currentApiBase();
  const token = localStorage.getItem('family_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// Endpoints where a 401 is an ANSWER rather than an expired session: it means
// the details typed in were wrong. Treating those like a dead token wipes the
// page before the form can render "Login failed", so a mistyped password looks
// like an app that silently refuses to let anybody in. Harmless-looking on the
// website, where the reload is quick; inside the app it reads as a crash.
const ANSWERS_WITH_401 = [/\/auth\/login$/, /\/auth\/forgot-password$/, /\/auth\/set-password/];

api.interceptors.response.use(
  (res) => res,
  (err) => {
    const url = String(err.config?.url || '');
    if (err.response?.status === 401 && !ANSWERS_WITH_401.some((re) => re.test(url))) {
      localStorage.removeItem('family_token');
      localStorage.removeItem('family_user');
      window.location.href = '/login';
    }
    return Promise.reject(err);
  },
);

export default api;

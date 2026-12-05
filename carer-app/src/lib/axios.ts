import axios from 'axios';
import { clearOfflineCache } from './offlineCache';
import { currentApiBase } from './orgConfig';

const api = axios.create({
  // Call the Render API directly in production instead of routing every request
  // through Vercel's /api rewrite — proxied REST (the carer app polls every
  // ~15s) counted as a Vercel Edge Request each and was burning the free-tier
  // quota. Sockets already connect straight to Render; this matches that. Dev
  // keeps '/api' so the Vite proxy → localhost:4000 still works.
  // Set per request below, not here: one app now serves more than one backend
  // and which one depends on the company code this phone was given, which is
  // not known at module load.
  baseURL: currentApiBase(),
  headers: { 'Content-Type': 'application/json' },
});

api.interceptors.request.use((config) => {
  // Read it fresh every time. Deciding once at startup would send a carer who
  // has just switched organisation to the old backend until they killed the app.
  config.baseURL = currentApiBase();
  const token = localStorage.getItem('carer_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401) {
      localStorage.removeItem('carer_token');
      localStorage.removeItem('carer_user');
      clearOfflineCache();
      window.location.href = '/login';
    }
    return Promise.reject(err);
  },
);

export default api;

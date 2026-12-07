import { createContext, useContext, useEffect, useState } from 'react';
import { clearOfflineCache } from '../lib/offlineCache';
import { currentOrg, currentApiBase, setOrg } from '../lib/orgConfig';
import { storeMinVersion } from '../lib/appVersion';
import type { ReactNode } from 'react';
import { authApi } from '../api/auth';
import type { User } from '../types';
import { type Features, loadFeatures, storeFeatures, parseFeatures, clearFeatures, NO_FEATURES } from '../lib/features';

interface AuthContextValue {
  user: User | null;
  /** What this carer's backend has. Anything not claimed stays hidden. */
  features: Features;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => {
    const raw = localStorage.getItem('carer_user');
    return raw ? (JSON.parse(raw) as User) : null;
  });

  // Seeded from storage so gated screens do not flicker in and out on a cold
  // start while /auth/me is still in flight.
  const [features, setFeatures] = useState<Features>(() => loadFeatures());

  function applyFeatures(raw: unknown) {
    const f = parseFeatures(raw);
    storeFeatures(f);
    setFeatures(f);
  }

  async function login(email: string, password: string) {
    const { token, user: u, features: f, minAppVersion } = await authApi.login(email, password);
    storeMinVersion(minAppVersion);
    localStorage.setItem('carer_token', token);
    localStorage.setItem('carer_user', JSON.stringify(u));
    applyFeatures(f);
    // Settle which backend this phone belongs to, if it is not settled already.
    // Without this a carer who signed in before the code screen existed counted
    // as settled ONLY while their token lasted — so the day their session ended
    // they were shown a company code screen instead of a login box, and quite
    // reasonably reported that their password had stopped working.
    if (!currentOrg()) {
      void setOrg({ code: '', name: '', apiBase: currentApiBase() });
    }
    setUser(u);
  }

  // Refresh them on every start: a flag the office turned on should reach a
  // carer without making them sign out and in again.
  useEffect(() => {
    if (!localStorage.getItem('carer_token')) return;
    authApi.me()
      .then((me) => { applyFeatures(me.features); storeMinVersion(me.minAppVersion); })
      .catch(() => {});
  }, []);

  function logout() {
    localStorage.removeItem('carer_token');
    localStorage.removeItem('carer_user');
    clearOfflineCache();
    clearFeatures();
    setFeatures(NO_FEATURES);
    setUser(null);
  }

  return <AuthContext.Provider value={{ user, features, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

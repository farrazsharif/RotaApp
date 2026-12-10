import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { hydrateOrg, orgIsSettled } from './lib/orgConfig';
import { compareVersions, loadMinVersion, nativeVersion } from './lib/appVersion';
import UpdateRequired from './components/UpdateRequired';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import LiveSync from './components/LiveSync';
import ClockNotificationTaps from './components/ClockNotificationTaps';
import AndroidBackButton from './components/AndroidBackButton';
import { usePushSubscription } from './lib/usePushSubscription';
import Login from './pages/Login';
import CompanyCode from './pages/CompanyCode';
import SetPassword from './pages/SetPassword';
import Today from './pages/Today';
import Rota from './pages/Rota';
import CallDetail from './pages/CallDetail';
import LiveInPlacement from './pages/LiveInPlacement';
import ServiceUserDetail from './pages/ServiceUserDetail';
import Profile from './pages/Profile';
import TimeOff from './pages/TimeOff';
import ReportIncident from './pages/ReportIncident';
import History from './pages/History';
import Announcements from './pages/Announcements';

function GatedPlacement() {
  const { features } = useAuth();
  if (!features.placements) return <Navigate to="/" replace />;
  return <LiveInPlacement />;
}

// The login screen is a dead end for somebody already signed in: it has no
// bottom nav, so there is no way off it but signing in again. Nothing used to
// reach it, but the iOS back-swipe walks the history and Today's previous
// entry is /login — so one swipe on the first tab stranded a carer there.
//
// The ?sso= handoff is the exception: that param carries a DIFFERENT session
// for Login to adopt, so it must be allowed through even when one is open.
function LoginRoute() {
  const { user } = useAuth();
  const hasSso = new URLSearchParams(window.location.search).has('sso');
  if (user && !hasSso) return <Navigate to="/" replace />;
  return <Login />;
}

function PushRegistration() {
  const { user } = useAuth();
  usePushSubscription(!!user);
  return null;
}

export default function App() {
  // Which company this phone belongs to, settled before anything else renders.
  //
  // `null` means we have not looked yet — the durable copy lives in Capacitor
  // Preferences and only answers asynchronously, and flashing the code screen
  // at a carer who is already set up would be worse than a blank moment.
  const [settled, setSettled] = useState<boolean | null>(null);
  // Checked ONCE, here, at launch. Deliberately not on resume: a carer part-way
  // through recording a visit must never be thrown out of it by an update
  // notice. If they are too old, they find out when they next open the app.
  const [tooOld, setTooOld] = useState<{ version: string; required: string } | null>(null);

  useEffect(() => {
    hydrateOrg().finally(() => setSettled(orgIsSettled()));
    void (async () => {
      const required = loadMinVersion();
      if (!required) return;
      const version = await nativeVersion();
      // Web, or a version we could not read: never block. "Unknown" must not
      // be treated as "too old" — the cost of a wrong block is a carer locked
      // out of a visit, and the cost of a wrong pass is one stale app.
      if (!version) return;
      if (compareVersions(version, required) < 0) setTooOld({ version, required });
    })();
  }, []);

  if (settled === null) return null;
  // Before everything else, including the code screen: there is no point
  // setting up an app that is about to be replaced.
  if (tooOld) return <UpdateRequired version={tooOld.version} required={tooOld.required} />;
  // An invite link has to work on a phone that has never been set up: the carer
  // is being asked to set a password, has no code, and the person who could
  // give them one is the person who sent the link. The code travels IN the link
  // instead — see setPasswordLink on the server.
  const invited = window.location.pathname.startsWith('/set-password');
  // A fresh install, or someone who has signed out and switched organisation.
  // An existing session never lands here: orgIsSettled() counts a stored token
  // as settled, so an app update cannot lock a working carer out.
  if (!settled && !invited) return <CompanyCode onDone={() => setSettled(true)} />;

  return (
    <AuthProvider>
      <BrowserRouter>
        <PushRegistration />
        <LiveSync />
        <ClockNotificationTaps />
        <AndroidBackButton />
        <Routes>
          <Route path="/login" element={<LoginRoute />} />
          <Route path="/set-password" element={<SetPassword />} />
          <Route path="/" element={<ProtectedRoute><Today /></ProtectedRoute>} />
          <Route path="/rota" element={<ProtectedRoute><Rota /></ProtectedRoute>} />
          <Route path="/history" element={<ProtectedRoute><History /></ProtectedRoute>} />
          <Route path="/announcements" element={<ProtectedRoute><Announcements /></ProtectedRoute>} />
          <Route path="/call/:id" element={<ProtectedRoute><CallDetail /></ProtectedRoute>} />
          <Route path="/client/:id" element={<ProtectedRoute><ServiceUserDetail /></ProtectedRoute>} />
          <Route path="/profile" element={<ProtectedRoute><Profile /></ProtectedRoute>} />
          {/* Caremid-only. Routed behind the flag rather than merely hidden, so a
              stale deep link on a backend without placements lands on Today
              instead of a screen that cannot load. */}
          <Route path="/placement/:id" element={<ProtectedRoute><GatedPlacement /></ProtectedRoute>} />
          <Route path="/time-off" element={<ProtectedRoute><TimeOff /></ProtectedRoute>} />
          <Route path="/report-incident" element={<ProtectedRoute><ReportIncident /></ProtectedRoute>} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

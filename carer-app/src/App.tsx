import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { hydrateOrg, orgIsSettled } from './lib/orgConfig';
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

  useEffect(() => {
    hydrateOrg().finally(() => setSettled(orgIsSettled()));
  }, []);

  if (settled === null) return null;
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
          <Route path="/login" element={<Login />} />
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

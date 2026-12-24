import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import LiveSync from './components/LiveSync';
import CompanyCode from './pages/CompanyCode';
import Login from './pages/Login';
import SetPassword from './pages/SetPassword';
import ServiceUsers from './pages/ServiceUsers';
import ServiceUserDetail from './pages/ServiceUserDetail';
import { hydrateOrg, orgIsSettled } from './lib/orgConfig';

export default function App() {
  // null while we are still asking the durable store. On the website
  // orgIsSettled() answers true immediately and hydrateOrg() does nothing, so
  // this resolves on the first tick and the portal renders exactly as before.
  const [settled, setSettled] = useState<boolean | null>(null);

  useEffect(() => {
    hydrateOrg().finally(() => setSettled(orgIsSettled()));
  }, []);

  if (settled === null) return null;

  // An invitation link has to work on a phone that has never been set up: the
  // family member is being asked to set a password, has no code, and the
  // person who could give them one is the person who sent the link.
  const invited = window.location.pathname.startsWith('/set-password');
  // Native app only, on a fresh install or after signing out. Never on the web.
  if (!settled && !invited) return <CompanyCode onDone={() => setSettled(true)} />;

  return (
    <AuthProvider>
      <BrowserRouter>
        <LiveSync />
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/set-password" element={<SetPassword />} />
          <Route path="/" element={<ProtectedRoute><ServiceUsers /></ProtectedRoute>} />
          <Route path="/client/:id" element={<ProtectedRoute><ServiceUserDetail /></ProtectedRoute>} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

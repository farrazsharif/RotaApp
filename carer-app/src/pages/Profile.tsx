import { useNavigate } from 'react-router-dom';
import Layout from '../components/Layout';
import { useAuth } from '../contexts/AuthContext';
import { clearOrg, currentOrg } from '../lib/orgConfig';

export default function Profile() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const org = currentOrg();

  function handleLogout() {
    logout();
    navigate('/login');
  }

  // Changing which company this phone belongs to. Signs out first on purpose:
  // the session belongs to the old backend and would be meaningless against
  // the new one, and leaving it behind would show a carer another company's
  // name while still holding somebody else's token.
  async function handleSwitchOrg() {
    if (!confirm('Switch to a different organisation? You will need your company code and your login.')) return;
    logout();
    await clearOrg();
    window.location.reload();
  }

  return (
    <Layout title="Profile">
      <div className="bg-white rounded-2xl p-5 shadow-sm border border-gray-200 text-center">
        <div className="w-16 h-16 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center text-2xl font-bold mx-auto mb-3">
          {user?.firstName?.[0]}{user?.lastName?.[0]}
        </div>
        <p className="font-semibold text-gray-800 text-lg">{user?.firstName} {user?.lastName}</p>
        <p className="text-sm text-gray-500">{user?.email}</p>
        {user?.phone && <p className="text-sm text-gray-500">{user.phone}</p>}
      </div>

      <button
        onClick={() => navigate('/announcements')}
        className="w-full mt-4 bg-white border border-gray-200 rounded-xl py-3.5 px-4 flex items-center justify-between shadow-sm"
      >
        <span className="flex items-center gap-2 font-semibold text-gray-800">📣 Announcements</span>
        <span className="text-gray-400">›</span>
      </button>

      <button
        onClick={() => navigate('/time-off')}
        className="w-full mt-4 bg-white border border-gray-200 rounded-xl py-3.5 px-4 flex items-center justify-between shadow-sm"
      >
        <span className="flex items-center gap-2 font-semibold text-gray-800">🏖️ Time Off</span>
        <span className="text-gray-400">›</span>
      </button>

      {/* Google Play and the App Store both require the privacy policy to be
          reachable from inside the app, not just from the store listing.
          target="_blank" makes Capacitor open it in the system browser rather
          than navigating the app's own webview away from the app. */}
      <a
        href="https://caremid.co.uk/privacy"
        target="_blank"
        rel="noreferrer"
        className="w-full mt-4 bg-white border border-gray-200 rounded-xl py-3.5 px-4 flex items-center justify-between shadow-sm"
      >
        <span className="flex items-center gap-2 font-semibold text-gray-800">🔒 Privacy Policy</span>
        <span className="text-gray-400">›</span>
      </a>

      <button
        onClick={handleLogout}
        className="w-full mt-4 bg-white border border-red-200 text-red-600 rounded-xl py-3 font-semibold"
      >
        Log Out
      </button>

      {/* Which company this phone is pointed at, and the way back out of it.
          Quiet and at the bottom: almost nobody needs it, but a carer who moves
          between providers, or who typed the wrong code, has no other route. */}
      <button
        onClick={handleSwitchOrg}
        className="w-full mt-3 text-center text-xs text-gray-500 py-2"
      >
        {org?.name ? <>Signed in to <span className="font-medium text-gray-700">{org.name}</span> · </> : null}
        Switch organisation
      </button>
    </Layout>
  );
}

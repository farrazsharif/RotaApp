import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { authApi } from '../api/auth';
import { currentOrg, lookupCode, setOrg } from '../lib/orgConfig';

export default function SetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const navigate = useNavigate();

  const [checking, setChecking] = useState(true);
  const [valid, setValid] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  // Settle which backend this phone talks to BEFORE checking the token, or the
  // check goes to the wrong system and a perfectly good invite reads as expired.
  //
  // The code rides in the invite link, so an invited carer never has to be told
  // one: they tap the link and the phone is set up against the right system on
  // its own. A link without a code (an older one, or a family invite) falls
  // through to the default, which is what it has always done.
  useEffect(() => {
    if (!token) { setChecking(false); return; }
    const org = params.get('org');
    const ready = org && !currentOrg()
      ? lookupCode(org).then((o) => { if (o) return setOrg(o); }).catch(() => {})
      : Promise.resolve();
    ready
      .then(() => authApi.checkSetPasswordToken(token))
      .then((r) => setValid(!!r.valid))
      .catch(() => setValid(false))
      .finally(() => setChecking(false));
    // `params` is a stable snapshot for this mount; the token is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (password.length < 6) { setError('Password must be at least 6 characters.'); return; }
    if (password !== confirm) { setError('Passwords do not match.'); return; }
    setSaving(true);
    try {
      await authApi.setPassword({ token, password });
      setDone(true);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not set password. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-blue-600 px-6">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <img src="/logo.png" alt="Caremid" className="mx-auto mb-3 w-44 rounded-2xl bg-white p-3 shadow-lg" />
          <h1 className="text-lg font-bold text-white">Caremid Carer</h1>
          <p className="text-blue-100 text-sm mt-1">Set your password</p>
        </div>

        <div className="bg-white rounded-2xl p-5 shadow-xl">
          {!token ? (
            <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
              This link is missing its token. Please use the link from your email exactly as sent.
            </p>
          ) : checking ? (
            <p className="text-center text-gray-400 py-4">Checking link…</p>
          ) : !valid ? (
            <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
              This link is invalid or has expired. Please ask your manager to send a new invite.
            </div>
          ) : done ? (
            <div className="space-y-4 text-center">
              <p className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-lg px-4 py-3">
                Password set successfully! You can now sign in.
              </p>
              <button
                className="w-full bg-blue-600 text-white rounded-lg py-3 font-semibold"
                onClick={() => navigate('/login')}
              >
                Go to Sign In
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && <p className="text-red-600 text-sm">{error}</p>}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">New Password</label>
                <input
                  type="password"
                  required
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full rounded-lg border border-gray-300 px-3 py-3 text-base"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Confirm Password</label>
                <input
                  type="password"
                  required
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-lg border border-gray-300 px-3 py-3 text-base"
                />
              </div>
              <button
                type="submit"
                disabled={saving}
                className="w-full bg-blue-600 text-white rounded-lg py-3 font-semibold disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Set Password'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

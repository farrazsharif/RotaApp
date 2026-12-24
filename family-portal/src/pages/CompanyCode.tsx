import { useState } from 'react';
import { lookupCode, setOrg } from '../lib/orgConfig';

// First launch of the app: which care provider looks after your relative?
//
// One app has to serve more than one provider - Apple refused a near-identical
// second carer app under Guideline 4.3(a), and a second family app would be
// refused for the same reason. Nothing in a family member's email address says
// which provider they belong to, so they are given a code and it goes in here.
// Once.
//
// Shown ONLY inside the app, and only on a fresh install or after signing out.
// On the website orgIsSettled() is always true, so families on caremid.co.uk
// never see this and nothing about their sign-in changes.
//
// Note on the wording: families have not historically been given a code at
// all. Until that is settled - most likely by putting it in the invitation
// email - this screen points them at the office rather than claiming they were
// sent something they may never have received.
export default function CompanyCode({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const org = await lookupCode(code);
      if (!org) {
        // Deliberately the same message whether the code is malformed or
        // simply unknown: somebody who mistypes needs a person to ask, not a
        // definition of the error. It also keeps the endpoint from being used
        // to find out who is on the system.
        setError('That code was not recognised. Please check it with the care office.');
        return;
      }
      await setOrg(org);
      onDone();
    } catch {
      setError('Could not check that code. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center bg-blue-600 px-6 py-10">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <img
            src="/logo.png"
            alt="Caremid"
            className="mx-auto mb-3 w-44 rounded-2xl bg-white p-3 shadow-lg"
          />
          <h1 className="text-lg font-bold text-white">Caremid Family</h1>
          <p className="text-blue-100 text-sm mt-1">
            Enter the code from the care office to get started. You only need to do this once.
          </p>
        </div>

        <form onSubmit={submit} className="bg-white rounded-2xl p-5 shadow-xl">
          <label htmlFor="code" className="block text-sm font-medium text-gray-700 mb-1">
            Care office code
          </label>
          <input
            id="code"
            // Digits only, and a numeric keypad rather than a full keyboard.
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d*"
            maxLength={10}
            value={code}
            onChange={(e) => {
              setCode(e.target.value.replace(/\D/g, ''));
              setError(null);
            }}
            placeholder="000000"
            className="w-full rounded-lg border border-gray-300 px-3 py-4 text-center text-3xl font-mono tracking-[0.4em] focus:border-blue-500 focus:outline-none"
            autoFocus
          />

          {error && <p className="mt-3 text-red-600 text-sm">{error}</p>}

          <button
            type="submit"
            disabled={busy || code.length < 4}
            className="mt-5 w-full rounded-lg bg-blue-600 py-3 text-white font-semibold disabled:opacity-50"
          >
            {busy ? 'Checking…' : 'Continue'}
          </button>
        </form>

        <p className="mt-6 text-center text-xs text-blue-100">
          Don’t have a code? Ask the office that arranges your relative’s care.
        </p>
      </div>
    </div>
  );
}

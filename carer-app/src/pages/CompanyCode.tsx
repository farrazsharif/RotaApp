import { useState } from 'react';
import { lookupCode, setOrg } from '../lib/orgConfig';

// First launch: which company does this carer work for?
//
// One app serves more than one care provider now, and nothing in a carer's
// email address says which — Care Solutions' 194 carers use gmail, icloud and
// hotmail addresses like everybody else. So the office gives them a six-digit
// code, and this is where it goes in. Once.
//
// Shown only on a fresh install or after signing out. A carer who is already
// signed in never sees it: see orgIsSettled().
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
        // Deliberately the same message whether the code is malformed or simply
        // unknown — and the office is named, because a carer who mistypes needs
        // a person to ask, not a definition of the error.
        setError('That code was not recognised. Check it with your office.');
        return;
      }
      await setOrg(org);
      onDone();
    } catch {
      setError('Could not check that code. Check your signal and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-dvh flex flex-col justify-center px-6 py-10 bg-gray-50">
      <div className="w-full max-w-sm mx-auto">
        <h1 className="text-2xl font-bold text-gray-900">Welcome to Caremid</h1>
        <p className="mt-2 text-gray-600">
          Enter the six-digit code your office gave you. You only need to do this once.
        </p>

        <form onSubmit={submit} className="mt-8">
          <label htmlFor="code" className="block text-sm font-medium text-gray-700">
            Company code
          </label>
          <input
            id="code"
            // Digits only, and a numeric keypad rather than a full keyboard:
            // this gets typed on a doorstep, often one-handed.
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d*"
            maxLength={10}
            value={code}
            onChange={(e) => { setCode(e.target.value.replace(/\D/g, '')); setError(null); }}
            placeholder="000000"
            className="mt-2 w-full rounded-xl border border-gray-300 px-4 py-4 text-center text-3xl font-mono tracking-[0.4em] focus:border-blue-500 focus:outline-none"
            autoFocus
          />

          {error && (
            <p className="mt-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || code.length < 4}
            className="mt-6 w-full rounded-xl bg-blue-600 py-4 text-white font-semibold disabled:opacity-50"
          >
            {busy ? 'Checking…' : 'Continue'}
          </button>
        </form>

        <p className="mt-6 text-xs text-gray-500">
          Don’t have a code? It’s in the email your office sent you, or ask them for it.
        </p>
      </div>
    </div>
  );
}

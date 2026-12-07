import { useEffect, useState } from 'react';
import { usePendingCount } from '../lib/useOffline';
import { flushOutbox } from '../lib/outbox';

// Shown instead of the app when this build is older than the company allows.
//
// Two things it must never do, which is most of why it exists as its own
// screen rather than a banner somebody can ignore:
//
//   - It must not strand a carer's work. Anything still queued on the phone is
//     sent FIRST, and the update button stays out of the way until it has gone.
//     An app updated with records still in its outbox is an app that took a
//     carer's morning with it.
//   - It must not appear mid-visit. The check runs once at launch (see
//     App.tsx), never on resume, so nobody is thrown out of a visit they are
//     part-way through recording.

const STORES = {
  ios: 'https://apps.apple.com/app/id6822938462',
  android: 'https://play.google.com/store/apps/details?id=uk.co.caremid.carer',
};

function storeUrl(): string {
  const ua = navigator.userAgent || '';
  return /android/i.test(ua) ? STORES.android : STORES.ios;
}

export default function UpdateRequired({ version, required }: { version: string; required: string }) {
  const pending = usePendingCount();
  const [tried, setTried] = useState(false);

  // Push anything still queued the moment this screen opens, and keep trying
  // while it sits there: the carer cannot get past it, so the work would
  // otherwise wait for an update they have not done yet.
  useEffect(() => {
    void flushOutbox().finally(() => setTried(true));
    const t = setInterval(() => { void flushOutbox(); }, 10_000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="min-h-dvh flex flex-col justify-center px-6 py-10 bg-gray-50">
      <div className="w-full max-w-sm mx-auto text-center">
        <p className="text-5xl mb-4">⬆️</p>
        <h1 className="text-2xl font-bold text-gray-900">Update needed</h1>
        <p className="mt-2 text-gray-600">
          Your office needs everyone on a newer version of Caremid before you carry on.
        </p>

        {pending > 0 ? (
          <div className="mt-6 rounded-xl bg-amber-50 border border-amber-300 px-4 py-3 text-left">
            <p className="text-sm font-semibold text-amber-900">
              Sending {pending} saved {pending === 1 ? 'entry' : 'entries'} first…
            </p>
            <p className="text-xs text-amber-800 mt-0.5">
              {tried
                ? 'Waiting for a signal. Nothing is lost — it will send as soon as you have one, and you can update after that.'
                : 'Hold on a moment, this is work saved on your phone.'}
            </p>
          </div>
        ) : (
          <a
            href={storeUrl()}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-6 block w-full rounded-xl bg-blue-600 py-4 text-white font-semibold"
          >
            Update now
          </a>
        )}

        <p className="mt-6 text-xs text-gray-500">
          You have version {version}. Your office needs {required} or newer.
        </p>
        <p className="mt-2 text-xs text-gray-500">
          Stuck, or need to record something urgently? Ring the office.
        </p>
      </div>
    </div>
  );
}

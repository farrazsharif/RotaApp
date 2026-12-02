import { useQueryClient } from '@tanstack/react-query';
import { clearOutboxFailures, outboxFailures, KIND_LABELS } from '../lib/outbox';
import { useOnline, usePendingCount } from '../lib/useOffline';

// Tells the carer what's happening with their connection and anything still
// waiting to sync, so they trust the app and don't re-enter work.
export default function OfflineBanner() {
  const online = useOnline();
  const pending = usePendingCount();
  const failures = outboxFailures();
  const qc = useQueryClient();

  // How many visits can actually be opened with no signal.
  const savedVisits = !online
    ? qc.getQueryCache().getAll().filter((q) => q.queryKey[0] === 'shift' && q.state.data !== undefined).length
    : 0;

  if (online && pending === 0 && failures.length === 0) return null;

  return (
    <div className="shrink-0">
      {!online && (
        <div className="bg-amber-100 border-b border-amber-300 px-4 py-2 text-center">
          <p className="text-sm font-semibold text-amber-900">No internet — you can keep working</p>
          <p className="text-xs text-amber-800">
            {pending > 0
              ? `${pending} ${pending === 1 ? 'entry is' : 'entries are'} saved on this phone and will send automatically.`
              : 'Anything you record is saved on this phone and sends automatically.'}
          </p>
          <p className="text-xs text-amber-800 mt-0.5">
            {savedVisits > 0
              ? `${savedVisits} ${savedVisits === 1 ? 'visit' : 'visits'} saved on this phone and ready to open.`
              : 'No visits saved yet — open the app once with a signal to save today’s.'}
          </p>
        </div>
      )}

      {online && pending > 0 && (
        <div className="bg-blue-100 border-b border-blue-300 px-4 py-2 text-center">
          <p className="text-xs font-semibold text-blue-900">
            Sending {pending} saved {pending === 1 ? 'entry' : 'entries'}…
          </p>
        </div>
      )}

      {failures.length > 0 && (
        <div className="bg-red-100 border-b border-red-300 px-4 py-2">
          <div className="flex items-start gap-2">
            <p className="text-xs font-semibold text-red-900 flex-1">
              {failures.length} saved {failures.length === 1 ? 'entry' : 'entries'} couldn’t be sent — tell your
              manager and read out the line{failures.length === 1 ? '' : 's'} below.
            </p>
            <button onClick={clearOutboxFailures} className="text-xs font-bold text-red-700 underline shrink-0">
              Dismiss
            </button>
          </div>
          {/* What it was, when the carer did it, and what the server said. The
              office re-enters the record from this, so all three have to be on
              screen - "tell your manager" on its own gave them nothing. */}
          <ul className="mt-1 space-y-0.5">
            {failures.slice(-5).map((f, i) => (
              <li key={`${f.id}-${i}`} className="text-[11px] text-red-800 leading-snug">
                <span className="font-semibold">{KIND_LABELS[f.kind] ?? f.kind}</span>
                {' · '}
                {new Date(f.capturedAt).toLocaleString('en-GB', {
                  day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
                })}
                {' · '}
                {f.error}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-red-700 mt-1">
            Your entry is still saved on this phone — don’t re-do your round.
          </p>
        </div>
      )}
    </div>
  );
}

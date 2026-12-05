import { useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { format, startOfWeek, addDays, isSameDay } from 'date-fns';
import Layout from '../components/Layout';
import CoverRequests from '../components/CoverRequests';
import AnnouncementBanner from '../components/AnnouncementBanner';
import LiveInPlacementCard from '../components/LiveInPlacementCard';
import { clockApi } from '../api/clock';
import { shiftDetailApi } from '../api/shiftDetail';
import { useOnline } from '../lib/useOffline';
import { handoversApi } from '../api/handovers';
import { myShiftsQuery } from '../lib/shiftsQuery';
import { useAuth } from '../contexts/AuthContext';
import { isCallDone, staffing, shiftTitle } from '../lib/shiftStatus';
import { unrecordedVisits } from '../lib/visitRecording';
import { usePendingClock } from '../lib/pendingClock';
import { formatTime12h } from '../lib/time';
import { showClockedInNotification, clearClockedInNotification } from '../lib/clockNotification';
import type { Shift } from '../types';
import { myTimes } from '../lib/shiftStatus';

function nowMinutes() {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

function toMinutes(t: string) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

function durationMins(s: Shift) {
  // Overnight visits (e.g. 19:00–07:00) wrap past midnight, so add a day when
  // the end time reads earlier than the start.
  let d = toMinutes(s.endTime) - toMinutes(s.startTime);
  if (d < 0) d += 24 * 60;
  return d;
}

const fmtHours = (mins: number) => (mins / 60).toFixed(mins % 60 === 0 ? 0 : 1);

// Visit lengths read better in the units people say out loud: "30 min",
// "1 h 15 min". Hours-with-a-decimal is for totals, not for a single visit.
function fmtDuration(mins: number) {
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export default function Today() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const online = useOnline();

  const { data: calls = [], isLoading } = useQuery({
    queryKey: ['my-calls'],
    queryFn: () => clockApi.myCalls(),
    refetchInterval: 60000,
  });

  // The call the carer is still clocked into (open record, no clock-out), from
  // the authoritative clock status. Kept so it stays pinned until clocked out —
  // even after the date rolls over and it drops off today's call list.
  const { data: serverClockStatus } = useQuery({
    queryKey: ['clock-status'],
    queryFn: clockApi.status,
    refetchInterval: 60000,
  });
  const { status: clockStatus } = usePendingClock(serverClockStatus, user?.id);
  const activeRecord = clockStatus?.clockedIn ? clockStatus.record : null;

  // Keep the pinned "still clocked in" notification in sync with reality: re-pin
  // it whenever the app opens and the carer is still clocked in (in case it was
  // swiped away or the phone rebooted), and clear it once they're clocked out.
  // Only shows if notification permission was already granted — never prompts here.
  useEffect(() => {
    if (activeRecord?.shift) {
      showClockedInNotification(shiftTitle(activeRecord.shift), `/call/${activeRecord.shift.id}`);
    } else if (clockStatus && !clockStatus.clockedIn) {
      clearClockedInNotification();
    }
  }, [activeRecord?.id, activeRecord?.shift?.id, clockStatus?.clockedIn]);
  const activeCall: Shift | null = activeRecord?.shift
    ? { ...activeRecord.shift, clockRecords: [{ id: activeRecord.id, userId: activeRecord.userId, clockIn: activeRecord.clockIn, clockOut: null }] }
    : null;

  // Merge it in if today's list doesn't already include it.
  const allCalls = activeCall && !calls.some((c) => c.id === activeCall.id) ? [activeCall, ...calls] : calls;

  // Cover requests this carer has sent that are still awaiting a response — used
  // to badge those calls so it's clear cover has been requested for them.
  const { data: handovers } = useQuery({
    queryKey: ['my-handovers'],
    queryFn: handoversApi.mine,
    refetchInterval: 60000,
  });
  const coverRequestedIds = new Set(
    (handovers?.outgoing ?? []).filter((h) => h.status === 'PENDING').map((h) => h.shiftId),
  );

  // Make every one of today's visits openable with no signal. The persisted
  // cache only ever holds what has actually been fetched, so without this a
  // carer who never tapped a visit while they had reception gets nothing when
  // they arrive at the door — which is the whole point of caching. Measured at
  // ~310KB for the busiest day in the data against a ~5MB ceiling.
  //
  // The client's call-log history is deliberately NOT prefetched: that endpoint
  // is unbounded, so a long-standing client could pull megabytes on their own
  // and overflow the cache again. Writing a new log offline doesn't need it.
  const callIds = [...calls]
    .sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime))
    .map((c) => c.id)
    .join(',');
  useEffect(() => {
    if (!online || !callIds) return;
    let stopped = false;
    (async () => {
      // Soonest first, so the next visit is safe before the far end of the day.
      for (const sid of callIds.split(',')) {
        if (stopped) return;
        await Promise.all([
          qc.prefetchQuery({ queryKey: ['shift', sid], queryFn: () => shiftDetailApi.get(sid) }),
          qc.prefetchQuery({ queryKey: ['shift-meds', sid], queryFn: () => clockApi.shiftMeds(sid) }),
        ]);
      }
    })();
    return () => { stopped = true; };
  }, [online, callIds, qc]);

  // Shared shift query (also used by Rota / My Hours) drives the week total.
  // Deliberately not persisted for offline use: it is 8 weeks of visits,
  // measured at 2.3MB, which overflows localStorage on its own and takes the
  // entire cache down with it (see main.tsx). So with no signal there is no
  // week total to show, and the tile says so rather than quietly claiming zero.
  const weekStart = startOfWeek(new Date(), { weekStartsOn: 1 });
  const { data: weekShifts } = useQuery({
    ...myShiftsQuery(user?.id ?? ''),
    enabled: !!user,
  });

  const inWeek = (weekShifts ?? []).filter((s) => {
    const d = new Date(s.date);
    return d >= weekStart && d < addDays(weekStart, 7) && s.status !== 'CANCELLED';
  });
  const weekMins = inWeek.reduce((sum, s) => sum + durationMins(s), 0);
  // Today's hours come from the day's own calls, which ARE cached — so this
  // tile keeps working with no signal even when the week total cannot.
  const todayMins = calls
    .filter((s) => isSameDay(new Date(s.date), new Date()) && s.status !== 'CANCELLED')
    .reduce((sum, s) => sum + durationMins(s), 0);

  // Past visits with no call log yet — nagged until recorded (tap goes to My
  // Hours, where the full "to record" list and record buttons live). Empty with
  // no signal, since the 8-week query it reads is not persisted.
  const toRecord = unrecordedVisits(weekShifts ?? []);

  async function refresh() {
    setRefreshing(true);
    try { await qc.invalidateQueries(); } finally { setRefreshing(false); }
  }

  // A call the carer is currently clocked into (clocked in, not yet out) — may be
  // a carried-over overnight visit from a previous day.
  const isClockedIn = (s: Shift) => !!s.clockRecords?.some((r) => r.userId === user?.id && !r.clockOut);
  const isToday = (s: Shift) => isSameDay(new Date(s.date), new Date());

  // Pin any in-progress call to the top so a still-open overnight shift can't be
  // missed; the rest stay in visit-time order.
  const sorted = [...allCalls].sort((a, b) => {
    const ai = isClockedIn(a) ? 0 : 1;
    const bi = isClockedIn(b) ? 0 : 1;
    if (ai !== bi) return ai - bi;
    return toMinutes(a.startTime) - toMinutes(b.startTime);
  });
  const now = nowMinutes();
  const pending = sorted.filter((s) => s.status !== 'CANCELLED' && !isCallDone(s, user?.id));
  const nextCall = pending.find((s) => toMinutes(s.endTime) >= now) || pending[0];

  // The day grouped the way a carer thinks about it: what is running now,
  // what is still to do, what is finished. Cancelled visits sit on their own
  // at the bottom so they can never be read as work outstanding.
  const groupOf = (s: Shift) => {
    if (s.status === 'CANCELLED') return 'cancelled';
    if (isClockedIn(s) && !isCallDone(s, user?.id)) return 'active';
    if (isCallDone(s, user?.id)) return 'done';
    return 'todo';
  };
  const GROUPS = [
    { key: 'active', label: 'In progress', pill: 'bg-amber-100 text-amber-800' },
    { key: 'todo', label: 'To do', pill: 'bg-blue-100 text-blue-800' },
    { key: 'done', label: 'Done', pill: 'bg-green-100 text-green-800' },
    { key: 'cancelled', label: 'Cancelled', pill: 'bg-gray-200 text-gray-600' },
  ] as const;
  const grouped = GROUPS
    .map((g) => ({ ...g, calls: sorted.filter((s) => groupOf(s) === g.key) }))
    .filter((g) => g.calls.length > 0);

  // Progress through TODAY specifically - the list can still be carrying an
  // overnight visit from yesterday, which must not count against today.
  const todayCalls = allCalls.filter((s) => isToday(s) && s.status !== 'CANCELLED');
  const recordedCount = todayCalls.filter((s) => isCallDone(s, user?.id)).length;
  const todoCalls = todayCalls.filter((s) => !isCallDone(s, user?.id));
  const todoMins = todoCalls.reduce((sum, s) => sum + durationMins(s), 0);

  return (
    <Layout title={`Today · ${format(new Date(), 'EEE d MMM')}`} onRefresh={refresh} refreshing={refreshing}>
      <AnnouncementBanner />

      {toRecord.length > 0 && (
        <button
          onClick={() => navigate('/history')}
          className="w-full flex items-center gap-2.5 rounded-2xl bg-amber-50 border border-amber-300 px-4 py-3 mb-4 text-left"
        >
          <span className="text-lg">⚠️</span>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-amber-800">{toRecord.length} visit{toRecord.length === 1 ? '' : 's'} to record</p>
            <p className="text-xs text-amber-700">Tap to record — they stay here until done</p>
          </div>
          <span className="text-amber-400 text-lg">›</span>
        </button>
      )}

      <LiveInPlacementCard />

      {/* Hours summary */}
      <div className="grid grid-cols-2 gap-3 mb-4">
        <div className="rounded-2xl bg-white border border-gray-200 shadow-sm px-4 py-3 text-center">
          <p className="text-xs text-gray-500">Today</p>
          <p className="text-xl font-bold text-gray-800">{fmtHours(todayMins)}h</p>
        </div>
        <div className="rounded-2xl bg-white border border-gray-200 shadow-sm px-4 py-3 text-center">
          <p className="text-xs text-gray-500">This week</p>
          {weekShifts === undefined ? (
            <p className="text-xl font-bold text-gray-300" title="Not available offline">—</p>
          ) : (
            <p className="text-xl font-bold text-gray-800">{fmtHours(weekMins)}h</p>
          )}
        </div>
      </div>

      {todayCalls.length > 0 && (
        <div className="rounded-2xl bg-white border border-gray-200 shadow-sm px-4 py-2.5 mb-4 flex items-center justify-between gap-3 text-sm">
          <span className="text-gray-500">
            Recorded <span className="font-semibold text-gray-800">{recordedCount} of {todayCalls.length}</span>
          </span>
          {todoCalls.length > 0 ? (
            <span className="text-gray-500">
              To do <span className="font-semibold text-gray-800">{todoCalls.length} visit{todoCalls.length === 1 ? '' : 's'} · {fmtDuration(todoMins)}</span>
            </span>
          ) : (
            <span className="font-semibold text-green-700">All done ✓</span>
          )}
        </div>
      )}

      <CoverRequests />

      {isLoading && <p className="text-center text-gray-400 py-8">Loading your calls…</p>}

      {!isLoading && sorted.length === 0 && (
        <div className="text-center text-gray-400 py-16">
          <p className="text-4xl mb-2">☀️</p>
          <p>No calls scheduled today.</p>
        </div>
      )}

      {!isLoading && grouped.map((g) => (
        <div key={g.key} className="mb-5 last:mb-0">
          <div className="flex items-center gap-2 mb-2">
            <span className={`text-xs font-bold uppercase tracking-wide px-2.5 py-1 rounded-full ${g.pill}`}>{g.label}</span>
            <span className="text-xs text-gray-400">{g.calls.length}</span>
          </div>
          <div className="space-y-3">
            {g.calls.map((s) => (
              <CallCard
                key={s.id}
                shift={s}
                highlighted={s.id === nextCall?.id}
                done={isCallDone(s, user?.id)}
                clockedIn={isClockedIn(s)}
                coverRequested={coverRequestedIds.has(s.id)}
                showDate={!isToday(s)}
                onClick={() => navigate(`/call/${s.id}`)}
              />
            ))}
          </div>
        </div>
      ))}
    </Layout>
  );
}

function CallCard({ shift, highlighted, done, clockedIn, coverRequested, showDate, onClick }: { shift: Shift; highlighted: boolean; done: boolean; clockedIn: boolean; coverRequested: boolean; showDate: boolean; onClick: () => void }) {
  const { user } = useAuth();
  // On a house visit this carer may work different hours from the house.
  const mine = myTimes(shift, user?.id);
  const name = shiftTitle(shift);
  // A 1:1 visit shows the client's address. A house visit has no single client,
  // so there is nothing to show here — the house is already the title.
  const su = shift.serviceUser;
  const isCancelled = shift.status === 'CANCELLED';
  // An open clock-in that isn't done takes visual priority — usually a
  // carried-over overnight visit the carer still needs to clock out of.
  const active = clockedIn && !done;

  return (
    <button
      onClick={onClick}
      disabled={isCancelled}
      className={`w-full text-left rounded-2xl p-4 shadow-sm border transition-colors ${
        done
          ? 'bg-green-50 border-green-300 text-gray-500'
          : active
          ? 'bg-amber-500 border-amber-500 text-white'
          : highlighted
          ? 'bg-blue-600 border-blue-600 text-white'
          : isCancelled
          ? 'bg-gray-100 border-gray-200 text-gray-400 opacity-70'
          : 'bg-white border-gray-200 text-gray-800'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 min-w-0">
          <span className="font-bold text-base">{formatTime12h(mine.startTime)}–{formatTime12h(mine.endTime)}</span>
          <span className={`text-xs font-medium px-1.5 py-0.5 rounded-full shrink-0 ${
            active || (highlighted && !done) ? 'bg-white/20' : 'bg-gray-100 text-gray-600'
          }`}>
            {fmtDuration(durationMins(shift))}
          </span>
        </span>
        {done && <span className="text-xs font-bold text-green-700 bg-green-100 px-2 py-0.5 rounded-full">✓ Done</span>}
        {active && <span className="text-xs font-bold bg-white/25 px-2 py-0.5 rounded-full">● CLOCKED IN — TAP TO CLOCK OUT</span>}
        {!done && !active && highlighted && <span className="text-xs font-bold bg-white/20 px-2 py-0.5 rounded-full">NEXT</span>}
        {isCancelled && <span className="text-xs font-bold">Cancelled</span>}
      </div>
      {showDate && (
        <p className={`text-xs font-medium mt-0.5 ${active ? 'text-amber-50' : done ? 'text-gray-400' : highlighted ? 'text-blue-100' : 'text-gray-500'}`}>
          {format(new Date(shift.date), 'EEE d MMM')}
        </p>
      )}
      <p className="text-lg font-semibold mt-1">{name}</p>
      <div className="flex items-center gap-1.5 flex-wrap">
        {/* The visit's own setting wins; otherwise the client's. Shown even on
            a finished call, so a carer looking back can see why it mattered. */}
        {(shift.timeCritical ?? shift.serviceUser?.timeCritical) && (
          <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
            active || (highlighted && !done) ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-800'
          }`}>
            ⏰ TIME CRITICAL
          </span>
        )}
        {shift.visitName && (
          <p className={`text-sm ${highlighted && !done ? 'text-blue-100' : 'text-gray-500'}`}>{shift.visitName}</p>
        )}
        {(shift.cover || 1) > 1 && (() => {
          // A double-up that is still a carer short says so, rather than
          // showing a head count that reads as "two of us are going".
          const { assigned, needed, short } = staffing(shift);
          const onColour = active || (highlighted && !done);
          return (
            <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
              onColour ? 'bg-white/25 text-white' : short ? 'bg-amber-100 text-amber-800' : 'bg-purple-100 text-purple-700'
            }`}>
              {short ? `⚠️ ${assigned} of ${needed} carers · needs another` : `👥 ${needed} carers`}
            </span>
          );
        })()}
        {coverRequested && !done && (
          <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
            active || (highlighted && !done) ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-700'
          }`}>
            🤝 Cover requested
          </span>
        )}
        {shift.run && (
          <span
            className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${highlighted && !done ? 'bg-white/20 text-white' : ''}`}
            style={highlighted && !done ? undefined : { backgroundColor: `${shift.run.color || '#6b7280'}1a`, color: shift.run.color || '#374151' }}
          >
            {!(highlighted && !done) && <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: shift.run.color || '#6b7280' }} />}
            {shift.run.name}
          </span>
        )}
      </div>
      {su?.address && (
        <p className={`text-sm mt-1 ${highlighted && !done ? 'text-blue-100' : 'text-gray-400'}`}>
          📍 {su.address}{su.postcode ? `, ${su.postcode}` : ''}
        </p>
      )}
    </button>
  );
}

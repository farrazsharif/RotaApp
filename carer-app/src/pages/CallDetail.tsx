import { useEffect, useRef, useState } from 'react';
import ResidentSwitcher from '../components/ResidentSwitcher';
import { serviceUsersApi } from '../api/serviceUsers';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { isToday, format } from 'date-fns';
import Layout from '../components/Layout';
import { shiftDetailApi } from '../api/shiftDetail';
import { clockApi } from '../api/clock';
import { callLogsApi } from '../api/callLogs';
import { financeApi } from '../api/finance';
import { medicationsApi } from '../api/medications';
import { handoversApi } from '../api/handovers';
import { useAuth } from '../contexts/AuthContext';
import { isCallDone, staffing } from '../lib/shiftStatus';
import { usePendingClock, usePendingVisitWork } from '../lib/pendingClock';
import { startVisitActivity, endVisitActivity } from '../lib/liveActivity';
import { visitEndMs } from '../lib/visitRecording';
import { formatTime12h } from '../lib/time';
import { ensureNotificationPermission, showClockedInNotification, clearClockedInNotification } from '../lib/clockNotification';
import { mapsUrl } from '../lib/maps';
import { settingsApi } from '../api/settings';
import { resolveCallLogTasks, buildNoteFromTicks, parseCallLogTicks } from '../lib/callLogTasks';
import { parseCareTasks, careTasksForVisit, careTaskId, buildCareTaskNote } from '../lib/careTasks';
import ChartQuickEntry from '../components/ChartQuickEntry';
import { SUPPORT_DOMAINS, domainLabel, parseDomains } from '../lib/supportDomains';
import { supportLogApi } from '../api/supportLog';
import type { SupportLogEntry } from '../api/supportLog';
import type { CallLogTaskDef, CallLogTaskTick } from '../lib/callLogTasks';
import type { MedAdminStatus, CallLogSignature, ClockRecord, DueDose } from '../types';
import { allergyRecorded, hasAllergies, dnacprLabel, parseComms, commsLabel } from '../lib/clientSafety';
import { myTimes, carerIsOnShift, overnightStillRunning } from '../lib/shiftStatus';

// Green/amber chips summarising the tasks a carer ticked on a visit.
function TaskBadges({ tasks }: { tasks?: string | null }) {
  const ticks = parseCallLogTicks(tasks);
  if (!ticks.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {ticks.map((t, i) => (
        <span
          key={i}
          className={`text-xs px-2 py-0.5 rounded-full font-medium ${t.refused ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'}`}
        >
          {t.refused ? '✕' : '✓'} {t.label}{t.detail ? `: ${t.detail}` : ''}
        </span>
      ))}
    </div>
  );
}

// Blue chips summarising the supported-living domains helped with on a visit.
function DomainBadges({ supportDomains }: { supportDomains?: string | null }) {
  const keys = parseDomains(supportDomains);
  if (!keys.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {keys.map((k) => (
        <span key={k} className="text-xs px-2 py-0.5 rounded-full font-medium bg-blue-100 text-blue-700">🤝 {domainLabel(k)}</span>
      ))}
    </div>
  );
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// Ticks every second while clocked in, so the carer can see time-on-shift
// accumulate live rather than only finding out the total after clocking out.
function LiveShiftTimer({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const elapsed = now - new Date(since).getTime();
  return (
    <div className="text-center py-1">
      <p className="text-xs font-semibold text-green-700 uppercase tracking-wide">Time on Shift</p>
      <p className="text-3xl font-bold text-green-700 tabular-nums">{formatElapsed(elapsed)}</p>
    </div>
  );
}

// Lets a carer correct the actual start (and, once clocked out, end) time on
// their own record — for when they did the visit but forgot to clock in/out and
// recorded it late, which would otherwise show the wrong duration. One tap fills
// the scheduled time; a manual time is also allowed.
function AdjustTimes({ record, shiftDate, scheduledStart, scheduledEnd, onSaved, forceOpen }: { record: ClockRecord; shiftDate: string; scheduledStart: string; scheduledEnd: string; onSaved: () => void; forceOpen?: boolean }) {
  const hasOut = !!record.clockOut;
  const [open, setOpen] = useState(false);
  const [startVal, setStartVal] = useState(() => format(new Date(record.clockIn), 'HH:mm'));
  const [endVal, setEndVal] = useState(() => (record.clockOut ? format(new Date(record.clockOut), 'HH:mm') : ''));
  const [err, setErr] = useState<string | null>(null);

  const mut = useMutation({
    mutationFn: (body: { startTime?: string; endTime?: string }) => clockApi.setTimes(record.id, body),
    onSuccess: () => { setOpen(false); setErr(null); onSaved(); },
    onError: (e: any) => setErr(e.response?.data?.error || 'Could not update the times.'),
  });

  // Anchor the corrected times to the VISIT's date, not the record's existing
  // clock timestamps (which may be wrong — e.g. an auto-closed phantom record).
  // This keeps a past visit's times in the past instead of tripping the
  // "can't be in the future" guard.
  const mins = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return (h || 0) * 60 + (m || 0); };
  function toIsoOnVisitDate(hhmm: string, addDay = false): string {
    const base = new Date(shiftDate);
    const [h, m] = hhmm.split(':').map(Number);
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + (addDay ? 1 : 0), h || 0, m || 0, 0, 0);
    return d.toISOString();
  }

  function save() {
    const body: { startTime?: string; endTime?: string } = {};
    if (startVal) body.startTime = toIsoOnVisitDate(startVal);
    if (hasOut && endVal) {
      // Overnight visit (e.g. 22:00–06:00): the finish rolls into the next day.
      const overnight = !!startVal && mins(endVal) <= mins(startVal);
      body.endTime = toIsoOnVisitDate(endVal, overnight);
    }
    if (!body.startTime && !body.endTime) return;
    mut.mutate(body);
  }

  function openEditor() {
    setStartVal(format(new Date(record.clockIn), 'HH:mm'));
    setEndVal(record.clockOut ? format(new Date(record.clockOut), 'HH:mm') : '');
    setErr(null);
    setOpen(true);
  }

  // When the clock-out was blocked for being too short, open the editor so the
  // carer is taken straight to correcting their start time.
  useEffect(() => { if (forceOpen) openEditor(); /* eslint-disable-next-line */ }, [forceOpen]);

  if (!open) {
    return (
      <button onClick={openEditor} className="mt-2 text-sm font-medium text-blue-600">
        🕑 {hasOut ? 'Fix visit times' : 'Forgot to clock in? Adjust start time'}
      </button>
    );
  }

  return (
    <div className="mt-3 border-t border-gray-100 pt-3 text-left space-y-3">
      <div>
        <p className="text-xs font-semibold text-gray-500 mb-1.5">When did you actually start?</p>
        <div className="flex items-center gap-2 flex-wrap">
          <input type="time" value={startVal} onChange={(e) => setStartVal(e.target.value)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          <button onClick={() => setStartVal(scheduledStart)} className="text-sm font-medium text-blue-600">Use {formatTime12h(scheduledStart)}</button>
        </div>
      </div>
      {hasOut && (
        <div>
          <p className="text-xs font-semibold text-gray-500 mb-1.5">When did you actually finish?</p>
          <div className="flex items-center gap-2 flex-wrap">
            <input type="time" value={endVal} onChange={(e) => setEndVal(e.target.value)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            <button onClick={() => setEndVal(scheduledEnd)} className="text-sm font-medium text-blue-600">Use {formatTime12h(scheduledEnd)}</button>
          </div>
        </div>
      )}
      {err && <p className="text-xs text-red-600">{err}</p>}
      <div className="flex gap-2">
        <button onClick={save} disabled={mut.isPending} className="flex-1 bg-blue-600 text-white rounded-xl py-2.5 font-bold text-sm disabled:opacity-40">
          {mut.isPending ? 'Saving…' : hasOut ? 'Save times' : 'Save start time'}
        </button>
        <button onClick={() => setOpen(false)} className="rounded-xl border border-gray-300 px-4 py-2.5 font-semibold text-gray-700 text-sm">Cancel</button>
      </div>
    </div>
  );
}

// Move an HH:mm time by some minutes, wrapping within the day. Used by the
// steppers on the record-a-missed-visit form.
function nudgeTime(hhmm: string, deltaMins: number): string {
  if (!hhmm) return hhmm;
  const [h, m] = hhmm.split(':').map(Number);
  let total = ((h || 0) * 60 + (m || 0) + deltaMins) % (24 * 60);
  if (total < 0) total += 24 * 60;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

// A time field with minute steppers either side of it. Typing an exact time
// on a phone keypad is fiddly, and the common case here is nudging a
// colleague's time by a minute or two rather than entering one from scratch.
// With the field still empty the steppers start from `fallback` instead of
// doing nothing.
function TimeField({ label, value, onChange, fallback }: { label: string; value: string; onChange: (v: string) => void; fallback: string }) {
  const step = (d: number) => onChange(nudgeTime(value || fallback, d));
  return (
    <div>
      <p className="text-xs font-semibold text-gray-500 mb-1.5">{label}</p>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => step(-1)} aria-label={`${label} one minute earlier`} className="h-10 w-12 shrink-0 rounded-lg border border-gray-300 font-bold text-gray-700 active:bg-gray-100">−1</button>
        <input type="time" value={value} onChange={(e) => onChange(e.target.value)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
        <button type="button" onClick={() => step(1)} aria-label={`${label} one minute later`} className="h-10 w-12 shrink-0 rounded-lg border border-gray-300 font-bold text-gray-700 active:bg-gray-100">+1</button>
      </div>
    </div>
  );
}

// Lets a carer record a PAST visit they forgot to clock in/out for entirely —
// there's no existing record to adjust, so this creates a completed one. Times
// are entered by the carer; on a double-up where the other carer DID clock in,
// their times are offered as the starting point, since the two were on the
// visit together. It stays a suggestion the carer can change - this is their
// own attendance record, not a copy of someone else's.
// Saved as recorded-late and visible to the office.
function RecordMissedVisit({ shiftId, shiftDate, scheduledStart, scheduledEnd, fromCarer, onSaved }: { shiftId: string; shiftDate: string; scheduledStart: string; scheduledEnd: string; fromCarer?: { name: string; start: string; end: string | null } | null; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [startVal, setStartVal] = useState('');
  const [endVal, setEndVal] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const mut = useMutation({
    mutationFn: (body: { clockIn: string; clockOut: string }) => clockApi.recordMissed(shiftId, body),
    onSuccess: () => { setOpen(false); setErr(null); onSaved(); },
    onError: (e: any) => {
      const d = e.response?.data;
      const pend: string[] = Array.isArray(d?.pendingMeds) ? d.pendingMeds : [];
      setErr((d?.error || 'Could not record this visit.') + (pend.length ? `: ${pend.join(', ')}` : ''));
    },
  });

  // Build an ISO timestamp on the visit's own date from an HH:mm time. An end
  // time earlier than the start rolls to the next day (overnight call).
  function toIso(hhmm: string, addDay = false): string {
    const base = new Date(shiftDate);
    const [h, m] = hhmm.split(':').map(Number);
    base.setHours(h || 0, m || 0, 0, 0);
    if (addDay) base.setDate(base.getDate() + 1);
    return base.toISOString();
  }

  function save() {
    setErr(null);
    if (!startVal || !endVal) { setErr('Enter both a clock-in and clock-out time.'); return; }
    mut.mutate({ clockIn: toIso(startVal), clockOut: toIso(endVal, endVal <= startVal) });
  }

  if (!open) {
    return (
      <div className="text-center">
        <p className="text-sm text-gray-500 font-medium mb-2">You didn't clock in for this visit.</p>
        <button onClick={() => { setStartVal(fromCarer?.start || ''); setEndVal(fromCarer?.end || ''); setErr(null); setOpen(true); }} className="w-full bg-blue-600 text-white rounded-xl py-3 font-bold text-base">
          🕑 Record this visit
        </button>
      </div>
    );
  }

  return (
    <div className="text-left space-y-3">
      <div>
        <p className="text-sm font-semibold text-gray-700">Record the visit you did</p>
        <p className="text-xs text-gray-400">Scheduled {formatTime12h(scheduledStart)}–{formatTime12h(scheduledEnd)}. Enter the times you actually attended.</p>
        {fromCarer && (
          <p className="text-xs text-blue-700 mt-1">
            Filled in from {fromCarer.name}'s clock in{fromCarer.end ? ' and out' : ''} on this visit. Change them if your times were different.
          </p>
        )}
      </div>
      <TimeField label="Clock in" value={startVal} onChange={setStartVal} fallback={fromCarer?.start || scheduledStart} />
      <TimeField label="Clock out" value={endVal} onChange={setEndVal} fallback={fromCarer?.end || scheduledEnd} />
      <div className="flex flex-col items-start gap-1">
        {fromCarer && (
          <button onClick={() => { setStartVal(fromCarer.start); setEndVal(fromCarer.end || ''); }} className="text-sm font-medium text-blue-600 text-left">
            Use {fromCarer.name}'s times ({formatTime12h(fromCarer.start)}{fromCarer.end ? `–${formatTime12h(fromCarer.end)}` : ''})
          </button>
        )}
        <button onClick={() => { setStartVal(scheduledStart); setEndVal(scheduledEnd); }} className="text-sm font-medium text-blue-600 text-left">
          Use scheduled times ({formatTime12h(scheduledStart)}–{formatTime12h(scheduledEnd)})
        </button>
      </div>
      {err && <p className="text-xs text-red-600">{err}</p>}
      <div className="flex gap-2">
        <button onClick={save} disabled={mut.isPending} className="flex-1 bg-blue-600 text-white rounded-xl py-2.5 font-bold text-sm disabled:opacity-40">
          {mut.isPending ? 'Saving…' : 'Record visit'}
        </button>
        <button onClick={() => setOpen(false)} className="rounded-xl border border-gray-300 px-4 py-2.5 font-semibold text-gray-700 text-sm">Cancel</button>
      </div>
      <p className="text-xs text-gray-400">Saved as recorded late — the office can see it wasn't a live clock-in.</p>
    </div>
  );
}

const STATUS_OPTIONS: { value: MedAdminStatus; label: string; color: string }[] = [
  { value: 'GIVEN', label: 'Administered', color: 'bg-green-600' },
  { value: 'REFUSED', label: 'Refused', color: 'bg-orange-500' },
  { value: 'NOT_NEEDED', label: 'Not Required', color: 'bg-gray-400' },
  { value: 'SELF_ADMIN', label: 'Self-Administered', color: 'bg-blue-500' },
  { value: 'FAMILY', label: 'Family Gave It', color: 'bg-teal-600' },
  { value: 'AWAITING_DELIVERY', label: 'Awaiting Delivery', color: 'bg-orange-600' },
  // The carer is the one who finds the door unanswered, so this choice has
  // to be here. Without it, Missed is the nearest thing to hand and the
  // service is marked down for a dose it turned up to give.
  { value: 'NOT_AT_HOME', label: 'Not at Home', color: 'bg-amber-500' },
  { value: 'MISSED', label: 'Missed', color: 'bg-red-600' },
];

const STATUS_LABEL: Record<string, string> = Object.fromEntries(STATUS_OPTIONS.map((o) => [o.value, o.label]));

// The client-file sections reachable straight from a visit. Mirrors the tabs
// on the client page, which reads the key back out of ?tab=.
const CLIENT_TABS = [
  { key: 'info', label: 'Client Info' },
  { key: 'care', label: 'Care Plan' },
  { key: 'service', label: 'Service Plan' },
  { key: 'risk', label: 'Risk' },
  { key: 'emar', label: 'eMAR' },
] as const;

// What a past visit actually ran to, from its clock records - one line per
// carer, so a double-up shows both people's times rather than a merged span
// that hides one of them. Names are only worth printing when there is more
// than one, and no record at all is worth saying out loud: that is the case
// the office ends up chasing days later.
type HistoryClock = { userId: string; clockIn: string; clockOut: string | null; user?: { firstName: string; lastName: string } | null };

function attendanceLines(records?: HistoryClock[]) {
  if (!records || records.length === 0) return [{ key: 'none', who: '', label: 'No clock record', cls: 'text-amber-700' }];
  const many = records.length > 1;
  return [...records]
    .sort((a, b) => new Date(a.clockIn).getTime() - new Date(b.clockIn).getTime())
    .map((r) => ({
      key: `${r.userId}-${r.clockIn}`,
      who: many && r.user ? `${r.user.firstName} ${r.user.lastName} · ` : '',
      label: r.clockOut
        ? `${format(new Date(r.clockIn), 'h:mm a')} – ${format(new Date(r.clockOut), 'h:mm a')}`
        : `${format(new Date(r.clockIn), 'h:mm a')} – still clocked in`,
      cls: r.clockOut ? 'text-gray-500' : 'text-blue-700',
    }));
}

export default function CallDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user, features } = useAuth();
  const [note, setNote] = useState('');
  // Visit-checklist ticks, keyed by task id. Present = ticked; refused flag set
  // on the second tap. The visit note is auto-written from these.
  const [ticks, setTicks] = useState<Record<string, CallLogTaskTick>>({});
  // Supported-living session log: which support domains the worker helped with.
  const [supportKeys, setSupportKeys] = useState<string[]>([]);
  // Running support-log composer (SL clients log through the shift as they go).
  const [entryText, setEntryText] = useState('');
  const [entryDomains, setEntryDomains] = useState<string[]>([]);
  const [clockOutError, setClockOutError] = useState<{ message: string; pendingMeds: string[] } | null>(null);
  // Doses left unanswered on a previous visit that this clock-in auto-closed.
  const [autoClosed, setAutoClosed] = useState<{ shiftId: string | null; pendingMeds: string[] } | null>(null);
  const [clockInError, setClockInError] = useState<string | null>(null);
  const [shortFix, setShortFix] = useState(false);
  const [showFrustrated, setShowFrustrated] = useState(false);
  const [frustratedReason, setFrustratedReason] = useState('');
  const [logSent, setLogSent] = useState(false);
  const [showHandover, setShowHandover] = useState(false);
  const [handoverTo, setHandoverTo] = useState('');
  const [handoverReason, setHandoverReason] = useState('');
  const [editingLog, setEditingLog] = useState(false);
  // Writing a note for a COMPLETED visit that has no log yet (e.g. after the
  // visit was recorded late, which completes it without a log). Opens the same
  // write form that a live visit uses.
  const [addingNote, setAddingNote] = useState(false);
  // The log section (Support Log for SL clients, Call Log otherwise). Used to
  // jump a carer straight to it from the "needs recording" prompt up top.
  const logSectionRef = useRef<HTMLDivElement>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  // Financial record composer (only shown for clients whose money the carer handles).
  const [showFinanceForm, setShowFinanceForm] = useState(false);
  const [finDesc, setFinDesc] = useState('');
  const [finOut, setFinOut] = useState('');
  const [finIn, setFinIn] = useState('');
  const [finReceipt, setFinReceipt] = useState<File | null>(null);
  const [finSignName, setFinSignName] = useState('');
  const [finSigned, setFinSigned] = useState(false); // patient "signed" the inline e-sign
  const [finUnableToSign, setFinUnableToSign] = useState(false);
  const [finUnableReason, setFinUnableReason] = useState('');
  const [finError, setFinError] = useState<string | null>(null);

  const { data: shift, isLoading } = useQuery({
    queryKey: ['shift', id],
    queryFn: () => shiftDetailApi.get(id!),
    enabled: !!id,
  });

  const { data: serverClockStatus } = useQuery({
    queryKey: ['clock-status'],
    queryFn: clockApi.status,
    refetchInterval: 15000,
  });
  // Lay any clock action still queued offline on top of the server answer.
  const { status: clockStatus, doneShiftIds } = usePendingClock(serverClockStatus, user?.id);
  // Logs / meds recorded offline and not yet synced, so the UI reflects them.
  const pendingWork = usePendingVisitWork(id);

  // A Supported Living house visit covers several residents and has no client
  // of its own, so every record on this screen belongs to whichever resident
  // the carer has selected. A 1:1 visit's subject is simply its client.
  const isHouse = !!shift?.siteId;
  const residents = (() => {
    const seen = new Map<string, { id: string; firstName: string; lastName: string }>();
    for (const sl of shift?.residentSlots ?? []) {
      if (sl.serviceUser && !seen.has(sl.serviceUserId)) seen.set(sl.serviceUserId, sl.serviceUser);
    }
    return [...seen.values()].sort((a, b) => a.firstName.localeCompare(b.firstName));
  })();
  const [residentId, setResidentId] = useState('');
  // If only one resident is on the visit there is nothing to choose, so don't
  // make the carer tap through a one-item picker.
  useEffect(() => {
    if (isHouse && !residentId && residents.length === 1) setResidentId(residents[0].id);
  }, [isHouse, residentId, residents]);
  const subjectId = isHouse ? residentId : shift?.serviceUserId ?? '';
  // Whose record this screen is writing into. Only a house visit can get
  // this wrong, so a 1:1 visit has no use for it.
  const selectedResident = isHouse ? residents.find((r) => r.id === residentId) : undefined;

  // The chosen resident's full record (address, care tasks, whether their money
  // is handled). The shift only carries their name.
  // Nothing may be written on a house visit until a resident is chosen —
  // otherwise the record has no file to go in, and the server would refuse it
  // with a message about a missing id rather than the real reason.
  //
  // The carer is usually scrolled right down to the Support Log or the meds
  // when they press save, and the picker is at the very top of the screen. A
  // banner up there is a banner they never see: all they get is "try again",
  // which can only fail again. So the refusal carries its own words, every
  // button shows them where the carer is actually looking, and the picker is
  // scrolled back into view.
  const PICK_RESIDENT = 'Choose which resident this is for — tap their name at the top of this screen.';
  const residentPickerRef = useRef<HTMLDivElement | null>(null);
  const requireResident = (): boolean => {
    if (isHouse && !residentId) {
      setResidentPrompt(PICK_RESIDENT);
      residentPickerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return false;
    }
    setResidentPrompt(null);
    return true;
  };
  const [residentPrompt, setResidentPrompt] = useState<string | null>(null);

  // A refusal the app made itself, carrying the words the carer should read.
  const needsResident = () => Object.assign(new Error(PICK_RESIDENT), { needsResident: true });
  // The real reason, wherever it came from: the server's own message, the
  // app's own refusal, or — failing both — the generic line.
  const reasonFor = (err: unknown, fallback: string): string => {
    const e = err as { response?: { data?: { error?: string } }; needsResident?: boolean; message?: string };
    return e?.response?.data?.error || (e?.needsResident ? e.message || PICK_RESIDENT : fallback);
  };

  const { data: residentRecord } = useQuery({
    queryKey: ['service-user', subjectId],
    queryFn: () => serviceUsersApi.get(subjectId),
    enabled: isHouse && !!subjectId,
  });

  // The visit's doses (with recorded status), by shift — stays available after
  // the call is completed so the carer can review what was given.
  const { data: dueMeds = [] } = useQuery({
    queryKey: ['shift-meds', id, subjectId],
    queryFn: () => clockApi.shiftMeds(id!, isHouse ? subjectId : undefined),
    enabled: !!id && (!isHouse || !!subjectId),
    refetchInterval: () => (clockStatus?.clockedIn ? 15000 : false),
  });

  const clockedIn = !!clockStatus?.clockedIn && clockStatus.record?.shiftId === shift?.id;

  const { data: callLogs = [] } = useQuery({
    queryKey: ['call-logs', subjectId],
    queryFn: () => callLogsApi.list(subjectId),
    enabled: !!subjectId,
  });

  // Financial record — only clients whose money the carer handles. The ledger
  // (balance + recent transactions) loads once we know the service user.
  // features.finance gates the whole thing: a backend without a money ledger
  // has no /financial-transactions route, and handlesMoney is a Caremid field
  // it would never send anyway.
  const handlesMoney = features.finance
    && !!(isHouse ? residentRecord?.handlesMoney : shift?.serviceUser?.handlesMoney);
  const { data: ledger } = useQuery({
    queryKey: ['finance', subjectId],
    queryFn: () => financeApi.list(subjectId),
    enabled: handlesMoney && !!subjectId,
  });

  const resetFinanceForm = () => {
    setFinDesc('');
    setFinOut('');
    setFinIn('');
    setFinReceipt(null);
    setFinSignName('');
    setFinSigned(false);
    setFinUnableToSign(false);
    setFinUnableReason('');
    setFinError(null);
    setShowFinanceForm(false);
  };

  const financeMut = useMutation({
    mutationFn: async () => {
      if (!requireResident()) throw needsResident();
      const amountOut = parseFloat(finOut);
      const amountIn = parseFloat(finIn);
      const body: {
        serviceUserId: string;
        shiftId: string;
        description: string;
        amountIn?: number;
        amountOut?: number;
        clientSignature?: string;
        unableToSign?: boolean;
        unableReason?: string;
      } = {
        serviceUserId: subjectId,
        shiftId: shift!.id,
        description: finDesc.trim(),
      };
      if (!Number.isNaN(amountOut) && amountOut > 0) body.amountOut = amountOut;
      if (!Number.isNaN(amountIn) && amountIn > 0) body.amountIn = amountIn;
      if (finUnableToSign) {
        body.unableToSign = true;
        body.unableReason = finUnableReason.trim();
      } else {
        body.clientSignature = JSON.stringify({ kind: 'esign', name: finSignName.trim(), at: new Date().toISOString() });
      }
      // Queues create + receipt together when offline.
      return financeApi.createWithReceipt(body, finReceipt);
    },
    onSuccess: () => {
      resetFinanceForm();
      qc.invalidateQueries({ queryKey: ['finance', subjectId] });
    },
    onError: (err: unknown) => setFinError(reasonFor(err, 'Could not save the transaction. Please try again.')),
  });

  // A transaction needs an amount (in or out) and EITHER an e-signature OR
  // unable-to-sign + a reason.
  const finHasAmount = (parseFloat(finOut) > 0) || (parseFloat(finIn) > 0);
  const finSignatureOk = finUnableToSign ? !!finUnableReason.trim() : finSigned && !!finSignName.trim();
  const finCanSubmit = !!finDesc.trim() && finHasAmount && finSignatureOk && !financeMut.isPending;

  // Supported-living running support log for this visit.
  // A HOUSE visit has no serviceUser of its own - the residents are in the
  // slots - so asking its careType got null and the app showed these carers
  // the call log instead of the support log. The server expects a support
  // log for a house visit, so the two disagreed and the carer could not
  // clock out. A visit against a house IS supported living.
  // Both gated: supported living identifies the visit, the flag says whether
  // this backend records support logs at all. Caremid Solutions has neither.
  const isSLClient = features.supportedLiving
    && (!!shift?.siteId || shift?.serviceUser?.careType === 'SUPPORTED_LIVING');
  const { data: supportLog = [] } = useQuery({
    queryKey: ['support-log', shift?.id],
    queryFn: () => supportLogApi.list(shift!.id),
    // Gated on isSLClient ALONE, to match the section that renders below.
    //
    // features.supportLog used to be in here, and it is false for every
    // company on earth: the backend derives it by counting SupportLogEntry
    // rows WHERE companyId = this company, but SupportLogEntry is not a tenant
    // model, so every row is written with companyId null and the count is
    // always zero. The flag is also derived once and then frozen, so it could
    // never recover.
    //
    // The section itself never checked the flag, so carers got the "+ Add log
    // entry" button, the POST succeeded, and this query stayed disabled — the
    // entry went into the database and nothing on the screen ever showed it.
    // That is the "my logs disappear and are not shown anywhere" report, and
    // it happened on the web too, on a perfect connection.
    enabled: isSLClient && !!shift?.id,
    refetchInterval: () => (clockStatus?.clockedIn ? 20000 : false),
  });

  // Recent visit history for supported living.
  //
  // The history card below reads CALL logs, and a supported-living visit never
  // writes one — its call log section is hidden and the carer writes support
  // log entries instead. So the card could only ever say "No visits logged in
  // the last 7 days", however much the previous shifts had recorded: the
  // handover was in the support log and nothing on the phone read it back.
  //
  // This is that read: the last 7 days of THIS resident's entries, across all
  // their visits. Its own query key, so the clock-out gate that counts this
  // visit's entries is untouched.
  // The handover window is the 7 days BEFORE the visit on screen, not the 7
  // days before now. Measured from now, a carer opening a completed visit from
  // a fortnight ago was shown today's week - days with nothing to do with the
  // night they had open - so the card read "no visits logged" however much
  // those shifts had recorded. End of the visit's own day, built from its date
  // parts so a midnight-UTC date cannot slide a day in British Summer Time.
  const historyAnchor = (() => {
    const [y, m, d] = String(shift?.date ?? '').slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return new Date();
    return new Date(y, m - 1, d, 23, 59, 59, 999);
  })();
  const { data: supportHistory = [] } = useQuery({
    // The anchor is part of the key: two visits on different days are two
    // different reads of the same person's log.
    queryKey: ['support-log-history', subjectId, historyAnchor.toDateString()],
    queryFn: () => supportLogApi.history(subjectId, 7, historyAnchor.toISOString()),
    enabled: isSLClient && !!subjectId,
  });
  const addEntryMut = useMutation({
    mutationFn: () => {
      if (!requireResident()) return Promise.reject(needsResident());
      return supportLogApi.create({ serviceUserId: subjectId, shiftId: shift!.id, body: entryText.trim(), domains: entryDomains });
    },
    onSuccess: () => {
      setEntryText(''); setEntryDomains([]);
      qc.invalidateQueries({ queryKey: ['support-log', shift?.id] });
    },
  });
  const toggleEntryDomain = (key: string) =>
    setEntryDomains((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

  // The company's configurable visit checklist (falls back to a sensible default).
  const { data: orgSettings } = useQuery({ queryKey: ['settings'], queryFn: settingsApi.get, staleTime: 5 * 60 * 1000 });
  // The company can switch the visit checklist off entirely — then carers just
  // free-write the note (no tick list).
  const taskDefs = orgSettings?.callLogTasksEnabled === false ? [] : resolveCallLogTasks(orgSettings?.callLogTasks);
  // Office can freeze swaps while finalising month-end hours; hide the request UI.
  const swapsPaused = orgSettings?.handoversEnabled === false;

  // Shared call log: one log per visit that every carer on the call signs.
  const sharedLog = callLogs.find((l) => l.shiftId === shift?.id);

  // The note that gets saved = auto-written checklist sentence + the carer's own
  // extra words. Tapping a chip cycles off → done → declined → off.
  const tickList = Object.values(ticks);
  // Care-task ticks (ids prefixed "care:") read as proper sentences via their own
  // builder; the generic checklist uses its phrase/declined wording as before.
  const composeAuto = (list: CallLogTaskTick[]) => {
    const company = buildNoteFromTicks(list.filter((t) => !t.id.startsWith('care:')));
    const care = buildCareTaskNote(list.filter((t) => t.id.startsWith('care:')));
    return [company, care].filter(Boolean).join(' ');
  };
  const autoText = composeAuto(tickList);
  // Supported-living client → offer the support-domain chips and fold a summary
  // line into the saved note so the office/history shows what was supported.
  const isSL = features.supportedLiving
    && (!!shift?.siteId || shift?.serviceUser?.careType === 'SUPPORTED_LIVING');
  const slAutoText = isSL && supportKeys.length ? `Supported with: ${supportKeys.map(domainLabel).join(', ')}.` : '';
  const toggleDomain = (key: string) =>
    setSupportKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  const finalNote = [autoText, slAutoText, note.trim()].filter(Boolean).join('\n\n');

  const cycleTick = (def: CallLogTaskDef) => {
    setTicks((prev) => {
      const cur = prev[def.id];
      const next = { ...prev };
      if (!cur) next[def.id] = { id: def.id, label: def.label, phrase: def.phrase };
      else if (!cur.refused) next[def.id] = { ...cur, refused: true };
      else delete next[def.id];
      return next;
    });
  };
  const setTickDetail = (id: string, detail: string) => {
    setTicks((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], detail } } : prev));
  };
  // This client's per-visit care tasks that apply to THIS call (its own tasks
  // for this call name + any "all visits" tasks). Ticked completion rides on the
  // same CallLog.tasks store as the checklist above, so it persists/reads back
  // the same way. A stable id per task keeps its tick across re-opens.
  const careTaskDefs = careTasksForVisit(parseCareTasks(shift?.serviceUser?.careTasks), shift?.visitName)
    .map((t) => ({ id: careTaskId(t), name: t.name, description: t.description, phrase: t.phrase }));
  // Three-state tap for a care task: not set → done → not required → clear.
  // "Done" carries the manager's log wording (if any) so the note reads properly;
  // "not required" is stored as a declined tick. Both ride on CallLog.tasks.
  const cycleCareTask = (def: { id: string; name: string; phrase?: string }) => {
    setTicks((prev) => {
      const cur = prev[def.id];
      const next = { ...prev };
      if (!cur) next[def.id] = def.phrase ? { id: def.id, label: def.name, phrase: def.phrase } : { id: def.id, label: def.name };
      else if (!cur.refused) next[def.id] = { id: def.id, label: def.name, refused: true };
      else delete next[def.id];
      return next;
    });
  };
  // Re-open a saved log for editing: restore the ticks and put any words the
  // carer added beyond the auto-text back in the free-text box.
  const loadForEdit = (log: { note: string; tasks?: string | null; supportDomains?: string | null }) => {
    const t = parseCallLogTicks(log.tasks);
    const map: Record<string, CallLogTaskTick> = {};
    t.forEach((x) => { map[x.id] = x; });
    setTicks(map);
    const domains = parseDomains(log.supportDomains);
    setSupportKeys(domains);
    // Strip the auto-written checklist + support-summary lines from the free text.
    const auto = composeAuto(t);
    const sl = domains.length ? `Supported with: ${domains.map(domainLabel).join(', ')}.` : '';
    let rest = log.note;
    if (auto && rest.startsWith(auto)) rest = rest.slice(auto.length).trim();
    if (sl && rest.startsWith(sl)) rest = rest.slice(sl.length).trim();
    setNote(rest === auto || rest === sl ? '' : rest);
    setEditingLog(true);
    setLogError(null);
  };

  // Recent visit history: the last 7 days of this client's logs from OTHER
  // visits, so the incoming carer can see what previous carers did and continue
  // from there. Read-only — each log stays attributed to whoever wrote it.
  // On a house visit nothing is looked up until a resident is chosen, so an
  // empty history there means "not asked yet", not "nothing was written".
  const needsResidentPick = isHouse && !residentId;
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  // Same window the server was asked for, applied again here so an older
  // backend that ignores `before` still shows the right week.
  const anchorMs = historyAnchor.getTime();
  const inWindow = (iso: string): boolean => {
    const t = new Date(iso).getTime();
    return Number.isFinite(t) && t <= anchorMs && anchorMs - t <= WEEK_MS;
  };
  const historyLogs = callLogs
    .filter((l) => l.shiftId !== shift?.id && l.note?.trim() && inWindow(l.createdAt))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  // The supported-living half of the same card. Filtered again here so the
  // window is right even if the server ignored `days`, and this visit's own
  // entries are left out — they are already on screen in the Support Log.
  const historyEntries: SupportLogEntry[] = supportHistory
    .filter((e) => e.shiftId !== shift?.id && e.body?.trim() && inWindow(e.createdAt))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  // Grouped under one heading per day, so a 12-hour shift's running entries
  // read as one handover rather than ten separate cards.
  const historyDays: { day: string; entries: SupportLogEntry[] }[] = [];
  historyEntries.forEach((e) => {
    const day = format(new Date(e.createdAt), 'EEE d MMM');
    const last = historyDays[historyDays.length - 1];
    if (last && last.day === day) last.entries.push(e);
    else historyDays.push({ day, entries: [e] });
  });
  // Name(s) to credit a log to: its signers, else the author, else the recorded time.
  const logAuthors = (l: typeof callLogs[number]): string => {
    try {
      const sigs = l.signedBy ? JSON.parse(l.signedBy) : [];
      if (Array.isArray(sigs) && sigs.length) return sigs.map((s: CallLogSignature) => `${s.firstName} ${s.lastName}`.trim()).filter(Boolean).join(', ');
    } catch { /* fall through */ }
    return l.user ? `${l.user.firstName} ${l.user.lastName}`.trim() : '';
  };
  const signatures: CallLogSignature[] = (() => {
    if (!sharedLog?.signedBy) return [];
    try { const v = JSON.parse(sharedLog.signedBy); return Array.isArray(v) ? v : []; } catch { return []; }
  })();
  // A call is a "shared" (double/triple-up) log only when 2+ carers are actually
  // assigned to THIS shift — not merely because the cover target is set >1. This
  // keeps two separate single-carer visits (even overlapping ones, e.g. a 1-hour
  // Bed Call and a 10-hour Night Call at the same start) as independent logs, so
  // each carer writes and signs their own note.
  const assignedCarerCount = (shift?.userId ? 1 : 0) + (shift?.coverCarers?.length ?? 0);
  const carerCount = Math.max(assignedCarerCount, 1);
  const isSharedCall = carerCount > 1;
  const iSigned = !!sharedLog && (sharedLog.userId === user?.id || signatures.some((s) => s.userId === user?.id));
  // A carer can clock out once they've logged the visit — for supported living
  // that's at least one running support-log entry; otherwise the signed call log.
  // A log written offline counts too, otherwise the carer could never clock out.
  const hasLoggedThisVisit = clockedIn && (isSLClient ? supportLog.length > 0 || pendingWork.hasLog : iSigned || pendingWork.hasLog);

  const clockInMut = useMutation({
    mutationFn: () => clockApi.clockIn(id),
    onError: (err: any) => setClockInError(err?.response?.data?.error || 'Could not clock in. Please try again.'),
    onSuccess: async (rec: any) => {
      setClockInError(null);
      // A visit left clocked in has just been closed for them. Its doses were
      // never answered, and they are the only one who knows — so say so here
      // rather than letting it vanish.
      setAutoClosed(rec?.autoClosed?.pendingMeds?.length ? rec.autoClosed : null);
      // Live timer on the Lock Screen / Dynamic Island while on this visit.
      if (shift) {
        const su = shift.serviceUser;
        void startVisitActivity({
          clientName: shift.siteId ? shift.site?.name || 'House visit' : su ? `${su.firstName} ${su.lastName}` : 'Visit',
          visitName: shift.visitName,
          startedAt: Date.now(),
          endsAt: visitEndMs(shift),
        });
      }
      qc.invalidateQueries({ queryKey: ['clock-status'] });
      qc.invalidateQueries({ queryKey: ['shift-meds', id] });
      // Pin a "still clocked in" notification so the carer doesn't forget to
      // clock out. Ask for permission the first time (right after their tap).
      await ensureNotificationPermission();
      const clientName = shift?.siteId
        ? shift.site?.name || 'House visit'
        : shift?.serviceUser
        ? `${shift.serviceUser.firstName} ${shift.serviceUser.lastName}`
        : '';
      showClockedInNotification(clientName, `/call/${id}`);
    },
  });

  const clockOutMut = useMutation({
    mutationFn: clockApi.clockOut,
    onSuccess: () => {
      setClockOutError(null);
      void endVisitActivity();
      setShortFix(false);
      clearClockedInNotification();
      qc.invalidateQueries({ queryKey: ['clock-status'] });
      qc.invalidateQueries({ queryKey: ['my-calls'] });
      qc.invalidateQueries({ queryKey: ['shift', id] });
      navigate('/');
    },
    onError: (err: any) => {
      const data = err.response?.data;
      // SHORT_DURATION → show the reason and drop the carer into the start-time
      // editor; other blocks (meds/log) keep their existing messaging.
      setShortFix(data?.error === 'SHORT_DURATION');
      const message = data?.message || data?.error || 'Could not clock out.';
      setClockOutError({ message, pendingMeds: data?.pendingMeds || [] });
    },
  });

  // Doses the carer has ticked but not yet saved, keyed by dose. Nothing is
  // recorded until they tap "Save".
  // note carries the carer's reason when a dose is given earlier than its
  // prescribed gap, or over the 24-hour cap. Saved with the dose.
  const [picks, setPicks] = useState<Record<string, { medicationId: string; scheduledFor: string; status: MedAdminStatus; note?: string }>>({});

  const saveAllMut = useMutation({
    mutationFn: () =>
      !requireResident()
        ? Promise.reject(needsResident())
        : Promise.all(
        Object.values(picks).map((p) =>
          medicationsApi.recordAdministration({
            medicationId: p.medicationId,
            serviceUserId: subjectId,
            scheduledFor: p.scheduledFor,
            status: p.status,
            // The reason, when the dose was given earlier than its prescribed
            // gap. Kept with the dose rather than in a separate log, because
            // the next carer reads the dose.
            ...(p.note?.trim() ? { note: p.note.trim() } : {}),
          }),
        ),
      ),
    onSuccess: () => { setPicks({}); qc.invalidateQueries({ queryKey: ['shift-meds', id] }); },
    onError: (err: unknown) => alert(reasonFor(err, 'Could not save the medication. Please try again.')),
  });

  // One dose card — used for both scheduled doses and as-required (PRN) meds.
  const renderDose = (dose: DueDose, interactive: boolean) => (
    <div key={`${dose.medicationId}-${dose.scheduledFor}`} className="border border-gray-100 rounded-xl p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium text-gray-800 flex items-center gap-1.5 flex-wrap">
          {dose.name}{dose.dose ? ` · ${dose.dose}` : ''}
          {dose.isBlisterPack && <span className="text-[10px] font-bold uppercase bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full">💊 Pack</span>}
          {dose.prn && <span className="text-[10px] font-bold uppercase bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full">As required</span>}
        </p>
        <span className="text-xs text-gray-400 shrink-0">{dose.prn ? 'PRN' : formatTime12h(dose.time)}</span>
      </div>
      {dose.isBlisterPack && dose.packContents && (
        <div className="mt-1.5 text-xs text-gray-600 bg-gray-50 rounded-lg p-2 whitespace-pre-wrap">
          <span className="font-medium text-gray-500">In this pack:</span>{'\n'}{dose.packContents}
        </div>
      )}
      {/* Where this medicine stands against its prescribed spacing. Shown
          before the buttons, because it is what the carer needs in order to
          decide - not a telling-off afterwards. Amber when it is too soon or
          the daily cap is reached; plain when it is simply information. */}
      {dose.spacing?.note && (
        <p className={`mt-1.5 text-xs rounded-lg px-2 py-1.5 ${
          dose.spacing.tooSoon || dose.spacing.capReached
            ? 'bg-amber-50 text-amber-800 font-medium'
            : 'bg-gray-50 text-gray-600'
        }`}>
          {dose.spacing.tooSoon || dose.spacing.capReached ? '\u26a0 ' : ''}{dose.spacing.note}
        </p>
      )}
      {dose.status || pendingWork.medKeys.has(`${dose.medicationId}|${dose.scheduledFor}`) ? (
        <p className="text-sm font-semibold text-green-600 mt-2">
          ✓ {dose.status ? STATUS_LABEL[dose.status] || dose.status : 'Recorded'}
          {dose.recordedAt
            ? <span className="text-gray-400 font-normal"> at {format(new Date(dose.recordedAt), 'h:mm a')}</span>
            : !dose.status && <span className="text-gray-400 font-normal"> · waiting to sync</span>}
        </p>
      ) : !interactive ? (
        <p className="text-sm font-medium text-gray-400 mt-2">Not recorded</p>
      ) : (() => {
        const key = `${dose.medicationId}__${dose.scheduledFor}`;
        const picked = picks[key]?.status;
        return (
          <div className="mt-2 grid grid-cols-2 gap-2">
            {/* A when-required medicine cannot be MISSED. It is given when it
                is needed, and "not required" the rest of the time — but when
                Missed is on screen that is what gets picked, and a GTN spray
                for chest pain ends up counted as a medicines failure. */}
            {STATUS_OPTIONS.filter((opt) => !(dose.prn && opt.value === 'MISSED')).map((opt) => {
              const sel = picked === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setPicks((p) => {
                    const n = { ...p };
                    if (sel) delete n[key];
                    else n[key] = { medicationId: dose.medicationId, scheduledFor: dose.scheduledFor, status: opt.value };
                    return n;
                  })}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-sm text-left transition-colors ${
                    sel ? 'border-blue-500 bg-blue-50 text-blue-700 font-semibold' : 'border-gray-300 text-gray-700'
                  }`}
                >
                  <span className={`w-4 h-4 rounded flex items-center justify-center text-[11px] border-2 shrink-0 ${
                    sel ? 'bg-blue-600 border-blue-600 text-white' : 'border-gray-300'
                  }`}>{sel ? '✓' : ''}</span>
                  {opt.label}
                </button>
              );
            })}
            {/* Giving one early is allowed - a GP can say so, and a carer who
                cannot record what they actually did will either give it and
                not record it, or not give it. Both are worse than a recorded
                override. So: say what the position is, make the tap
                deliberate, and keep the reason. */}
            {picked === 'GIVEN' && (dose.spacing?.tooSoon || dose.spacing?.capReached) && (
              <div className="col-span-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5">
                <p className="text-xs font-semibold text-amber-900">
                  {dose.spacing.capReached
                    ? `That is more than the ${dose.maxPer24h} doses allowed in 24 hours.`
                    : 'This is earlier than the prescribed gap.'}
                </p>
                <p className="text-xs text-amber-800 mt-0.5">{dose.spacing.note}</p>
                <input
                  className="mt-2 w-full rounded-lg border border-amber-300 px-2 py-1.5 text-sm"
                  placeholder="Why is it being given now?"
                  value={picks[key]?.note ?? ''}
                  onChange={(e) => setPicks((p) => ({
                    ...p,
                    [key]: { ...p[key], medicationId: dose.medicationId, scheduledFor: dose.scheduledFor, status: 'GIVEN', note: e.target.value },
                  }))}
                />
                <p className="text-[11px] text-amber-700 mt-1">Saved on the record with the dose.</p>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );

  const logMut = useMutation({
    mutationFn: () => {
      if (!requireResident()) return Promise.reject(needsResident());
      return callLogsApi.create({ serviceUserId: subjectId, shiftId: shift!.id, note: finalNote, tasks: tickList, ...(isSL ? { supportDomains: supportKeys } : {}) });
    },
    onSuccess: () => {
      setNote('');
      setTicks({});
      setLogSent(true);
      setClockOutError(null);
      setEditingLog(false);
      setAddingNote(false);
      setLogError(null);
      qc.invalidateQueries({ queryKey: ['call-logs', subjectId] });
      setTimeout(() => setLogSent(false), 2000);
    },
    onError: (err: unknown) => setLogError(reasonFor(err, 'Could not save the note. Please try again.')),
  });

  // Co-carer signs the shared log the first carer wrote (no retyping).
  // Attended but not delivered. Recorded against the visit at the door, which
  // is where the carer knows it — a locked door reported from the office an
  // hour later has already been logged as a missed call.
  const frustratedMut = useMutation({
    mutationFn: () => clockApi.reportFrustrated(id!, frustratedReason.trim()),
    onSuccess: () => {
      setShowFrustrated(false);
      setFrustratedReason('');
      qc.invalidateQueries({ queryKey: ['shift', id] });
      qc.invalidateQueries({ queryKey: ['my-calls'] });
    },
  });

  const signMut = useMutation({
    mutationFn: (logId: string) => callLogsApi.sign(logId),
    onSuccess: () => {
      setClockOutError(null);
      qc.invalidateQueries({ queryKey: ['call-logs', subjectId] });
    },
  });

  // --- Handover (ask another carer to cover this call) ---
  const { data: myHandovers } = useQuery({
    queryKey: ['my-handovers'],
    queryFn: handoversApi.mine,
    refetchInterval: 60000,
  });
  const outgoing = myHandovers?.outgoing.find((h) => h.shiftId === id);

  const { data: eligible = [] } = useQuery({
    queryKey: ['handover-eligible', id],
    queryFn: () => handoversApi.eligible(id!),
    enabled: showHandover && !!id,
  });

  const requestHandoverMut = useMutation({
    mutationFn: () => handoversApi.request(id!, handoverTo, handoverReason.trim()),
    onSuccess: () => {
      setShowHandover(false);
      setHandoverTo('');
      setHandoverReason('');
      qc.invalidateQueries({ queryKey: ['my-handovers'] });
    },
  });

  const cancelHandoverMut = useMutation({
    mutationFn: (hid: string) => handoversApi.cancel(hid),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['my-handovers'] }),
  });

  if (!isLoading && !shift) {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return (
      <Layout title="Call">
        <button onClick={() => navigate(-1)} className="flex items-center gap-1 text-sm font-medium text-blue-600">‹ Back</button>
        <div className="mt-6 rounded-2xl bg-white border border-gray-200 p-5 text-center">
          <p className="text-3xl mb-2">{offline ? '📡' : '\u26a0\ufe0f'}</p>
          <p className="font-semibold text-gray-800">
            {offline ? 'Can\u2019t open this visit offline' : 'Could not load this visit'}
          </p>
          <p className="text-sm text-gray-500 mt-1">
            {offline
              ? 'It hasn\u2019t been opened on this phone before, so there\u2019s no saved copy. Anything you have already recorded is safe and will still send.'
              : 'Check your connection and try again.'}
          </p>
        </div>
      </Layout>
    );
  }

  if (isLoading || !shift) {
    return (
      <Layout title="Call">
        <p className="text-center text-gray-400 py-8">Loading…</p>
      </Layout>
    );
  }

  // On a house visit the screen is about the chosen resident; on a 1:1 it is
  // about the visit's client. Everything below reads `su`, so this is the only
  // place the difference lives.
  const su = isHouse ? residentRecord ?? null : shift.serviceUser;
  const name = isHouse
    ? su
      ? `${su.firstName} ${su.lastName}`
      : shift.site?.name || 'House visit'
    : su
    ? `${su.firstName} ${su.lastName}`
    : 'Service user';
  // Other carers on this same call — so the carer can see who they're working
  // alongside. On a house visit they are in the resident slots, and one person
  // can hold two places, so dedupe. Excludes themselves.
  const coCarers = (isHouse
    ? [...new Map(
        (shift.residentSlots ?? [])
          .map((sl) => sl.user)
          .filter((u): u is { id: string; firstName: string; lastName: string } => !!u && u.id !== user?.id)
          .map((u) => [u.id, u]),
      ).values()]
    : [
        shift.user && shift.user.id !== user?.id ? shift.user : null,
        ...(shift.coverCarers ?? []).filter((c) => c.id !== user?.id),
      ].filter(Boolean)) as { id: string; firstName: string; lastName: string }[];
  const clockedInElsewhere = !!clockStatus?.clockedIn && clockStatus.record?.shiftId !== shift.id;
  const done = isCallDone(shift, user?.id) || doneShiftIds.includes(shift.id);
  // A night call still in progress counts as today's, whatever date it carries.
  const stillRunningOvernight = overnightStillRunning(shift);
  const shiftIsToday = isToday(new Date(shift.date)) || stillRunningOvernight;
  // On a house visit this carer may work different hours from the house, so
  // the header shows theirs rather than the building's whole span.
  const myHours = myTimes(shift, user?.id);
  // A carer can still amend this visit's log for a week after the visit — e.g.
  // to add a task they forgot — even once the call is done. Older records are
  // amended by a manager. Mirrors the backend edit window.
  const withinLogEditWindow = Date.now() - new Date(shift.date).getTime() < 7 * 24 * 60 * 60 * 1000;
  const myCompletedRecord = shift.clockRecords?.find((r) => r.userId === user?.id && r.clockOut);
  // A past visit the carer never clocked into at all — they can record it late
  // themselves (own assigned visit, past day, within the 7-day window).
  const myAnyRecord = shift.clockRecords?.find((r) => r.userId === user?.id);
  // A visit note can only be SAVED once the carer has attended — i.e. they're
  // clocked in to this visit or have a clock record for it. Amending an existing
  // shared log is still allowed (someone clocked in to create it). This mirrors
  // the server guard, which rejects a new log with no clock record.
  const canSaveLog = clockedIn || !!myAnyRecord || !!sharedLog;
  // Signing needs the carer to have attended this visit (clocked in, or a clock
  // record for it). A co-carer on a double-up who clocks in / records the visit
  // AFTER the log was saved can still sign — they just need their own record.
  const canSignLog = clockedIn || !!myAnyRecord;
  const assignedToMe = carerIsOnShift(shift, user?.id);
  const startOfTodayMs = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
  const isPastDay = !shiftIsToday && new Date(shift.date).getTime() < startOfTodayMs;
  const isFutureDay = !shiftIsToday && !isPastDay;
  // Whether the visit has actually begun. A co-carer with no clock record is
  // only worth flagging once it has - before the start time, nobody is late.
  const visitStarted = isPastDay || stillRunningOvernight || (shiftIsToday && (() => {
    const d = new Date();
    const [h, m] = shift.startTime.split(':').map(Number);
    return d.getHours() * 60 + d.getMinutes() >= h * 60 + m;
  })());
  // A still-unrecorded past visit can be caught up on at any time (no window) —
  // the carer records the clock times they attended, then saves the log + meds.
  const canRecordMissed = assignedToMe && isPastDay && !myAnyRecord;
  // Doses can be recorded live (clocked in), on a completed visit within the
  // 7-day window, OR on a past visit being caught up on. The last case is why
  // this sits below canRecordMissed: saving a catch-up visit now requires the
  // medication to be recorded first (the server gates it the same as a
  // clock-out), and until that was editable beforehand the carer had no way to
  // satisfy the gate — they could not record a dose without a clock record, and
  // could not save the clock record without the dose.
  const medsEditable = clockedIn || canRecordMissed || (done && (withinLogEditWindow || !sharedLog));
  // On a double-up the other carer may already have clocked this visit. Their
  // times are a far better starting point than a blank form - the two were
  // there together. A completed record is preferred over one still open.
  const coCarerTimes = (() => {
    const theirs = (shift.clockRecords ?? []).filter((r) => r.userId !== user?.id);
    const rec = theirs.find((r) => r.clockOut) || theirs[0];
    if (!rec) return null;
    const c = coCarers.find((x) => x.id === rec.userId);
    return {
      name: c ? `${c.firstName} ${c.lastName}` : 'the other carer',
      start: format(new Date(rec.clockIn), 'HH:mm'),
      end: rec.clockOut ? format(new Date(rec.clockOut), 'HH:mm') : null,
    };
  })();
  const totalTimeSpent = myCompletedRecord
    ? formatElapsed(new Date(myCompletedRecord.clockOut!).getTime() - new Date(myCompletedRecord.clockIn).getTime())
    : null;

  // The visit still needs recording: past/done, assigned to me, and no log yet
  // (a support log entry for SL clients, a call log otherwise). Drives the amber
  // prompt at the top so a completed-but-unlogged visit doesn't look finished.
  const missingLog = assignedToMe && !isFutureDay && (done || isPastDay)
    && (isSLClient ? supportLog.length === 0 : !sharedLog);
  const goToLog = () => {
    if (!isSLClient) setAddingNote(true);
    setTimeout(() => logSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };

  return (
    <Layout title={name}>
      <div className="space-y-4">
        <button onClick={() => navigate(-1)} className="flex items-center gap-1 text-sm font-medium text-blue-600 -mt-1">
          ‹ Back
        </button>

        {/* A house visit covers several residents, so the carer chooses who
            they are recording for. The choice scopes this whole screen. */}
        {isHouse && residents.length > 1 && (
          <div ref={residentPickerRef}>
            <ResidentSwitcher
              residents={residents}
              value={residentId}
              onChange={setResidentId}
              houseName={shift.site?.name}
            />
          </div>
        )}
        {residentPrompt && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">
            {residentPrompt}
          </div>
        )}
        <div className={`rounded-2xl p-4 shadow-sm border ${done ? 'bg-green-50 border-green-300' : 'bg-white border-gray-200'}`}>
          <div className="flex items-center justify-between">
            <p className="text-sm text-gray-500">
              <span className={`font-semibold ${shiftIsToday ? 'text-blue-600' : 'text-gray-700'}`}>
                {shiftIsToday ? 'Today' : format(new Date(shift.date), 'EEE d MMM yyyy')}
              </span>
              {' · '}{formatTime12h(myHours.startTime)}–{formatTime12h(myHours.endTime)}
            </p>
            {done && <span className="text-xs font-bold text-green-700 bg-green-100 px-2 py-0.5 rounded-full">✓ Visit Completed</span>}
          </div>
          {shift.visitName && <p className="font-semibold text-gray-800">{shift.visitName}</p>}
          {coCarers.length > 0 && (
            <div className="mt-1.5">
              {coCarers.map((c) => {
                // Their own clock record for THIS visit, so a carer can see that
                // the person they worked alongside forgot to clock in - while the
                // two are still together and can put it right.
                const rec = shift.clockRecords?.find((r) => r.userId === c.id);
                const st = rec?.clockOut
                  ? { label: `${format(new Date(rec.clockIn), 'h:mm a')} – ${format(new Date(rec.clockOut), 'h:mm a')}`, text: 'text-green-700' }
                  : rec
                  ? { label: `clocked in ${format(new Date(rec.clockIn), 'h:mm a')}`, text: 'text-blue-700' }
                  : visitStarted
                  ? { label: 'not clocked in', text: 'text-amber-700' }
                  : { label: 'yet to clock in', text: 'text-gray-400' };
                return (
                  <p key={c.id} className="text-sm text-gray-600">
                    👥 {c.firstName} {c.lastName} <span className={`font-medium ${st.text}`}>· {st.label}</span>
                  </p>
                );
              })}
            </div>
          )}
          {(() => {
            // Said plainly, because the consequence is physical: on a
            // two-person call the carer needs to know the second person is not
            // yet booked before they set off expecting help.
            const { assigned, needed, short } = staffing(shift);
            if (!short) return null;
            const missing = needed - assigned;
            return (
              <div className="mt-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2">
                <p className="text-sm font-semibold text-amber-900">
                  ⚠️ This call needs {missing} more carer{missing > 1 ? 's' : ''}
                </p>
                <p className="text-xs text-amber-800 mt-0.5">
                  {assigned} of {needed} booked so far. The office is still arranging cover, so don’t
                  rely on anyone else being there yet — check with them before any task that needs two people.
                </p>
              </div>
            );
          })()}
          {/* Caremid-only fields. Hidden wholesale on a backend that has none,
              because "Allergies not recorded for this person" is a true and
              useful warning on Caremid and a lie on a system that has no
              allergy field to record into. */}
          {features.clientSafety && (<>
          {/* Allergies on the visit screen itself, above the address. The
              client record carries the full picture, but a carer at the door
              is looking at this screen - an allergy one tap away is an allergy
              nobody sees. Only a real allergy interrupts here; "none known"
              stays quiet, and a blank says so rather than implying safety. */}
          {hasAllergies(su?.allergies) && (
            <div className="mt-2 rounded-lg bg-red-50 border border-red-300 px-3 py-2">
              <p className="text-xs font-bold uppercase tracking-wide text-red-700">⚠️ Allergies</p>
              <p className="text-sm font-semibold text-red-900">{su?.allergies}</p>
            </div>
          )}
          {!allergyRecorded(su?.allergies) && su && (
            <p className="mt-2 text-xs text-amber-700">Allergies not recorded for this person.</p>
          )}
          {dnacprLabel(su?.dnacprStatus) && su?.dnacprStatus !== 'NONE' && (
            <div className="mt-2 rounded-lg bg-purple-50 border border-purple-200 px-3 py-2">
              <p className="text-xs font-bold uppercase tracking-wide text-purple-700">{dnacprLabel(su?.dnacprStatus)}</p>
            </div>
          )}
          {parseComms(su?.communicationNeeds).length > 0 && (
            <p className="mt-2 text-xs text-blue-800">
              💬 {parseComms(su?.communicationNeeds).map(commsLabel).join(' \u00b7 ')}
            </p>
          )}
          </>)}
          {su?.address && (
            <p className="text-base mt-2 leading-snug">
              <a
                href={mapsUrl(su.address, su.postcode) || undefined}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 font-medium active:text-blue-800"
              >
                📍 {su.address}{su.postcode ? `, ${su.postcode}` : ''}
              </a>
            </p>
          )}
          {/* The visit's own setting wins; otherwise the client's. A full
              banner rather than a chip: this is the screen a carer reads
              before setting off, and being late here has consequences a late
              visit elsewhere does not — a missed insulin, a medicine outside
              its window, a hoist with nobody to help. */}
          {(shift.timeCritical ?? su?.timeCritical) && (
            <div className="mt-2 rounded-lg bg-amber-50 border border-amber-300 px-3 py-2">
              <p className="text-xs font-bold text-amber-900">⏰ TIME CRITICAL VISIT</p>
              <p className="text-xs text-amber-800">This call must happen close to the time above. If you are going to be late, tell the office now.</p>
            </div>
          )}
          {su?.phone && <p className="text-sm text-gray-500">📞 {su.phone}</p>}
          {/* The code to get in, on the screen the carer is already looking at
              while stood at the door. It lives on the client record too, but
              that is a tap away and this is needed before the visit can start
              at all - and a carer hunting for it in the cold is a carer
              arriving late to somebody waiting. */}
          {su?.keySafe && (
            <p className="text-sm text-gray-700 mt-1">
              🔑 Key safe <span className="font-semibold tracking-wide">{su.keySafe}</span>
            </p>
          )}
          {/* Which one of them, or where it is hidden. Useless on the client
              page a tap away when the carer is stood at the door in the dark
              looking for it. */}
          {su?.keySafeNotes && (
            <p className="text-sm text-gray-600 mt-0.5 pl-5">{su.keySafeNotes}</p>
          )}
          {su && (
            <div className="mt-3 -mb-0.5 flex gap-1.5 overflow-x-auto pb-0.5">
              {CLIENT_TABS.map((t) => (
                <button
                  key={t.key}
                  onClick={() => navigate(`/client/${su.id}?tab=${t.key}`)}
                  className="px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-xs font-semibold text-gray-700 whitespace-nowrap shadow-sm active:bg-gray-100"
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {missingLog && (
          <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4">
            <p className="text-sm font-semibold text-amber-800">⚠ This visit still needs recording</p>
            <p className="text-xs text-amber-700 mt-0.5">
              {isSLClient ? 'The visit time is logged, but add a support log entry for what you did.' : 'The visit time is logged, but add a visit note for what you did.'}
            </p>
            <button onClick={goToLog} className="mt-2.5 w-full bg-amber-500 text-white rounded-xl py-2.5 font-bold text-sm">
              {isSLClient ? '+ Add support log entry' : '+ Add visit note'}
            </button>
          </div>
        )}

        {/* Clock in/out */}
        {done ? (
          <div className="bg-green-50 border border-green-300 rounded-2xl p-4 text-center">
            <p className="text-sm font-semibold text-green-700">✓ This call is complete.</p>
            {totalTimeSpent && (
              <div className="mt-2">
                <p className="text-xs font-semibold text-green-600 uppercase tracking-wide">Time Spent</p>
                <p className="text-2xl font-bold text-green-700 tabular-nums">{totalTimeSpent}</p>
              </div>
            )}
            {myCompletedRecord && withinLogEditWindow && (
              <AdjustTimes
                record={myCompletedRecord}
                shiftDate={shift.date}
                scheduledStart={shift.startTime}
                scheduledEnd={shift.endTime}
                onSaved={() => qc.invalidateQueries({ queryKey: ['shift', id] })}
              />
            )}
          </div>
        ) : (
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
            {clockedIn && clockStatus?.record && <LiveShiftTimer since={clockStatus.record.clockIn} />}
            {clockedIn && clockStatus?.record && (
              <div className="text-center">
                <AdjustTimes
                  record={clockStatus.record}
                  shiftDate={shift.date}
                  scheduledStart={shift.startTime}
                  scheduledEnd={shift.endTime}
                  forceOpen={shortFix}
                  onSaved={() => qc.invalidateQueries({ queryKey: ['clock-status'] })}
                />
              </div>
            )}
            {clockedIn ? (
              <>
                <button
                  onClick={() => clockOutMut.mutate()}
                  disabled={clockOutMut.isPending || !hasLoggedThisVisit}
                  className="w-full bg-red-600 text-white rounded-xl py-3.5 font-bold text-base disabled:opacity-50"
                >
                  {clockOutMut.isPending ? 'Clocking out…' : '⏹ Clock Out'}
                </button>
                {!hasLoggedThisVisit && (
                  <p className="text-xs text-orange-600 font-medium mt-2 text-center">
                    {isSLClient ? 'Add a support log entry above before you can clock out.' : 'Write a call log entry below before you can clock out.'}
                  </p>
                )}
              </>
            ) : canRecordMissed ? (
              <RecordMissedVisit
                shiftId={shift.id}
                shiftDate={shift.date}
                scheduledStart={shift.startTime}
                scheduledEnd={shift.endTime}
                fromCarer={coCarerTimes}
                onSaved={() => {
                  qc.invalidateQueries({ queryKey: ['shift', id] });
                  qc.invalidateQueries({ queryKey: ['clock-status'] });
                }}
              />
            ) : !shiftIsToday ? (
              <p className="text-sm text-gray-500 font-medium text-center py-1">
                {isPastDay
                  ? 'This visit can no longer be clocked in.'
                  : "You can only clock in to today's calls."}
              </p>
            ) : (
              <>
                {clockedInElsewhere && (
                  <p className="text-xs text-orange-600 font-medium mb-2 text-center">
                    You're still clocked in on another call — clocking in here will close that one.
                  </p>
                )}
                <button
                  onClick={() => clockInMut.mutate()}
                  disabled={clockInMut.isPending}
                  className="w-full bg-green-600 text-white rounded-xl py-3.5 font-bold text-base disabled:opacity-50"
                >
                  {clockInMut.isPending ? 'Clocking in…' : '▶ Clock In'}
                </button>
              </>
            )}
            {clockInError && (
              <div className="mt-3 bg-red-50 border border-red-200 rounded-lg p-3">
                <p className="text-sm text-red-700 font-medium">{clockInError}</p>
              </div>
            )}
            {autoClosed && (
              <div className="mt-3 bg-amber-50 border border-amber-200 rounded-lg p-3">
                <p className="text-sm text-amber-800 font-medium">
                  Your last visit was still clocked in, so we closed it. Its medication was never recorded:
                </p>
                <ul className="text-sm text-amber-700 mt-1 list-disc list-inside">
                  {autoClosed.pendingMeds.map((m) => <li key={m}>{m}</li>)}
                </ul>
                <div className="flex items-center gap-3 mt-2">
                  {autoClosed.shiftId && (
                    <Link to={`/call/${autoClosed.shiftId}`} className="text-sm font-semibold text-amber-800 underline">
                      Open that visit
                    </Link>
                  )}
                  <button className="text-sm text-amber-700" onClick={() => setAutoClosed(null)}>Dismiss</button>
                </div>
              </div>
            )}
            {clockOutError && (
              <div className="mt-3 bg-red-50 border border-red-200 rounded-lg p-3">
                <p className="text-sm text-red-700 font-medium">{clockOutError.message}</p>
                {clockOutError.pendingMeds.length > 0 && (
                  <ul className="text-sm text-red-600 mt-1 list-disc list-inside">
                    {clockOutError.pendingMeds.map((m) => <li key={m}>{m}</li>)}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        {/* Report an accident, incident or near miss on this visit. Always
            available: something can go wrong before clocking in, after
            clocking out, or on a visit already marked done. */}
        <button
          onClick={() => {
            // On a house visit the incident belongs to one resident, so make
            // the carer choose before the form opens — an incident filed
            // against the house would sit in nobody's record.
            if (!requireResident()) return;
            navigate(`/report-incident?shiftId=${shift.id}${su ? `&clientId=${su.id}&client=${encodeURIComponent(name)}` : ''}`);
          }}
          className="w-full text-left bg-white rounded-2xl p-4 shadow-sm border border-gray-200"
        >
          <p className="font-semibold text-gray-800">⚠️ Report an incident</p>
          <p className="text-sm text-gray-500 mt-0.5">A fall, an injury, a near miss — anything the office needs to know about.</p>
        </button>

        {/* Attended but could not be delivered: no access, or refused.
            Deliberately separate from cancelling — cancelled means called off
            before anyone set out, and a council is owed a different answer for
            each. Without this a carer at a locked door either leaves the visit
            looking missed, or clocks in and out of a visit that never
            happened; both are worse than saying what occurred. */}
        {shift.frustrated ? (
          <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4">
            <p className="text-sm font-semibold text-amber-800">⚠ Reported as not delivered</p>
            {shift.ecmNote && <p className="text-sm text-amber-700 mt-1">{shift.ecmNote}</p>}
          </div>
        ) : !done && shiftIsToday ? (
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
            {!showFrustrated ? (
              <button onClick={() => setShowFrustrated(true)} className="w-full text-left">
                <p className="font-semibold text-gray-800">🚪 Couldn’t deliver this visit</p>
                <p className="text-sm text-gray-500 mt-0.5">No access, or the person refused? Report it now — it’s recorded against this visit.</p>
              </button>
            ) : (
              <div>
                <p className="font-semibold text-gray-800 mb-2">Why couldn’t the visit be delivered?</p>
                {/* The four that cover almost every case, as one tap each. The
                    box underneath stays editable, because the fifth reason is
                    always the one nobody listed. */}
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {['No access', 'Person refused', 'Person out', 'Person in hospital'].map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setFrustratedReason(r)}
                      className={`px-2.5 py-1 rounded-full text-xs border ${frustratedReason === r ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-gray-700 border-gray-300'}`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
                <textarea
                  value={frustratedReason}
                  onChange={(e) => setFrustratedReason(e.target.value)}
                  placeholder="Reason (e.g. no answer at the door)"
                  rows={2}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm mb-3"
                />
                {frustratedMut.isError && (
                  <p className="text-sm text-red-600 mb-2">Could not report this visit. Check your signal and try again.</p>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={() => frustratedMut.mutate()}
                    disabled={!frustratedReason.trim() || frustratedMut.isPending}
                    className="flex-1 rounded-xl bg-amber-600 py-2.5 font-bold text-white disabled:opacity-40"
                  >
                    {frustratedMut.isPending ? 'Reporting…' : 'Report not delivered'}
                  </button>
                  <button
                    onClick={() => { setShowFrustrated(false); setFrustratedReason(''); }}
                    className="rounded-xl border border-gray-300 bg-white px-4 py-2.5 font-semibold text-gray-700"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : null}

        {/* Hand over this call to another carer */}
        {!done && !clockedIn && (
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
            {outgoing && outgoing.status === 'PENDING' ? (
              <div>
                <p className="text-sm font-semibold text-amber-700">🤝 Cover requested</p>
                <p className="text-sm text-gray-600 mt-1">
                  Waiting for <span className="font-medium">{outgoing.toUser.firstName} {outgoing.toUser.lastName}</span> to accept.
                </p>
                <button
                  onClick={() => cancelHandoverMut.mutate(outgoing.id)}
                  disabled={cancelHandoverMut.isPending}
                  className="mt-2 text-sm font-medium text-red-600 disabled:opacity-50"
                >
                  Cancel request
                </button>
              </div>
            ) : outgoing && outgoing.status === 'ACCEPTED' ? (
              <p className="text-sm font-semibold text-green-700">
                ✓ {outgoing.toUser.firstName} {outgoing.toUser.lastName} is now covering this call.
              </p>
            ) : outgoing && outgoing.status === 'DECLINED' ? (
              <div>
                <p className="text-sm text-gray-600">
                  <span className="font-medium">{outgoing.toUser.firstName} {outgoing.toUser.lastName}</span> declined. You can ask someone else.
                </p>
                {!swapsPaused && (
                  <button onClick={() => setShowHandover(true)} className="mt-2 text-sm font-semibold text-blue-600">
                    Ask another carer
                  </button>
                )}
              </div>
            ) : swapsPaused ? (
              <div>
                <p className="font-semibold text-gray-800">🤝 Shift swaps paused</p>
                <p className="text-sm text-gray-500 mt-0.5">Cover requests are temporarily turned off while the office finalises hours. Please contact the office if you can't attend.</p>
              </div>
            ) : !showHandover ? (
              <button onClick={() => setShowHandover(true)} className="w-full text-left">
                <p className="font-semibold text-gray-800">🤝 Hand over this call</p>
                <p className="text-sm text-gray-500 mt-0.5">Off sick or can't attend? Ask another carer to cover.</p>
              </button>
            ) : (
              <div>
                <p className="font-semibold text-gray-800 mb-2">Hand over this call</p>
                <label className="block text-sm text-gray-600 mb-1">Cover carer</label>
                <select
                  value={handoverTo}
                  onChange={(e) => setHandoverTo(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm mb-3"
                >
                  <option value="">Select a carer…</option>
                  {eligible.map((c) => (
                    <option key={c.id} value={c.id}>{c.firstName} {c.lastName}</option>
                  ))}
                </select>
                <label className="block text-sm text-gray-600 mb-1">Reason (optional)</label>
                <textarea
                  value={handoverReason}
                  onChange={(e) => setHandoverReason(e.target.value)}
                  placeholder="e.g. off sick"
                  rows={2}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm mb-3"
                />
                {requestHandoverMut.isError && (
                  <p className="text-sm text-red-600 mb-2">
                    {(requestHandoverMut.error as any)?.response?.data?.error || 'Could not send request.'}
                  </p>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={() => requestHandoverMut.mutate()}
                    disabled={!handoverTo || requestHandoverMut.isPending}
                    className="flex-1 rounded-xl bg-blue-600 py-2.5 font-bold text-white disabled:opacity-40"
                  >
                    {requestHandoverMut.isPending ? 'Sending…' : 'Send request'}
                  </button>
                  <button
                    onClick={() => { setShowHandover(false); setHandoverTo(''); setHandoverReason(''); }}
                    className="rounded-xl border border-gray-300 bg-white px-4 py-2.5 font-semibold text-gray-700"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Daily charts. Only the ones this client is actually on, and only
            once the carer is on the visit — a drink recorded from the rota
            screen is a drink nobody watched them take. */}
        {features.charts && su && (clockedIn || done) && (
          <ChartQuickEntry
            serviceUserId={su.id}
            shiftId={shift.id}
            careCharts={su.careCharts}
          />
        )}

        {/* Medication — interactive while on the call; read-only afterwards so
            the carer can check what was given. */}
        {(clockedIn || ((done || canRecordMissed) && dueMeds.length > 0)) && (
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
            <h2 className="font-semibold text-gray-800 mb-1">{done || canRecordMissed ? 'Medication record' : 'Medication Due'}</h2>
            {(done || canRecordMissed) && dueMeds.length > 0 && <p className="text-xs text-gray-400 mb-2">{medsEditable ? 'Record what you gave on this visit.' : 'What was given on this visit.'}</p>}
            {dueMeds.length === 0 ? (
              <p className="text-sm text-gray-400">No medication due for this visit.</p>
            ) : (
              <>
                <div className="space-y-3">
                  {dueMeds.filter((d) => !d.prn).map((d) => renderDose(d, medsEditable))}
                  {dueMeds.some((d) => d.prn) && (
                    <div className="pt-1">
                      <p className="text-xs font-semibold text-gray-500 mb-2">As required (PRN){medsEditable ? ' — record only if given' : ''}</p>
                      <div className="space-y-3">
                        {dueMeds.filter((d) => d.prn).map((d) => renderDose(d, medsEditable))}
                      </div>
                    </div>
                  )}
                </div>
                {Object.keys(picks).length > 0 && (
                  <button
                    onClick={() => saveAllMut.mutate()}
                    disabled={saveAllMut.isPending}
                    className="mt-3 w-full rounded-xl bg-blue-600 text-white font-semibold py-2.5 disabled:opacity-50"
                  >
                    {saveAllMut.isPending ? 'Saving…' : `Save ${Object.keys(picks).length} medication${Object.keys(picks).length > 1 ? 's' : ''}`}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {/* Recent visit history — last 7 days of other visits' logs, read-only,
            so the carer can see what happened before and continue from there. */}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
          <button
            onClick={() => setShowHistory((v) => !v)}
            className="w-full flex items-center justify-between px-4 py-3 text-left"
          >
            <span className="font-semibold text-gray-800">
              📖 Recent visit history
              <span className="text-gray-400 font-normal text-sm">
                {' '}· {shiftIsToday ? 'last 7 days' : 'the 7 days before this visit'}
              </span>
            </span>
            <span className="flex items-center gap-2">
              <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full font-medium">
                {/* No resident picked means nothing was looked up at all - a
                    '0' there read as "nothing was written", which was wrong. */}
                {needsResidentPick ? '–' : historyLogs.length + historyEntries.length}
              </span>
              <span className={`text-gray-400 transition-transform ${showHistory ? 'rotate-180' : ''}`}>▾</span>
            </span>
          </button>
          {showHistory && (
            <div className="px-4 pb-4 space-y-2 border-t border-gray-100 pt-3">
              {needsResidentPick ? (
                <p className="text-sm text-gray-500">
                  Choose which resident this is for — tap their name at the top of this screen — and
                  their recent visits will show here.
                </p>
              ) : historyLogs.length === 0 && historyEntries.length === 0 ? (
                <p className="text-sm text-gray-400">
                  {shiftIsToday
                    ? 'No visits logged in the last 7 days.'
                    : 'No visits logged in the 7 days before this visit.'}
                </p>
              ) : (
                historyLogs.map((l) => {
                  const authors = logAuthors(l);
                  const when = l.shift?.date ? new Date(l.shift.date) : new Date(l.createdAt);
                  const timeLabel = l.shift ? `${formatTime12h(l.shift.startTime)}` : format(new Date(l.createdAt), 'h:mm a');
                  const attended = attendanceLines(l.shift?.clockRecords);
                  return (
                    <div key={l.id} className="rounded-lg bg-gray-50 border border-gray-100 p-3">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="text-xs font-semibold text-gray-700">
                          {format(when, 'EEE d MMM')} · {timeLabel}
                          {l.shift?.visitName ? ` · ${l.shift.visitName}` : ''}
                        </span>
                        {authors && <span className="text-xs text-gray-400 shrink-0">{authors}</span>}
                      </div>
                      <div className="mb-1 space-y-0.5">
                        {attended.map((a) => (
                          <p key={a.key} className={`text-xs font-medium ${a.cls}`}>⏱ {a.who}{a.label}</p>
                        ))}
                      </div>
                      <p className="text-sm text-gray-800 whitespace-pre-wrap">{l.note}</p>
                      <TaskBadges tasks={l.tasks} />
                      <DomainBadges supportDomains={l.supportDomains} />
                    </div>
                  );
                })
              )}
              {historyDays.map((g) => (
                <div key={g.day} className="rounded-lg bg-gray-50 border border-gray-100 p-3">
                  <p className="text-xs font-semibold text-gray-700 mb-2">{g.day}</p>
                  <div className="space-y-3">
                    {g.entries.map((e) => (
                      <div key={e.id}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-gray-600">{e.userName}</span>
                          <span className="text-xs text-gray-400 shrink-0">{format(new Date(e.createdAt), 'h:mm a')}</span>
                        </div>
                        <p className="text-sm text-gray-800 whitespace-pre-wrap">{e.body}</p>
                        <DomainBadges supportDomains={e.domains} />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Financial record — only for clients whose money the carer handles.
            Shows the current balance + recent transactions, and lets the carer
            record spending/received money against this visit. */}
        {handlesMoney && (
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-gray-800">💷 Financial record</h2>
              <div className="text-right">
                <p className="text-[11px] font-semibold text-gray-400 uppercase tracking-wide">Balance</p>
                <p className="text-lg font-bold text-gray-800 tabular-nums">
                  £{(ledger?.currentBalance ?? 0).toFixed(2)}
                </p>
              </div>
            </div>

            {ledger && ledger.transactions.length > 0 ? (
              <div className="mt-3 space-y-2">
                {[...ledger.transactions]
                  .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                  .slice(0, 8)
                  .map((t) => (
                    <div key={t.id} className="rounded-lg border border-gray-100 bg-gray-50 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-gray-700">
                          {format(new Date(t.date), 'd MMM')}
                          {t.carerName ? <span className="font-normal text-gray-400"> · {t.carerName}</span> : null}
                        </span>
                        <span className="text-sm font-semibold tabular-nums shrink-0">
                          {t.amountOut > 0 && <span className="text-red-600">−£{t.amountOut.toFixed(2)}</span>}
                          {t.amountIn > 0 && <span className="text-green-600">+£{t.amountIn.toFixed(2)}</span>}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        <p className="text-sm text-gray-800">
                          {t.description}
                          {t.hasReceipt && <span className="ml-1 text-xs text-green-600 font-medium">receipt ✓</span>}
                        </p>
                        <span className="text-xs text-gray-400 tabular-nums shrink-0">£{t.balance.toFixed(2)}</span>
                      </div>
                    </div>
                  ))}
              </div>
            ) : (
              <p className="mt-3 text-sm text-gray-400">No transactions recorded yet.</p>
            )}

            {!showFinanceForm ? (
              <button
                onClick={() => setShowFinanceForm(true)}
                className="mt-3 w-full bg-blue-600 text-white rounded-xl py-2.5 font-semibold text-sm"
              >
                + Add transaction
              </button>
            ) : (
              <div className="mt-3 border-t border-gray-100 pt-3 space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-1">Description</label>
                  <input
                    value={finDesc}
                    onChange={(e) => setFinDesc(e.target.value)}
                    placeholder="e.g. Groceries at the corner shop"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="flex gap-2">
                  <div className="flex-1">
                    <label className="block text-xs font-semibold text-gray-500 mb-1">Amount spent (£)</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      value={finOut}
                      onChange={(e) => setFinOut(e.target.value)}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="flex-1">
                    <label className="block text-xs font-semibold text-gray-500 mb-1">Amount received (£)</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      value={finIn}
                      onChange={(e) => setFinIn(e.target.value)}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>
                <p className="text-xs text-gray-400">Enter at least one amount.</p>

                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-1">Receipt photo (optional)</label>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={(e) => setFinReceipt(e.target.files?.[0] ?? null)}
                    className="block w-full text-sm text-gray-600 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-50 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-blue-700"
                  />
                  {finReceipt && <p className="mt-1 text-xs text-gray-500">📎 {finReceipt.name}</p>}
                </div>

                {/* Patient signature block */}
                <div className="rounded-lg bg-gray-50 border border-gray-100 p-3">
                  <label className="flex items-center gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      checked={finUnableToSign}
                      onChange={(e) => { setFinUnableToSign(e.target.checked); setFinSigned(false); }}
                      className="w-4 h-4"
                    />
                    Unable to sign
                  </label>

                  {!finUnableToSign ? (
                    <div className="mt-2">
                      <label className="block text-xs font-semibold text-gray-500 mb-1">Patient signature</label>
                      <div className="flex gap-2">
                        <input
                          value={finSignName}
                          onChange={(e) => { setFinSignName(e.target.value); setFinSigned(false); }}
                          placeholder="Patient's full name"
                          className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setFinSigned(true)}
                          disabled={!finSignName.trim()}
                          className={`rounded-lg px-4 py-2 text-sm font-semibold ${finSigned ? 'bg-green-600 text-white' : 'bg-blue-600 text-white disabled:opacity-40'}`}
                        >
                          {finSigned ? 'Signed ✓' : 'Sign'}
                        </button>
                      </div>
                      {finSigned && <p className="mt-1 text-xs text-green-600">Signed by {finSignName.trim()}.</p>}
                    </div>
                  ) : (
                    <div className="mt-2">
                      <label className="block text-xs font-semibold text-gray-500 mb-1">Reason</label>
                      <input
                        value={finUnableReason}
                        onChange={(e) => setFinUnableReason(e.target.value)}
                        placeholder="Why the patient couldn't sign"
                        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                      />
                    </div>
                  )}
                </div>

                {finError && <p className="text-xs text-red-600">{finError}</p>}
                <div className="flex gap-2">
                  <button
                    onClick={() => financeMut.mutate()}
                    disabled={!finCanSubmit}
                    className="flex-1 bg-blue-600 text-white rounded-xl py-2.5 font-semibold text-sm disabled:opacity-40"
                  >
                    {financeMut.isPending ? 'Saving…' : 'Save transaction'}
                  </button>
                  <button
                    onClick={resetFinanceForm}
                    className="rounded-xl border border-gray-300 px-4 py-2.5 font-semibold text-gray-700 text-sm"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Supported-living running support log — add entries through the shift */}
        {isSLClient && !isFutureDay && (
          <div ref={logSectionRef} className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
            <h2 className="font-semibold text-gray-800 mb-1">Support Log</h2>
            <p className="text-xs text-gray-400 mb-3">Log tasks as you complete them through the shift — each entry is time-stamped.</p>

            {supportLog.length > 0 && (
              <div className="space-y-2 mb-3">
                {supportLog.map((e) => (
                  <div key={e.id} className="rounded-lg border border-gray-100 bg-gray-50 p-2.5">
                    <div className="flex items-center justify-between text-xs text-gray-500 mb-0.5">
                      <span className="font-medium text-gray-700">{e.userName}</span>
                      <span>{formatTime12h(new Date(e.createdAt).toTimeString().slice(0, 5))}</span>
                    </div>
                    <p className="text-sm text-gray-800 whitespace-pre-wrap">{e.body}</p>
                    <DomainBadges supportDomains={e.domains} />
                  </div>
                ))}
              </div>
            )}

            {/* Entries still on the phone. Without these the carer writes a
                note, the box clears, nothing appears, and the work looks
                deleted — which is what it looked like to them, and why one
                carer reinstalled the app and destroyed the queue with it. */}
            {pendingWork.supportEntries.length > 0 && (
              <div className="space-y-2 mb-3">
                {pendingWork.supportEntries.map((p) => (
                  <div key={p.id} className="rounded-lg border border-amber-200 bg-amber-50 p-2.5">
                    <div className="flex items-center justify-between text-xs mb-0.5">
                      <span className="font-medium text-amber-800">Saved on this phone · waiting for signal</span>
                      <span className="text-amber-700">{formatTime12h(new Date(p.at).toTimeString().slice(0, 5))}</span>
                    </div>
                    <p className="text-sm text-gray-800 whitespace-pre-wrap">{p.body}</p>
                  </div>
                ))}
                <p className="text-xs text-amber-700">
                  These will send on their own. Don't delete the app — that would lose them.
                </p>
              </div>
            )}

            {/* The resident picker is at the very top of the screen, above the
                tasks, the care plan and every entry already written. By the
                time a carer reaches this box they cannot see who they picked,
                and notes about one resident were being filed under another.
                Tapping this goes back to the picker. */}
            {selectedResident && (
              <button
                type="button"
                onClick={() => residentPickerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                disabled={residents.length < 2}
                className="mb-1.5 flex w-full items-baseline gap-1.5 text-left text-xs text-gray-500 disabled:cursor-default"
              >
                <span>
                  Writing in{' '}
                  <span className="font-semibold text-gray-800">
                    {selectedResident.firstName} {selectedResident.lastName}
                  </span>
                  ’s record
                </span>
                {/* Nothing to change when the house has one resident on it. */}
                {residents.length > 1 && <span className="font-medium text-blue-600">change</span>}
              </button>
            )}

            <textarea
              value={entryText}
              onChange={(e) => setEntryText(e.target.value)}
              placeholder="What did you just do / help with?"
              rows={2}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            />
            <div className="flex flex-wrap gap-1.5 mt-2">
              {SUPPORT_DOMAINS.map((d) => {
                const on = entryDomains.includes(d.key);
                return (
                  <button key={d.key} type="button" onClick={() => toggleEntryDomain(d.key)}
                    className={`text-xs px-2.5 py-1 rounded-full font-medium border ${on ? 'bg-blue-100 text-blue-700 border-blue-200' : 'bg-gray-100 text-gray-600 border-gray-200'}`}>
                    {on ? '✓ ' : ''}{d.label}
                  </button>
                );
              })}
            </div>
            <button
              onClick={() => addEntryMut.mutate()}
              disabled={!entryText.trim() || addEntryMut.isPending}
              className="mt-2 w-full bg-blue-600 text-white rounded-xl py-2.5 font-semibold text-sm disabled:opacity-40"
            >
              {addEntryMut.isPending ? 'Adding…' : '+ Add log entry'}
            </button>
            {addEntryMut.isError && (
              <p className="text-xs text-red-600 mt-1">{reasonFor(addEntryMut.error, 'Could not add — try again.')}</p>
            )}
          </div>
        )}

        {/* Call log — hidden for supported living, which uses the Support Log
            above, and hidden for future visits (nothing to log until it's due) */}
        {!isSLClient && !isFutureDay && (
        <div ref={logSectionRef} className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
          <h2 className="font-semibold text-gray-800 mb-1 flex flex-wrap items-center gap-x-2">
            {isSharedCall ? 'Shared Call Log' : 'Call Log'}
            {clockedIn && !hasLoggedThisVisit && (
              <span className="text-orange-600 text-xs font-bold">· {sharedLog ? 'Sign before clocking out' : 'Required before clocking out'}</span>
            )}
          </h2>
          {isSharedCall && (
            <p className="text-xs text-gray-400 mb-2">This call has {carerCount} carers — one note is shared, and everyone signs it.</p>
          )}

          {/* A note that could not be sent is held on the phone, and until it
              goes the write form comes back empty — which reads as "my note
              was thrown away". Say where it actually is. */}
          {pendingWork.hasLog && !sharedLog && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 mb-3">
              <p className="text-sm font-semibold text-amber-900">Your note is saved on this phone</p>
              <p className="text-xs text-amber-800 mt-0.5">
                There was no signal when you wrote it. It sends on its own once you have one — don't write it
                again, and don't delete the app, which would lose it.
              </p>
            </div>
          )}

          {(!sharedLog && !done) || editingLog || addingNote ? (
            /* Write / edit the note */
            <>
              {/* Supported-living session log — which support areas you helped with */}
              {isSL && (
                <div className="mb-3">
                  <p className="text-xs font-semibold text-gray-500 mb-1.5">Support given today <span className="font-normal text-gray-400">· tap the areas you helped with</span></p>
                  <div className="flex flex-wrap gap-1.5">
                    {SUPPORT_DOMAINS.map((d) => {
                      const on = supportKeys.includes(d.key);
                      return (
                        <button
                          key={d.key}
                          type="button"
                          onClick={() => toggleDomain(d.key)}
                          className={`text-sm px-3 py-1.5 rounded-full font-medium border ${on ? 'bg-blue-100 text-blue-700 border-blue-200' : 'bg-gray-100 text-gray-600 border-gray-200'}`}
                        >
                          {on ? '✓ ' : ''}{d.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* This client's care tasks for this call — tap once = done,
                  again = not required, again = clear */}
              {careTaskDefs.length > 0 && (
                <div className="mb-3">
                  <p className="text-xs font-semibold text-gray-500 mb-1.5">
                    Care tasks for this call <span className="font-normal text-gray-400">· tap once = done, again = not required</span>
                  </p>
                  <div className="space-y-1.5">
                    {careTaskDefs.map((t) => {
                      const cur = ticks[t.id];
                      const state = !cur ? 'off' : cur.refused ? 'notreq' : 'done';
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => cycleCareTask(t)}
                          className={`w-full text-left flex items-start gap-2 rounded-lg border px-3 py-2 ${
                            state === 'done' ? 'bg-green-50 border-green-200' : state === 'notreq' ? 'bg-amber-50 border-amber-200' : 'bg-gray-50 border-gray-200'
                          }`}
                        >
                          <span className={`mt-0.5 h-5 w-5 shrink-0 rounded-full border flex items-center justify-center text-xs font-bold ${
                            state === 'done' ? 'bg-green-600 border-green-600 text-white' : state === 'notreq' ? 'bg-amber-500 border-amber-500 text-white' : 'border-gray-300 text-transparent'
                          }`}>{state === 'notreq' ? '–' : '✓'}</span>
                          <span className="min-w-0 flex-1">
                            <span className={`block text-sm font-medium ${state === 'done' ? 'text-green-800' : state === 'notreq' ? 'text-amber-800' : 'text-gray-800'}`}>{t.name}</span>
                            {t.description && <span className="block text-xs text-gray-500 whitespace-pre-wrap">{t.description}</span>}
                          </span>
                          {state === 'notreq' && <span className="text-xs font-medium text-amber-700 shrink-0">Not required</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Visit checklist — tick what you did and the note writes itself */}
              {taskDefs.length > 0 && (
                <div className="mb-3">
                  <p className="text-xs font-semibold text-gray-500 mb-1.5">
                    What did you do? <span className="font-normal text-gray-400">· tap once = done, twice = declined</span>
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {taskDefs.map((def) => {
                      const cur = ticks[def.id];
                      const state = !cur ? 'off' : cur.refused ? 'refused' : 'done';
                      return (
                        <button
                          key={def.id}
                          type="button"
                          onClick={() => cycleTick(def)}
                          className={`text-sm px-3 py-1.5 rounded-full font-medium border ${
                            state === 'done'
                              ? 'bg-green-100 text-green-700 border-green-200'
                              : state === 'refused'
                                ? 'bg-amber-100 text-amber-700 border-amber-200'
                                : 'bg-gray-100 text-gray-600 border-gray-200'
                          }`}
                        >
                          {state === 'done' ? '✓ ' : state === 'refused' ? '✕ ' : ''}{def.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Optional detail for ticked tasks that ask for it (e.g. what they ate) */}
                  {tickList
                    .filter((t) => !t.refused && taskDefs.find((d) => d.id === t.id)?.detail)
                    .map((t) => (
                      <input
                        key={t.id}
                        value={t.detail || ''}
                        onChange={(e) => setTickDetail(t.id, e.target.value)}
                        placeholder={`${t.label} — add detail (optional)`}
                        className="mt-2 w-full rounded-lg border border-gray-200 px-3 py-1.5 text-sm"
                      />
                    ))}

                  {autoText && (
                    <div className="mt-2 rounded-lg bg-gray-50 border border-gray-100 p-2.5">
                      <p className="text-xs font-semibold text-gray-400 mb-0.5">Note preview</p>
                      <p className="text-sm text-gray-700 whitespace-pre-wrap">{autoText}</p>
                    </div>
                  )}
                </div>
              )}

              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={autoText ? 'Add anything else about the visit… (optional)' : 'Write a note about this visit…'}
                rows={3}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
              {!canSaveLog && (
                <p className="text-xs text-orange-600 font-medium mt-2">
                  {canRecordMissed ? 'Record this visit above before saving a note.' : 'Clock in to this visit before saving a note.'}
                </p>
              )}
              <div className="mt-2 flex gap-2">
                <button
                  onClick={() => logMut.mutate()}
                  disabled={!finalNote.trim() || logMut.isPending || !canSaveLog}
                  className="flex-1 bg-blue-600 text-white rounded-xl py-2.5 font-semibold text-sm disabled:opacity-40"
                >
                  {logMut.isPending ? 'Saving…' : logSent ? 'Saved ✓' : isSharedCall ? 'Save & Sign' : 'Save Note'}
                </button>
                {(editingLog || addingNote) && (
                  <button
                    onClick={() => { setEditingLog(false); setAddingNote(false); setNote(''); setTicks({}); setLogError(null); }}
                    className="rounded-xl border border-gray-300 px-4 py-2.5 font-semibold text-gray-700 text-sm"
                  >
                    Cancel
                  </button>
                )}
              </div>
              {isSharedCall && editingLog && (
                <p className="text-xs text-gray-400 mt-2">Changing the note asks the other carers to sign again.</p>
              )}
              {logError && <p className="text-xs text-red-600 mt-2">{logError}</p>}
            </>
          ) : sharedLog ? (
            /* Read the shared note + sign */
            <>
              <p className="text-sm text-gray-800 whitespace-pre-wrap bg-gray-50 rounded-lg p-3 border border-gray-100">{sharedLog.note}</p>
              <TaskBadges tasks={sharedLog.tasks} />
              <DomainBadges supportDomains={sharedLog.supportDomains} />

              {isSharedCall && (
                <div className="mt-3">
                  <p className="text-xs font-semibold text-gray-500 mb-1">Signed by {signatures.length} of {carerCount}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {signatures.map((s) => (
                      <span key={s.userId} className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full font-medium">
                        {s.firstName} {s.lastName} ✓
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Sign / edit. An assigned carer who hasn't signed yet can sign —
                  including the second carer on a double-up who clocked in or
                  recorded the visit AFTER the log was saved (so their call is
                  already "done"). Signing needs their own clock record.

                  Signing deliberately has NO time limit. The "still to record"
                  list nags until the visit is signed, so closing the sign button
                  after a week left older double-up visits flagged forever with
                  nothing the carer could do about it. Editing the NOTE still
                  closes after a week: rewriting what was recorded about someone's
                  care long after the visit is the risky part, adding your own
                  signature to a note that already stands is not. */}
              <>
                <div className="mt-3 flex gap-2">
                  {!iSigned && assignedToMe ? (
                    <button
                      onClick={() => signMut.mutate(sharedLog.id)}
                      disabled={signMut.isPending || !canSignLog}
                      className="flex-1 bg-blue-600 text-white rounded-xl py-2.5 font-bold text-sm disabled:opacity-40"
                    >
                      {signMut.isPending ? 'Signing…' : 'Confirm & Sign'}
                    </button>
                  ) : iSigned ? (
                    <span className="flex-1 text-sm font-semibold text-green-700 py-2.5">✓ You've signed this log</span>
                  ) : null}
                  {withinLogEditWindow && (
                    <button
                      onClick={() => loadForEdit(sharedLog)}
                      className="rounded-xl border border-gray-300 px-4 py-2.5 font-semibold text-gray-700 text-sm"
                    >
                      Edit note
                    </button>
                  )}
                </div>
                {!iSigned && assignedToMe && !canSignLog && (
                  <p className="text-xs text-gray-400 mt-2">
                    {canRecordMissed ? 'Record this visit above to sign the log.' : 'Clock in to this visit to sign the log.'}
                  </p>
                )}
              </>
            </>
          ) : (
            <>
              <p className="text-sm text-gray-400">No call log was recorded for this visit.</p>
              {assignedToMe && canSaveLog && (
                <button
                  onClick={() => { setNote(''); setTicks({}); setLogError(null); setAddingNote(true); }}
                  className="mt-2 text-sm font-semibold text-blue-600"
                >
                  + Add visit note
                </button>
              )}
            </>
          )}
        </div>
        )}
      </div>
    </Layout>
  );
}

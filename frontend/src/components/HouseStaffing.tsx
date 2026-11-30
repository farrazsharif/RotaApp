import { ServiceUser, User } from '../types';

// Staffing a Supported Living house visit.
//
// A house can mix funded ratios — resident A on 2:1, resident B on 1:1 — so
// "3 carers" is not enough to describe it. The office says how many carers each
// RESIDENT needs, and who is filling each of those places. That is what makes
// A's 2:1 evidencable to a funder, and what lets the schedule say "A needs 1
// more" instead of a flat "needs 1".
//
// A carer placed against a resident is not confined to them: on shift they
// cover each other's breaks, and the carer app lets anyone on the house log for
// anyone in it. The placement is about funding and staffing levels.

export interface SlotDraft {
  serviceUserId: string;
  userId: string | null;
  // This carer's own hours, when they differ from the visit's. Null on both
  // means "the same as the visit" - a house covered 24 hours is staffed by
  // carers on staggered shifts, not by everyone working the whole span.
  startTime?: string | null;
  endTime?: string | null;
}

interface Props {
  residents: ServiceUser[];
  staff: Pick<User, 'id' | 'firstName' | 'lastName' | 'active'>[];
  slots: SlotDraft[];
  onChange: (slots: SlotDraft[]) => void;
  disabled?: boolean;
  // The visit's own times, shown as the placeholder on each carer's row so
  // "blank" reads as "same as the visit" rather than as nothing.
  visitStart?: string;
  visitEnd?: string;
}

const MAX_PER_RESIDENT = 4;

export default function HouseStaffing({ residents, staff, slots, onChange, disabled, visitStart, visitEnd }: Props) {
  const forResident = (id: string) => slots.filter((s) => s.serviceUserId === id);

  // Set how many carers a resident needs. Rebuilt in resident order so the list
  // never reshuffles under the cursor; growing adds empty places, shrinking
  // drops from the end, so a carer already placed earlier stays put.
  const setCount = (serviceUserId: string, count: number) => {
    const next: SlotDraft[] = [];
    for (const r of residents) {
      const mine = forResident(r.id);
      const want = r.id === serviceUserId ? count : mine.length;
      for (let i = 0; i < want; i += 1) {
        next.push(mine[i] ?? { serviceUserId: r.id, userId: null });
      }
    }
    onChange(next);
  };

  const setCarer = (serviceUserId: string, index: number, userId: string) => {
    let seen = -1;
    onChange(
      slots.map((s) => {
        if (s.serviceUserId !== serviceUserId) return s;
        seen += 1;
        return seen === index ? { ...s, userId: userId || null } : s;
      }),
    );
  };

  // Times are only meaningful in pairs, so clearing one clears the other -
  // otherwise a half-set row saves as "same as the visit" and silently throws
  // the time away that somebody just typed.
  const setSlotTime = (serviceUserId: string, index: number, which: 'startTime' | 'endTime', value: string) => {
    let seen = -1;
    onChange(
      slots.map((s) => {
        if (s.serviceUserId !== serviceUserId) return s;
        seen += 1;
        if (seen !== index) return s;
        const next = { ...s, [which]: value || null };
        if (!next.startTime || !next.endTime) {
          if (!value) return { ...s, startTime: null, endTime: null };
        }
        return next;
      }),
    );
  };

  if (residents.length === 0) {
    return (
      <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
        No active residents are recorded at this house yet. Set each resident’s <strong>Site</strong> to
        this house on their record, and they’ll appear here.
      </p>
    );
  }

  // How many PEOPLE are on shift, not how many resident lines there are.
  //
  // Three residents can be covered by two carers - one of them looks after
  // two - and the same carer may hold more than one line. Counting lines said
  // "3 carers on shift" when two people were in the building, and that number
  // becomes the visit's funded staffing level, so it also drove the
  // short-staffed warnings off a figure nobody had staffed to.
  //
  // An UNASSIGNED line still counts as one more carer needed: it is a gap
  // waiting to be filled, not a free one.
  const totalCarers = (() => {
    const named = new Set(slots.filter((sl) => sl.userId).map((sl) => sl.userId));
    const unfilled = slots.filter((sl) => !sl.userId).length;
    return named.size + unfilled;
  })();
  const unfilled = slots.filter((s) => !s.userId).length;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <label className="label mb-0">Who needs carers, and how many *</label>
        <span className="text-xs text-gray-500">
          {totalCarers} carer{totalCarers === 1 ? '' : 's'} on shift
          {unfilled > 0 && <span className="text-amber-700 font-medium"> · {unfilled} to fill</span>}
        </span>
      </div>

      {residents.map((r) => {
        const mine = forResident(r.id);
        return (
          <div key={r.id} className="rounded-lg border border-gray-200 p-3">
            <div className="flex items-center justify-between gap-3">
              <p className="font-medium text-gray-800 text-sm">
                {r.firstName} {r.lastName}
              </p>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-xs text-gray-500">Carers</span>
                <select
                  className="input py-1 w-16 text-sm"
                  value={mine.length}
                  disabled={disabled}
                  onChange={(e) => setCount(r.id, Number(e.target.value))}
                >
                  {Array.from({ length: MAX_PER_RESIDENT + 1 }, (_, n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
              </div>
            </div>

            {mine.length > 0 && (
              <div className="mt-2 space-y-1.5">
                {mine.map((slot, i) => (
                  <div key={`${r.id}-${i}`} className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-gray-400 w-12 shrink-0">Carer {i + 1}</span>
                    <select
                      className={`input py-1 text-sm flex-1 min-w-[10rem] ${slot.userId ? '' : 'text-gray-500'}`}
                      value={slot.userId ?? ''}
                      disabled={disabled}
                      onChange={(e) => setCarer(r.id, i, e.target.value)}
                    >
                      <option value="">Not assigned yet</option>
                      {staff.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.firstName} {u.lastName}{u.active === false ? ' (inactive)' : ''}
                        </option>
                      ))}
                    </select>
                    <input
                      type="time"
                      className="input py-1 text-sm w-[6.5rem]"
                      value={slot.startTime ?? ''}
                      disabled={disabled}
                      placeholder={visitStart}
                      title={`Start \u2014 blank means the visit's own time${visitStart ? ` (${visitStart})` : ''}`}
                      onChange={(e) => setSlotTime(r.id, i, 'startTime', e.target.value)}
                    />
                    <span className="text-xs text-gray-400">to</span>
                    <input
                      type="time"
                      className="input py-1 text-sm w-[6.5rem]"
                      value={slot.endTime ?? ''}
                      disabled={disabled}
                      placeholder={visitEnd}
                      title={`End \u2014 blank means the visit's own time${visitEnd ? ` (${visitEnd})` : ''}`}
                      onChange={(e) => setSlotTime(r.id, i, 'endTime', e.target.value)}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}

      <p className="text-xs text-gray-500">
        A carer placed with one resident can still log for any OTHER resident listed here — this sets the
        funded staffing level, not who may write a record. But a resident with no line is not on the visit
        at all and cannot be recorded for, so list everyone being supported, even where one carer covers
        two of them.
      </p>
      <p className="text-xs text-gray-500">
        Leave a carer's times blank and they work the visit's own hours
        {visitStart && visitEnd ? ` (${visitStart}–${visitEnd})` : ''}. Fill them in for staggered
        cover — one carer 7am–3pm, another 2pm–10pm on the same house.
      </p>
    </div>
  );
}

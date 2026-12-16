import { ClockIcon, PinIcon, CheckIcon } from '../icons';

/**
 * The carer app as it looks in a carer's hand. Drawn, not captured: the names
 * are invented so no real visit record ever appears on a public page.
 */
export function CarerPhone({ className = '' }: { className?: string }) {
  return (
    <div
      className={`relative w-[230px] shrink-0 rounded-[2.2rem] bg-ink-950 p-[7px] shadow-2xl shadow-ink-950/50 ring-1 ring-white/10 ${className}`}
    >
      {/* The notch. Small, but without it the shape reads as a tablet. */}
      <div className="absolute left-1/2 top-[7px] z-10 h-[18px] w-[86px] -translate-x-1/2 rounded-b-xl bg-ink-950" />
      <div className="overflow-hidden rounded-[1.8rem] bg-slate-50">
        <div className="bg-gradient-to-br from-ink-700 to-ink-500 px-4 pb-5 pt-7 text-white">
          <p className="text-[10px] font-medium uppercase tracking-widest text-teal-200/80">Tuesday 13 May</p>
          <p className="mt-1 text-[15px] font-bold">Good morning, Amara</p>
          <div className="mt-3 flex gap-2 text-[10px] font-semibold">
            <span className="rounded-full bg-white/15 px-2.5 py-1">6 visits today</span>
            <span className="rounded-full bg-teal-400/25 px-2.5 py-1 text-teal-100">2 done</span>
          </div>
        </div>

        <div className="space-y-2 p-3">
          <div className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-teal-500/30">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-[12px] font-bold text-slate-900">Mrs D. Hall</p>
                <p className="mt-0.5 flex items-center gap-1 text-[10px] text-slate-500">
                  <PinIcon className="h-3 w-3" /> 14 Beechwood Rise
                </p>
              </div>
              <span className="shrink-0 rounded-md bg-teal-50 px-1.5 py-0.5 text-[9px] font-bold text-teal-700">
                NOW
              </span>
            </div>
            <div className="mt-2.5 flex items-center justify-between">
              <span className="flex items-center gap-1 text-[10px] font-semibold text-slate-600">
                <ClockIcon className="h-3 w-3" /> 09:00 – 09:45
              </span>
              <span className="rounded-lg bg-teal-500 px-3 py-1.5 text-[10px] font-bold text-white">Clock in</span>
            </div>
          </div>

          {[
            { name: 'Mr A. Reilly', time: '10:15 – 11:00', note: 'Double-up · with Joseph' },
            { name: 'Elm House', time: '13:00 – 15:00', note: 'Day support · 2 residents' },
          ].map((v) => (
            <div key={v.name} className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-slate-900/5">
              <p className="text-[12px] font-bold text-slate-900">{v.name}</p>
              <p className="mt-0.5 text-[10px] text-slate-500">{v.note}</p>
              <p className="mt-1.5 flex items-center gap-1 text-[10px] font-semibold text-slate-600">
                <ClockIcon className="h-3 w-3" /> {v.time}
              </p>
            </div>
          ))}

          <div className="rounded-xl bg-white/70 p-3 ring-1 ring-slate-900/5">
            <p className="flex items-center gap-1.5 text-[10px] font-semibold text-teal-700">
              <CheckIcon className="h-3 w-3" /> Morning call · completed 08:12
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

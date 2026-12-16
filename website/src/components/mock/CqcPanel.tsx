/**
 * The CQC readiness screen, drawn. The numbers are invented, but the shape is
 * the real one: a score out of 100, the five key questions scored separately,
 * and the flagged item named against the regulation it sits under - which is
 * the part that saves a registered manager an afternoon.
 */
const keyQuestions = [
  { label: 'Safe', score: 92, tone: 'green' },
  { label: 'Effective', score: 88, tone: 'green' },
  { label: 'Caring', score: 95, tone: 'green' },
  { label: 'Responsive', score: 74, tone: 'amber' },
  { label: 'Well-led', score: 86, tone: 'green' },
];

const dot: Record<string, string> = {
  green: 'bg-teal-500',
  amber: 'bg-amber-500',
  red: 'bg-rose-500',
};
const bar: Record<string, string> = {
  green: 'bg-teal-500',
  amber: 'bg-amber-500',
  red: 'bg-rose-500',
};

export function CqcPanel() {
  const score = 87;
  // A ring drawn with stroke-dasharray: the circumference is 2*pi*r, and the
  // dash is that fraction of it.
  const r = 34;
  const circ = 2 * Math.PI * r;

  return (
    <div className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-900/5">
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
        <div>
          <p className="text-[14px] font-bold text-ink-900">CQC readiness</p>
          <p className="mt-0.5 text-[11.5px] text-slate-500">Scored from your own records, not a form you fill in</p>
        </div>
        <span className="rounded-lg bg-ink-900 px-3 py-1.5 text-[11px] font-bold text-white">Print report</span>
      </div>

      <div className="flex items-center gap-5 border-b border-slate-100 px-5 py-5">
        <div className="relative shrink-0">
          <svg viewBox="0 0 80 80" className="h-[82px] w-[82px] -rotate-90" aria-hidden>
            <circle cx="40" cy="40" r={r} fill="none" stroke="#E2E8F0" strokeWidth="8" />
            <circle
              cx="40"
              cy="40"
              r={r}
              fill="none"
              stroke="#1DB29A"
              strokeWidth="8"
              strokeLinecap="round"
              strokeDasharray={`${(circ * score) / 100} ${circ}`}
            />
          </svg>
          <div className="absolute inset-0 grid place-items-center">
            <span className="text-[20px] font-extrabold text-ink-900">{score}</span>
          </div>
        </div>
        <div className="min-w-0">
          <p className="text-[14px] font-bold text-teal-700">On track for inspection</p>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
            29 of the 34 quality statements evidenced. Two need a manager’s note before the next review.
          </p>
        </div>
      </div>

      <ul className="divide-y divide-slate-100">
        {keyQuestions.map((q) => (
          <li key={q.label} className="flex items-center gap-3 px-5 py-2.5">
            <span className={`h-2 w-2 shrink-0 rounded-full ${dot[q.tone]}`} />
            <span className="w-[76px] shrink-0 text-[12.5px] font-bold text-slate-700">{q.label}</span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
              <span className={`block h-full rounded-full ${bar[q.tone]}`} style={{ width: `${q.score}%` }} />
            </span>
            <span className="w-7 shrink-0 text-right text-[11.5px] font-bold text-slate-500">{q.score}</span>
          </li>
        ))}
      </ul>

      <div className="flex items-start gap-2.5 border-t border-slate-100 bg-amber-50/60 px-5 py-3.5">
        <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-amber-400/30 text-[10px] font-bold text-amber-700">
          !
        </span>
        <p className="text-[11px] leading-relaxed text-amber-900">
          <span className="font-bold">2 supervisions overdue.</span> Safe and effective staffing · Reg 18 — named, with
          the two staff listed and a link straight to the record.
        </p>
      </div>
    </div>
  );
}

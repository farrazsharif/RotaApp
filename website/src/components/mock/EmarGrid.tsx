import { CheckIcon } from '../icons';

/**
 * The medication chart. The point of this panel is the one amber cell: the
 * reason a provider moves off paper is that a missed dose on paper is only
 * found weeks later, and here it is raised the same morning.
 */
const meds = [
  { name: 'Amlodipine 5mg', when: 'Morning', marks: ['done', 'done', 'done', 'done', 'due'] },
  { name: 'Metformin 500mg', when: 'With meals', marks: ['done', 'done', 'done', 'done', 'due'] },
  { name: 'Atorvastatin 20mg', when: 'Night', marks: ['done', 'done', 'missed', 'done', 'due'] },
  { name: 'Paracetamol', when: 'As required', marks: ['none', 'done', 'none', 'none', 'none'] },
];

const cell: Record<string, string> = {
  done: 'bg-teal-500/15 text-teal-700 ring-teal-500/25',
  missed: 'bg-amber-400/25 text-amber-700 ring-amber-500/40',
  due: 'bg-slate-100 text-slate-400 ring-slate-200',
  none: 'bg-slate-50 text-slate-300 ring-slate-100',
};

export function EmarGrid() {
  return (
    <div className="w-full overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-900/5">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <div>
          <p className="text-[13px] font-bold text-slate-900">eMAR · Mrs D. Hall</p>
          <p className="mt-0.5 text-[11px] text-slate-500">May · week 2</p>
        </div>
        <span className="rounded-md bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700 ring-1 ring-amber-200">
          1 to explain
        </span>
      </div>
      <div className="px-4 py-3">
        <div className="grid grid-cols-[1fr_repeat(5,28px)] items-center gap-y-2 text-[11px]">
          <span />
          {['M', 'T', 'W', 'T', 'F'].map((d, i) => (
            <span key={i} className="text-center text-[9px] font-bold uppercase text-slate-400">
              {d}
            </span>
          ))}
          {meds.map((m) => (
            <Row key={m.name} {...m} />
          ))}
        </div>
      </div>
      <div className="flex items-start gap-2 border-t border-slate-100 bg-amber-50/60 px-4 py-3">
        <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-amber-400/30 text-[10px] font-bold text-amber-700">
          !
        </span>
        <p className="text-[10.5px] leading-relaxed text-amber-900">
          <span className="font-bold">Wednesday night dose not given.</span> Carer noted: resident asleep, family
          informed. Flagged to the office the same evening.
        </p>
      </div>
    </div>
  );
}

function Row({ name, when, marks }: { name: string; when: string; marks: string[] }) {
  return (
    <>
      <div className="min-w-0 pr-3">
        <p className="truncate font-semibold text-slate-800">{name}</p>
        <p className="truncate text-[9.5px] text-slate-400">{when}</p>
      </div>
      {marks.map((m, i) => (
        <span key={i} className="grid place-items-center">
          <span className={`grid h-5 w-5 place-items-center rounded-md ring-1 ${cell[m]}`}>
            {m === 'done' && <CheckIcon className="h-3 w-3" />}
            {m === 'missed' && <span className="text-[10px] font-bold">!</span>}
          </span>
        </span>
      ))}
    </>
  );
}

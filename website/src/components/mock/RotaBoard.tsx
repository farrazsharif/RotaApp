/**
 * A drawn impression of the weekly rota - not a screenshot. Every carer,
 * client and address here is invented, because a sales page must never carry
 * a real person's care record. The layout, the colour of a published block
 * and the unfilled-visit warning all mirror the real portal so what a
 * visitor sees here is what they get.
 */
const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

type Block = { col: number; span: number; label: string; time: string; tone: 'teal' | 'navy' | 'amber' };

const rows: { carer: string; initials: string; blocks: Block[] }[] = [
  {
    carer: 'Amara Whitfield',
    initials: 'AW',
    blocks: [
      { col: 0, span: 2, label: 'Morning calls · Round 1', time: '07:00', tone: 'teal' },
      { col: 3, span: 2, label: 'Mrs Hall · Personal care', time: '13:00', tone: 'navy' },
      { col: 6, span: 1, label: 'Tea call', time: '17:30', tone: 'teal' },
    ],
  },
  {
    carer: 'Joseph Okafor',
    initials: 'JO',
    blocks: [
      { col: 1, span: 3, label: 'Elm House · Day support', time: '08:00', tone: 'navy' },
      { col: 5, span: 2, label: 'Double-up · Mr Reilly', time: '16:00', tone: 'teal' },
    ],
  },
  {
    carer: 'Priya Nandra',
    initials: 'PN',
    blocks: [
      { col: 0, span: 1, label: 'Medication round', time: '09:00', tone: 'teal' },
      { col: 2, span: 2, label: 'Unfilled · needs a carer', time: '12:00', tone: 'amber' },
      { col: 5, span: 2, label: 'Elm House · Night', time: '20:00', tone: 'navy' },
    ],
  },
  {
    carer: 'Daniel Mensah',
    initials: 'DM',
    blocks: [
      { col: 1, span: 2, label: 'Lunch calls · Round 3', time: '11:30', tone: 'navy' },
      { col: 4, span: 3, label: 'Elm House · Waking night', time: '20:00', tone: 'teal' },
    ],
  },
];

const tones = {
  teal: 'bg-teal-500/15 text-teal-800 ring-teal-500/30',
  navy: 'bg-ink-500/10 text-ink-600 ring-ink-500/20',
  amber: 'bg-amber-400/20 text-amber-700 ring-amber-500/40 border-dashed',
};

export function RotaBoard() {
  return (
    <div className="w-full overflow-hidden rounded-2xl bg-white text-[11px] shadow-sm ring-1 ring-slate-900/5">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <div>
          <p className="text-[13px] font-bold text-slate-900">Rota · week of 12 May</p>
          <p className="mt-0.5 text-[11px] text-slate-500">24 visits · 1 unfilled</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-amber-50 px-2 py-1 font-semibold text-amber-700 ring-1 ring-amber-200">
            1 needs a carer
          </span>
          <span className="rounded-md bg-teal-500 px-2.5 py-1 font-semibold text-white">Publish</span>
        </div>
      </div>

      <div className="grid grid-cols-[88px_repeat(7,1fr)] border-b border-slate-100 bg-slate-50/70 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        <span />
        {days.map((d) => (
          <span key={d} className="text-center">
            {d}
          </span>
        ))}
      </div>

      <div className="divide-y divide-slate-100">
        {rows.map((r) => (
          <div key={r.carer} className="grid grid-cols-[88px_repeat(7,1fr)] items-center gap-y-1 px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-1.5 pr-2">
              <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-ink-500/10 text-[9px] font-bold text-ink-600">
                {r.initials}
              </span>
              <span className="truncate font-semibold text-slate-700">{r.carer.split(' ')[0]}</span>
            </div>
            <div className="col-span-7 grid grid-cols-7 gap-1">
              {r.blocks.map((b) => (
                <div
                  key={b.label}
                  style={{ gridColumn: `${b.col + 1} / span ${b.span}` }}
                  className={`truncate rounded-lg px-2 py-1.5 font-semibold ring-1 ${tones[b.tone]}`}
                >
                  <span className="opacity-60">{b.time}</span> {b.label}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

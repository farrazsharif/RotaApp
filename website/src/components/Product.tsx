import { Reveal } from './Reveal';
import { CheckIcon, ArrowIcon } from './icons';
import { CarerPhone } from './mock/CarerPhone';
import { EmarGrid } from './mock/EmarGrid';

/**
 * The office's morning view. Invented names again - the shape is what matters:
 * the things that need a human decision are at the top of the screen, not
 * buried in a report somebody runs on a Friday.
 */
function OfficeAlerts() {
  const items = [
    { tone: 'amber', title: '1 visit with no carer', note: 'Wed 12:00 · Mrs Hall · personal care' },
    { tone: 'amber', title: 'Late check-in', note: 'Joseph O. · Elm House · 14 min over' },
    { tone: 'rose', title: 'Dose not given', note: 'Atorvastatin 20mg · explained by carer' },
    { tone: 'teal', title: '3 supervisions due', note: 'Within the next 14 days' },
    { tone: 'teal', title: 'DBS renewal', note: 'A. Whitfield · expires in 6 weeks' },
  ];
  const tones: Record<string, string> = {
    amber: 'bg-amber-400/15 text-amber-600 ring-amber-500/25',
    rose: 'bg-rose-400/15 text-rose-600 ring-rose-500/25',
    teal: 'bg-teal-500/15 text-teal-700 ring-teal-500/25',
  };

  return (
    <div className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-900/5">
      <div className="border-b border-slate-100 px-5 py-4">
        <p className="text-[14px] font-bold text-ink-900">This morning</p>
        <p className="mt-0.5 text-[12px] text-slate-500">Everything that needs you, in one list</p>
      </div>
      <ul className="divide-y divide-slate-100">
        {items.map((it) => (
          <li key={it.title} className="flex items-center gap-3.5 px-5 py-3.5">
            <span
              className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[12px] font-bold ring-1 ${tones[it.tone]}`}
            >
              !
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-bold text-slate-800">{it.title}</p>
              <p className="truncate text-[11.5px] text-slate-500">{it.note}</p>
            </div>
            <ArrowIcon className="h-4 w-4 shrink-0 text-slate-300" />
          </li>
        ))}
      </ul>
    </div>
  );
}

type Row = {
  eyebrow: string;
  title: string;
  body: string;
  points: string[];
  visual: 'office' | 'phone' | 'emar';
  flip?: boolean;
  dark?: boolean;
};

const rows: Row[] = [
  {
    eyebrow: 'For the office',
    title: 'Find the gap before the family does',
    body: 'The rota, the clock-ins and the medication charts all feed one view. An unfilled visit, a carer who has not arrived, a dose that was not given — each one reaches you while you can still do something about it.',
    points: ['Unfilled visits surfaced by day', 'Late and missed check-ins', 'Missed doses raised the same shift'],
    visual: 'office',
  },
  {
    eyebrow: 'For the carer',
    title: 'Built for a doorstep, not a desk',
    body: 'Your carers see only their own visits, with the care plan, the tasks and the medication for that person. They clock in at the door and write the note while it is fresh — and if the signal drops, it saves and sends itself later.',
    points: ['Clock in and out on the phone', 'Care plan and risks to hand', 'Notes keep working offline'],
    visual: 'phone',
    flip: true,
  },
  {
    eyebrow: 'For the inspection',
    title: 'The evidence builds itself',
    body: 'Supervisions, training, DBS, policies, safeguarding and complaints all live beside the care itself. When the inspector asks how you know a dose was given, the answer is a screen, not a search through a filing cabinet.',
    points: [
      'eMAR with a full audit trail',
      'Supervision and training registers',
      'Incidents, complaints and safeguarding',
    ],
    visual: 'emar',
  },
];

export function ProductTour() {
  return (
    <section id="product" className="bg-white py-24 lg:py-32">
      <div className="mx-auto max-w-7xl space-y-24 px-5 lg:space-y-32 lg:px-8">
        {rows.map((r) => (
          <div key={r.title} className="grid items-center gap-12 lg:grid-cols-2 lg:gap-20">
            <Reveal className={r.flip ? 'lg:order-2' : ''}>
              <p className="text-[13px] font-bold uppercase tracking-[0.18em] text-teal-600">{r.eyebrow}</p>
              <h2 className="mt-4 text-[1.95rem] font-extrabold leading-tight text-ink-900 sm:text-[2.5rem]">
                {r.title}
              </h2>
              <p className="mt-5 text-[16.5px] leading-relaxed text-slate-600">{r.body}</p>
              <ul className="mt-7 space-y-3.5">
                {r.points.map((p) => (
                  <li key={p} className="flex items-start gap-3">
                    <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-teal-500/15 text-teal-600">
                      <CheckIcon className="h-3 w-3" />
                    </span>
                    <span className="text-[15px] font-medium text-slate-700">{p}</span>
                  </li>
                ))}
              </ul>
            </Reveal>

            <Reveal delay={120} className={r.flip ? 'lg:order-1' : ''}>
              <div className="relative">
                <div
                  aria-hidden
                  className="absolute -inset-6 rounded-[2.5rem] bg-[radial-gradient(ellipse_at_center,rgba(56,206,180,0.16),transparent_70%)] blur-2xl"
                />
                <div className="relative rounded-[1.75rem] bg-gradient-to-br from-ink-800 to-ink-600 p-3 shadow-2xl shadow-ink-900/25 sm:p-5">
                  {r.visual === 'office' && <OfficeAlerts />}
                  {r.visual === 'emar' && <EmarGrid />}
                  {r.visual === 'phone' && (
                    <div className="flex justify-center py-2">
                      <CarerPhone />
                    </div>
                  )}
                </div>
              </div>
            </Reveal>
          </div>
        ))}
      </div>
    </section>
  );
}

const steps = [
  {
    n: '01',
    title: 'We set you up',
    body: 'Carers, service users, funders and your branches, loaded with you on a guided call.',
  },
  {
    n: '02',
    title: 'You build the rota',
    body: 'Runs and visits for the week ahead, published to your carers’ phones the moment you are ready.',
  },
  {
    n: '03',
    title: 'Care gets recorded',
    body: 'Carers clock in, follow the plan and sign the medication chart as they go.',
  },
  {
    n: '04',
    title: 'You invoice and report',
    body: 'Funder invoices from the hours delivered, and the CQC evidence already gathered.',
  },
];

export function HowItWorks() {
  return (
    <section className="relative overflow-hidden bg-ink-950 py-24 lg:py-32">
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="bg-grid absolute inset-0 opacity-50" />
        <div className="absolute left-1/2 top-0 h-80 w-[60rem] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(44,81,129,0.55),transparent_68%)] blur-3xl" />
      </div>

      <div className="relative mx-auto max-w-7xl px-5 lg:px-8">
        <Reveal className="mx-auto max-w-2xl text-center">
          <p className="text-[13px] font-bold uppercase tracking-[0.18em] text-teal-300">Getting started</p>
          <h2 className="mt-4 text-[2.1rem] font-extrabold leading-tight text-white sm:text-5xl">
            Running within a day
          </h2>
          <p className="mt-5 text-[17px] leading-relaxed text-white/55">
            No long implementation project, and nobody left to work it out on their own.
          </p>
        </Reveal>

        <div className="mt-16 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {steps.map((s, i) => (
            <Reveal key={s.n} delay={i * 65}>
              <div className="edge-light h-full rounded-2xl border border-white/10 bg-white/[0.04] p-7 backdrop-blur-sm transition-colors hover:border-teal-400/30 hover:bg-white/[0.07]">
                <span className="text-[13px] font-extrabold tracking-widest text-teal-300">{s.n}</span>
                <h3 className="mt-4 text-[16.5px] font-bold text-white">{s.title}</h3>
                <p className="mt-2.5 text-[14px] leading-relaxed text-white/50">{s.body}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

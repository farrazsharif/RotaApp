import { Reveal } from './Reveal';
import {
  CalendarIcon,
  CarePlanIcon,
  PillIcon,
  PhoneIcon,
  InvoiceIcon,
  FamilyIcon,
  ShieldIcon,
  OfflineIcon,
} from './icons';

/**
 * Sits on the dark, directly under the hero. Everything claimed here is a
 * property of the software itself - no customer counts, logos or ratings,
 * because there is nothing to point at yet and a sales page that invents them
 * is the fastest way to lose a careful buyer.
 */
const assurances = [
  { icon: ShieldIcon, label: 'CQC-ready records', note: 'Evidence gathered as you work' },
  { icon: OfflineIcon, label: 'Works without signal', note: 'Notes save and send later' },
  { icon: PhoneIcon, label: 'iOS & Android app', note: 'Live on both stores' },
  { icon: CalendarIcon, label: 'Set up in a day', note: 'Guided onboarding' },
];

export function AssuranceStrip() {
  return (
    <section className="relative border-y border-white/[0.08] bg-ink-950">
      <div className="mx-auto grid max-w-7xl gap-px bg-white/[0.08] px-0 sm:grid-cols-2 lg:grid-cols-4">
        {assurances.map((a) => (
          <div key={a.label} className="flex items-start gap-3.5 bg-ink-950 px-6 py-7 lg:px-8">
            <a.icon className="mt-0.5 h-5 w-5 shrink-0 text-teal-300" />
            <div>
              <p className="text-[14px] font-bold text-white">{a.label}</p>
              <p className="mt-0.5 text-[12.5px] text-white/45">{a.note}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

const features = [
  {
    icon: CalendarIcon,
    title: 'Rota that holds together',
    body: 'Build runs, publish to phones instantly, and see at a glance which visits still have no carer. Clashes, travel and double-ups are caught before the week starts.',
  },
  {
    icon: CarePlanIcon,
    title: 'Care plans and risk assessments',
    body: 'Person-centred plans, reviews and risk assessments carers can actually read on the doorstep — and that an inspector can follow from one screen.',
  },
  {
    icon: PillIcon,
    title: 'eMAR that flags the miss',
    body: 'Medication charts filled in at the visit, with missed and refused doses raised to the office the same day rather than found weeks later on paper.',
  },
  {
    icon: PhoneIcon,
    title: 'The carer app',
    body: 'Schedule, clock in and out, daily notes, handovers, body maps and finance records — on a phone, in the house. Notes keep working when the signal does not.',
  },
  {
    icon: InvoiceIcon,
    title: 'Funder invoicing',
    body: 'Bill councils, NHS and private clients from the hours actually delivered. Export as PDF or CSV, and reconcile against the rota rather than guessing.',
  },
  {
    icon: FamilyIcon,
    title: 'Family portal',
    body: 'A secure window for families onto visits and updates. Fewer anxious phone calls to the office, more trust in the service you run.',
  },
];

export function Platform() {
  return (
    <section id="platform" className="relative bg-slate-50 py-24 lg:py-32">
      <div className="mx-auto max-w-7xl px-5 lg:px-8">
        <Reveal className="mx-auto max-w-2xl text-center">
          <p className="text-[13px] font-bold uppercase tracking-[0.18em] text-teal-600">The platform</p>
          <h2 className="mt-4 text-[2.1rem] font-extrabold leading-tight text-ink-900 sm:text-5xl">
            One system instead of nine
          </h2>
          <p className="mt-5 text-[17px] leading-relaxed text-slate-600">
            Most services run on a rota tool, a folder of care plans, paper MAR charts, a spreadsheet of hours and a
            WhatsApp group. Caremid replaces the lot — and keeps them joined up.
          </p>
        </Reveal>

        <div className="mt-16 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f, i) => (
            <Reveal key={f.title} delay={i * 55}>
              <div className="group relative h-full overflow-hidden rounded-2xl border border-slate-900/[0.07] bg-white p-7 transition-all duration-300 hover:-translate-y-1 hover:border-teal-500/30 hover:shadow-xl hover:shadow-ink-900/[0.07]">
                <div className="grid h-11 w-11 place-items-center rounded-xl bg-ink-900 text-teal-300 transition-colors group-hover:bg-teal-500 group-hover:text-white">
                  <f.icon className="h-[22px] w-[22px]" />
                </div>
                <h3 className="mt-5 text-[17px] font-bold text-ink-900">{f.title}</h3>
                <p className="mt-2.5 text-[14.5px] leading-relaxed text-slate-600">{f.body}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

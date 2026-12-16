import { Reveal } from './Reveal';
import { CheckIcon, ShieldIcon, InvoiceIcon, CalendarIcon, CarePlanIcon } from './icons';
import { CqcPanel } from './mock/CqcPanel';

/**
 * The CQC section. This is the part a registered manager is actually buying,
 * so it names the five key questions and the regulations rather than saying
 * "compliance" and hoping. Every item listed is something the portal already
 * holds a screen for.
 */
const evidence = [
  'Care plans, reviews and risk assessments',
  'eMAR, missed and refused doses',
  'Daily notes, handovers and body maps',
  'Supervisions, appraisals and spot checks',
  'Training records and certificate expiry',
  'DBS register and right to work',
  'Safeguarding concerns and outcomes',
  'Incidents, accidents and complaints',
  'Policies, with review dates',
  'Governance audits and actions',
];

const reports = [
  {
    icon: ShieldIcon,
    title: 'CQC readiness report',
    body: 'A printable report scored against the five key questions and the quality statements, with every flagged item named and dated.',
  },
  {
    icon: CalendarIcon,
    title: 'Hours and clock records',
    body: 'Planned against actual, by carer, by service user, by week — filtered by branch, position or location.',
  },
  {
    icon: InvoiceIcon,
    title: 'Funder invoices',
    body: 'Council, NHS and private billing built from delivered hours. Export as PDF or CSV for your finance team.',
  },
  {
    icon: CarePlanIcon,
    title: 'Service user crib sheet',
    body: 'One page per person — package, planned hours, contacts and key details — for handovers and reviews.',
  },
];

export function Compliance() {
  return (
    <section id="cqc" className="bg-slate-50 py-24 lg:py-32">
      <div className="mx-auto max-w-7xl px-5 lg:px-8">
        <div className="grid items-center gap-12 lg:grid-cols-2 lg:gap-20">
          <Reveal>
            <p className="text-[13px] font-bold uppercase tracking-[0.18em] text-teal-600">CQC &amp; reporting</p>
            <h2 className="mt-4 text-[2.1rem] font-extrabold leading-tight text-ink-900 sm:text-[2.6rem]">
              Know where you stand, before they do
            </h2>
            <p className="mt-5 text-[16.5px] leading-relaxed text-slate-600">
              Caremid scores your own records against the CQC’s five key questions and their quality statements, and
              refreshes it every day. Where something is missing it tells you what, who it concerns and which regulation
              it falls under — not a red light with no explanation.
            </p>
            <p className="mt-4 text-[16.5px] leading-relaxed text-slate-600">
              A manager can disagree with the system’s reading and record why. Both views go into the report, so your
              judgement is part of the evidence rather than lost in a conversation.
            </p>

            <div className="mt-8 flex flex-wrap gap-2">
              {['Safe', 'Effective', 'Caring', 'Responsive', 'Well-led'].map((k) => (
                <span
                  key={k}
                  className="rounded-full border border-ink-900/10 bg-white px-3.5 py-1.5 text-[12.5px] font-bold text-ink-800"
                >
                  {k}
                </span>
              ))}
            </div>
          </Reveal>

          <Reveal delay={120}>
            <div className="relative">
              <div
                aria-hidden
                className="absolute -inset-6 rounded-[2.5rem] bg-[radial-gradient(ellipse_at_center,rgba(56,206,180,0.18),transparent_70%)] blur-2xl"
              />
              <div className="relative rounded-[1.75rem] bg-gradient-to-br from-ink-800 to-ink-600 p-3 shadow-2xl shadow-ink-900/25 sm:p-5">
                <CqcPanel />
              </div>
            </div>
          </Reveal>
        </div>

        {/* What the score is actually built from. A buyer who has been sold
            "CQC compliance" before will want to see the list. */}
        <Reveal className="mt-20">
          <div className="rounded-3xl border border-slate-900/[0.07] bg-white p-8 lg:p-10">
            <h3 className="text-[19px] font-bold text-ink-900">The evidence it draws on</h3>
            <p className="mt-2 text-[14.5px] text-slate-600">
              Nothing here is a separate chore. It is gathered as your team does the work.
            </p>
            <ul className="mt-7 grid gap-x-8 gap-y-3.5 sm:grid-cols-2">
              {evidence.map((e) => (
                <li key={e} className="flex items-start gap-3">
                  <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-teal-500/15 text-teal-600">
                    <CheckIcon className="h-3 w-3" />
                  </span>
                  <span className="text-[14.5px] font-medium text-slate-700">{e}</span>
                </li>
              ))}
            </ul>
          </div>
        </Reveal>

        <div className="mt-16">
          <Reveal className="max-w-2xl">
            <h3 className="text-[1.7rem] font-extrabold leading-tight text-ink-900 sm:text-[2rem]">
              Reports you can hand over
            </h3>
            <p className="mt-3 text-[16px] leading-relaxed text-slate-600">
              For the inspector, the funder, the accountant or the board — pulled from the same records, so they always
              agree with each other.
            </p>
          </Reveal>

          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {reports.map((r, i) => (
              <Reveal key={r.title} delay={i * 60}>
                <div className="group h-full rounded-2xl border border-slate-900/[0.07] bg-white p-7 transition-all duration-300 hover:-translate-y-1 hover:border-teal-500/30 hover:shadow-xl hover:shadow-ink-900/[0.07]">
                  <div className="grid h-11 w-11 place-items-center rounded-xl bg-ink-900 text-teal-300 transition-colors group-hover:bg-teal-500 group-hover:text-white">
                    <r.icon className="h-[22px] w-[22px]" />
                  </div>
                  <h4 className="mt-5 text-[16px] font-bold text-ink-900">{r.title}</h4>
                  <p className="mt-2.5 text-[14px] leading-relaxed text-slate-600">{r.body}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

import { Reveal } from './Reveal';
import { APP_URL, CARER_URL, CONTACT_EMAIL, DEMO_MAILTO } from '../site';
import { LockIcon, ShieldIcon, FamilyIcon, OfflineIcon, ArrowIcon } from './icons';

/**
 * Only claims that hold up. Nothing here about backups or certifications,
 * because the nightly backup job is still dormant and there is no certificate
 * to point at - and the one buyer who checks is the one you most want.
 */
const guarantees = [
  {
    icon: LockIcon,
    title: 'People see only what they should',
    body: 'Carers see their own visits and the people they support. Managers see their branch. Families see their relative. Roles are set in one place and take effect the moment you save them.',
  },
  {
    icon: ShieldIcon,
    title: 'Sensitive actions keep their history',
    body: 'Medication, notes, clock-ins and staff changes are stamped with who did what and when — the trail an inspector asks for. Some of it can be undone from that same log.',
  },
  {
    icon: OfflineIcon,
    title: 'A lost signal is not a lost note',
    body: 'Notes written in a house with no reception are held on the phone and sent as soon as there is a connection, stamped with the time they were actually written.',
  },
  {
    icon: FamilyIcon,
    title: 'Hosted in the EU, under UK GDPR',
    body: 'Care records are some of the most sensitive data there is. Yours sit on servers in the EU, encrypted in transit. Every supplier who touches them is named in our privacy notice.',
  },
];

export function Trust() {
  return (
    <section id="trust" className="bg-slate-50 py-24 lg:py-32">
      <div className="mx-auto max-w-7xl px-5 lg:px-8">
        <Reveal className="mx-auto max-w-2xl text-center">
          <p className="text-[13px] font-bold uppercase tracking-[0.18em] text-teal-600">Safety &amp; data</p>
          <h2 className="mt-4 text-[2.1rem] font-extrabold leading-tight text-ink-900 sm:text-5xl">
            You are trusted with people. We take that seriously.
          </h2>
        </Reveal>

        <div className="mt-16 grid gap-5 md:grid-cols-2">
          {guarantees.map((g, i) => (
            <Reveal key={g.title} delay={i * 60}>
              <div className="flex h-full gap-5 rounded-2xl border border-slate-900/[0.07] bg-white p-7">
                <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-teal-500/[0.12] text-teal-600">
                  <g.icon className="h-[22px] w-[22px]" />
                </div>
                <div>
                  <h3 className="text-[16.5px] font-bold text-ink-900">{g.title}</h3>
                  <p className="mt-2.5 text-[14.5px] leading-relaxed text-slate-600">{g.body}</p>
                </div>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Contact() {
  return (
    <section id="contact" className="relative overflow-hidden bg-ink-950 py-24 lg:py-32">
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="bg-grid absolute inset-0 opacity-60" />
        <div className="absolute left-1/2 top-1/2 h-[34rem] w-[64rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(56,206,180,0.2),transparent_64%)] blur-3xl" />
      </div>

      <Reveal className="relative mx-auto max-w-3xl px-5 text-center lg:px-8">
        <h2 className="text-[2.2rem] font-extrabold leading-[1.1] text-white sm:text-[3.25rem]">
          See it on your own rota
        </h2>
        <p className="mx-auto mt-6 max-w-xl text-[17px] leading-relaxed text-white/60">
          Book a free, no-obligation demo and we will walk through Caremid with your service in mind — your visits, your
          carers, the parts of the week that cause you the most trouble.
        </p>

        <div className="mt-10 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <a
            href={DEMO_MAILTO}
            className="group inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-400 px-7 py-4 text-[15px] font-bold text-ink-900 shadow-xl shadow-teal-400/20 transition-all hover:bg-teal-300 hover:shadow-teal-400/35 sm:w-auto"
          >
            Book a free demo
            <ArrowIcon className="h-4 w-4 transition-transform group-hover:translate-x-1" />
          </a>
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="inline-flex w-full items-center justify-center rounded-xl border border-white/15 bg-white/[0.04] px-7 py-4 text-[15px] font-bold text-white backdrop-blur transition-colors hover:border-white/30 hover:bg-white/[0.08] sm:w-auto"
          >
            {CONTACT_EMAIL}
          </a>
        </div>

        {/* The obvious next question, answered honestly while pricing is still
            being worked out. Better here than a page of numbers we would have
            to change. */}
        <p className="mt-8 text-[13.5px] text-white/40">We reply within one working day.</p>
      </Reveal>
    </section>
  );
}

const footerLinks = [
  {
    heading: 'Product',
    links: [
      { label: 'Platform', href: '#platform' },
      { label: 'How it works', href: '#product' },
      { label: 'CQC & reporting', href: '#cqc' },
      { label: 'Safety & data', href: '#trust' },
    ],
  },
  {
    heading: 'Log in',
    links: [
      { label: 'Carer app', href: CARER_URL },
      { label: 'Manager portal', href: APP_URL },
    ],
  },
  {
    heading: 'Company',
    links: [
      { label: 'Contact', href: `mailto:${CONTACT_EMAIL}` },
      { label: 'Privacy', href: '/privacy' },
      { label: 'Terms', href: '/terms' },
    ],
  },
];

export function Footer() {
  return (
    <footer className="border-t border-white/[0.08] bg-ink-950">
      <div className="mx-auto max-w-7xl px-5 py-16 lg:px-8">
        <div className="grid gap-12 lg:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div className="max-w-xs">
            <div className="flex items-center gap-2.5 text-lg font-extrabold text-white">
              <img src="/icon-192.png" alt="" className="h-9 w-9 rounded-xl bg-white object-contain p-0.5" />
              Caremid
            </div>
            <p className="mt-4 text-[14px] leading-relaxed text-white/45">
              Care management software for UK domiciliary and supported living providers.
            </p>
          </div>

          {footerLinks.map((col) => (
            <div key={col.heading}>
              <p className="text-[12px] font-bold uppercase tracking-[0.15em] text-white/35">{col.heading}</p>
              <ul className="mt-5 space-y-3">
                {col.links.map((l) => (
                  <li key={l.label}>
                    <a
                      href={l.href}
                      className="text-[14px] font-medium text-white/60 transition-colors hover:text-teal-300"
                    >
                      {l.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>

      <div className="border-t border-white/[0.08]">
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-5 py-6 text-[12.5px] text-white/35 sm:flex-row sm:items-center sm:justify-between lg:px-8">
          <p>© {new Date().getFullYear()} Caremid. All rights reserved.</p>
          <p>Made in the UK for UK care providers.</p>
        </div>
      </div>
    </footer>
  );
}

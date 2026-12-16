import { APP_URL, CARER_URL } from '../site';
import { ArrowIcon, SparkIcon } from './icons';
import { RotaBoard } from './mock/RotaBoard';
import { CarerPhone } from './mock/CarerPhone';

export function Hero() {
  return (
    <section id="top" className="relative overflow-hidden bg-ink-950 pt-32 lg:pt-40">
      {/* Three stacked washes of light. The point of the composition is that
          the brightest part of the page sits directly behind the headline and
          falls away towards the edges, the way a spotlight would. */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="bg-grid mask-fade-b absolute inset-0 opacity-70" />
        <div className="absolute left-1/2 top-[-18rem] h-[42rem] w-[72rem] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(56,206,180,0.22),transparent_62%)] blur-2xl" />
        <div className="absolute left-1/2 top-[6rem] h-[34rem] w-[52rem] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(44,81,129,0.5),transparent_65%)] blur-3xl" />
        <div className="absolute inset-x-0 bottom-0 h-56 bg-gradient-to-b from-transparent to-ink-950" />
      </div>

      <div className="relative mx-auto max-w-7xl px-5 lg:px-8">
        <div className="mx-auto max-w-5xl text-center">
          <a
            href="#platform"
            className="group inline-flex items-center gap-2 rounded-full border border-white/[0.12] bg-white/[0.06] px-4 py-1.5 text-[12.5px] font-semibold text-white/80 backdrop-blur transition-colors hover:border-teal-400/40 hover:text-white"
          >
            <SparkIcon className="h-3.5 w-3.5 text-teal-300" />
            Built in the UK for domiciliary &amp; supported living
            <ArrowIcon className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </a>

          <h1 className="mt-7 text-[2.5rem] font-extrabold leading-[1.06] text-white sm:text-[3.4rem] lg:text-[4rem]">
            Every visit accounted for.
            <span className="block text-gradient">Every record inspection‑ready.</span>
          </h1>

          <p className="mx-auto mt-7 max-w-xl text-[17px] leading-relaxed text-white/60 sm:text-lg">
            Caremid holds your rota, care plans, eMAR, daily notes and invoicing in one place — so your office stops
            chasing paper and your carers can get on with the visit.
          </p>

          <div className="mt-10 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <a
              href="#contact"
              className="group inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-400 px-7 py-4 text-[15px] font-bold text-ink-900 shadow-xl shadow-teal-400/20 transition-all hover:bg-teal-300 hover:shadow-teal-400/35 sm:w-auto"
            >
              Book a free demo
              <ArrowIcon className="h-4 w-4 transition-transform group-hover:translate-x-1" />
            </a>
            <a
              href="#platform"
              className="inline-flex w-full items-center justify-center rounded-xl border border-white/15 bg-white/[0.04] px-7 py-4 text-[15px] font-bold text-white backdrop-blur transition-colors hover:border-white/30 hover:bg-white/[0.08] sm:w-auto"
            >
              See what it does
            </a>
          </div>

          {/* Existing staff arrive here too, not only buyers. Their way in
              stays one tap from the top of the page. */}
          <p className="mt-6 text-[13px] text-white/40">
            Already with us?{' '}
            <a
              href={CARER_URL}
              className="font-semibold text-white/70 underline-offset-4 hover:text-teal-300 hover:underline"
            >
              Carer login
            </a>{' '}
            ·{' '}
            <a
              href={APP_URL}
              className="font-semibold text-white/70 underline-offset-4 hover:text-teal-300 hover:underline"
            >
              Manager login
            </a>
          </p>
        </div>

        {/* The product, straight away. The old page asked people to imagine it. */}
        <div className="relative mx-auto mt-16 max-w-5xl lg:mt-20">
          <div
            aria-hidden
            className="absolute inset-x-8 -top-4 bottom-16 rounded-[2.5rem] bg-[radial-gradient(ellipse_at_center,rgba(56,206,180,0.3),transparent_70%)] blur-3xl"
          />
          {/* A seven-day board in 375px truncates every label to an ellipsis
              and reads as broken rather than dense. On a phone the carer app
              stands in - it is designed for exactly this width. */}
          <div className="flex justify-center sm:hidden">
            <CarerPhone />
          </div>
          <div className="relative hidden rounded-[1.75rem] border border-white/10 bg-white/[0.04] p-2 shadow-2xl shadow-ink-950/80 backdrop-blur-sm sm:block sm:p-3">
            <div className="edge-light overflow-hidden rounded-[1.4rem] bg-slate-100 p-3 sm:p-5">
              <RotaBoard />
            </div>
          </div>
          <div className="absolute -bottom-12 right-0 hidden animate-float lg:block lg:-right-16 xl:-right-20">
            <CarerPhone />
          </div>
        </div>
      </div>

      <div className="h-20 lg:h-28" />
    </section>
  );
}

import { useEffect, useState } from 'react';
import { APP_URL, CARER_URL } from '../site';
import { MenuIcon, CloseIcon } from './icons';

const links = [
  { href: '#platform', label: 'Platform' },
  { href: '#product', label: 'How it works' },
  { href: '#cqc', label: 'CQC & reporting' },
  { href: '#trust', label: 'Safety & data' },
  { href: '#contact', label: 'Contact' },
];

export function Nav() {
  // The bar starts clear so the hero reads as one piece, and only takes on a
  // background once there is content behind it to separate from.
  const [solid, setSolid] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setSolid(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // A menu that stayed open while the page scrolled underneath felt broken on
  // a phone, so opening it holds the page still.
  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [open]);

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-all duration-300 ${
        solid ? 'border-b border-white/10 bg-ink-950/90 backdrop-blur-xl' : 'border-b border-transparent'
      }`}
    >
      <div className="mx-auto flex h-20 max-w-7xl items-center justify-between px-5 lg:px-8">
        <a href="#top" className="flex items-center gap-2.5 text-lg font-extrabold tracking-tight text-white">
          <img src="/icon-192.png" alt="" className="h-9 w-9 rounded-xl bg-white object-contain p-0.5" />
          Caremid
        </a>

        <nav className="hidden items-center gap-6 text-[14px] font-semibold text-white/65 lg:flex xl:gap-9">
          {links.map((l) => (
            <a key={l.href} href={l.href} className="transition-colors hover:text-white">
              {l.label}
            </a>
          ))}
        </nav>

        <div className="hidden items-center gap-5 lg:flex">
          <a href={CARER_URL} className="hidden text-[14px] font-semibold text-white/65 transition-colors hover:text-white xl:inline">
            Carer login
          </a>
          <a href={APP_URL} className="hidden text-[14px] font-semibold text-white/65 transition-colors hover:text-white xl:inline">
            Manager login
          </a>
          <a
            href="#contact"
            className="rounded-xl bg-teal-400 px-5 py-2.5 text-[14px] font-bold text-ink-900 shadow-lg shadow-teal-400/20 transition-all hover:bg-teal-300 hover:shadow-teal-400/30"
          >
            Book a demo
          </a>
        </div>

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          className="grid h-11 w-11 place-items-center rounded-xl text-white ring-1 ring-white/15 lg:hidden"
        >
          {open ? <CloseIcon className="h-5 w-5" /> : <MenuIcon className="h-5 w-5" />}
        </button>
      </div>

      {open && (
        <div className="border-t border-white/10 bg-ink-950/95 backdrop-blur-xl lg:hidden">
          <nav className="mx-auto flex max-w-7xl flex-col gap-1 px-5 py-4">
            {links.map((l) => (
              <a
                key={l.href}
                href={l.href}
                onClick={() => setOpen(false)}
                className="rounded-lg px-3 py-3 text-base font-semibold text-white/80 hover:bg-white/5 hover:text-white"
              >
                {l.label}
              </a>
            ))}
            <div className="mt-2 grid grid-cols-2 gap-2 border-t border-white/10 pt-4">
              <a
                href={CARER_URL}
                className="rounded-xl px-3 py-3 text-center text-sm font-bold text-white ring-1 ring-white/15"
              >
                Carer login
              </a>
              <a
                href={APP_URL}
                className="rounded-xl px-3 py-3 text-center text-sm font-bold text-white ring-1 ring-white/15"
              >
                Manager login
              </a>
            </div>
            <a
              href="#contact"
              onClick={() => setOpen(false)}
              className="mt-2 rounded-xl bg-teal-400 px-3 py-3.5 text-center text-sm font-bold text-ink-900"
            >
              Book a demo
            </a>
          </nav>
        </div>
      )}
    </header>
  );
}

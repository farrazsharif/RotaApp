/**
 * Hand-inlined line icons, drawn on a 24x24 grid at 1.5 stroke so they sit
 * together as one set. They are inlined rather than pulled from a package so
 * the page ships no icon font and no extra request, and so each one can be
 * tuned to the thing it actually stands for.
 */
type IconProps = { className?: string };

const base = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

export const CalendarIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <rect x="3" y="5" width="18" height="16" rx="3" />
    <path d="M3 10h18M8 3v4M16 3v4" />
    <path d="M7.5 14h3M13.5 14h3M7.5 17.5h3" />
  </svg>
);

export const CarePlanIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M8 4H6.5A2.5 2.5 0 0 0 4 6.5v12A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 4H16" />
    <rect x="8" y="2.5" width="8" height="3.5" rx="1.25" />
    <path d="M12 11.3c.9-1.2 3.2-1 3.2 1 0 1.5-2 2.9-3.2 3.9-1.2-1-3.2-2.4-3.2-3.9 0-2 2.3-2.2 3.2-1Z" />
  </svg>
);

export const PillIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <rect x="2.5" y="8.5" width="19" height="7" rx="3.5" transform="rotate(-45 12 12)" />
    <path d="M9.2 9.2l5.6 5.6" />
  </svg>
);

export const PhoneIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <rect x="6" y="2.5" width="12" height="19" rx="3" />
    <path d="M10.5 5.5h3" />
    <path d="M9.5 12.5l1.8 1.8 3.2-3.6" />
  </svg>
);

export const InvoiceIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M5 3.5h14v17l-2.3-1.6-2.4 1.6-2.3-1.6-2.4 1.6L7.3 19 5 20.5v-17Z" />
    <path d="M9 8.5h6M9 12h6M9 15.5h3.5" />
  </svg>
);

export const FamilyIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <circle cx="8.5" cy="8" r="3" />
    <circle cx="16.5" cy="9.5" r="2.4" />
    <path d="M3 19.5c0-3 2.5-5 5.5-5s5.5 2 5.5 5" />
    <path d="M15.3 14.8c2.6.2 4.7 2 4.7 4.7" />
  </svg>
);

export const ShieldIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M12 2.8 20 6v6.2c0 4.3-3.2 7.8-8 9.1-4.8-1.3-8-4.8-8-9.1V6l8-3.2Z" />
    <path d="M9 12.2l2.1 2.1 4-4.3" />
  </svg>
);

export const ClockIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5.2l3.2 2" />
  </svg>
);

export const PinIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M12 21.5s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11Z" />
    <circle cx="12" cy="10.2" r="2.6" />
  </svg>
);

export const OfflineIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M3 4.5 21 19.5" />
    <path d="M5.2 10.2A9.6 9.6 0 0 1 8 8.4M2.5 7.2a14 14 0 0 1 4-2.6M21.5 7.2a14 14 0 0 0-9.8-3.1" />
    <path d="M8.4 13.6a6 6 0 0 1 2-1.2M15.8 13.7a6 6 0 0 0-1.6-1" />
    <circle cx="12" cy="18" r="1.1" fill="currentColor" stroke="none" />
  </svg>
);

export const LockIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <rect x="4.5" y="10" width="15" height="11" rx="2.5" />
    <path d="M8.2 10V7.4a3.8 3.8 0 0 1 7.6 0V10" />
  </svg>
);

export const ArrowIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M4.5 12h14M13 6.5l5.5 5.5L13 17.5" />
  </svg>
);

export const CheckIcon = ({ className }: IconProps) => (
  <svg {...base} className={className} strokeWidth={2}>
    <path d="M4.5 12.5l4.6 4.6L19.5 6.8" />
  </svg>
);

export const SparkIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M12 3.2c.9 4.1 2.7 5.9 6.8 6.8-4.1.9-5.9 2.7-6.8 6.8-.9-4.1-2.7-5.9-6.8-6.8 4.1-.9 5.9-2.7 6.8-6.8Z" />
    <path d="M18.4 15.6c.4 1.8 1.2 2.6 3 3-1.8.4-2.6 1.2-3 3-.4-1.8-1.2-2.6-3-3 1.8-.4 2.6-1.2 3-3Z" />
  </svg>
);

export const MenuIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </svg>
);

export const CloseIcon = ({ className }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

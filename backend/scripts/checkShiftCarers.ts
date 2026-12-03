/**
 * Worked examples for src/lib/shiftCarers.ts.
 *
 * These numbers decide payroll, an invoice to a council, and the evidence of
 * delivered care submitted against a contract, so they are pinned to cases
 * somebody can check by hand rather than left to be inferred from the code.
 *
 *   npm run check:carers
 */

import {
  carersOnShift, carerHoursDecimal, clientsOnShift, clientHoursDecimal, ShiftLike,
} from '../src/lib/shiftCarers';

const carer = (id: string, firstName: string) => ({ id, firstName, lastName: 'X' });
const AW = carer('aw', 'Awais');
const SH = carer('sh', 'Shehroz');
const NG = carer('ng', 'Nazneen');

let failures = 0;
function eq(label: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  const ok = g === w;
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `\n        got ${g}\n        want ${w}`}`);
}

// ---------------------------------------------------------------- 1:1 visit
const oneToOne: ShiftLike = {
  serviceUserId: 'pat', startTime: '09:00', endTime: '10:00', cover: 1,
  user: AW, coverCarers: [],
  serviceUser: { id: 'pat', firstName: 'Patricia', lastName: 'Evenson' },
};
eq('1:1 — one carer', carersOnShift(oneToOne).map((c) => c.id), ['aw']);
eq('1:1 — carer works the visit', carerHoursDecimal(oneToOne, 'aw'), 1);
eq('1:1 — one client', clientsOnShift(oneToOne).map((c) => c.id), ['pat']);
eq('1:1 — one care hour', clientHoursDecimal(oneToOne, 'pat'), 1);

// A double-up: two carers on a one-hour call is two care hours to the funder,
// and one hour each on the timesheet.
const doubleUp: ShiftLike = { ...oneToOne, cover: 2, coverCarers: [SH] };
eq('double-up — two carers', carersOnShift(doubleUp).map((c) => c.id), ['aw', 'sh']);
eq('double-up — an hour each', carerHoursDecimal(doubleUp, 'sh'), 1);
eq('double-up — two care hours', clientHoursDecimal(doubleUp, 'pat'), 2);

// ------------------------------------------------- house, staggered carers
// The house runs 06:00-22:00. Awais 06:00-14:00, Shehroz 14:00-22:00. Three
// residents: Asif is 1:1 on both halves of the day, Bilal 1:1 on both, Carl
// shares Awais in the morning only.
const house: ShiftLike = {
  siteId: 'house1', serviceUserId: null, startTime: '06:00', endTime: '22:00',
  user: null, coverCarers: [],
  residentSlots: [
    { serviceUserId: 'asif', userId: 'aw', startTime: '06:00', endTime: '14:00', user: AW, serviceUser: { firstName: 'Asif', lastName: 'Khan' } },
    { serviceUserId: 'asif', userId: 'sh', startTime: '14:00', endTime: '22:00', user: SH, serviceUser: { firstName: 'Asif', lastName: 'Khan' } },
    { serviceUserId: 'bilal', userId: 'aw', startTime: '06:00', endTime: '14:00', user: AW, serviceUser: { firstName: 'Bilal', lastName: 'Ahmed' } },
    { serviceUserId: 'bilal', userId: 'sh', startTime: '14:00', endTime: '22:00', user: SH, serviceUser: { firstName: 'Bilal', lastName: 'Ahmed' } },
    { serviceUserId: 'carl', userId: 'aw', startTime: '06:00', endTime: '14:00', user: AW, serviceUser: { firstName: 'Carl', lastName: 'Owens' } },
  ],
};
// Two PEOPLE were in the building, not five slots.
eq('house — two carers, not five slots', carersOnShift(house).map((c) => c.id), ['aw', 'sh']);
// Each worked their own eight hours, NOT the house's sixteen.
eq('house — Awais works 8h not 16h', carerHoursDecimal(house, 'aw'), 8);
eq('house — Shehroz works 8h not 16h', carerHoursDecimal(house, 'sh'), 8);
// All three residents are on the visit.
eq('house — three residents', clientsOnShift(house).map((c) => c.id), ['asif', 'bilal', 'carl']);
// Asif is funded two slots of 8h = 16 care hours; Carl only the morning.
eq('house — Asif 16 care hours', clientHoursDecimal(house, 'asif'), 16);
eq('house — Bilal 16 care hours', clientHoursDecimal(house, 'bilal'), 16);
eq('house — Carl 8 care hours', clientHoursDecimal(house, 'carl'), 8);
// And the house's total care hours are not the same as its staff hours.
const careTotal = ['asif', 'bilal', 'carl'].reduce((n, id) => n + clientHoursDecimal(house, id), 0);
const staffTotal = carersOnShift(house).reduce((n, c) => n + carerHoursDecimal(house, c.id), 0);
eq('house — 40 care hours billed', careTotal, 40);
eq('house — 16 staff hours paid', staffTotal, 16);

// ------------------------------------------------ house, no slot times set
// The office hasn't staggered anyone, so everybody works the visit's hours.
const untimed: ShiftLike = {
  siteId: 'house1', serviceUserId: null, startTime: '08:00', endTime: '20:00',
  residentSlots: [
    { serviceUserId: 'asif', userId: 'ng', user: NG, serviceUser: { firstName: 'Asif', lastName: 'Khan' } },
    { serviceUserId: 'bilal', userId: 'ng', user: NG, serviceUser: { firstName: 'Bilal', lastName: 'Ahmed' } },
  ],
};
// One carer covering two residents is ONE person paid for twelve hours...
eq('untimed — one carer', carersOnShift(untimed).map((c) => c.id), ['ng']);
eq('untimed — paid 12h once', carerHoursDecimal(untimed, 'ng'), 12);
// ...but two funded places, so the funder is billed for both.
eq('untimed — Asif billed 12h', clientHoursDecimal(untimed, 'asif'), 12);
eq('untimed — Bilal billed 12h', clientHoursDecimal(untimed, 'bilal'), 12);

// ----------------------------------------------------------- overnight span
const night: ShiftLike = {
  siteId: 'house1', startTime: '22:00', endTime: '08:00',
  residentSlots: [
    { serviceUserId: 'asif', userId: 'ng', startTime: '22:00', endTime: '08:00', user: NG, serviceUser: { firstName: 'Asif', lastName: 'Khan' } },
  ],
};
eq('overnight — 10h across midnight', carerHoursDecimal(night, 'ng'), 10);
eq('overnight — 10 care hours', clientHoursDecimal(night, 'asif'), 10);

// --------------------------------------------- an unfilled slot pays nobody
const unfilled: ShiftLike = {
  siteId: 'house1', startTime: '08:00', endTime: '16:00',
  residentSlots: [
    { serviceUserId: 'asif', userId: null, startTime: '08:00', endTime: '16:00', user: null, serviceUser: { firstName: 'Asif', lastName: 'Khan' } },
  ],
};
eq('unfilled — no carer to pay', carersOnShift(unfilled).map((c) => c.id), []);
// The resident is still on the visit, and the place is still commissioned.
eq('unfilled — resident still listed', clientsOnShift(unfilled).map((c) => c.id), ['asif']);
eq('unfilled — 8 commissioned hours', clientHoursDecimal(unfilled, 'asif'), 8);

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} FAILED.`);
process.exit(failures === 0 ? 0 : 1);

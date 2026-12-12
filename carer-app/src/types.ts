export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: 'ADMIN' | 'MANAGER' | 'EMPLOYEE';
  hourlyRate: number;
  phone?: string | null;
  active: boolean;
}

export interface ServiceUserBrief {
  id: string;
  firstName: string;
  lastName: string;
  address?: string | null;
  postcode?: string | null;
  phone?: string | null;
  careType?: 'DOMICILIARY' | 'SUPPORTED_LIVING';
  site?: { id: string; name: string; color: string } | null;
  handlesMoney?: boolean;
  careTasks?: string | null; // JSON array of { name, description?, visit? }
  // How to get in. Carried on the visit itself, not just the client record: a
  // carer at the door is looking at CallDetail, and hunting for the code
  // elsewhere is a carer arriving late to somebody waiting.
  keySafe?: string | null;
  keySafeNotes?: string | null;
  // Their visits must happen close to the booked time. A visit can override
  // it, so always read shift.timeCritical ?? this, never this on its own.
  timeCritical?: boolean;
  // Which daily charts this person is on, and the targets that make the
  // running totals mean something to the carer standing there.
  careCharts?: string | null; // JSON array of chart kinds
  fluidTargetMl?: number | null;
  repositionHours?: number | null;
  // Carried on the visit itself, not just the full client record: a carer at
  // the door is looking at CallDetail, and an allergy one tap away is an
  // allergy nobody sees. Blank means not recorded, never "none".
  allergies?: string | null;
  dnacprStatus?: string | null;
  communicationNeeds?: string | null;
}

export interface ServiceUser {
  id: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  site?: { id: string; name: string; color: string } | null;
  nhsNumber?: string | null;
  address?: string | null;
  postcode?: string | null;
  phone?: string | null;
  email?: string | null;
  preferredName?: string | null;
  // Property entry — carers need these to get in and to reach the meds.
  keySafe?: string | null;
  keySafeNotes?: string | null;
  // Their visits must happen close to the booked time. A visit can override
  // it, so always read shift.timeCritical ?? this, never this on its own.
  timeCritical?: boolean;
  // Blank is "not recorded", never "none" - see lib/clientSafety.
  allergies?: string | null;
  dnacprStatus?: string | null;
  dnacprLocation?: string | null;
  communicationNeeds?: string | null; // JSON array of AIS keys
  communicationNotes?: string | null;
  medsSafeCode?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  emergencyContactMobile?: string | null;
  emergencyContactRelation?: string | null;
  nextOfKinName?: string | null;
  nextOfKinPhone?: string | null;
  nextOfKinMobile?: string | null;
  nextOfKinRelation?: string | null;
  gpName?: string | null;
  gpPractice?: string | null;
  gpPhone?: string | null;
  gpAddress?: string | null;
  pharmacyName?: string | null;
  pharmacyPhone?: string | null;
  pharmacyAddress?: string | null;
  needsMedication: boolean;
  needsMobility: boolean;
  needsPersonalCare: boolean;
  careNotes?: string | null;
  visitDuration: number;
  visits?: string | null;
  active: boolean;
  // Whether the provider handles this person's money — drives the financial
  // ledger on the visit screen. Carried on ServiceUserBrief too; needed here
  // because a house visit looks the resident up in full.
  handlesMoney?: boolean;
  careType?: string | null;
  careTasks?: string | null;
  careCharts?: string | null;
  fluidTargetMl?: number | null;
  repositionHours?: number | null;
}

export interface CarePlan {
  id: string;
  serviceUserId: string;
  schedule: string;
  tasksMorning?: string | null;
  tasksLunch?: string | null;
  tasksTea?: string | null;
  tasksBed?: string | null;
  numberOfCarers?: string | null;
  carePackageInfo?: string | null;
  otherNotes?: string | null;
  reviewDate?: string | null;
  updatedAt: string;
}

export interface PersonalServicePlan {
  id: string;
  serviceUserId: string;
  data: string;
  updatedAt: string;
}

export interface Medication {
  id: string;
  serviceUserId: string;
  name: string;
  dose?: string | null;
  route?: string | null;
  instructions?: string | null;
  times: string;
  applicationSites: string;
  startDate?: string | null;
  endDate?: string | null;
  active: boolean;
}

export interface MedAdministration {
  id: string;
  medicationId: string;
  serviceUserId: string;
  userId?: string | null;
  user?: { id: string; firstName: string; lastName: string } | null;
  medication?: { id: string; name: string; dose?: string | null; route?: string | null };
  scheduledFor: string;
  status: MedAdminStatus;
  note?: string | null;
  recordedAt: string;
}

export interface Shift {
  id: string;
  userId?: string | null;
  serviceUserId?: string | null;
  date: string;
  startTime: string;
  endTime: string;
  visitName?: string | null;
  cover: number;
  role?: string | null;
  notes?: string | null;
  status: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED' | 'SWAPPED';
  user?: User | null;
  coverCarers?: User[];
  run?: { id: string; name: string; color?: string | null } | null;
  serviceUser?: ServiceUserBrief | null;
  clockRecords?: { id: string; userId: string; clockIn: string; clockOut: string | null }[];
  // True when the visit has any record — a call log or a support-log entry.
  // Set by the shift list endpoint; drives the "recorded vs to record" markers.
  logged?: boolean;
  // Per-visit override of the client's flag. null/undefined = inherit.
  timeCritical?: boolean | null;
  // Attended but not delivered - the carer travelled and could not do the
  // visit. Distinct from CANCELLED, which is called off in advance.
  frustrated?: boolean;
  ecmNote?: string | null;
  // Supported Living house visit: one visit covering a whole house, with a
  // carer slot per resident. serviceUserId is empty on these — the carer picks
  // which resident each record is for.
  siteId?: string | null;
  site?: { id: string; name: string; color?: string; supportedLiving?: boolean } | null;
  residentSlots?: ShiftResidentSlot[];
}

export interface ShiftResidentSlot {
  id: string;
  serviceUserId: string;
  userId?: string | null;
  // This carer's own hours on a house visit. Null on both = the visit's own
  // times. See myTimes() in lib/shiftStatus.
  startTime?: string | null;
  endTime?: string | null;
  serviceUser?: { id: string; firstName: string; lastName: string };
  user?: { id: string; firstName: string; lastName: string } | null;
}

export interface ClockRecord {
  id: string;
  userId: string;
  shiftId?: string | null;
  clockIn: string;
  clockOut?: string | null;
  shift?: Shift | null; // included by /clock/status for the open record
}

export interface CallLogSignature {
  userId: string;
  firstName: string;
  lastName: string;
  signedAt: string;
}

export interface CallLog {
  id: string;
  shiftId?: string | null;
  serviceUserId: string;
  userId?: string | null;
  note: string;
  tasks?: string | null; // JSON array of ticked checklist tasks
  supportDomains?: string | null; // JSON array of supported-living domain keys
  signedBy?: string | null; // JSON array of CallLogSignature
  createdAt: string;
  // Returned by the list endpoint — used for the recent-visit history panel.
  user?: { id: string; firstName: string; lastName: string } | null;
  // clockRecords is what the visit ACTUALLY ran to, as opposed to startTime
  // and endTime, which are only what was scheduled.
  shift?: { id: string; date: string; startTime: string; endTime: string; visitName?: string | null; clockRecords?: { userId: string; clockIn: string; clockOut: string | null; user?: { firstName: string; lastName: string } | null }[] } | null;
}

export interface FinancialTransaction {
  id: string;
  shiftId?: string | null;
  userId?: string | null;
  date: string;
  description: string;
  amountIn: number;
  amountOut: number;
  receiptName?: string | null;
  clientSignature?: string | null;
  unableToSign: boolean;
  unableReason?: string | null;
  createdAt: string;
  carerName?: string | null;
  balance: number;
  hasReceipt: boolean;
}

export interface FinanceLedger {
  serviceUserId: string;
  clientName: string;
  handlesMoney: boolean;
  openingBalance: number;
  currentBalance: number;
  transactions: FinancialTransaction[];
}

export type MedAdminStatus = 'GIVEN' | 'REFUSED' | 'MISSED' | 'NOT_NEEDED' | 'SELF_ADMIN' | 'CANCELLED' | 'HOSPITAL' | 'NOT_AT_HOME' | 'FAMILY' | 'AWAITING_DELIVERY';

export interface DueDose {
  medicationId: string;
  name: string;
  dose?: string | null;
  route?: string | null;
  isBlisterPack?: boolean;
  packContents?: string | null;
  time: string;
  prn?: boolean;
  scheduledFor: string;
  status: MedAdminStatus | null;
  recordedAt: string | null;
  /** Prescribed spacing for an as-required medicine, e.g. every 4-6 hours. */
  minGapHours?: number | null;
  maxPer24h?: number | null;
  /** Where this medicine stands against that spacing, worked out server-side
   *  so the phone and the office cannot disagree. */
  spacing?: {
    lastGivenAt: string | null;
    nextAllowedAt: string | null;
    tooSoon: boolean;
    givenInLast24h: number;
    capReached: boolean;
    note: string | null;
  } | null;
}

// Staff-file compliance requirement definitions — mirror of the backend
// (backend/src/lib/staffCompliance.ts). The backend is the source of truth for
// *evaluation*; this file just gives the Settings editor the type list, the
// document categories to pick from, and the built-in defaults to seed / reset.

export type RequirementType =
  | 'identity' | 'dbs' | 'references' | 'rightToWork' | 'contract'
  | 'training' | 'fitForWork' | 'emergencyContact' | 'document';

// Local (UK) vs Overseas (international) recruitment.
export type StaffType = 'LOCAL' | 'OVERSEAS';
export const STAFF_TYPE_LABEL: Record<StaffType, string> = { LOCAL: 'Local', OVERSEAS: 'Overseas' };

// Which staff a requirement applies to.
export type AppliesTo = 'ALL' | 'LOCAL' | 'OVERSEAS';
export const APPLIES_TO_LABEL: Record<AppliesTo, string> = {
  ALL: 'All staff', LOCAL: 'Local only', OVERSEAS: 'Overseas only',
};

// What the staff member does. Office/admin staff are not carrying out the
// regulated activity, so care-specific checks can be scoped away from them.
export type StaffRole = 'CARE' | 'OFFICE';
export const STAFF_ROLE_LABEL: Record<StaffRole, string> = { CARE: 'Delivers care', OFFICE: 'Office only' };

// Second, independent scope: a requirement can be overseas-only AND care-only.
export type AppliesToRole = 'ALL' | 'CARE' | 'OFFICE';
export const APPLIES_TO_ROLE_LABEL: Record<AppliesToRole, string> = {
  ALL: 'Everyone', CARE: 'Only staff who deliver care', OFFICE: 'Only office-only staff',
};

export interface Requirement {
  id: string;
  label: string;
  hint: string;
  type: RequirementType;
  required: boolean;
  appliesTo?: AppliesTo;
  appliesToRole?: AppliesToRole;
  category?: string;
  minCount?: number;
  tab?: string;
}

// Human labels for each requirement type, shown in the editor's type dropdown.
export const REQUIREMENT_TYPE_LABELS: Record<RequirementType, string> = {
  identity: 'Proof of identity (photo or ID document)',
  dbs: 'DBS certificate (document)',
  references: 'References (documents)',
  rightToWork: 'Right to work (document)',
  contract: 'Employment contract (document)',
  training: 'Qualifications / training (record or certificate)',
  fitForWork: 'Fit for work declaration (signed or document)',
  emergencyContact: 'Emergency contact (recorded)',
  document: 'Custom document (choose category)',
};

// Whether a given type lets the editor pick a document category.
export const TYPE_USES_CATEGORY: Record<RequirementType, boolean> = {
  identity: false, dbs: false, references: false, rightToWork: false, contract: false,
  training: false, fitForWork: false, emergencyContact: false, document: true,
};

// Whether a given type lets the editor set "how many" are required.
export const TYPE_USES_COUNT: Record<RequirementType, boolean> = {
  identity: true, dbs: false, references: true, rightToWork: false, contract: false,
  training: false, fitForWork: false, emergencyContact: false, document: true,
};

// The document categories staff files offer (must match DocumentsTab USER list).
// The second row is the extra paperwork typically held for overseas recruits.
export const USER_DOC_CATEGORIES = [
  'DBS Certificate', 'Offer Letter', 'Contract', 'Reference', 'Right to Work',
  'Training Certificate', 'ID', 'Driving Licence', 'Fit for Work',
  'Proof of Address', 'Emergency Contact', 'Interview Questionnaire', 'Payroll Form', 'Staff Induction Confirmation', 'Consent to Hold DBS', 'Application Form', 'Shadowing Form', 'Induction Training', 'DBS ID Form', 'Lone Working Hazard Checklist', 'Confidentiality Form', 'Supervision Record',
  'Passport', 'Visa / BRP', 'Certificate of Sponsorship', 'English Language Test', 'TB Test Certificate', 'Overseas Police Check',
  'Other',
];

// Standard onboarding documents added to the default checklist (all staff).
const ONBOARDING_DOCS: { id: string; label: string; category: string }[] = [
  { id: 'sf-offer-letter', label: 'Offer letter', category: 'Offer Letter' },
  { id: 'sf-proof-address', label: 'Proof of address', category: 'Proof of Address' },
  { id: 'sf-interview', label: 'Interview Questionnaire', category: 'Interview Questionnaire' },
  { id: 'sf-payroll', label: 'Payroll Form', category: 'Payroll Form' },
  { id: 'sf-induction-conf', label: 'Staff induction confirmation', category: 'Staff Induction Confirmation' },
  { id: 'sf-consent-dbs', label: 'Consent to hold DBS', category: 'Consent to Hold DBS' },
  { id: 'sf-application', label: 'Application Form', category: 'Application Form' },
  { id: 'sf-shadowing', label: 'Shadowing Form', category: 'Shadowing Form' },
  { id: 'sf-induction-training', label: 'Induction Training', category: 'Induction Training' },
  { id: 'sf-dbs-id', label: 'DBS ID Form', category: 'DBS ID Form' },
  { id: 'sf-lone-working', label: 'Lone Working Hazard Checklist', category: 'Lone Working Hazard Checklist' },
  { id: 'sf-confidentiality', label: 'Confidentiality Form', category: 'Confidentiality Form' },
];

export const DEFAULT_REQUIREMENTS: Requirement[] = [
  { id: 'identity', label: 'Proof of identity', type: 'identity', required: true, appliesTo: 'ALL', minCount: 2, tab: 'Documents',
    hint: 'Upload the required number of ID documents (passport, driving licence, etc.) in Documents.' },
  { id: 'dbs', label: 'DBS certificate', type: 'dbs', required: true, appliesTo: 'ALL', tab: 'Documents',
    hint: 'Upload the DBS certificate in Documents.' },
  // Two rows rather than one with a count, so a part-finished file reads
  // honestly: with one reference on file the office should see one tick and
  // one cross, not a single red line that looks as though nothing was done.
  //
  // Reference 2 is LOCAL only. Chasing a second UK-contactable referee for
  // someone recruited from overseas is often not possible, and a requirement
  // nobody can satisfy is one the office learns to ignore.
  //
  // Both count the same document category; the counts are what separate them.
  { id: 'references', label: 'Reference 1', type: 'references', required: true, appliesTo: 'ALL', minCount: 1, tab: 'Documents',
    hint: 'Upload the first reference in Documents.' },
  { id: 'references2', label: 'Reference 2', type: 'references', required: true, appliesTo: 'LOCAL', minCount: 2, tab: 'Documents',
    hint: 'Upload the second reference in Documents. Overseas staff need only one.' },
  { id: 'rightToWork', label: 'Right to work', type: 'rightToWork', required: true, appliesTo: 'ALL', tab: 'Right to Work',
    hint: 'Record the right-to-work check (date, method, document seen) on the Right to Work tab.' },
  { id: 'contract', label: 'Employment contract', type: 'contract', required: true, appliesTo: 'ALL', tab: 'Documents',
    hint: 'Upload the signed contract of employment in Documents.' },
  { id: 'training', label: 'Qualifications / training', type: 'training', required: true, appliesTo: 'ALL', tab: 'Training',
    hint: 'Add a training record, or upload a training certificate in Documents.' },
  { id: 'fitForWork', label: 'Fit for work declaration', type: 'fitForWork', required: true, appliesTo: 'ALL', tab: 'Documents',
    hint: 'Upload the signed Fit for Work declaration from the application pack, filed under Fit for Work.' },
  { id: 'emergencyContact', label: 'Emergency contact', type: 'emergencyContact', required: true, appliesTo: 'ALL', tab: 'Documents',
    hint: 'Upload the signed next-of-kin / emergency contact form in Documents.' },
  // Standard onboarding documents (apply to every staff member).
  ...ONBOARDING_DOCS.map((d): Requirement => ({
    id: d.id, label: d.label, type: 'document', category: d.category, required: true, appliesTo: 'ALL', tab: 'Documents',
    hint: `Upload the ${d.label} in Documents.`,
  })),
  // Overseas-only paperwork — counted only for staff marked as Overseas.
  { id: 'os-passport', label: 'Passport (valid)', type: 'document', category: 'Passport', required: true, appliesTo: 'OVERSEAS', tab: 'Documents',
    hint: 'Upload the passport photo page in Documents.' },
  { id: 'os-visa', label: 'Visa / BRP', type: 'document', category: 'Visa / BRP', required: true, appliesTo: 'OVERSEAS', tab: 'Documents',
    hint: 'Upload the visa / Biometric Residence Permit (or share code) in Documents.' },
  { id: 'os-cos', label: 'Certificate of Sponsorship', type: 'document', category: 'Certificate of Sponsorship', required: true, appliesTo: 'OVERSEAS', tab: 'Documents',
    hint: 'Upload the Certificate of Sponsorship (CoS) in Documents.' },
  { id: 'os-english', label: 'English language evidence', type: 'document', category: 'English Language Test', required: true, appliesTo: 'OVERSEAS', tab: 'Documents',
    hint: 'Upload the approved English language test / evidence in Documents.' },
  { id: 'os-tb', label: 'TB test certificate', type: 'document', category: 'TB Test Certificate', required: true, appliesTo: 'OVERSEAS', tab: 'Documents',
    hint: 'Upload the TB test certificate (required from listed countries) in Documents.' },
  { id: 'os-police', label: 'Overseas police clearance', type: 'document', category: 'Overseas Police Check', required: true, appliesTo: 'OVERSEAS', tab: 'Documents',
    hint: 'Upload the overseas criminal-record / police clearance in Documents.' },
];

// Resolve the stored JSON string into rows for the editor: empty / invalid falls
// back to the built-in defaults (matches backend parseRequirements).
export function resolveRequirements(raw: string | null | undefined): Requirement[] {
  if (!raw) return DEFAULT_REQUIREMENTS;
  try {
    const arr = JSON.parse(raw);
    if (Array.isArray(arr) && arr.length) return arr as Requirement[];
  } catch { /* fall through */ }
  return DEFAULT_REQUIREMENTS;
}

import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { serviceUsersApi, ServiceUserData } from '../api/serviceUsers';
import { usersApi } from '../api/users';
import { sitesApi } from '../api/sites';
import { format } from 'date-fns';
import PhotoUpload from '../components/PhotoUpload';
import { VISIT_PRESETS } from '../lib/visits';
import { SUPPORT_CATEGORIES, parseCategories } from '../lib/supportCategories';
import { DNACPR_OPTIONS, COMMUNICATION_NEEDS, NONE_KNOWN, parseComms } from '../lib/clientSafety';
import { parseCareTasks, serializeCareTasks, visitChoices, type CareTask } from '../lib/careTasks';
import CareTasksEditor from '../components/CareTasksEditor';
import AutoGrowTextarea from '../components/AutoGrowTextarea';

type FormState = ServiceUserData & { preferredCaregiverIds: string[] };

// days: weekday indices 0=Mon … 6=Sun this visit happens on. Omitted/empty/all
// seven = every day (backward-compatible with older records that have no days).
// cover: how many carers attend (1 single / 2 double / 3 triple); omitted = 1.
interface VisitRow { type: string; duration: number; days?: number[]; cover?: number }

const COVER_OPTIONS = [{ v: 1, label: 'Single cover' }, { v: 2, label: 'Double cover' }, { v: 3, label: 'Triple cover' }];
const visitCover = (row: VisitRow) => (row.cover && row.cover >= 1 ? row.cover : 1);

const DAY_DEFS = [
  { i: 0, short: 'M', full: 'Mon' }, { i: 1, short: 'T', full: 'Tue' }, { i: 2, short: 'W', full: 'Wed' },
  { i: 3, short: 'T', full: 'Thu' }, { i: 4, short: 'F', full: 'Fri' }, { i: 5, short: 'S', full: 'Sat' }, { i: 6, short: 'S', full: 'Sun' },
];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const isEveryDay = (row: VisitRow) => !row.days || row.days.length === 0 || row.days.length === 7;
const effectiveDays = (row: VisitRow) => (row.days && row.days.length ? row.days : ALL_DAYS);
const daysLabel = (row: VisitRow) => (isEveryDay(row) ? 'Every day' : effectiveDays(row).slice().sort((a, b) => a - b).map((d) => DAY_DEFS[d].full).join(', '));

// Total weekly contact hours implied by the visit template: each visit's
// duration × how many days a week it runs (every-day = 7) × carers on the call
// (double-up counts for both carers, matching how councils commission).
function visitWeeklyHours(rows: VisitRow[]): number {
  const mins = rows.reduce((sum, r) => {
    const daysCount = isEveryDay(r) ? 7 : effectiveDays(r).length;
    return sum + (Number(r.duration) || 0) * daysCount * visitCover(r);
  }, 0);
  return Math.round((mins / 60) * 100) / 100;
}

const GENDER_OPTIONS = ['Male', 'Female', 'Other', 'Prefer not to say'];
const TITLE_OPTIONS = ['Mr', 'Mrs', 'Miss', 'Ms', 'Dr', 'Other'];

// Standard ONS/NHS ethnicity categories, grouped for the dropdown.
const ETHNIC_ORIGIN_GROUPS: { group: string; options: string[] }[] = [
  { group: 'White', options: ['White British', 'White Irish', 'Gypsy or Irish Traveller', 'Roma', 'Any other White background'] },
  { group: 'Mixed / multiple ethnic groups', options: ['White and Black Caribbean', 'White and Black African', 'White and Asian', 'Any other Mixed background'] },
  { group: 'Asian / Asian British', options: ['Indian', 'Pakistani', 'Bangladeshi', 'Chinese', 'Any other Asian background'] },
  { group: 'Black / African / Caribbean / Black British', options: ['African', 'Caribbean', 'Any other Black background'] },
  { group: 'Other ethnic group', options: ['Arab', 'Any other ethnic group'] },
];
const ETHNIC_ORIGIN_VALUES = ETHNIC_ORIGIN_GROUPS.flatMap((g) => g.options).concat('Prefer not to say');

// Long options matter for supported living / night support, where a single
// visit can run a full waking night or a 10-12 hour day.
const DURATIONS = [
  { value: 15, label: '15 mins' }, { value: 30, label: '30 mins' }, { value: 45, label: '45 mins' },
  { value: 60, label: '1 hour' }, { value: 90, label: '1.5 hours' }, { value: 120, label: '2 hours' },
  { value: 180, label: '3 hours' }, { value: 240, label: '4 hours' }, { value: 300, label: '5 hours' },
  { value: 360, label: '6 hours' }, { value: 480, label: '8 hours' }, { value: 600, label: '10 hours' },
  { value: 720, label: '12 hours' }, { value: 1440, label: '24 hours' },
];

function parseVisits(json?: string): VisitRow[] {
  if (!json) return [];
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr.filter((v) => v && v.type).map((v) => ({
      type: String(v.type),
      duration: Number(v.duration) || 30,
      days: Array.isArray(v.days) ? v.days.filter((n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 6) : undefined,
      cover: Number(v.cover) >= 2 ? Math.min(3, Math.floor(Number(v.cover))) : undefined,
    })) : [];
  } catch {
    return [];
  }
}

// Whole years between a date of birth and today, or null if not a valid date.
function ageFromDob(dob?: string): number | null {
  if (!dob) return null;
  const d = new Date(dob);
  if (isNaN(d.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
  return age >= 0 && age < 130 ? age : null;
}

const emptyForm: FormState = {
  firstName: '', lastName: '', title: '', preferredName: '', gender: '', ethnicOrigin: '', dateOfBirth: '', serviceStartDate: '', careType: 'DOMICILIARY',
  housingProvider: '', housingScheme: '', housingOfficerName: '', housingOfficerPhone: '', housingOfficerEmail: '', tenancyStartDate: '', tenancyRef: '',
  photo: '', siteId: '', nhsNumber: '', packageId: '', address: '', postcode: '', keySafe: '', keySafeNotes: '', medsSafeCode: '',
  phone: '', email: '', emergencyContactName: '', emergencyContactPhone: '', emergencyContactMobile: '', emergencyContactAddress: '', emergencyContactRelation: '', emergencyContactEmail: '',
  nextOfKinName: '', nextOfKinPhone: '', nextOfKinMobile: '', nextOfKinAddress: '', nextOfKinRelation: '', nextOfKinEmail: '',
  gpName: '', gpPractice: '', gpPhone: '', gpAddress: '',
  pharmacyName: '', pharmacyPhone: '', pharmacyAddress: '',
  needsMedication: false, needsMobility: false, needsPersonalCare: false,
  handlesMoney: false, timeCritical: false, financeOpeningBalance: 0, careNotes: '',
  allergies: '', dnacprStatus: '', dnacprLocation: '', communicationNeeds: '', communicationNotes: '',
  contractedWeeklyHours: null,
  visitDuration: 30, preferredCaregiverIds: [],
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="card space-y-3">
      <h3 className="text-sm font-semibold text-gray-700">{title}</h3>
      {children}
    </div>
  );
}

export default function ServiceUserForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const isEdit = !!id;

  const { data: su, isLoading } = useQuery({
    queryKey: ['service-user', id],
    queryFn: () => serviceUsersApi.get(id!),
    enabled: isEdit,
  });

  const [form, setForm] = useState<FormState>(emptyForm);
  const [visits, setVisits] = useState<VisitRow[]>([]);
  const [careTasks, setCareTasks] = useState<CareTask[]>([]);
  const [supportCats, setSupportCats] = useState<string[]>([]);
  // When true, contracted weekly hours track the visit template automatically;
  // untick to enter a council figure that differs from the schedule.
  const [autoContracted, setAutoContracted] = useState(true);
  const [hydrated, setHydrated] = useState(!isEdit);

  if (isEdit && su && !hydrated) {
    setForm({
      firstName: su.firstName, lastName: su.lastName, title: su.title || '',
      preferredName: su.preferredName || '', gender: su.gender || '', ethnicOrigin: su.ethnicOrigin || '',
      dateOfBirth: su.dateOfBirth ? format(new Date(su.dateOfBirth), 'yyyy-MM-dd') : '',
      serviceStartDate: su.serviceStartDate ? format(new Date(su.serviceStartDate), 'yyyy-MM-dd') : '',
      careType: su.careType === 'SUPPORTED_LIVING' ? 'SUPPORTED_LIVING' : 'DOMICILIARY',
      housingProvider: su.housingProvider || '', housingScheme: su.housingScheme || '',
      housingOfficerName: su.housingOfficerName || '', housingOfficerPhone: su.housingOfficerPhone || '', housingOfficerEmail: su.housingOfficerEmail || '',
      tenancyStartDate: su.tenancyStartDate ? format(new Date(su.tenancyStartDate), 'yyyy-MM-dd') : '',
      tenancyRef: su.tenancyRef || '',
      photo: su.photo || '',
      siteId: su.siteId || '',
      nhsNumber: su.nhsNumber || '', packageId: su.packageId || '', address: su.address || '', postcode: su.postcode || '', keySafe: su.keySafe || '', keySafeNotes: su.keySafeNotes || '', medsSafeCode: su.medsSafeCode || '',
      phone: su.phone || '', email: su.email || '',
      emergencyContactName: su.emergencyContactName || '', emergencyContactPhone: su.emergencyContactPhone || '',
      emergencyContactMobile: su.emergencyContactMobile || '', emergencyContactAddress: su.emergencyContactAddress || '',
      emergencyContactRelation: su.emergencyContactRelation || '', emergencyContactEmail: su.emergencyContactEmail || '',
      nextOfKinName: su.nextOfKinName || '', nextOfKinPhone: su.nextOfKinPhone || '',
      nextOfKinMobile: su.nextOfKinMobile || '', nextOfKinAddress: su.nextOfKinAddress || '', nextOfKinRelation: su.nextOfKinRelation || '', nextOfKinEmail: su.nextOfKinEmail || '',
      gpName: su.gpName || '', gpPractice: su.gpPractice || '', gpPhone: su.gpPhone || '', gpAddress: su.gpAddress || '',
      pharmacyName: su.pharmacyName || '', pharmacyPhone: su.pharmacyPhone || '', pharmacyAddress: su.pharmacyAddress || '',
      needsMedication: su.needsMedication, needsMobility: su.needsMobility, needsPersonalCare: su.needsPersonalCare,
      handlesMoney: su.handlesMoney ?? false, timeCritical: su.timeCritical ?? false, financeOpeningBalance: su.financeOpeningBalance ?? 0,
      careNotes: su.careNotes || '', contractedWeeklyHours: su.contractedWeeklyHours ?? null, visitDuration: su.visitDuration,
      allergies: su.allergies || '', dnacprStatus: su.dnacprStatus || '', dnacprLocation: su.dnacprLocation || '',
      communicationNeeds: su.communicationNeeds || '', communicationNotes: su.communicationNotes || '',
      preferredCaregiverIds: su.preferredCaregivers.map((c) => c.id),
    });
    const loadedVisits = parseVisits(su.visits);
    setVisits(loadedVisits);
    setCareTasks(parseCareTasks(su.careTasks));
    setSupportCats(parseCategories(su.supportCategories));
    // Treat it as auto unless a manual figure was saved that differs from what
    // the visits imply.
    const computed = visitWeeklyHours(loadedVisits);
    setAutoContracted(su.contractedWeeklyHours == null || Math.abs(su.contractedWeeklyHours - computed) < 0.01);
    setHydrated(true);
  }

  const { data: sites = [] } = useQuery({ queryKey: ['sites'], queryFn: sitesApi.list });
  const { data: caregivers = [] } = useQuery({
    queryKey: ['users', 'active'],
    queryFn: () => usersApi.list({ active: true }),
  });

  const backTo = isEdit ? `/service-users/${id}` : '/service-users';
  const onSaved = (saved: { id: string }) => {
    qc.invalidateQueries({ queryKey: ['service-users'] });
    if (isEdit) qc.invalidateQueries({ queryKey: ['service-user', id] });
    navigate(`/service-users/${saved.id}`);
  };

  // Live weekly total from the visit template; also the saved contracted figure
  // while "auto" is on.
  const computedWeeklyHours = visitWeeklyHours(visits);
  const payload = (): ServiceUserData => ({
    ...form,
    contractedWeeklyHours: autoContracted ? computedWeeklyHours : form.contractedWeeklyHours,
    visits: JSON.stringify(visits),
    careTasks: serializeCareTasks(careTasks),
    supportCategories: JSON.stringify(supportCats),
  });

  const toggleCategory = (c: string) =>
    setSupportCats((cats) => (cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c]));
  const createMut = useMutation({ mutationFn: () => serviceUsersApi.create(payload()), onSuccess: onSaved });
  const updateMut = useMutation({ mutationFn: () => serviceUsersApi.update(id!, payload()), onSuccess: onSaved });

  const addVisit = () => setVisits((v) => [...v, { type: VISIT_PRESETS[0], duration: 30 }]);
  const updateVisit = (i: number, patch: Partial<VisitRow>) => setVisits((v) => v.map((row, idx) => idx === i ? { ...row, ...patch } : row));
  // Which rows are in manual-duration mode. This must be explicit state: it was
  // derived from 'is the value one of the presets?', so typing 600 collapsed the
  // box the moment it passed through 60 (a preset) and snapped to '1 hour' -
  // making any duration that passes through a preset impossible to type.
  const [customDurationRows, setCustomDurationRows] = useState<Set<number>>(new Set());
  const setDurationCustom = (i: number, on: boolean) => setCustomDurationRows((prev) => {
    const next = new Set(prev);
    if (on) next.add(i); else next.delete(i);
    return next;
  });
  const removeVisit = (i: number) => {
    setVisits((v) => v.filter((_, idx) => idx !== i));
    // Rows after the removed one shift down, so shift their custom flags too.
    setCustomDurationRows((prev) => {
      const next = new Set<number>();
      prev.forEach((idx) => { if (idx < i) next.add(idx); else if (idx > i) next.add(idx - 1); });
      return next;
    });
  };
  const toggleVisitDay = (i: number, day: number) => setVisits((v) => v.map((row, idx) => {
    if (idx !== i) return row;
    const cur = effectiveDays(row);
    const next = cur.includes(day) ? cur.filter((d) => d !== day) : [...cur, day].sort((a, b) => a - b);
    // Empty or all-seven both mean "every day" — store undefined to keep it clean.
    return { ...row, days: next.length === 0 || next.length === 7 ? undefined : next };
  }));

  const error = (createMut.error || updateMut.error) as { response?: { data?: { error?: string } } } | null;

  function toggleCaregiver(cid: string) {
    setForm((f) => ({
      ...f,
      preferredCaregiverIds: f.preferredCaregiverIds.includes(cid)
        ? f.preferredCaregiverIds.filter((x) => x !== cid)
        : [...f.preferredCaregiverIds, cid],
    }));
  }

  if (isEdit && isLoading) return <div className="flex justify-center p-8"><div className="animate-spin h-8 w-8 border-b-2 border-blue-600 rounded-full" /></div>;

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <button onClick={() => navigate(backTo)} className="text-sm text-blue-600 hover:underline mb-2">← {isEdit ? 'Back to Service User' : 'Service Users'}</button>
        <h1 className="text-2xl font-bold text-gray-900">{isEdit ? 'Edit Service User' : 'Add Service User'}</h1>
      </div>

      {error && (
        <div className="bg-red-50 text-red-700 px-3 py-2 rounded-lg text-sm">
          {error.response?.data?.error || 'An error occurred'}
        </div>
      )}

      <Section title="Personal Details">
        <div className="mb-4">
          <label className="label">Photo</label>
          <PhotoUpload
            photo={form.photo}
            firstName={form.firstName}
            lastName={form.lastName}
            onChange={(photo) => setForm({ ...form, photo: photo || '' })}
          />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className="col-span-2">
            <label className="label">Title</label>
            <select value={form.title || ''} onChange={(e) => setForm({ ...form, title: e.target.value })} className="input w-48">
              <option value="">—</option>
              {TITLE_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div>
            <label className="label">First Name *</label>
            <input value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Last Name *</label>
            <input value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Preferred Name</label>
            <input value={form.preferredName || ''} onChange={(e) => setForm({ ...form, preferredName: e.target.value })} className="input" placeholder="What they like to be called" />
          </div>
          <div>
            <label className="label">Gender</label>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 min-h-[42px]">
              {GENDER_OPTIONS.map((g) => (
                <label key={g} className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                  <input type="radio" name="gender" checked={form.gender === g} onChange={() => setForm({ ...form, gender: g })} className="h-4 w-4 accent-blue-600" />
                  {g}
                </label>
              ))}
              {form.gender && (
                <button type="button" onClick={() => setForm({ ...form, gender: '' })} className="text-xs text-gray-400 hover:text-gray-600">clear</button>
              )}
            </div>
          </div>
          <div>
            <label className="label">Date of Birth *</label>
            <input type="date" value={form.dateOfBirth} onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Age</label>
            <div className="input bg-gray-50 text-gray-600 flex items-center">
              {ageFromDob(form.dateOfBirth) !== null ? `${ageFromDob(form.dateOfBirth)} years` : '—'}
            </div>
          </div>
          <div>
            <label className="label">NHS Number</label>
            <input value={form.nhsNumber} onChange={(e) => setForm({ ...form, nhsNumber: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Package ID</label>
            <input value={form.packageId || ''} onChange={(e) => setForm({ ...form, packageId: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Ethnic Origin</label>
            <select value={form.ethnicOrigin || ''} onChange={(e) => setForm({ ...form, ethnicOrigin: e.target.value })} className="input">
              <option value="">Select…</option>
              {form.ethnicOrigin && !ETHNIC_ORIGIN_VALUES.includes(form.ethnicOrigin) && (
                <option value={form.ethnicOrigin}>{form.ethnicOrigin}</option>
              )}
              {ETHNIC_ORIGIN_GROUPS.map((g) => (
                <optgroup key={g.group} label={g.group}>
                  {g.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </optgroup>
              ))}
              <option value="Prefer not to say">Prefer not to say</option>
            </select>
          </div>
          <div>
            <label className="label">Area</label>
            <select value={form.siteId} onChange={(e) => setForm({ ...form, siteId: e.target.value })} className="input">
              <option value="">No site assigned</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Service Start Date</label>
            <input type="date" value={form.serviceStartDate || ''} onChange={(e) => setForm({ ...form, serviceStartDate: e.target.value })} className="input" />
          </div>
          <div className="sm:col-span-2">
            <p className="text-xs text-gray-400">Supported-living clients are set by their <span className="font-medium">Site</span> — assign them to a site marked as a supported-living scheme (Settings → Sites).</p>
          </div>
        </div>
      </Section>

      <Section title="Contact & Address">
        <div className="space-y-4">
          <div>
            <label className="label">Postcode *</label>
            <input
              value={form.postcode}
              onChange={(e) => setForm({ ...form, postcode: e.target.value })}
              className="input"
              placeholder="e.g. M23 1PS"
            />
          </div>
          <div>
            <label className="label">Address</label>
            <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="input" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Phone</label>
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="input" />
            </div>
            <div>
              <label className="label">Email</label>
              <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="input" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Key Safe</label>
              <input value={form.keySafe || ''} onChange={(e) => setForm({ ...form, keySafe: e.target.value })} className="input" placeholder="Location and/or code" />
            </div>
            <div>
              <label className="label">Meds Safe Code</label>
              <input value={form.medsSafeCode || ''} onChange={(e) => setForm({ ...form, medsSafeCode: e.target.value })} className="input" placeholder="Medication safe code" />
            </div>
          </div>
          <div>
            <label className="label">Key safe notes</label>
            <input value={form.keySafeNotes || ''} onChange={(e) => setForm({ ...form, keySafeNotes: e.target.value })} className="input" placeholder="e.g. two key safes — use the left one by the drainpipe" />
            <p className="text-xs text-gray-400 mt-0.5">Shown to the carer on the visit screen, under the code.</p>
          </div>
        </div>
      </Section>

      <Section title="Emergency Contact">
        <div className="grid grid-cols-3 gap-4">
          <div>
            <label className="label">Name</label>
            <input value={form.emergencyContactName} onChange={(e) => setForm({ ...form, emergencyContactName: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Phone</label>
            <input value={form.emergencyContactPhone} onChange={(e) => setForm({ ...form, emergencyContactPhone: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Mobile</label>
            <input value={form.emergencyContactMobile} onChange={(e) => setForm({ ...form, emergencyContactMobile: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Relationship</label>
            <input value={form.emergencyContactRelation} onChange={(e) => setForm({ ...form, emergencyContactRelation: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Email</label>
            <input type="email" value={form.emergencyContactEmail} onChange={(e) => setForm({ ...form, emergencyContactEmail: e.target.value })} className="input" />
          </div>
          <div className="col-span-3">
            <label className="label">Address</label>
            <input value={form.emergencyContactAddress} onChange={(e) => setForm({ ...form, emergencyContactAddress: e.target.value })} className="input" />
          </div>
        </div>
        <div className="border-t mt-4 pt-4">
          <p className="text-sm font-semibold text-gray-700 mb-3">Next of Kin</p>
          <div className="grid grid-cols-3 gap-4">
            <div>
              <label className="label">Name</label>
              <input value={form.nextOfKinName} onChange={(e) => setForm({ ...form, nextOfKinName: e.target.value })} className="input" />
            </div>
            <div>
              <label className="label">Phone</label>
              <input value={form.nextOfKinPhone} onChange={(e) => setForm({ ...form, nextOfKinPhone: e.target.value })} className="input" />
            </div>
            <div>
              <label className="label">Mobile</label>
              <input value={form.nextOfKinMobile} onChange={(e) => setForm({ ...form, nextOfKinMobile: e.target.value })} className="input" />
            </div>
            <div>
              <label className="label">Relationship</label>
              <input value={form.nextOfKinRelation} onChange={(e) => setForm({ ...form, nextOfKinRelation: e.target.value })} className="input" />
            </div>
            <div>
              <label className="label">Email</label>
              <input type="email" value={form.nextOfKinEmail} onChange={(e) => setForm({ ...form, nextOfKinEmail: e.target.value })} className="input" />
            </div>
            <div className="col-span-3">
              <label className="label">Address</label>
              <input value={form.nextOfKinAddress} onChange={(e) => setForm({ ...form, nextOfKinAddress: e.target.value })} className="input" />
            </div>
          </div>
        </div>
      </Section>

      <Section title="GP Details">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">GP Name</label>
            <input value={form.gpName} onChange={(e) => setForm({ ...form, gpName: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Practice / Surgery</label>
            <input value={form.gpPractice} onChange={(e) => setForm({ ...form, gpPractice: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">GP Phone</label>
            <input value={form.gpPhone} onChange={(e) => setForm({ ...form, gpPhone: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">GP Address</label>
            <input value={form.gpAddress} onChange={(e) => setForm({ ...form, gpAddress: e.target.value })} className="input" />
          </div>
        </div>
      </Section>

      <Section title="Pharmacy Details">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Pharmacy Name</label>
            <input value={form.pharmacyName} onChange={(e) => setForm({ ...form, pharmacyName: e.target.value })} className="input" />
          </div>
          <div>
            <label className="label">Pharmacy Phone</label>
            <input value={form.pharmacyPhone} onChange={(e) => setForm({ ...form, pharmacyPhone: e.target.value })} className="input" />
          </div>
          <div className="col-span-2">
            <label className="label">Pharmacy Address</label>
            <input value={form.pharmacyAddress} onChange={(e) => setForm({ ...form, pharmacyAddress: e.target.value })} className="input" />
          </div>
        </div>
      </Section>

      <Section title="Care Needs">
        <div className="flex flex-wrap gap-4 mb-1">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.needsMedication} onChange={(e) => setForm({ ...form, needsMedication: e.target.checked })} />
            Medication
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.needsMobility} onChange={(e) => setForm({ ...form, needsMobility: e.target.checked })} />
            Mobility
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.needsPersonalCare} onChange={(e) => setForm({ ...form, needsPersonalCare: e.target.checked })} />
            Personal Care
          </label>
        </div>
        <div className="mt-3 border-t border-gray-100 pt-3">
          {/* The default for all their visits. A single visit can override it
              on the rota, so this is "their calls are time-bound", not "every
              one of them is". */}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!form.timeCritical} onChange={(e) => setForm({ ...form, timeCritical: e.target.checked })} />
            Time critical — their visits must happen close to the booked time
          </label>
          <p className="text-xs text-gray-500 ml-6 mb-3">
            Carers see a warning on the visit. Use it where being late has a consequence: insulin before a meal, a time-bound medicine, a double-up.
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!form.handlesMoney} onChange={(e) => setForm({ ...form, handlesMoney: e.target.checked })} />
            Manage this client's money (financial transactions)
          </label>
          {form.handlesMoney && (
            <div className="mt-3">
              <label className="label">Opening balance (£)</label>
              <input
                type="number"
                step={0.01}
                value={form.financeOpeningBalance ?? ''}
                onChange={(e) => setForm({ ...form, financeOpeningBalance: e.target.value === '' ? 0 : Number(e.target.value) })}
                className="input max-w-[10rem]"
                placeholder="0.00"
              />
              <p className="text-xs text-gray-500 mt-1">Starting cash held for this client. The ledger's running balance builds from here.</p>
            </div>
          )}
        </div>
        <div className="mt-3">
          <label className="label">Care Notes</label>
          <AutoGrowTextarea value={form.careNotes} onChange={(e) => setForm({ ...form, careNotes: e.target.value })} minRows={2} className="input" />
        </div>
      </Section>

      <Section title="Safety & Communication">
        <p className="text-xs text-gray-500 -mt-1 mb-2">
          Shown to carers before they start a visit, and printed on the emergency grab sheet.
        </p>

        <div>
          <label className="label">Allergies</label>
          <div className="flex gap-2">
            <input
              value={form.allergies}
              onChange={(e) => setForm({ ...form, allergies: e.target.value })}
              className="input flex-1"
              placeholder="Penicillin, latex, shellfish…"
            />
            <button
              type="button"
              className="btn-secondary btn whitespace-nowrap"
              onClick={() => setForm({ ...form, allergies: NONE_KNOWN })}
            >
              None known
            </button>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Leaving this empty records that <strong>nobody has asked</strong>, which is not the same as none.
            Use the button when none is the answer.
          </p>
        </div>

        <div className="grid sm:grid-cols-2 gap-4 mt-3">
          <div>
            <label className="label">Resuscitation status</label>
            <select
              value={form.dnacprStatus}
              onChange={(e) => setForm({ ...form, dnacprStatus: e.target.value })}
              className="input"
            >
              <option value="">Not recorded</option>
              {DNACPR_OPTIONS.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Where the form is kept</label>
            <input
              value={form.dnacprLocation}
              onChange={(e) => setForm({ ...form, dnacprLocation: e.target.value })}
              className="input"
              placeholder="e.g. red folder in the kitchen"
              disabled={!form.dnacprStatus || form.dnacprStatus === 'NONE'}
            />
            <p className="text-xs text-gray-500 mt-1">One nobody can find in the moment may as well not exist.</p>
          </div>
        </div>

        <div className="mt-3">
          <label className="label">Communication needs <span className="font-normal text-gray-400">(Accessible Information Standard)</span></label>
          <div className="flex flex-wrap gap-1.5">
            {COMMUNICATION_NEEDS.map((c) => {
              const on = parseComms(form.communicationNeeds).includes(c.key);
              return (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => {
                    const cur = parseComms(form.communicationNeeds);
                    const next = on ? cur.filter((k) => k !== c.key) : [...cur, c.key];
                    setForm({ ...form, communicationNeeds: JSON.stringify(next) });
                  }}
                  className={`px-2.5 py-1 rounded-full text-xs border ${
                    on ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-300'
                  }`}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
          <AutoGrowTextarea
            value={form.communicationNotes}
            onChange={(e) => setForm({ ...form, communicationNotes: e.target.value })}
            minRows={2}
            className="input mt-2"
            placeholder="Anything else a carer needs to know about communicating with this person."
          />
        </div>
      </Section>

      <Section title="Support Categories (CQC PIR)">
        <p className="text-xs text-gray-500 -mt-1 mb-1">Tick all that apply. Used for the CQC PIR summary in Reports.</p>
        <div className="grid sm:grid-cols-2 gap-x-6 gap-y-2">
          {SUPPORT_CATEGORIES.map((c) => (
            <label key={c} className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
              <input type="checkbox" checked={supportCats.includes(c)} onChange={() => toggleCategory(c)} className="h-4 w-4 accent-blue-600" />
              {c}
            </label>
          ))}
        </div>
      </Section>

      <Section title="Visits">
        <div className="flex items-center justify-between -mt-1 mb-1">
          <span />
          <button type="button" className="btn-secondary btn btn-sm" onClick={addVisit}>+ Add Visit</button>
        </div>
        {visits.length === 0 ? (
          <p className="text-sm text-gray-400">No visits added. Click "Add Visit" to set the number of visits and their duration.</p>
        ) : (
          <div className="space-y-2">
            {visits.map((row, i) => {
              // A visit whose name isn't one of the presets is a custom ("Other")
              // call — show a free-text box so it can be typed or edited.
              const custom = !VISIT_PRESETS.includes(row.type);
              // Likewise a duration that isn't one of the presets is entered
              // manually — reveal a minutes input for it.
              const durationCustom = customDurationRows.has(i) || !DURATIONS.some((d) => d.value === row.duration);
              return (
                <div key={i} className="border border-gray-100 rounded-lg p-2 bg-gray-50/50">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-400 w-5">{i + 1}.</span>
                  <select
                    value={custom ? '__other__' : row.type}
                    onChange={(e) => updateVisit(i, { type: e.target.value === '__other__' ? '' : e.target.value })}
                    className="input flex-1"
                  >
                    {VISIT_PRESETS.map((t) => <option key={t} value={t}>{t}</option>)}
                    <option value="__other__">Other…</option>
                  </select>
                  {custom && (
                    <input
                      value={row.type}
                      onChange={(e) => updateVisit(i, { type: e.target.value })}
                      placeholder="Enter a call name"
                      className="input flex-1"
                    />
                  )}
                  <select
                    value={durationCustom ? '__custom__' : String(row.duration)}
                    onChange={(e) => {
                      const isCustom = e.target.value === '__custom__';
                      setDurationCustom(i, isCustom);
                      updateVisit(i, { duration: isCustom ? 0 : Number(e.target.value) });
                    }}
                    className="input w-32"
                  >
                    {DURATIONS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
                    <option value="__custom__">Custom…</option>
                  </select>
                  {durationCustom && (
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={1}
                        value={row.duration || ''}
                        onChange={(e) => updateVisit(i, { duration: Number(e.target.value) || 0 })}
                        placeholder="mins"
                        className="input w-20"
                      />
                      <span className="text-xs text-gray-400">min</span>
                    </div>
                  )}
                  <button type="button" onClick={() => removeVisit(i)} className="text-red-600 hover:text-red-700 text-lg px-1" title="Remove">×</button>
                </div>
                {/* How many carers attend this visit. */}
                <div className="flex items-center gap-2 mt-2 pl-7 flex-wrap">
                  <span className="text-xs text-gray-400">Cover:</span>
                  <select
                    value={visitCover(row)}
                    onChange={(e) => updateVisit(i, { cover: Number(e.target.value) > 1 ? Number(e.target.value) : undefined })}
                    className="input py-1 text-sm w-36"
                  >
                    {COVER_OPTIONS.map((c) => <option key={c.v} value={c.v}>{c.label}</option>)}
                  </select>
                </div>
                {/* Which days of the week this visit happens on. */}
                <div className="flex items-center gap-1.5 mt-2 pl-7 flex-wrap">
                  <span className="text-xs text-gray-400 mr-1">Days:</span>
                  {DAY_DEFS.map((d) => {
                    const on = effectiveDays(row).includes(d.i);
                    return (
                      <button
                        key={d.i}
                        type="button"
                        title={d.full}
                        onClick={() => toggleVisitDay(i, d.i)}
                        className={`h-6 w-6 rounded-full text-xs font-semibold ${on ? 'bg-blue-600 text-white' : 'bg-white text-gray-400 border border-gray-300'}`}
                      >
                        {d.short}
                      </button>
                    );
                  })}
                  <span className="text-xs text-gray-500 ml-1">{daysLabel(row)}</span>
                </div>
                </div>
              );
            })}
            {(() => {
              const daily = visits.filter(isEveryDay).length;
              const partial = visits.length - daily;
              return (
                <p className="text-xs text-gray-500">
                  {partial === 0
                    ? `${visits.length} visit${visits.length > 1 ? 's' : ''} every day`
                    : `${daily} daily · ${partial} on selected days`}
                </p>
              );
            })()}

            {/* Contracted weekly hours — auto-calculated from the visits above. */}
            <div className="mt-4 pt-3 border-t border-gray-200">
              <label className="label">Contracted weekly hours</label>
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="number"
                  min={0}
                  step={0.25}
                  value={autoContracted ? computedWeeklyHours : (form.contractedWeeklyHours ?? '')}
                  disabled={autoContracted}
                  onChange={(e) => setForm({ ...form, contractedWeeklyHours: e.target.value === '' ? null : Number(e.target.value) })}
                  className={`input max-w-[8rem] ${autoContracted ? 'bg-gray-100 text-gray-600' : ''}`}
                  placeholder="e.g. 21.5"
                />
                <span className="text-sm text-gray-500">hours / week</span>
              </div>
              <label className="flex items-center gap-2 text-sm mt-2 text-gray-700">
                <input type="checkbox" checked={autoContracted} onChange={(e) => setAutoContracted(e.target.checked)} className="h-4 w-4 accent-blue-600" />
                Auto-calculate from visits ({computedWeeklyHours} h)
              </label>
              <p className="text-xs text-gray-500 mt-1">
                Council-agreed hours of care per week. Auto-calculated from each visit's duration × days per week; untick to enter a different figure. Used in Reports → Hours Scheduled → By patient.
              </p>
            </div>
          </div>
        )}
      </Section>

      <Section title="Care Tasks">
        <p className="text-xs text-gray-500 -mt-1 mb-1">
          Tasks the carer must do on a visit. Assign each to a specific call (e.g. "Give shower" on the Morning Call) or leave on "All visits".
        </p>
        <CareTasksEditor
          tasks={careTasks}
          onChange={setCareTasks}
          visitChoices={visitChoices(visits.map((v) => v.type), VISIT_PRESETS)}
        />
      </Section>

      <Section title="Preferred Caregiver(s)">
        <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto">
          {caregivers.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => toggleCaregiver(c.id)}
              className={`px-3 py-1.5 rounded-full text-sm border transition-colors ${
                form.preferredCaregiverIds.includes(c.id)
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
              }`}
            >
              {c.firstName} {c.lastName}
            </button>
          ))}
          {caregivers.length === 0 && <p className="text-sm text-gray-400">No caregivers available</p>}
        </div>
      </Section>

      <div className="flex gap-3 pt-2 pb-6">
        <div className="flex-1" />
        <button className="btn-secondary btn" onClick={() => navigate(backTo)}>Cancel</button>
        <button
          className="btn-primary btn"
          disabled={!form.firstName || !form.lastName || !form.dateOfBirth || !form.postcode?.trim() || createMut.isPending || updateMut.isPending}
          onClick={() => isEdit ? updateMut.mutate() : createMut.mutate()}
        >
          {createMut.isPending || updateMut.isPending ? 'Saving…' : isEdit ? 'Save Changes' : 'Add Service User'}
        </button>
      </div>
    </div>
  );
}

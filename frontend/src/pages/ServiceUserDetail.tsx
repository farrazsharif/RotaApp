import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { serviceUsersApi } from '../api/serviceUsers';
import { ServiceUserStatus, ServiceUser, Medication, FinancialTransaction } from '../types';
import { carePlansApi } from '../api/carePlans';
import { servicePlansApi } from '../api/servicePlans';
import { medicationsApi } from '../api/medications';
import { callLogsApi } from '../api/callLogs';
import { respiteApi, type RespitePeriod } from '../api/respite';
import { financeApi } from '../api/finance';
import { useAuth } from '../contexts/AuthContext';
import { usePermissions } from '../hooks/usePermissions';
import { parseSignature } from '../components/SignatureField';
import PrintBrandingHeader from '../components/PrintBrandingHeader';
import { format, differenceInYears, addDays } from 'date-fns';
import { planReviewDate } from '../lib/planReview';
import { defaultTemplateSections } from '../lib/servicePlanSchema';
import LikesDislikesHistory from '../components/LikesDislikesHistory';
import ServicePlanHistory from '../components/ServicePlanHistory';
import RiskAssessmentHistory from '../components/RiskAssessmentHistory';
import { PROFILE_FORMS, RA_FORMS } from '../lib/riskAssessmentSchema';
import { printRiskAssessment } from '../lib/riskAssessmentPrint';
import HospitalIcon from '../components/HospitalIcon';
import Avatar from '../components/Avatar';
import { parseCategories } from '../lib/supportCategories';
import CarePlanModal from '../components/CarePlanModal';
import ContractOfCareModal from '../components/ContractOfCareModal';
import SupportedLivingPlanModal from '../components/SupportedLivingPlanModal';
import { supportLogApi } from '../api/supportLog';
import { domainLabel } from '../lib/supportDomains';
import LikesDislikesModal from '../components/LikesDislikesModal';
import { likesDislikesApi } from '../api/likesDislikes';
import PersonalServicePlanModal from '../components/PersonalServicePlanModal';
import RiskAssessmentModal from '../components/RiskAssessmentModal';
import MentalCapacitySection from '../components/MentalCapacitySection';
import CareChartsSection from '../components/CareChartsSection';
import { riskAssessmentsApi } from '../api/riskAssessments';
import { RA_TYPES, PROFILE_TYPES, FORM_BY_TYPE } from '../lib/riskAssessmentSchema';
import EmarModal from '../components/EmarModal';
import MarChartModal from '../components/MarChartModal';
import CallLogsModal from '../components/CallLogsModal';
import FamilyAccessModal from '../components/FamilyAccessModal';
import EmergencyGrabSheetModal from '../components/EmergencyGrabSheetModal';
import DocumentsTab from '../components/DocumentsTab';
import ServiceUserNotes from '../components/ServiceUserNotes';
import RespiteSection from '../components/RespiteSection';
import { computeServiceUserDocs, missingDocLabels, type DocKey } from '../lib/serviceUserDocuments';
import { parseCareTasks, serializeCareTasks, visitChoices, taskVisits, type CareTask } from '../lib/careTasks';
import { VISIT_PRESETS } from '../lib/visits';
import CareTasksEditor from '../components/CareTasksEditor';
import { siteTintStyle } from '../lib/siteColor';
import Icon from '../components/Icon';
import { printPage } from '../lib/printHtml';
import { allergyRecorded, hasAllergies, dnacprLabel, parseComms, commsLabel } from '../lib/clientSafety';

type DocMode = 'view' | 'edit' | 'new';

// Standard action buttons for a document section: View / Edit / New when the
// document exists, or a single Start/Create when it doesn't. New = archive the
// current one as a dated copy and start a fresh version (keeps full history).
function DocActions({ exists, canEdit, startLabel, onOpen }: {
  exists: boolean;
  canEdit: boolean;
  startLabel: string;
  onOpen: (mode: DocMode) => void;
}) {
  if (!exists) {
    return (
      <button className="btn-secondary btn btn-sm" onClick={() => onOpen(canEdit ? 'new' : 'view')}>
        {canEdit ? startLabel : 'Open'}
      </button>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <button className="btn-secondary btn btn-sm gap-1.5" onClick={() => onOpen('view')} title="View"><Icon name="eye" /><span className="hidden sm:inline">View</span></button>
      {canEdit && <button className="btn-secondary btn btn-sm gap-1.5" onClick={() => onOpen('edit')} title="Edit"><Icon name="edit" /><span className="hidden sm:inline">Edit</span></button>}
      {canEdit && <button className="btn-secondary btn btn-sm gap-1.5" onClick={() => onOpen('new')} title="Archive this as a dated copy and start a new version"><Icon name="plus" /><span className="hidden sm:inline">New</span></button>}
    </div>
  );
}

const durationLabel = (m: number) =>
  m >= 60 ? `${m / 60} hr${m > 60 ? 's' : ''}${m % 60 ? ` ${m % 60}m` : ''}` : `${m} mins`;

function parseTimes(times: string): string[] {
  try {
    const a = JSON.parse(times);
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

function Section({ id, title, action, children, className }: { id?: string; title: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div id={id} className={`card p-4 space-y-2.5 scroll-mt-4 ${className || ''}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold text-gray-900 text-sm">{title}</h2>
        {action}
      </div>
      {children}
    </div>
  );
}

// Where the assessment date lives on a service plan. The built-in template is
// enough to resolve it: a company that customises theirs keeps the same key,
// because builder ids default to the positional one.
const planSections = defaultTemplateSections();

const STATUS_META: Record<ServiceUserStatus, { label: string; icon: string; className: string }> = {
  ACTIVE: { label: 'Active', icon: '🟢', className: 'bg-green-100 text-green-700' },
  ON_HOLD: { label: 'On Hold', icon: '⏸️', className: 'bg-gray-200 text-gray-700' },
  HOSPITALISED: { label: 'Hospitalised', icon: '', className: 'bg-amber-100 text-amber-700' },
  DISCHARGED: { label: 'End of Care', icon: '↩️', className: 'bg-blue-100 text-blue-700' },
  DECEASED: { label: 'Passed Away', icon: '⚪', className: 'bg-slate-300 text-slate-800' },
};

// Compact row: label left, value right, hairline divider — packs far more per
// card than the old stacked label-above-value block while keeping the same
// (readable) text size.
function Field({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 border-b border-gray-100 last:border-b-0">
      <span className="text-xs text-gray-500 shrink-0">{label}</span>
      <span className="text-sm text-gray-800 text-right break-words">{value || <span className="text-gray-300">—</span>}</span>
    </div>
  );
}

/**
 * Taking a client out of scope for one of the person-centred records.
 *
 * These records are meant to be built from observation and history where the
 * person cannot tell you, and an inspector expects MORE of that for them, not
 * less. So the control is deliberately a question rather than a tick: it asks
 * why it is not possible, it will not save without an answer, and the answer
 * is shown both here and on the CQC screen beside the count. A number that
 * fell with nothing visible behind it would be worse than the amber it
 * replaced.
 */
function RecordScope({
  exempt, reason, canEdit, pending, outLabel, askLabel, prompt, placeholder, helper, onSet,
}: {
  exempt: boolean;
  reason?: string | null;
  canEdit: boolean;
  pending: boolean;
  outLabel: string;
  askLabel: string;
  prompt: string;
  placeholder: string;
  helper: string;
  onSet: (exempt: boolean, reason?: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState('');

  if (exempt) {
    return (
      <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm">
        <p className="font-medium text-gray-700">{outLabel}</p>
        {reason && <p className="text-gray-500 mt-0.5">{reason}</p>}
        {canEdit && (
          <button
            className="text-blue-600 text-xs hover:underline mt-1.5"
            disabled={pending}
            onClick={() => onSet(false)}
          >
            Put back in scope
          </button>
        )}
      </div>
    );
  }
  if (!canEdit) return null;
  if (!asking) {
    return (
      <button className="text-gray-500 text-xs hover:underline mt-3" onClick={() => setAsking(true)}>
        {askLabel}
      </button>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-gray-200 p-3 space-y-2">
      <label className="label">{prompt}</label>
      <input
        className="input text-sm"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        autoFocus
      />
      <p className="text-xs text-gray-500">
        They come off the CQC count and this reason is shown wherever that happens. {helper}
      </p>
      <div className="flex gap-2">
        <button
          className="btn-primary btn btn-sm"
          disabled={pending || text.trim().length < 3}
          onClick={() => onSet(true, text.trim())}
        >
          Take out of scope
        </button>
        <button
          className="btn-secondary btn btn-sm"
          onClick={() => { setAsking(false); setText(''); }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export default function ServiceUserDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { isManager } = useAuth();
  const { canAccessSite, can } = usePermissions();
  // Presentation only: two interchangeable layouts for this page. "classic" is
  // the original stacked layout; "rail" is a master-detail view with a left
  // navigation rail that shows one section at a time. The choice is remembered.
  const [layout, setLayout] = useState<'classic' | 'rail'>(() => (localStorage.getItem('caremid.serviceUserLayout') as 'classic' | 'rail') || 'rail');
  const setLayoutMode = (m: 'classic' | 'rail') => { try { localStorage.setItem('caremid.serviceUserLayout', m); } catch { /* ignore */ } setLayout(m); };
  // Which rail section is showing (rail layout only; ignored in classic).
  const [section, setSection] = useState('overview');
  // Each document modal tracks whether it's open and, when open, the mode it
  // was opened in (view / edit / new) so the right View/Edit/New button works.
  const [carePlanOpen, setCarePlanOpen] = useState(false);
  const [carePlanMode, setCarePlanMode] = useState<DocMode>('view');
  const [contractOpen, setContractOpen] = useState(false);
  const [contractMode, setContractMode] = useState<DocMode>('view');
  const [slPlanOpen, setSlPlanOpen] = useState(false);
  const [slPlanMode, setSlPlanMode] = useState<DocMode>('view');
  const [likesDislikesOpen, setLikesDislikesOpen] = useState(false);
  const [likesDislikesMode, setLikesDislikesMode] = useState<DocMode>('view');
  const [servicePlanOpen, setServicePlanOpen] = useState(false);
  const [servicePlanMode, setServicePlanMode] = useState<DocMode>('view');
  const [raType, setRaType] = useState<string | null>(null);
  const [raMode, setRaMode] = useState<DocMode>('view');
  // Open a document modal in a given mode via one helper per doc.
  const openCarePlan = (m: DocMode) => { setCarePlanMode(m); setCarePlanOpen(true); };
  const openContract = (m: DocMode) => { setContractMode(m); setContractOpen(true); };
  const openSlPlan = (m: DocMode) => { setSlPlanMode(m); setSlPlanOpen(true); };
  const openLikesDislikes = (m: DocMode) => { setLikesDislikesMode(m); setLikesDislikesOpen(true); };
  const openServicePlan = (m: DocMode) => { setServicePlanMode(m); setServicePlanOpen(true); };
  const openRa = (type: string, m: DocMode) => { setRaMode(m); setRaType(type); };
  // Which assessments have their previous versions showing. Each list is
  // fetched only once its row is opened, so thirteen version queries are not
  // fired on a page that usually shows none of them.
  const [openRaHistory, setOpenRaHistory] = useState<Record<string, boolean>>({});
  const [emarOpen, setEmarOpen] = useState(false);
  const [marChartOpen, setMarChartOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [familyAccessOpen, setFamilyAccessOpen] = useState(false);
  const [grabSheetOpen, setGrabSheetOpen] = useState(false);
  // A status change the manager has selected but not yet confirmed — lets them
  // set (or back-date) when it takes effect before it's applied.
  const [pendingStatus, setPendingStatus] = useState<ServiceUserStatus | null>(null);
  const [effectiveAt, setEffectiveAt] = useState('');
  const [hospitalReturn, setHospitalReturn] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Care-tasks inline editor (managers): draft list while editing.
  const [editTasks, setEditTasks] = useState(false);
  const [taskDraft, setTaskDraft] = useState<CareTask[]>([]);

  const { data: su, isLoading, isError } = useQuery({
    queryKey: ['service-user', id],
    queryFn: () => serviceUsersApi.get(id),
    enabled: !!id,
  });

  // postcodes.io is a free, CORS-enabled UK postcode lookup — used instead of
  // Google's unauthenticated maps embed, which frequently returns a blank
  // iframe without an API key.
  const { data: geo } = useQuery({
    queryKey: ['postcode-geo', su?.postcode],
    queryFn: async () => {
      const res = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(su!.postcode!.replace(/\s+/g, ''))}`);
      if (!res.ok) return null;
      const json = await res.json();
      return json.result ? { lat: json.result.latitude as number, lon: json.result.longitude as number } : null;
    },
    enabled: !!su?.postcode,
    staleTime: Infinity,
  });

  const { data: carePlan } = useQuery({ queryKey: ['care-plan', id], queryFn: () => carePlansApi.get(id), enabled: !!id });
  const { data: likesDislikes } = useQuery({ queryKey: ['likes-dislikes', id], queryFn: () => likesDislikesApi.get(id), enabled: !!id });
  const { data: servicePlan } = useQuery({ queryKey: ['service-plan', id], queryFn: () => servicePlansApi.get(id), enabled: !!id });
  const { data: riskAssessments = [] } = useQuery({ queryKey: ['risk-assessments', id], queryFn: () => riskAssessmentsApi.list(id), enabled: !!id });
  // Supported living is TWO things, and only one of them is the careType
  // field. A person living in a supported living scheme is supported living
  // whatever their record says — Asif Khan sits in the M8 5RU scheme with no
  // careType set, and the office could not see a single one of his support
  // log entries because this asked only the field. The carer app has always
  // derived it from the site as well; the office now matches.
  const isSupportedLiving = su?.careType === 'SUPPORTED_LIVING' || !!su?.site?.supportedLiving;
  const { data: supportLogEntries = [] } = useQuery({ queryKey: ['support-log-su', id], queryFn: () => supportLogApi.list(id), enabled: !!id && isSupportedLiving });
  const { data: meds = [] } = useQuery({ queryKey: ['medications', id], queryFn: () => medicationsApi.list(id), enabled: !!id });
  const { data: logs = [] } = useQuery({ queryKey: ['call-logs', id], queryFn: () => callLogsApi.list(id), enabled: !!id });
  const { data: respitePeriods = [] } = useQuery({ queryKey: ['respite', id], queryFn: () => respiteApi.list(id), enabled: !!id });
  // A respite window covering "now" — shown as a pill in the header.
  const activeRespite = respitePeriods.find((p) => {
    const t = Date.now();
    return p.type !== 'HOSPITAL' && t >= new Date(p.startAt).getTime() && t < new Date(p.endAt).getTime();
  });
  // The current hospital admission — drives the header pill + management banner.
  // While the client is hospitalised it's the latest HOSPITAL period, even if
  // the expected return date has already passed (so the office can still extend
  // it when they haven't come back yet); otherwise the most recent open one.
  const activeHospital = su?.status === 'HOSPITALISED'
    ? [...respitePeriods].filter((p) => p.type === 'HOSPITAL').sort((a, b) => new Date(b.startAt).getTime() - new Date(a.startAt).getTime())[0]
    : respitePeriods.find((p) => p.type === 'HOSPITAL' && Date.now() < new Date(p.endAt).getTime());

  const statusMut = useMutation({
    mutationFn: (vars: { status: ServiceUserStatus; effectiveAt?: string; hospitalReturnDate?: string }) =>
      serviceUsersApi.update(id, { status: vars.status, statusEffectiveAt: vars.effectiveAt, hospitalReturnDate: vars.hospitalReturnDate }),
    // Apply the new status to the cache immediately so the badge/dropdown update
    // without waiting on the refetch — then reconcile with the server response.
    onMutate: async ({ status }) => {
      await qc.cancelQueries({ queryKey: ['service-user', id] });
      const previous = qc.getQueryData<ServiceUser>(['service-user', id]);
      if (previous) qc.setQueryData(['service-user', id], { ...previous, status });
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) qc.setQueryData(['service-user', id], context.previous);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['service-user', id] });
      qc.invalidateQueries({ queryKey: ['service-users'] });
      // The Schedule calendar embeds each shift's serviceUser.status, so its
      // cached shifts list also needs to refetch to pick up the new status.
      qc.invalidateQueries({ queryKey: ['shifts'] });
      // A hospital admission/discharge creates or ends an away period.
      qc.invalidateQueries({ queryKey: ['respite', id] });
    },
  });

  const deleteMut = useMutation({
    mutationFn: () => serviceUsersApi.delete(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['service-users'] }); navigate('/service-users'); },
  });

  // Out of scope for a person-centred record, with the reason. Two separate
  // decisions - see setRecordScope in the backend for why.
  const refreshClient = () => qc.invalidateQueries({ queryKey: ['service-user', id] });
  const profileScopeMut = useMutation({
    mutationFn: (v: { exempt: boolean; reason?: string }) => serviceUsersApi.setProfileScope(id, v.exempt, v.reason),
    onSuccess: refreshClient,
  });
  const likesScopeMut = useMutation({
    mutationFn: (v: { exempt: boolean; reason?: string }) => serviceUsersApi.setLikesScope(id, v.exempt, v.reason),
    onSuccess: refreshClient,
  });

  // Save the care-tasks list (managers). Only this field is sent.
  const tasksMut = useMutation({
    mutationFn: () => serviceUsersApi.update(id, { careTasks: serializeCareTasks(taskDraft) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['service-user', id] }); setEditTasks(false); },
  });

  if (isLoading) return <div className="flex justify-center p-8"><div className="animate-spin h-8 w-8 border-b-2 border-blue-600 rounded-full" /></div>;
  if (isError || !su) {
    return (
      <div className="card text-center py-12 text-gray-400">
        <p>Service user not found.</p>
        <button className="btn-secondary btn mt-4" onClick={() => navigate('/service-users')}>← Back to Service Users</button>
      </div>
    );
  }

  // A site-scoped manager can still be looking at a cached/stale record for a
  // client outside their sites (e.g. the client was moved to another branch, or
  // their own site access changed, after this page loaded). The server refuses
  // every edit to such a record, so treat it as view-only: hide Edit/New and
  // show a banner instead of letting a save fail with "This record is outside
  // your assigned sites".
  const outOfScope = !canAccessSite(su.siteId ?? null);
  const canEditDocs = isManager && !outOfScope;

  let visits: { type: string; duration: number; days?: number[]; cover?: number }[] = [];
  try { visits = su?.visits ? JSON.parse(su.visits) : []; } catch { visits = []; }
  // A visit with no days, or all seven, runs every day; otherwise only the named days.
  const visitIsDaily = (v: { days?: number[] }) => !v.days || v.days.length === 0 || v.days.length === 7;
  const coverLabel = (n?: number) => (n === 3 ? 'Triple cover' : n === 2 ? 'Double cover' : '');

  const reviewOverdue = carePlan?.reviewDate ? new Date(carePlan.reviewDate) < new Date() : false;
  let carePlanSchedule: Record<string, Record<string, string>> = {};
  try { carePlanSchedule = carePlan?.schedule ? JSON.parse(carePlan.schedule) : {}; } catch { carePlanSchedule = {}; }
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const SLOTS: [string, string][] = [['morning', 'Morning'], ['lunch', 'Lunch'], ['tea', 'Tea'], ['bed', 'Bed']];
  const scheduleRows = DAYS.filter((d) => SLOTS.some(([k]) => carePlanSchedule[d]?.[k]?.trim()));
  let carePlanExtraCalls: { name: string; when: string }[] = [];
  try {
    const parsed = carePlan?.extraCalls ? JSON.parse(carePlan.extraCalls) : [];
    if (Array.isArray(parsed)) carePlanExtraCalls = parsed.filter((c) => c && (c.name || c.when)).map((c) => ({ name: String(c.name || ''), when: String(c.when || '') }));
  } catch { carePlanExtraCalls = []; }
  const hasCarePlan = !!carePlan && (scheduleRows.length > 0 || carePlanExtraCalls.length > 0 || !!carePlan.tasksMorning || !!carePlan.tasksLunch || !!carePlan.tasksTea || !!carePlan.tasksBed || !!carePlan.carePackageInfo);

  // Single source of truth for document completeness — shared with the Service
  // Users list badge and the company-wide Documents page (same rules as the
  // backend compliance endpoint). Drives both the header "N missing" badge and
  // the Documents checklist below, so they can't drift. Existence-based (matches
  // the backend), independent of the richer `hasCarePlan` display heuristic.
  const docStatuses = computeServiceUserDocs({
    careType: su.careType,
    hasCarePlan: !!carePlan,
    hasServicePlan: !!servicePlan,
    hasLikesDislikes: !!likesDislikes,
    raTypes: new Set(riskAssessments.map((r) => r.type)),
  });
  const missingDocs = missingDocLabels(docStatuses);
  const applicableDocCount = docStatuses.filter((d) => d.applicable).length;

  // Open the create/edit surface for a given document. Most map straight to the
  // page's existing modal; Risk Assessment is a choice of core types, so it
  // scrolls to that section rather than guessing which one to start.
  const openDoc = (key: DocKey) => {
    switch (key) {
      case 'CARE_PLAN': openCarePlan('new'); break;
      case 'RISK_ASSESSMENT':
        // In the rail layout the Risk Assessments card lives on its own section,
        // so switch to it first; the scroll then lands on the (now mounted) card.
        setSection('risk');
        document.getElementById('doc-risk-assessments')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      case 'PERSONAL_SERVICE_PLAN': openServicePlan('new'); break;
      case 'ONE_PAGE_PROFILE': openRa('ONE_PAGE_PROFILE', 'new'); break;
      case 'LIKES_DISLIKES': openLikesDislikes('new'); break;
      case 'CONTRACT_OF_CARE': openContract('new'); break;
      case 'SUPPORT_PLAN': openSlPlan('new'); break;
    }
  };

  // ---------------------------------------------------------------------------
  // Section render helpers. Each returns the SAME JSX used in both layouts, so
  // the markup is written once and composed either stacked (Classic) or one at
  // a time behind the rail (Rail). Nothing below changes data or behaviour.
  // ---------------------------------------------------------------------------

  // The personal-info grid. Respite sits inside it in Classic; in Rail it gets
  // its own section, so it's excluded here and rendered separately.
  const renderOverviewGrid = (includeRespite: boolean) => (
    <div className="grid gap-4 lg:grid-cols-2">
      {/* Personal details — the full set captured on the edit form. */}
      <Section title="Personal Details">
        <div className="grid grid-cols-2 gap-x-6">
          <Field label="Title" value={su.title} />
          <Field label="Preferred Name" value={su.preferredName} />
          <Field label="First Name" value={su.firstName} />
          <Field label="Last Name" value={su.lastName} />
          <Field label="Gender" value={su.gender} />
          <Field label="Date of Birth" value={su.dateOfBirth ? format(new Date(su.dateOfBirth), 'dd MMM yyyy') : undefined} />
          <Field label="Age" value={su.dateOfBirth ? `${differenceInYears(new Date(), new Date(su.dateOfBirth))} years` : undefined} />
          <Field label="NHS Number" value={su.nhsNumber} />
          <Field label="Package ID" value={su.packageId} />
          <Field label="Ethnic Origin" value={su.ethnicOrigin} />
          <Field label="Area / Site" value={su.site?.name} />
          <Field label="Service Start Date" value={su.serviceStartDate ? format(new Date(su.serviceStartDate), 'dd MMM yyyy') : undefined} />
        </div>
      </Section>

      {/* Contact */}
      <Section title="Contact & Address">
        <div className={`rounded-lg border px-3 py-2 mb-4 text-sm ${
          hasAllergies(su.allergies)
            ? 'border-red-300 bg-red-50 text-red-800'
            : allergyRecorded(su.allergies)
              ? 'border-gray-200 bg-gray-50 text-gray-700'
              : 'border-amber-300 bg-amber-50 text-amber-800'
        }`}>
          <strong>Allergies:</strong>{' '}
          {allergyRecorded(su.allergies) ? su.allergies : 'not recorded \u2014 nobody has asked'}
          {dnacprLabel(su.dnacprStatus) && (
            <span className="block mt-0.5">
              <strong>Resuscitation:</strong> {dnacprLabel(su.dnacprStatus)}
              {su.dnacprLocation ? ` \u00b7 ${su.dnacprLocation}` : ''}
            </span>
          )}
          {parseComms(su.communicationNeeds).length > 0 && (
            <span className="block mt-0.5">
              <strong>Communication:</strong> {parseComms(su.communicationNeeds).map(commsLabel).join(', ')}
            </span>
          )}
          {su.communicationNotes && <span className="block mt-0.5 text-xs">{su.communicationNotes}</span>}
        </div>

        <div className="grid grid-cols-2 gap-x-6">
          <Field label="Address" value={su.address} />
          <Field label="Postcode" value={su.postcode} />
          <Field label="Phone" value={su.phone} />
          <Field label="Email" value={su.email} />
          <Field label="Key Safe" value={su.keySafe} />
          <Field label="Key safe notes" value={su.keySafeNotes} />
          <Field label="Meds Safe Code" value={su.medsSafeCode} />
        </div>
        {su.postcode && (
          <div className="mt-4">
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${su.address || ''} ${su.postcode}`.trim())}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-blue-600 hover:underline"
            >
              Open in Google Maps →
            </a>
            {geo ? (
              <iframe
                title="Service user location"
                className="w-full h-36 rounded-lg border mt-2"
                loading="lazy"
                src={`https://www.openstreetmap.org/export/embed.html?bbox=${geo.lon - 0.01}%2C${geo.lat - 0.01}%2C${geo.lon + 0.01}%2C${geo.lat + 0.01}&layer=mapnik&marker=${geo.lat}%2C${geo.lon}`}
              />
            ) : (
              <div className="w-full h-36 rounded-lg border mt-2 flex items-center justify-center text-sm text-gray-400">
                Loading map…
              </div>
            )}
          </div>
        )}
      </Section>

      {/* Away / Respite — cancels visits in the window as non-chargeable */}
      {includeRespite && <RespiteSection serviceUserId={id} isManager={isManager} />}

      {/* Emergency contact & next of kin */}
      <Section title="Emergency Contact">
        <div className="grid grid-cols-2 gap-x-6">
          <Field label="Name" value={su.emergencyContactName} />
          <Field label="Relationship" value={su.emergencyContactRelation} />
          <Field label="Phone" value={su.emergencyContactPhone} />
          <Field label="Mobile" value={su.emergencyContactMobile} />
          <Field label="Email" value={su.emergencyContactEmail} />
          <Field label="Address" value={su.emergencyContactAddress} />
        </div>
        <div className="border-t mt-2.5 pt-2.5">
          <p className="text-xs font-semibold text-gray-500 mb-1">Next of Kin</p>
          <div className="grid grid-cols-2 gap-x-6">
            <Field label="Name" value={su.nextOfKinName} />
            <Field label="Relationship" value={su.nextOfKinRelation} />
            <Field label="Phone" value={su.nextOfKinPhone} />
            <Field label="Mobile" value={su.nextOfKinMobile} />
            <Field label="Email" value={su.nextOfKinEmail} />
            <Field label="Address" value={su.nextOfKinAddress} />
          </div>
        </div>
      </Section>

      {/* GP & Pharmacy — merged; two lean columns side by side. */}
      <Section title="GP & Pharmacy">
        <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          <div>
            <p className="text-xs font-semibold text-gray-500 mb-1">GP</p>
            <Field label="Name" value={su.gpName} />
            <Field label="Practice / Surgery" value={su.gpPractice} />
            <Field label="Phone" value={su.gpPhone} />
            <Field label="Address" value={su.gpAddress} />
          </div>
          <div>
            <p className="text-xs font-semibold text-gray-500 mb-1">Pharmacy</p>
            <Field label="Name" value={su.pharmacyName} />
            <Field label="Phone" value={su.pharmacyPhone} />
            <Field label="Address" value={su.pharmacyAddress} />
          </div>
        </div>
      </Section>

      {/* Care summary — merges care needs, weekly hours, visits, support
          categories and preferred caregivers into one full-width card. */}
      <Section title="Care Summary" className="lg:col-span-2">
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <div className="space-y-3">
            <div>
              <p className="text-xs font-semibold text-gray-500 mb-1">Care needs</p>
              <div className="flex flex-wrap gap-1">
                {su.needsMedication && <span className="badge-red badge">Medication</span>}
                {su.needsMobility && <span className="badge-yellow badge">Mobility</span>}
                {su.needsPersonalCare && <span className="badge-purple badge">Personal Care</span>}
                {!su.needsMedication && !su.needsMobility && !su.needsPersonalCare && <span className="text-sm text-gray-400">None recorded</span>}
              </div>
            </div>
            <div>
              <p className="text-xs font-semibold text-gray-500 mb-1">Support categories</p>
              <div className="flex flex-wrap gap-1">
                {parseCategories(su.supportCategories).length === 0
                  ? <span className="text-sm text-gray-400">None recorded</span>
                  : parseCategories(su.supportCategories).map((c) => (
                      <span key={c} className="badge-blue badge">{c}</span>
                    ))}
              </div>
            </div>
            <div>
              <p className="text-xs font-semibold text-gray-500 mb-1">Preferred caregivers</p>
              {su.preferredCaregivers.length === 0 ? (
                <span className="text-sm text-gray-400">None set</span>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {su.preferredCaregivers.map((c) => (
                    <span key={c.id} className="px-2.5 py-0.5 rounded-full text-xs bg-gray-100 text-gray-700">{c.firstName} {c.lastName}</span>
                  ))}
                </div>
              )}
            </div>
            <Field label="Contracted weekly hours" value={su.contractedWeeklyHours != null ? `${su.contractedWeeklyHours} h/week` : undefined} />
          </div>
          <div>
            <p className="text-xs font-semibold text-gray-500 mb-1">Visits</p>
            {visits.length === 0 ? (
              <p className="text-sm text-gray-400">No visits set</p>
            ) : (
              <>
                <div className="space-y-0.5">
                  {visits.map((v, i) => (
                    <div key={i} className="flex items-center justify-between text-sm border-b border-gray-100 last:border-0 py-1">
                      <span className="text-gray-800">
                        {v.type}
                        {v.cover && v.cover > 1 && (
                          <span className="ml-2 text-xs font-medium text-purple-600">{coverLabel(v.cover)}</span>
                        )}
                        {!visitIsDaily(v) && (
                          <span className="ml-2 text-xs font-medium text-blue-600">
                            {v.days!.slice().sort((a, b) => a - b).map((d) => DAYS[d].slice(0, 3)).join(', ')}
                          </span>
                        )}
                      </span>
                      <span className="text-gray-500">{durationLabel(v.duration)}</span>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-gray-500 mt-1">
                  {(() => {
                    const daily = visits.filter(visitIsDaily).length;
                    const partial = visits.length - daily;
                    return partial === 0
                      ? `${visits.length} visit${visits.length > 1 ? 's' : ''} every day`
                      : `${daily} daily · ${partial} on selected days`;
                  })()}
                </p>
              </>
            )}
          </div>
        </div>
        {su.careNotes && (
          <div className="border-t border-gray-100 pt-2">
            <p className="text-xs font-semibold text-gray-500 mb-0.5">Care notes</p>
            <p className="text-sm text-gray-800 whitespace-pre-wrap">{su.careNotes}</p>
          </div>
        )}
      </Section>
    </div>
  );

  // Away / Respite as a standalone card (used as its own rail section).
  const renderRespite = () => <RespiteSection serviceUserId={id} isManager={isManager} />;

  // Office Notes
  const renderOfficeNotes = () => (isManager ? <ServiceUserNotes serviceUserId={id} canManage={isManager} /> : null);

  // Care Tasks — per-visit tasks the carer must do. Read view groups by call;
  // managers get an inline editor. The "On visit" choices are the client's own
  // planned calls plus the standard presets.
  const renderTasks = () => {
    const tasks = parseCareTasks(su.careTasks);
    const choices = visitChoices(visits.map((v) => v.type), VISIT_PRESETS);
    const startEdit = () => { setTaskDraft(parseCareTasks(su.careTasks)); setEditTasks(true); };
    // Group tasks by call for the read view: "All visits" first, then each
    // planned call in order, then any other call a task names.
    // A task can belong to several calls, and the office needs to see it under
    // each of them — reading "Lunch Call" and not finding meal prep there,
    // because it happened to be listed first under breakfast, is the whole
    // problem this replaces.
    const byVisit = new Map<string, CareTask[]>();
    for (const t of tasks) {
      const keys = taskVisits(t);
      for (const key of keys.length ? keys : ['']) {
        if (!byVisit.has(key)) byVisit.set(key, []);
        byVisit.get(key)!.push(t);
      }
    }
    const orderedKeys: string[] = [];
    const pushKey = (k: string) => { if (byVisit.has(k) && !orderedKeys.includes(k)) orderedKeys.push(k); };
    pushKey('');
    choices.forEach(pushKey);
    for (const k of byVisit.keys()) if (!orderedKeys.includes(k)) orderedKeys.push(k);

    return (
      <Section
        title="Care Tasks"
        action={canEditDocs && !editTasks
          ? <button className="btn-secondary btn btn-sm" onClick={startEdit}>{tasks.length ? 'Edit tasks' : '+ Add task'}</button>
          : undefined}
      >
        {editTasks ? (
          <div className="space-y-3">
            <CareTasksEditor tasks={taskDraft} onChange={setTaskDraft} visitChoices={choices} />
            <div className="flex justify-end gap-2">
              <button className="btn-secondary btn btn-sm" onClick={() => setEditTasks(false)} disabled={tasksMut.isPending}>Cancel</button>
              <button className="btn-primary btn btn-sm" onClick={() => tasksMut.mutate()} disabled={tasksMut.isPending}>
                {tasksMut.isPending ? 'Saving…' : 'Save tasks'}
              </button>
            </div>
          </div>
        ) : tasks.length === 0 ? (
          <p className="text-sm text-gray-400">No care tasks set.{canEditDocs ? ' Add tasks the carer must complete on each visit.' : ''}</p>
        ) : (
          <div className="space-y-3">
            {orderedKeys.map((k) => (
              <div key={k || '__all__'}>
                <p className="text-xs font-semibold text-gray-500 mb-1">{k || 'All visits'}</p>
                <div className="space-y-1">
                  {byVisit.get(k)!.map((t, i) => (
                    <div key={i} className="border-b border-gray-100 last:border-0 pb-1.5 last:pb-0">
                      <p className="text-sm font-medium text-gray-800">{t.name}</p>
                      {t.description && <p className="text-xs text-gray-500 whitespace-pre-wrap">{t.description}</p>}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
    );
  };

  // Documents checklist — derived from the same source as the header badge.
  const renderDocumentsChecklist = () => (
    <Section
      title="Documents"
      action={
        missingDocs.length === 0
          ? <span className="badge-green badge">✓ File complete</span>
          : <span className="badge-red badge">⚠ {missingDocs.length} missing</span>
      }
    >
      <p className="text-sm text-gray-500 -mt-1">
        {missingDocs.length === 0
          ? `All ${applicableDocCount} required documents are in place.`
          : `${applicableDocCount - missingDocs.length} of ${applicableDocCount} required documents in place — ${missingDocs.length} outstanding.`}
      </p>
      <div className="space-y-2">
        {docStatuses.map((d) => (
          <div key={d.key} className="flex items-center justify-between gap-3 border-b last:border-0 pb-2 last:pb-0">
            <div className="flex items-center gap-2 min-w-0">
              {!d.applicable
                ? <span className="text-gray-300 w-4 text-center">—</span>
                : d.done
                  ? <span className="text-green-600 font-semibold w-4 text-center">✓</span>
                  : <span className="text-red-600 font-semibold w-4 text-center">⚠</span>}
              <span className={`text-sm ${d.applicable ? 'text-gray-800' : 'text-gray-400'}`}>{d.label}</span>
              {!d.applicable && <span className="text-xs text-gray-400">(not applicable)</span>}
            </div>
            {d.applicable && (
              d.done
                ? <span className="badge-green badge shrink-0">Done</span>
                : (
                  <button className="btn-secondary btn btn-sm shrink-0" onClick={() => openDoc(d.key)}>
                    {isManager ? (d.key === 'RISK_ASSESSMENT' ? 'Add →' : 'Create') : 'Open'}
                  </button>
                )
            )}
          </div>
        ))}
      </div>
    </Section>
  );

  // Care Plan
  const renderCarePlan = () => (
    <Section
      title="Care Plan"
      action={
        <div className="flex items-center gap-3">
          {carePlan?.reviewDate && (
            <span className={`text-xs ${reviewOverdue ? 'text-red-600 font-medium' : 'text-gray-500'}`}>
              Review {format(new Date(carePlan.reviewDate), 'dd MMM yyyy')}{reviewOverdue ? ' · overdue' : ''}
            </span>
          )}
          <DocActions exists={!!carePlan} canEdit={canEditDocs} startLabel="Create Care Plan" onOpen={openCarePlan} />
        </div>
      }
    >
      {!hasCarePlan ? (
        <p className="text-sm text-gray-400">No care plan recorded yet.</p>
      ) : (
        <div className="space-y-4">
          {scheduleRows.length > 0 && (
            <div className="overflow-x-auto">
              <p className="text-xs font-semibold text-gray-500 mb-1">Weekly Visit Profile</p>
              <table className="text-sm border-collapse">
                <thead>
                  <tr className="bg-gray-50">
                    <th className="text-left p-2 border font-medium text-gray-600">Day</th>
                    {SLOTS.map(([k, label]) => <th key={k} className="text-left p-2 border font-medium text-gray-600">{label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {scheduleRows.map((day) => (
                    <tr key={day}>
                      <td className="p-2 border font-medium text-gray-700">{day}</td>
                      {SLOTS.map(([k]) => <td key={k} className="p-2 border text-gray-800">{carePlanSchedule[day]?.[k] || '—'}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {carePlanExtraCalls.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-gray-500 mb-1">Additional Calls</p>
              <div className="space-y-1">
                {carePlanExtraCalls.map((c, i) => (
                  <p key={i} className="text-sm text-gray-800">
                    <span className="font-medium">{c.name || '—'}</span>
                    {c.when && <span className="text-gray-500"> · {c.when}</span>}
                  </p>
                ))}
              </div>
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            {([['Morning', carePlan?.tasksMorning], ['Lunch', carePlan?.tasksLunch], ['Tea', carePlan?.tasksTea], ['Bed', carePlan?.tasksBed]] as [string, string | undefined][])
              .filter(([, v]) => v?.trim())
              .map(([label, v]) => (
                <div key={label}>
                  <p className="text-xs font-semibold text-gray-500">{label} — tasks</p>
                  <p className="text-sm text-gray-800 whitespace-pre-wrap">{v}</p>
                </div>
              ))}
          </div>
          {carePlan?.numberOfCarers && <div><p className="text-xs font-semibold text-gray-500">Number of Carers</p><p className="text-sm text-gray-800">{carePlan.numberOfCarers}</p></div>}
          {carePlan?.carePackageInfo && <div><p className="text-xs font-semibold text-gray-500">Care Package Information</p><p className="text-sm text-gray-800 whitespace-pre-wrap">{carePlan.carePackageInfo}</p></div>}
          {carePlan?.otherNotes && <div><p className="text-xs font-semibold text-gray-500">Other Notes</p><p className="text-sm text-gray-800 whitespace-pre-wrap">{carePlan.otherNotes}</p></div>}
        </div>
      )}
    </Section>
  );

  // Likes & Dislikes
  const renderLikesDislikes = () => (
    <Section
      title="Likes & Dislikes"
      action={<DocActions exists={!!likesDislikes} canEdit={canEditDocs} startLabel="Add" onOpen={openLikesDislikes} />}
    >
      {(() => {
        let paper: { onFile?: boolean; reviewDate?: string } | null = null;
        if (likesDislikes?.paperMeta) { try { const p = JSON.parse(likesDislikes.paperMeta); if (p && typeof p === 'object') paper = p; } catch { /* ignore */ } }
        // The server derives the date this record is really on - a year from
        // the last completed review, or the seeded paper date until there is
        // one. See backend lib/planReview.ts.
        const ldDue = likesDislikes?.reviewDate || paper?.reviewDate || null;
        const overdue = !!paper?.onFile && !!ldDue && new Date(ldDue) < new Date();
        if (paper?.onFile) {
          return (
            <p className={`text-sm ${overdue ? 'text-red-600 font-medium' : 'text-gray-600'}`}>
              <span className="badge-gray badge mr-2">📄 On file</span>
              Held on paper{ldDue ? ` · review ${overdue ? 'overdue' : 'due'} ${format(new Date(ldDue), 'dd MMM yyyy')}` : ''}
            </p>
          );
        }
        if (!likesDislikes || (!likesDislikes.likes && !likesDislikes.dislikes)) {
          return <p className="text-sm text-gray-400">Nothing recorded yet.</p>;
        }
        return (
          <div className="grid gap-4 sm:grid-cols-2">
            {likesDislikes.likes && <div><p className="text-xs font-semibold text-gray-500">Likes</p><p className="text-sm text-gray-800 whitespace-pre-wrap">{likesDislikes.likes}</p></div>}
            {likesDislikes.dislikes && <div><p className="text-xs font-semibold text-gray-500">Dislikes</p><p className="text-sm text-gray-800 whitespace-pre-wrap">{likesDislikes.dislikes}</p></div>}
          </div>
        );
      })()}

      <RecordScope
        exempt={!!su.likesExempt}
        reason={su.likesExemptReason}
        canEdit={canEditDocs}
        pending={likesScopeMut.isPending}
        outLabel="Not in scope for likes & dislikes"
        askLabel="Can't record likes & dislikes for them?"
        prompt="Why can likes & dislikes not be recorded?"
        placeholder="e.g. No preference can be observed or reported, and no family or advocate involved"
        helper="The One Page Profile is a separate decision — this does not cover it."
        onSet={(exempt, reason) => likesScopeMut.mutate({ exempt, reason })}
      />
    </Section>
  );

  // Personal Service Plan
  const renderServicePlan = () => (
    <Section
      title="Personal Service Plan"
      action={<DocActions exists={!!servicePlan} canEdit={canEditDocs} startLabel="Start Plan" onOpen={openServicePlan} />}
    >
      {(() => {
        let parsed: Record<string, unknown> | null = null;
        if (servicePlan?.data) { try { parsed = JSON.parse(servicePlan.data) as Record<string, unknown>; } catch { /* ignore */ } }
        const paper = (parsed?.__paper as { onFile?: boolean; reviewDate?: string } | undefined) ?? null;
        // The review date the plan is REALLY on: a year from the assessment
        // date once the form has been filled in, the seeded paper date only
        // until then. See lib/planReview.ts.
        const due = planReviewDate(parsed, planSections);
        const overdue = !!due && due < new Date();
        if (paper?.onFile) {
          return (
            <p className={`text-sm ${overdue ? 'text-red-600 font-medium' : 'text-gray-600'}`}>
              <span className="badge-gray badge mr-2">📄 On file</span>
              Held on paper{due ? ` · review ${overdue ? 'overdue' : 'due'} ${format(due, 'dd MMM yyyy')}` : ''}
            </p>
          );
        }
        return (
          <p className="text-sm text-gray-600">
            {servicePlan
              ? `Full assessment — last updated ${format(new Date(servicePlan.updatedAt), 'dd MMM yyyy, h:mm a')}.`
              : 'Comprehensive assessment (health, communication, personal care, medication, manual handling, safeguarding, consent and more). Not started yet.'}
          </p>
        );
      })()}
    </Section>
  );

  // Supported Living — housing provider, support plan & support log
  const renderSupportedLiving = () => (
    isSupportedLiving ? (
      <>
        <Section title="Housing Provider (Supported Living)">
          {su.site?.housingProvider || su.site?.housingOfficerName || su.site?.housingOfficerPhone || su.site?.housingOfficerEmail ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div><p className="text-xs text-gray-400">Scheme</p><p className="text-sm text-gray-800">{su.site?.name}</p></div>
              {su.site?.housingProvider && <div><p className="text-xs text-gray-400">Housing provider</p><p className="text-sm text-gray-800">{su.site.housingProvider}</p></div>}
              {su.site?.housingOfficerName && <div><p className="text-xs text-gray-400">Housing officer</p><p className="text-sm text-gray-800">{su.site.housingOfficerName}</p></div>}
              {su.site?.housingOfficerPhone && <div><p className="text-xs text-gray-400">Officer phone</p><p className="text-sm text-gray-800">{su.site.housingOfficerPhone}</p></div>}
              {su.site?.housingOfficerEmail && <div><p className="text-xs text-gray-400">Officer email</p><p className="text-sm text-gray-800">{su.site.housingOfficerEmail}</p></div>}
            </div>
          ) : (
            <p className="text-sm text-gray-400">No housing provider recorded on the scheme. {isManager && 'Add it on the site (Settings → Sites).'}</p>
          )}
        </Section>

        <Section
          title="Support Plan"
          action={<DocActions exists={riskAssessments.some((r) => r.type === 'SL_SUPPORT_PLAN')} canEdit={canEditDocs} startLabel="Start" onOpen={openSlPlan} />}
        >
          {(() => {
            const summary = riskAssessments.find((r) => r.type === 'SL_SUPPORT_PLAN');
            const overdue = !!summary?.onFile && !!summary.reviewDate && new Date(summary.reviewDate) < new Date();
            if (summary?.onFile) {
              return (
                <p className={`text-sm ${overdue ? 'text-red-600 font-medium' : 'text-gray-500'}`}>
                  <span className="badge-gray badge mr-2">📄 On file</span>
                  Held on paper{summary.reviewDate ? ` · review ${overdue ? 'overdue' : 'due'} ${format(new Date(summary.reviewDate), 'dd MMM yyyy')}` : ''}
                </p>
              );
            }
            return (
              <p className="text-sm text-gray-500">
                {summary
                  ? `Enablement support plan — last updated ${format(new Date(summary.updatedAt), 'dd MMM yyyy, h:mm a')}.`
                  : 'Record how this person is supported across budgeting, medication, cooking, benefits, mental health, behaviour, de-escalation and more.'}
              </p>
            );
          })()}
        </Section>

      </>
    ) : null
  );

  // The running support log — its own rail row rather than the bottom of Care
  // Plans. It is the day-to-day record of what was actually done, read far
  // more often than the plan it sits under, and it grows all shift.
  const renderSupportLog = () => (
    isSupportedLiving ? (
      <>
        <Section title="Support Log">
          {supportLogEntries.length === 0 ? (
            <p className="text-sm text-gray-400">No support-log entries yet. Support workers add time-stamped entries through their shift.</p>
          ) : (
            <div className="space-y-3">
              {[...supportLogEntries].reverse().slice(0, 20).map((e) => {
                let keys: string[] = [];
                try { const v = JSON.parse(e.domains); if (Array.isArray(v)) keys = v; } catch { /* ignore */ }
                return (
                  <div key={e.id} className="border-b last:border-0 pb-3 last:pb-0">
                    <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
                      <span className="font-medium text-gray-700">{e.userName}</span>
                      <span>{format(new Date(e.createdAt), 'EEE dd MMM yyyy, h:mm a')}</span>
                    </div>
                    <p className="text-sm text-gray-800 whitespace-pre-wrap">{e.body}</p>
                    {keys.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-1.5">
                        {keys.map((k) => <span key={k} className="text-xs px-2 py-0.5 rounded-full font-medium bg-blue-100 text-blue-700">🤝 {domainLabel(k)}</span>)}
                      </div>
                    )}
                  </div>
                );
              })}
              {supportLogEntries.length > 20 && <p className="text-xs text-gray-400">Showing the latest 20 of {supportLogEntries.length} entries.</p>}
            </div>
          )}
        </Section>
      </>
    ) : null
  );

  // One Page Profile (person-centred)
  const renderOnePageProfile = () => (
    <Section title="One Page Profile">
      <div className="space-y-2">
        {PROFILE_TYPES.map((t) => {
          const summary = riskAssessments.find((r) => r.type === t.type);
          const overdue = !!summary?.onFile && !!summary.reviewDate && new Date(summary.reviewDate) < new Date();
          return (
            <div key={t.type} className="flex items-center justify-between gap-3 border-b last:border-0 pb-2 last:pb-0">
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-800">
                  {t.title}
                  {summary?.onFile && <span className="ml-2 badge-gray badge">📄 On file</span>}
                </p>
                <p className={`text-xs ${overdue ? 'text-red-600 font-medium' : 'text-gray-500'}`}>
                  {!summary
                    ? 'Not started yet.'
                    : summary.onFile
                      ? `Held on paper${summary.reviewDate ? ` · review ${overdue ? 'overdue' : 'due'} ${format(new Date(summary.reviewDate), 'dd MMM yyyy')}` : ''}`
                      : `Last updated ${format(new Date(summary.updatedAt), 'dd MMM yyyy, h:mm a')}`}
                </p>
              </div>
              <div className="shrink-0">
                <DocActions exists={!!summary} canEdit={canEditDocs} startLabel="Start" onOpen={(m) => openRa(t.type, m)} />
              </div>
            </div>
          );
        })}
      </div>

      <RecordScope
        exempt={!!su.profileExempt}
        reason={su.profileExemptReason}
        canEdit={canEditDocs}
        pending={profileScopeMut.isPending}
        outLabel="Not in scope for a One Page Profile"
        askLabel="Can't build a profile with them?"
        prompt="Why can a profile not be built with them?"
        placeholder="e.g. Unable to communicate a preference, and no family or advocate involved"
        helper="Likes & dislikes are a separate decision — taking them out of scope here does not cover those."
        onSet={(exempt, reason) => profileScopeMut.mutate({ exempt, reason })}
      />
    </Section>
  );

  // Contract of Care
  const renderContractOfCare = () => (
    <Section
      title="Contract of Care"
      action={<DocActions exists={riskAssessments.some((r) => r.type === 'CONTRACT_OF_CARE')} canEdit={canEditDocs} startLabel="Start" onOpen={openContract} />}
    >
      {(() => {
        // The Contract of Care isn't on a review cycle — it changes only when
        // the visits/times change (make a new contract), so no review date.
        const summary = riskAssessments.find((r) => r.type === 'CONTRACT_OF_CARE');
        if (summary?.onFile) {
          return (
            <p className="text-sm text-gray-500">
              <span className="badge-gray badge mr-2">📄 On file</span>
              Held on paper{summary.completedDate ? ` · dated ${format(new Date(summary.completedDate), 'dd MMM yyyy')}` : ''}
            </p>
          );
        }
        return (
          <p className="text-sm text-gray-500">
            {summary
              ? `Signed agreement of weekly visits — last updated ${format(new Date(summary.updatedAt), 'dd MMM yyyy, h:mm a')}.`
              : 'Pick the weekly visits, auto-total the hours, and capture service user & manager signatures.'}
          </p>
        );
      })()}
    </Section>
  );

  // Risk Assessments
  const renderRiskAssessments = () => (
    <Section id="doc-risk-assessments" title="Risk Assessments">
      <div className="space-y-2">
        {RA_TYPES.map((t) => {
          const summary = riskAssessments.find((r) => r.type === t.type);
          const overdue = !!summary?.onFile && !!summary.reviewDate && new Date(summary.reviewDate) < new Date();
          const open = !!openRaHistory[t.type];
          const form = RA_FORMS[t.type];
          return (
            <div key={t.type} className="border-b last:border-0 pb-2 last:pb-0">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  {summary ? (
                    // The title doubles as the disclosure, so a started
                    // assessment can be opened on its earlier reviews without
                    // going into the form that is trying not to be changed.
                    <button
                      type="button"
                      className="flex items-center gap-1.5 text-sm font-medium text-gray-800 hover:text-blue-700"
                      aria-expanded={open}
                      onClick={() => setOpenRaHistory((o) => ({ ...o, [t.type]: !o[t.type] }))}
                      title="Show previous reviews"
                    >
                      <Icon
                        name="chevron"
                        size={14}
                        className={`text-gray-400 shrink-0 transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
                      />
                      {t.title}
                      {summary.onFile && <span className="ml-1 badge-gray badge">📄 On file</span>}
                    </button>
                  ) : (
                    // Indented to line up with the titles that do open.
                    <p className="flex items-center gap-1.5 text-sm font-medium text-gray-800">
                      <span className="w-[14px] shrink-0" />
                      {t.title}
                    </p>
                  )}
                  <p className={`text-xs pl-[22px] ${overdue ? 'text-red-600 font-medium' : 'text-gray-500'}`}>
                    {!summary
                      ? 'Not started yet.'
                      : summary.onFile
                        ? `Held on paper${summary.reviewDate ? ` · review ${overdue ? 'overdue' : 'due'} ${format(new Date(summary.reviewDate), 'dd MMM yyyy')}` : ''}`
                        : `Last updated ${format(new Date(summary.updatedAt), 'dd MMM yyyy, h:mm a')}`}
                  </p>
                </div>
                <div className="shrink-0">
                  <DocActions exists={!!summary} canEdit={canEditDocs} startLabel="Start" onOpen={(m) => openRa(t.type, m)} />
                </div>
              </div>
              {open && (
                <div className="mt-2 ml-[22px] rounded-lg bg-gray-50 border border-gray-200 p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">Previous reviews</p>
                  {form ? (
                    <RiskAssessmentHistory
                      serviceUserId={su.id}
                      type={t.type}
                      onOpen={(data, autoPrint) => printRiskAssessment(su, form, data, { autoPrint })}
                    />
                  ) : (
                    <p className="text-sm text-gray-500">Open the assessment to view its earlier reviews.</p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );

  // Medications
  const renderMedications = () => (
    <Section
      title="Medications"
      action={
        <div className="flex gap-2">
          <button className="btn-secondary btn btn-sm" onClick={() => setMarChartOpen(true)}>MAR Chart</button>
          <button className="btn-secondary btn btn-sm" onClick={() => setEmarOpen(true)}>Open eMAR</button>
        </div>
      }
    >
      {meds.length === 0 ? (
        <p className="text-sm text-gray-400">No active medications.</p>
      ) : (
        <div className="space-y-2">
          {meds.map((med: Medication) => {
            const times = parseTimes(med.times);
            return (
              <div key={med.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b last:border-0 pb-2 last:pb-0">
                <span className="font-medium text-gray-900">{med.name}</span>
                {med.dose && <span className="text-sm text-gray-500">{med.dose}</span>}
                <span className="text-xs text-gray-400">{med.route || 'Oral'}</span>
                <span className="flex-1" />
                <span className="text-xs text-gray-600">{times.length ? times.join(', ') : 'PRN / as required'}</span>
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );

  // Call logs
  const renderCallLogs = () => (
    <Section
      title="Call Logs"
      action={<button className="btn-secondary btn btn-sm" onClick={() => setLogsOpen(true)}>Open</button>}
    >
      {logs.length === 0 ? (
        <p className="text-sm text-gray-400">No call logs yet.</p>
      ) : (
        <div className="space-y-3">
          {logs.slice(0, 5).map((log) => (
            <div key={log.id} className="rounded-lg border border-gray-200 p-3">
              <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
                <span className="font-medium text-gray-700">{log.user ? `${log.user.firstName} ${log.user.lastName}` : 'Unknown carer'}</span>
                <span>{format(new Date(log.createdAt), 'EEE dd MMM yyyy, h:mm a')}</span>
              </div>
              <p className="text-sm text-gray-800 whitespace-pre-wrap">{log.note}</p>
            </div>
          ))}
          {logs.length > 5 && <p className="text-xs text-gray-400">Showing 5 of {logs.length} — open for full history.</p>}
        </div>
      )}
    </Section>
  );

  // Financial Record — client's money ledger (only if we manage their money)
  const renderFinancial = () => (
    su.handlesMoney ? (
      <FinancialRecord serviceUserId={id} canManage={can('manage_service_users') && !outOfScope} />
    ) : null
  );

  // Uploaded documents (file attachments)
  const renderUploadedDocs = () => <DocumentsTab ownerType="SERVICE_USER" ownerId={id} canManage={isManager} />;

  // Delete Service User (admin)
  const renderDelete = () => (
    isManager ? (
      <div className="card border-red-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold text-red-700">Delete Service User</h2>
          <p className="text-sm text-gray-500">Permanently remove {su.firstName} {su.lastName} and their records. This cannot be undone.</p>
        </div>
        {confirmDelete ? (
          <div className="flex items-center gap-2">
            <span className="text-sm text-red-700">Are you sure?</span>
            <button className="btn-danger btn" disabled={deleteMut.isPending} onClick={() => deleteMut.mutate()}>
              {deleteMut.isPending ? 'Deleting…' : 'Yes, delete'}
            </button>
            <button className="btn-secondary btn" onClick={() => setConfirmDelete(false)}>Cancel</button>
          </div>
        ) : (
          <button className="btn-danger btn" onClick={() => setConfirmDelete(true)}>Delete Service User</button>
        )}
      </div>
    ) : null
  );

  // The rail's items. Financial only appears when we manage this client's money
  // (same gating as the section itself); everything else is always available to
  // anyone who can open this page.
  const RAIL: { key: string; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'tasks', label: 'Tasks' },
    { key: 'care', label: 'Care Plans' },
    // Supported living only — a client with no scheme and no supported-living
    // care type has no support log to show.
    ...(isSupportedLiving ? [{ key: 'support-log', label: 'Support Log' }] : []),
    // Each document gets its own row rather than being one card among nine on
    // a single long page. Opening one shows the current record AND every dated
    // version before it, each viewable and printable - which is the thing
    // somebody actually comes looking for, and which used to be buried behind
    // a "Previous reviews" button inside the editing modal.
    { key: 'doc-service-plan', label: 'Personal Service Plan' },
    { key: 'doc-one-page', label: 'One Page Profile' },
    { key: 'doc-contract', label: 'Contract of Care' },
    { key: 'doc-likes', label: 'Likes & Dislikes' },
    { key: 'doc-capacity', label: 'Mental Capacity' },
    { key: 'doc-charts', label: 'Daily Charts' },
    { key: 'risk', label: 'Risk Assessments' },
    { key: 'meds', label: 'Medication' },
    { key: 'respite', label: 'Respite' },
    { key: 'activity', label: 'Activity Log' },
    ...(su.handlesMoney ? [{ key: 'financial', label: 'Financial' }] : []),
    { key: 'documents', label: 'Documents' },
  ];

  // The active rail section's content.
  const renderRailSection = () => {
    switch (section) {
      case 'overview':
        // The file-complete checklist belongs here, not buried under Care
        // Plans: it answers 'is this person's paperwork in order', which is
        // the first thing anybody opening the record wants to know.
        return <>{renderOverviewGrid(false)}{renderDocumentsChecklist()}{renderOfficeNotes()}{renderDelete()}</>;
      case 'tasks':
        return renderTasks();
      case 'care':
        // The care plan itself and the Supported Living plan. The six documents
        // that used to pile up underneath it have their own rail rows now.
        return <>{renderCarePlan()}{renderSupportedLiving()}</>;
      case 'support-log':
        return renderSupportLog();
      case 'doc-service-plan':
        return (
          <>
            {renderServicePlan()}
            <Section title="Previous versions">
              <ServicePlanHistory serviceUser={su} />
            </Section>
          </>
        );
      case 'doc-one-page':
        return (
          <>
            {renderOnePageProfile()}
            <Section title="Previous versions">
              <RiskAssessmentHistory
                serviceUserId={su.id}
                type="ONE_PAGE_PROFILE"
                onOpen={(data, autoPrint) =>
                  printRiskAssessment(su, PROFILE_FORMS.ONE_PAGE_PROFILE, data, { autoPrint })}
              />
            </Section>
          </>
        );
      case 'doc-contract':
        return (
          <>
            {renderContractOfCare()}
            <Section title="Previous versions">
              {/* The contract's printout is built from the live rota and care
                  plan inside its own modal, so a snapshot is opened there
                  rather than rebuilt from a different set of numbers here. */}
              <p className="text-sm text-gray-600">
                Open the contract and choose <strong>Previous contracts</strong> to view or print an earlier version.
              </p>
              <button type="button" className="btn-secondary btn btn-sm mt-2" onClick={() => openContract('view')}>
                Open contract
              </button>
            </Section>
          </>
        );
      case 'doc-likes':
        return (
          <>
            {renderLikesDislikes()}
            <Section title="Previous versions">
              <LikesDislikesHistory serviceUser={su} />
            </Section>
          </>
        );
      case 'doc-capacity':
        return <MentalCapacitySection serviceUserId={su.id} canEdit={canEditDocs} />;
      case 'doc-charts':
        return <CareChartsSection serviceUserId={su.id} careCharts={su.careCharts} fluidTargetMl={su.fluidTargetMl} repositionHours={su.repositionHours} canEdit={canEditDocs} />;
      case 'risk':
        return renderRiskAssessments();
      case 'meds':
        return renderMedications();
      case 'respite':
        return renderRespite();
      case 'activity':
        return renderCallLogs();
      case 'financial':
        return renderFinancial();
      case 'documents':
        return renderUploadedDocs();
      default:
        return renderOverviewGrid(false);
    }
  };

  return (
    <div className="space-y-4">
      {outOfScope && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <span className="font-semibold">View only.</span>{' '}
          {su.site?.name
            ? <>This client is in the <span className="font-medium">{su.site.name}</span> site, which isn’t one of your assigned sites.</>
            : <>This client has no site assigned, so only org-wide staff can edit their records.</>}{' '}
          You can view everything here, but editing is disabled — the server won’t save changes to a client outside your sites. Ask an administrator to add this site to your access, or to assign the client to your site.
        </div>
      )}
      {/* Header */}
      <div>
        <button onClick={() => navigate('/service-users')} className="text-sm text-blue-600 hover:underline mb-2">← Service Users</button>
        <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-gray-200 p-4" style={siteTintStyle(su.site?.color)}>
          <div className="flex items-start gap-4">
            <Avatar photo={su.photo} firstName={su.firstName} lastName={su.lastName} size="lg" />
            <div>
            <h1 className="text-xl sm:text-2xl font-bold text-gray-900">{su.title ? `${su.title} ` : ''}{su.firstName} {su.lastName}</h1>
            <p className="text-sm text-gray-500">
              {su.preferredName && `“${su.preferredName}” · `}
              {su.dateOfBirth && `${differenceInYears(new Date(), new Date(su.dateOfBirth))} yrs · DOB ${format(new Date(su.dateOfBirth), 'dd MMM yyyy')}`}
              {su.nhsNumber && ` · NHS ${su.nhsNumber}`}
              {su.packageId && ` · Package ${su.packageId}`}
              {su.gender && ` · ${su.gender}`}
              {su.ethnicOrigin && ` · ${su.ethnicOrigin}`}
              {su.serviceStartDate && ` · Started ${format(new Date(su.serviceStartDate), 'dd MMM yyyy')}`}
            </p>
            <div className="flex flex-wrap items-center gap-2 mt-2">
              {su.site && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full text-white" style={{ backgroundColor: su.site.color }}>
                  📍 {su.site.name}
                </span>
              )}
              <span className="badge-blue badge">{visits.length || 1} visit{(visits.length || 1) > 1 ? 's' : ''}/day</span>
              {su.needsMedication && <span className="badge-red badge">Medication</span>}
              {su.needsMobility && <span className="badge-yellow badge">Mobility</span>}
              {su.needsPersonalCare && <span className="badge-purple badge">Personal Care</span>}
              <span className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full ${STATUS_META[su.status]?.className || STATUS_META.ACTIVE.className}`}>
                {su.status === 'HOSPITALISED' ? <HospitalIcon /> : STATUS_META[su.status]?.icon} {STATUS_META[su.status]?.label || su.status}
                {su.status !== 'ACTIVE' && su.statusUpdatedAt && (
                  <span className="opacity-75">· {format(new Date(su.statusUpdatedAt), 'd MMM yyyy')}</span>
                )}
              </span>
              {missingDocs.length === 0
                ? <span className="badge-green badge" title="All core care records in place">✓ File complete</span>
                : <span className="badge-red badge" title={`Missing: ${missingDocs.join(', ')}`}>⚠ {missingDocs.length} missing</span>}
              {activeRespite && (
                <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full bg-amber-100 text-amber-800">
                  🏖️ On respite · until {format(new Date(activeRespite.endAt), 'd MMM yyyy')}
                </span>
              )}
              {activeHospital && (
                <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full bg-red-100 text-red-800">
                  🏥 In hospital · until {format(new Date(activeHospital.endAt), 'd MMM, h:mm a')}
                </span>
              )}
            </div>
            </div>
          </div>
          <div className="flex items-start gap-2">
            {/* Layout switch — remembers the choice (presentation only). */}
            <div className="flex items-center gap-1">
              <button
                className={`px-2.5 py-1 rounded-full text-xs font-medium ${layout === 'rail' ? 'bg-blue-600 text-white' : 'bg-white border border-gray-200 text-gray-600'}`}
                onClick={() => setLayoutMode('rail')}
              >
                Rail
              </button>
              <button
                className={`px-2.5 py-1 rounded-full text-xs font-medium ${layout === 'classic' ? 'bg-blue-600 text-white' : 'bg-white border border-gray-200 text-gray-600'}`}
                onClick={() => setLayoutMode('classic')}
              >
                Classic
              </button>
            </div>
            <button className="btn-secondary btn" onClick={() => setGrabSheetOpen(true)}>🚑 Grab Sheet</button>
            {isManager && (
              <>
              <div className="relative">
                <select
                  value={pendingStatus ?? su.status}
                  onChange={(e) => {
                    const next = e.target.value as ServiceUserStatus;
                    if (next === su.status) { setPendingStatus(null); return; }
                    setPendingStatus(next);
                    setEffectiveAt(format(new Date(), "yyyy-MM-dd'T'HH:mm"));
                    // Default an expected return ~1 week out for a hospital admission.
                    if (next === 'HOSPITALISED') setHospitalReturn(format(addDays(new Date(), 7), "yyyy-MM-dd'T'HH:mm"));
                  }}
                  disabled={statusMut.isPending}
                  className="input"
                >
                  {Object.entries(STATUS_META).map(([value, meta]) => (
                    <option key={value} value={value}>{value === 'HOSPITALISED' ? '🔴 H' : meta.icon} {meta.label}</option>
                  ))}
                </select>
                {pendingStatus && (
                  <div className="absolute right-0 top-full mt-1 z-20 w-72 rounded-lg border border-gray-200 bg-white shadow-lg p-3 space-y-2 text-left">
                    <p className="text-sm font-medium text-gray-900">Change to {STATUS_META[pendingStatus]?.label || pendingStatus}</p>
                    <div>
                      <label className="label">Effective from</label>
                      <input type="datetime-local" value={effectiveAt} onChange={(e) => setEffectiveAt(e.target.value)} className="input" />
                    </div>
                    <p className="text-xs text-gray-500">Calls from this time onward show the new status. Defaults to now — back-date it if it happened earlier.</p>
                    {(pendingStatus === 'DISCHARGED' || pendingStatus === 'DECEASED') && (
                      <p className="text-xs text-amber-800 bg-amber-50 border border-amber-100 rounded px-2 py-1.5">
                        All of this client's visits from the effective time onward will be cancelled and removed from carers' rotas.
                      </p>
                    )}
                    {pendingStatus === 'HOSPITALISED' && (
                      <div>
                        <label className="label">Expected return (date &amp; time)</label>
                        <input type="datetime-local" value={hospitalReturn} min={effectiveAt} onChange={(e) => setHospitalReturn(e.target.value)} className="input" />
                        <p className="text-xs text-gray-500 mt-1">Visits from admission up to this date &amp; time are cancelled non-chargeable; anything after resumes. Set it before the first visit they’ll be back for (e.g. a bed call). Adjustable later.</p>
                      </div>
                    )}
                    <div className="flex justify-end gap-2 pt-1">
                      <button className="btn-secondary btn btn-sm" onClick={() => setPendingStatus(null)}>Cancel</button>
                      <button
                        className="btn-primary btn btn-sm"
                        disabled={statusMut.isPending || !effectiveAt || (pendingStatus === 'HOSPITALISED' && !hospitalReturn)}
                        onClick={() => statusMut.mutate(
                          {
                            status: pendingStatus,
                            effectiveAt: new Date(effectiveAt).toISOString(),
                            hospitalReturnDate: pendingStatus === 'HOSPITALISED' && hospitalReturn ? new Date(hospitalReturn).toISOString() : undefined,
                          },
                          { onSuccess: () => setPendingStatus(null) },
                        )}
                      >
                        {statusMut.isPending ? 'Applying…' : 'Apply'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <button className="btn-secondary btn" onClick={() => setFamilyAccessOpen(true)}>Family Access</button>
              <button className="btn-primary btn" onClick={() => navigate(`/service-users/${id}/edit`)}>Edit Details</button>
              </>
            )}
          </div>
        </div>
      </div>

      {isManager && activeHospital && (
        <HospitalBanner
          period={activeHospital}
          returning={statusMut.isPending}
          onMarkReturned={() => statusMut.mutate({ status: 'ACTIVE' as ServiceUserStatus, effectiveAt: new Date().toISOString() })}
        />
      )}

      {layout === 'classic' ? (
        // Classic — the original stacked layout, every section in order.
        <>
          {renderOverviewGrid(true)}
          {renderOfficeNotes()}
          {renderTasks()}
          {renderDocumentsChecklist()}
          {renderCarePlan()}
          {renderLikesDislikes()}
          {renderServicePlan()}
          {renderSupportedLiving()}
          {renderSupportLog()}
          {renderOnePageProfile()}
          {renderContractOfCare()}
          <MentalCapacitySection serviceUserId={su.id} canEdit={canEditDocs} />
          <CareChartsSection serviceUserId={su.id} careCharts={su.careCharts} fluidTargetMl={su.fluidTargetMl} repositionHours={su.repositionHours} canEdit={canEditDocs} />
          {renderRiskAssessments()}
          {renderMedications()}
          {renderCallLogs()}
          {renderFinancial()}
          {renderUploadedDocs()}
          {renderDelete()}
        </>
      ) : (
        // Rail — master-detail: left nav rail, one section at a time on the right.
        <div className="lg:flex lg:gap-5 lg:items-start">
          <nav className="hidden lg:flex flex-col gap-1 w-48 shrink-0 lg:sticky lg:top-0 self-start card p-2">
            {RAIL.map((it) => (
              <button
                key={it.key}
                onClick={() => setSection(it.key)}
                className={`flex items-center px-3 py-2 rounded-lg text-sm font-medium text-left transition-colors ${section === it.key ? 'bg-blue-600 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-100'}`}
              >
                {it.label}
              </button>
            ))}
          </nav>
          <div className="flex-1 min-w-0 space-y-5">
            <div className="lg:hidden flex gap-1 overflow-x-auto no-scrollbar pb-1">
              {RAIL.map((it) => (
                <button
                  key={it.key}
                  onClick={() => setSection(it.key)}
                  className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-sm font-medium ${section === it.key ? 'bg-blue-600 text-white' : 'bg-white border border-gray-200 text-gray-600'}`}
                >
                  {it.label}
                </button>
              ))}
            </div>
            {renderRailSection()}
          </div>
        </div>
      )}

      {carePlanOpen && <CarePlanModal serviceUser={su} startEdit={carePlanMode === 'edit'} startNew={carePlanMode === 'new'} onClose={() => setCarePlanOpen(false)} />}
      {contractOpen && <ContractOfCareModal serviceUser={su} startEdit={contractMode === 'edit'} startNew={contractMode === 'new'} onClose={() => setContractOpen(false)} />}
      {slPlanOpen && <SupportedLivingPlanModal serviceUser={su} startEdit={slPlanMode === 'edit'} startNew={slPlanMode === 'new'} onClose={() => setSlPlanOpen(false)} />}
      {likesDislikesOpen && <LikesDislikesModal serviceUser={su} startEdit={likesDislikesMode === 'edit'} startNew={likesDislikesMode === 'new'} onClose={() => setLikesDislikesOpen(false)} />}
      {servicePlanOpen && <PersonalServicePlanModal serviceUser={su} startEdit={servicePlanMode === 'edit'} startNew={servicePlanMode === 'new'} onClose={() => setServicePlanOpen(false)} />}
      {raType && FORM_BY_TYPE[raType] && <RiskAssessmentModal serviceUser={su} form={FORM_BY_TYPE[raType]} startEdit={raMode === 'edit'} startNew={raMode === 'new'} onClose={() => setRaType(null)} />}
      {emarOpen && <EmarModal serviceUser={su} onClose={() => setEmarOpen(false)} />}
      {marChartOpen && <MarChartModal serviceUser={su} onClose={() => setMarChartOpen(false)} />}
      {logsOpen && <CallLogsModal serviceUser={su} onClose={() => setLogsOpen(false)} />}
      {familyAccessOpen && <FamilyAccessModal serviceUser={su} onClose={() => setFamilyAccessOpen(false)} />}
      {grabSheetOpen && <EmergencyGrabSheetModal serviceUser={su} canManage={isManager} onClose={() => setGrabSheetOpen(false)} />}
    </div>
  );
}

// Client's money ledger. Shown on the detail page only when we manage this
// client's money (su.handlesMoney). Managers can add and delete transactions
// and attach receipts; everyone sees the running balance, receipts and
// signatures. The balances + table live in a .report-printable region so the
// Print button prints just this ledger (with the company letterhead) via the
// app's existing DOM-print CSS.
const gbp = (n: number | null | undefined) =>
  (typeof n === 'number' ? n : 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function TxnSignature({ signature, unableToSign, unableReason }: { signature?: string | null; unableToSign?: boolean; unableReason?: string | null }) {
  if (unableToSign) {
    return <span className="text-xs text-gray-500 italic">Unable to sign{unableReason ? ` — ${unableReason}` : ''}</span>;
  }
  const parsed = parseSignature(signature);
  if (parsed.kind === 'drawn') {
    return <img src={parsed.dataUrl} alt="signature" className="h-8 max-w-[120px] object-contain" />;
  }
  if (parsed.kind === 'esign' || parsed.kind === 'text') {
    return <span className="text-sm text-gray-800" style={{ fontFamily: "'Caveat', 'Segoe Script', cursive" }}>{parsed.name}</span>;
  }
  return <span className="text-gray-300">—</span>;
}

function FinancialRecord({ serviceUserId, canManage }: { serviceUserId: string; canManage: boolean }) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [description, setDescription] = useState('');
  const [amountIn, setAmountIn] = useState('');
  const [amountOut, setAmountOut] = useState('');
  const [date, setDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  // Which row the office is correcting, and its working copy.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [draft, setDraft] = useState({ date: '', description: '', amountIn: '', amountOut: '' });

  const { data: ledger, isLoading } = useQuery({
    queryKey: ['finance', serviceUserId],
    queryFn: () => financeApi.list(serviceUserId),
    enabled: !!serviceUserId,
  });

  const resetForm = () => { setDescription(''); setAmountIn(''); setAmountOut(''); setDate(format(new Date(), 'yyyy-MM-dd')); };

  const createMut = useMutation({
    mutationFn: () => financeApi.create({
      serviceUserId,
      description: description.trim(),
      amountIn: amountIn.trim() ? Number(amountIn) : undefined,
      amountOut: amountOut.trim() ? Number(amountOut) : undefined,
      date: date ? new Date(date).toISOString() : undefined,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['finance', serviceUserId] });
      resetForm();
      setAdding(false);
    },
  });

  // Inline correction of one row. Only the figures, the description and the
  // date are editable - the carer, receipt and client signature are evidence
  // of what actually happened and stay as recorded.
  const startEdit = (t: FinancialTransaction) => {
    setEditingId(t.id);
    setEditError(null);
    setDraft({
      date: t.date ? format(new Date(t.date), 'yyyy-MM-dd') : '',
      description: t.description ?? '',
      amountIn: t.amountIn ? String(t.amountIn) : '',
      amountOut: t.amountOut ? String(t.amountOut) : '',
    });
  };

  const updateMut = useMutation({
    mutationFn: (txnId: string) => financeApi.update(txnId, {
      description: draft.description.trim(),
      amountIn: draft.amountIn.trim() ? Number(draft.amountIn) : 0,
      amountOut: draft.amountOut.trim() ? Number(draft.amountOut) : 0,
      date: draft.date ? new Date(draft.date).toISOString() : undefined,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['finance', serviceUserId] });
      setEditingId(null);
      setEditError(null);
    },
    onError: (e: unknown) => {
      const msg = (e as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setEditError(msg || 'Could not save the correction.');
    },
  });

  const removeMut = useMutation({
    mutationFn: (txnId: string) => financeApi.remove(txnId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finance', serviceUserId] }),
  });

  const viewReceipt = async (txnId: string) => {
    try {
      const url = await financeApi.receiptUrl(txnId);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch { /* the link fetch failed — nothing to open */ }
  };

  const txns = ledger?.transactions ?? [];

  return (
    <Section
      title="Financial Record"
      action={
        <div className="flex items-center gap-2 no-print">
          {canManage && (
            <button className="btn-secondary btn btn-sm" onClick={() => setAdding((v) => !v)}>
              {adding ? 'Close' : 'Add transaction'}
            </button>
          )}
          <button className="btn-secondary btn btn-sm" onClick={printPage}>Print</button>
        </div>
      }
    >
      {canManage && adding && (
        <div className="no-print rounded-lg border border-gray-200 bg-gray-50/60 p-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="label">Description *</label>
              <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Cash withdrawal, shopping" />
            </div>
            <div>
              <label className="label">Money in (£)</label>
              <input type="number" step={0.01} min={0} className="input" value={amountIn} onChange={(e) => setAmountIn(e.target.value)} placeholder="0.00" />
            </div>
            <div>
              <label className="label">Money out (£)</label>
              <input type="number" step={0.01} min={0} className="input" value={amountOut} onChange={(e) => setAmountOut(e.target.value)} placeholder="0.00" />
            </div>
            <div>
              <label className="label">Date</label>
              <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-secondary btn btn-sm" onClick={() => { setAdding(false); resetForm(); }}>Cancel</button>
            <button
              className="btn-primary btn btn-sm"
              disabled={!description.trim() || (!amountIn.trim() && !amountOut.trim()) || createMut.isPending}
              onClick={() => createMut.mutate()}
            >
              {createMut.isPending ? 'Saving…' : 'Add transaction'}
            </button>
          </div>
        </div>
      )}

      <div className="report-printable">
        {/* Company letterhead + title — only on the printout */}
        <div className="hidden print:block mb-4">
          <PrintBrandingHeader />
          <div className="text-base font-bold text-gray-900">
            Financial Record — {ledger?.clientName || ''}
          </div>
        </div>

        <div className="flex flex-wrap gap-x-8 gap-y-2 mb-3">
          <div>
            <p className="text-xs text-gray-500">Current balance</p>
            <p className="text-lg font-semibold text-gray-900 tabular-nums">£{gbp(ledger?.currentBalance)}</p>
          </div>
          <div>
            <p className="text-xs text-gray-500">Opening balance</p>
            <p className="text-lg font-semibold text-gray-700 tabular-nums">£{gbp(ledger?.openingBalance)}</p>
          </div>
        </div>

        {isLoading ? (
          <p className="text-sm text-gray-400">Loading transactions…</p>
        ) : txns.length === 0 ? (
          <p className="text-sm text-gray-400">No transactions recorded yet.</p>
        ) : (
          <>
          {editError && (
            <p className="mb-2 text-sm text-red-600 no-print">{editError}</p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-gray-50">
                  <th className="text-left p-2 border font-medium text-gray-600">Date</th>
                  <th className="text-left p-2 border font-medium text-gray-600">Description</th>
                  <th className="text-left p-2 border font-medium text-gray-600">Carer</th>
                  <th className="text-right p-2 border font-medium text-gray-600">Money in (£)</th>
                  <th className="text-right p-2 border font-medium text-gray-600">Money out (£)</th>
                  <th className="text-right p-2 border font-medium text-gray-600">Balance (£)</th>
                  <th className="text-left p-2 border font-medium text-gray-600">Receipt</th>
                  <th className="text-left p-2 border font-medium text-gray-600">Signature</th>
                  {canManage && <th className="p-2 border font-medium text-gray-600 no-print" />}
                </tr>
              </thead>
              <tbody>
                {txns.map((t) => {
                  const editing = editingId === t.id;
                  return (
                  <tr key={t.id} className={editing ? 'bg-blue-50' : undefined}>
                    <td className="p-2 border text-gray-700 whitespace-nowrap">
                      {editing
                        ? <input type="date" className="input input-sm w-36" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
                        : (t.date ? format(new Date(t.date), 'dd MMM yyyy') : '—')}
                    </td>
                    <td className="p-2 border text-gray-800">
                      {editing ? (
                        <input className="input input-sm w-full" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
                      ) : (
                        <>
                          {t.description}
                          {t.editedAt && (
                            <span className="block text-xs text-amber-700 no-print">
                              Corrected{t.editedByName ? ` by ${t.editedByName}` : ''} on {format(new Date(t.editedAt), 'dd MMM yyyy')}
                            </span>
                          )}
                        </>
                      )}
                    </td>
                    <td className="p-2 border text-gray-600 whitespace-nowrap">{t.carerName || '—'}</td>
                    <td className="p-2 border text-right tabular-nums text-green-700">
                      {editing
                        ? <input type="number" step="0.01" min="0" className="input input-sm w-24 text-right" value={draft.amountIn} onChange={(e) => setDraft({ ...draft, amountIn: e.target.value, amountOut: e.target.value ? '' : draft.amountOut })} />
                        : (t.amountIn ? gbp(t.amountIn) : '')}
                    </td>
                    <td className="p-2 border text-right tabular-nums text-red-700">
                      {editing
                        ? <input type="number" step="0.01" min="0" className="input input-sm w-24 text-right" value={draft.amountOut} onChange={(e) => setDraft({ ...draft, amountOut: e.target.value, amountIn: e.target.value ? '' : draft.amountIn })} />
                        : (t.amountOut ? gbp(t.amountOut) : '')}
                    </td>
                    <td className="p-2 border text-right tabular-nums font-medium text-gray-900">{gbp(t.balance)}</td>
                    <td className="p-2 border">
                      {t.hasReceipt
                        ? <button className="text-blue-600 hover:underline" onClick={() => viewReceipt(t.id)}>View</button>
                        : <span className="text-gray-300">—</span>}
                    </td>
                    <td className="p-2 border">
                      <TxnSignature signature={t.clientSignature} unableToSign={t.unableToSign} unableReason={t.unableReason} />
                    </td>
                    {canManage && (
                      <td className="p-2 border text-center no-print whitespace-nowrap">
                        {editing ? (
                          <span className="inline-flex gap-1">
                            <button
                              className="btn btn-sm btn-primary"
                              disabled={updateMut.isPending}
                              onClick={() => updateMut.mutate(t.id)}
                            >
                              {updateMut.isPending ? 'Saving…' : 'Save'}
                            </button>
                            <button className="btn btn-sm btn-secondary" onClick={() => { setEditingId(null); setEditError(null); }}>
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <span className="inline-flex gap-2">
                            <button
                              className="text-blue-600 hover:text-blue-700"
                              title="Correct this transaction"
                              aria-label="Correct this transaction"
                              onClick={() => startEdit(t)}
                            >
                              ✏️
                            </button>
                            <button
                              className="text-red-600 hover:text-red-700 text-lg leading-none"
                              title="Delete transaction"
                              aria-label="Delete transaction"
                              disabled={removeMut.isPending}
                              onClick={() => {
                                if (window.confirm('Delete this transaction? This cannot be undone.')) removeMut.mutate(t.id);
                              }}
                            >
                              🗑
                            </button>
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>
    </Section>
  );
}

// Shown while a client is in hospital: summarises the admission and lets the
// office extend/shorten the expected return date (restoring or cancelling the
// affected visits) or mark them returned now.
function HospitalBanner({ period, onMarkReturned, returning }: { period: RespitePeriod; onMarkReturned: () => void; returning: boolean }) {
  const qc = useQueryClient();
  // datetime-local works in local time; convert the stored (UTC) endAt for display.
  const localEnd = format(new Date(period.endAt), "yyyy-MM-dd'T'HH:mm");
  const [ret, setRet] = useState(localEnd);
  const updateMut = useMutation({
    mutationFn: () => respiteApi.update(period.id, { endAt: new Date(ret).toISOString() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['respite', period.serviceUserId] });
      qc.invalidateQueries({ queryKey: ['shifts'] });
    },
  });
  const changed = ret !== localEnd;
  return (
    <div className="rounded-xl border border-red-200 bg-red-50 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-semibold text-red-900">🏥 In hospital</p>
          <p className="text-sm text-red-800">
            Since {format(new Date(period.startAt), 'd MMM yyyy')} · {period.cancelledCount} visit{period.cancelledCount !== 1 ? 's' : ''} cancelled (non-chargeable). Expected back {format(new Date(period.endAt), 'd MMM yyyy, h:mm a')}.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="label">Expected return</label>
            <input type="datetime-local" value={ret} min={format(new Date(period.startAt), "yyyy-MM-dd'T'HH:mm")} onChange={(e) => setRet(e.target.value)} className="input" />
          </div>
          <button className="btn-secondary btn" disabled={!changed || updateMut.isPending} onClick={() => updateMut.mutate()}>
            {updateMut.isPending ? 'Saving…' : 'Update return date'}
          </button>
          <button className="btn-primary btn" disabled={returning} onClick={onMarkReturned}>
            {returning ? 'Applying…' : 'Mark returned now'}
          </button>
        </div>
      </div>
    </div>
  );
}

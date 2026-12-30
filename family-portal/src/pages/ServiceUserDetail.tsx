import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { format, isToday } from 'date-fns';
import Layout from '../components/Layout';
import { serviceUsersApi } from '../api/serviceUsers';
import { carePlansApi } from '../api/carePlans';
import { callLogsApi } from '../api/callLogs';
import { medicationsApi } from '../api/medications';
import { sharedDocumentsApi } from '../api/sharedDocuments';

type Tab = 'info' | 'care' | 'logs' | 'emar' | 'docs';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
const SLOTS = [
  { key: 'morning', label: 'Morning' }, { key: 'lunch', label: 'Lunch' },
  { key: 'tea', label: 'Tea' }, { key: 'bed', label: 'Bed' },
] as const;

const STATUS_LABEL: Record<string, string> = {
  GIVEN: 'Administered', REFUSED: 'Refused', MISSED: 'Absent', NOT_NEEDED: 'Not Required', SELF_ADMIN: 'Self-admin',
};
const STATUS_COLOR: Record<string, string> = {
  GIVEN: 'text-green-700 bg-green-100', REFUSED: 'text-amber-700 bg-amber-100', MISSED: 'text-red-700 bg-red-100',
  NOT_NEEDED: 'text-gray-600 bg-gray-100', SELF_ADMIN: 'text-blue-700 bg-blue-100',
};

function Field({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div>
      <p className="text-xs font-medium text-gray-400">{label}</p>
      <p className="text-sm text-gray-800">{value}</p>
    </div>
  );
}

export default function ServiceUserDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('info');

  const { data: su, isLoading, isError } = useQuery({
    queryKey: ['service-user', id],
    queryFn: () => serviceUsersApi.get(id!),
    enabled: !!id,
  });

  const { data: carePlan } = useQuery({
    queryKey: ['care-plan', id],
    queryFn: () => carePlansApi.get(id!),
    enabled: !!id && tab === 'care',
  });

  const { data: logs = [] } = useQuery({
    queryKey: ['call-logs', id],
    queryFn: () => callLogsApi.list(id!),
    // Also needed by the "Today" summary on the Info (home) tab.
    enabled: !!id && (tab === 'logs' || tab === 'info'),
  });

  // Only while the tab is open, and never kept: these are care documents
  // about a relative, read on a shared family device.
  //
  // retry: false so a backend that cannot answer falls through to the empty
  // state once rather than retrying behind the scenes.
  const { data: sharedDocs, isLoading: docsLoading } = useQuery({
    queryKey: ['shared-documents', id],
    queryFn: () => sharedDocumentsApi.list(id!),
    enabled: !!id && tab === 'docs',
    gcTime: 0,
    retry: false,
  });

  const { data: medications = [] } = useQuery({
    queryKey: ['medications', id],
    queryFn: () => medicationsApi.list(id!),
    enabled: !!id && tab === 'emar',
  });

  const { data: administrations = [] } = useQuery({
    queryKey: ['med-admin', id, 'recent'],
    queryFn: () => medicationsApi.administrations(id!, format(new Date(Date.now() - 30 * 86400000), 'yyyy-MM-dd'), format(new Date(), 'yyyy-MM-dd')),
    // Also needed by the "Today" summary on the Info (home) tab.
    enabled: !!id && (tab === 'emar' || tab === 'info'),
  });

  if (isLoading) {
    return (
      <Layout title="Client Details">
        <p className="text-center text-gray-400 py-8">Loading…</p>
      </Layout>
    );
  }

  if (isError || !su) {
    return (
      <Layout title="Client Details">
        <div className="text-center py-8">
          <p className="text-sm text-gray-400 mb-3">You don't have access to view this person.</p>
          <button onClick={() => navigate('/')} className="text-sm text-blue-600 font-medium">← Back</button>
        </div>
      </Layout>
    );
  }

  let schedule: Partial<Record<string, Partial<Record<string, string>>>> = {};
  try { schedule = carePlan?.schedule ? JSON.parse(carePlan.schedule) : {}; } catch { schedule = {}; }

  // "Today" summary for the home (Info) tab — earliest first, like a day timeline.
  const todayLogs = logs
    .filter((l) => isToday(new Date(l.createdAt)))
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  const todayAdmins = administrations
    .filter((a) => isToday(new Date(a.scheduledFor)))
    .sort((a, b) => new Date(a.scheduledFor).getTime() - new Date(b.scheduledFor).getTime());

  async function openSharedDoc(docId: string) {
    // Open the tab synchronously, inside the tap, or a pop-up blocker kills it
    // the moment we await the signed link. Passing 'noopener' makes
    // window.open return null, so the opener is cleared by hand instead.
    const win = window.open('', '_blank');
    if (win) win.opener = null;
    try {
      const url = await sharedDocumentsApi.downloadUrl(docId);
      if (win) win.location.href = url;
      else window.open(url, '_blank');
    } catch {
      win?.close();
      alert('Could not open that document. Check your connection and try again.');
    }
  }

  // Carer-app-style bottom navigation, in the requested order.
  const navItems: { key: Tab; label: string; icon: string }[] = [
    { key: 'info', label: 'Today', icon: '📅' },
    { key: 'emar', label: 'eMAR', icon: '💊' },
    { key: 'care', label: 'Care Plan', icon: '📋' },
    { key: 'logs', label: 'Logs', icon: '🕑' },
    // 'Docs', not 'Documents': this is a five-item bottom nav and the full
    // word runs to the edge of a 320px phone. The panel says it in full.
    { key: 'docs', label: 'Docs', icon: '📄' },
  ];

  return (
    <Layout title={`${su.firstName} ${su.lastName}`}>
      <div className="space-y-4 pb-24">
        <button onClick={() => navigate('/')} className="text-sm text-blue-600 font-medium">← Your Family</button>

        {tab === 'info' && (
          <div className="flex flex-col gap-4">
          <div className="order-2 bg-white rounded-2xl p-4 shadow-sm border border-gray-200 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-gray-800 text-sm">Today</h3>
              <span className="text-xs text-gray-400">{format(new Date(), 'EEE dd MMM')}</span>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-medium text-gray-400">Visit Logs</p>
              {todayLogs.length === 0 ? (
                <p className="text-sm text-gray-400">No visit logs yet today</p>
              ) : (
                todayLogs.map((log) => (
                  <div key={log.id} className="border border-gray-100 rounded-lg p-2.5">
                    <div className="flex items-center justify-between text-xs text-gray-500 mb-0.5">
                      <span className="font-medium text-gray-700">{log.user ? `${log.user.firstName} ${log.user.lastName}` : 'Carer'}</span>
                      <span>{format(new Date(log.createdAt), 'h:mm a')}</span>
                    </div>
                    <p className="text-sm text-gray-800 whitespace-pre-wrap">{log.note}</p>
                  </div>
                ))
              )}
            </div>

            {su.needsMedication && (
              <div className="space-y-2 pt-1">
                <p className="text-xs font-medium text-gray-400">Medication (eMAR)</p>
                {todayAdmins.length === 0 ? (
                  <p className="text-sm text-gray-400">No medication recorded yet today</p>
                ) : (
                  todayAdmins.map((a) => (
                    <div key={a.id} className="flex items-center justify-between border-b border-gray-100 pb-2 last:border-0">
                      <div>
                        <p className="text-sm font-medium text-gray-800">{a.medication?.name}</p>
                        <p className="text-xs text-gray-400">
                          {format(new Date(a.scheduledFor), 'h:mm a')}{a.user ? ` · ${a.user.firstName} ${a.user.lastName}` : ''}
                        </p>
                      </div>
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${STATUS_COLOR[a.status]}`}>{STATUS_LABEL[a.status]}</span>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="order-1 bg-white rounded-2xl p-4 shadow-sm border border-gray-200 space-y-3">
            <p className="text-lg font-semibold text-gray-900">{su.firstName} {su.lastName}</p>
            <Field label="Date of Birth" value={su.dateOfBirth ? format(new Date(su.dateOfBirth), 'dd MMM yyyy') : undefined} />
            <Field label="NHS Number" value={su.nhsNumber} />
            <Field label="Address" value={su.address ? `${su.address}${su.postcode ? `, ${su.postcode}` : ''}` : undefined} />
            <Field label="Phone" value={su.phone} />
            <Field label="Site" value={su.site?.name} />
            <div className="grid grid-cols-2 gap-3">
              <Field label="Emergency Contact" value={su.emergencyContactName} />
              <Field label="Relation" value={su.emergencyContactRelation} />
            </div>
            <Field label="Emergency Phone" value={su.emergencyContactPhone} />
            <Field label="GP" value={[su.gpName, su.gpPractice].filter(Boolean).join(' · ') || undefined} />
            <Field label="GP Phone" value={su.gpPhone} />
            <Field label="Pharmacy" value={su.pharmacyName} />
            <Field label="Pharmacy Phone" value={su.pharmacyPhone} />
            <div className="flex flex-wrap gap-2 pt-1">
              {su.needsMedication && <span className="text-xs font-semibold bg-purple-100 text-purple-700 px-2 py-1 rounded-full">Medication</span>}
              {su.needsMobility && <span className="text-xs font-semibold bg-blue-100 text-blue-700 px-2 py-1 rounded-full">Mobility Support</span>}
              {su.needsPersonalCare && <span className="text-xs font-semibold bg-pink-100 text-pink-700 px-2 py-1 rounded-full">Personal Care</span>}
            </div>
            <Field label="Care Notes" value={su.careNotes} />
          </div>
          </div>
        )}

        {tab === 'care' && (
          <div className="space-y-4">
            {!carePlan ? (
              <p className="text-center text-gray-400 py-8 text-sm">No care plan recorded yet</p>
            ) : (
              <>
                <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200 overflow-x-auto">
                  <h3 className="font-semibold text-gray-800 text-sm mb-2">Weekly Visit Profile</h3>
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-gray-50">
                        <th className="text-left p-1.5 border font-medium text-gray-500">Day</th>
                        {SLOTS.map((s) => <th key={s.key} className="text-left p-1.5 border font-medium text-gray-500">{s.label}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {DAYS.map((day) => (
                        <tr key={day}>
                          <td className="p-1.5 border font-medium text-gray-700">{day.slice(0, 3)}</td>
                          {SLOTS.map((s) => (
                            <td key={s.key} className="p-1.5 border text-gray-700">{schedule[day]?.[s.key] || '—'}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200 space-y-3">
                  <h3 className="font-semibold text-gray-800 text-sm">Tasks Required</h3>
                  <Field label="Morning" value={carePlan.tasksMorning} />
                  <Field label="Lunch" value={carePlan.tasksLunch} />
                  <Field label="Tea" value={carePlan.tasksTea} />
                  <Field label="Bed" value={carePlan.tasksBed} />
                  <Field label="Number of Carers" value={carePlan.numberOfCarers} />
                  <Field label="Care Package Info" value={carePlan.carePackageInfo} />
                  <Field label="Other Notes" value={carePlan.otherNotes} />
                  {carePlan.reviewDate && (
                    <Field label="Review Date" value={format(new Date(carePlan.reviewDate), 'dd MMM yyyy')} />
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'logs' && (
          <div className="space-y-3">
            {logs.length === 0 ? (
              <p className="text-center text-gray-400 py-8 text-sm">No daily logs yet</p>
            ) : (
              logs.map((log) => (
                <div key={log.id} className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
                  <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
                    <span className="font-medium text-gray-700">{log.user ? `${log.user.firstName} ${log.user.lastName}` : 'Carer'}</span>
                    <span>{format(new Date(log.createdAt), 'EEE dd MMM, h:mm a')}</span>
                  </div>
                  <p className="text-sm text-gray-800 whitespace-pre-wrap">{log.note}</p>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'emar' && (
          <div className="space-y-4">
            <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
              <h3 className="font-semibold text-gray-800 text-sm mb-2">Active Medications</h3>
              {medications.length === 0 ? (
                <p className="text-sm text-gray-400">No active medications</p>
              ) : (
                <div className="space-y-2">
                  {medications.map((m) => (
                    <div key={m.id} className="border border-gray-100 rounded-lg p-2.5">
                      <p className="text-sm font-medium text-gray-800">{m.name}{m.dose ? ` · ${m.dose}` : ''}</p>
                      <p className="text-xs text-gray-500">{m.route || 'Oral'}{m.instructions ? ` · ${m.instructions}` : ''}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
              <h3 className="font-semibold text-gray-800 text-sm mb-2">Recent Administration (last 30 days)</h3>
              {administrations.length === 0 ? (
                <p className="text-sm text-gray-400">No records yet</p>
              ) : (
                <div className="space-y-2">
                  {administrations.map((a) => (
                    <div key={a.id} className="flex items-center justify-between border-b border-gray-100 pb-2 last:border-0">
                      <div>
                        <p className="text-sm font-medium text-gray-800">{a.medication?.name}</p>
                        <p className="text-xs text-gray-400">
                          {format(new Date(a.scheduledFor), 'dd MMM, h:mm a')}
                          {a.user && ` · ${a.user.firstName} ${a.user.lastName}`}
                        </p>
                      </div>
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${STATUS_COLOR[a.status]}`}>{STATUS_LABEL[a.status]}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'docs' && (
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-200">
            <h3 className="font-semibold text-gray-800 text-sm mb-2">Shared documents</h3>
            {docsLoading ? (
              <p className="text-sm text-gray-400">Loading…</p>
            ) : !sharedDocs?.length ? (
              <p className="text-sm text-gray-400">The office has not shared any documents yet.</p>
            ) : (
              <div className="space-y-2">
                {sharedDocs.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => openSharedDoc(d.id)}
                    className="w-full text-left border border-gray-100 rounded-lg p-2.5 active:bg-gray-50"
                  >
                    <p className="text-sm font-medium text-gray-800 break-all">{d.fileName}</p>
                    <p className="text-xs text-gray-500">
                      {d.category || 'Uncategorised'} · {format(new Date(d.createdAt), 'd MMM yyyy')}
                    </p>
                  </button>
                ))}
              </div>
            )}
            <p className="text-xs text-gray-400 mt-3">
              Documents open in a new tab and are not saved on this device.
            </p>
          </div>
        )}
      </div>

      <nav className="fixed bottom-0 left-0 right-0 max-w-md mx-auto bg-white border-t border-gray-200 flex pb-[env(safe-area-inset-bottom)] z-20">
        {navItems.map((item) => (
          <button
            key={item.key}
            onClick={() => setTab(item.key)}
            className={`flex-1 flex flex-col items-center gap-0.5 py-2.5 text-xs font-medium ${
              tab === item.key ? 'text-blue-600' : 'text-gray-400'
            }`}
          >
            <span className="text-xl leading-none">{item.icon}</span>
            {item.label}
          </button>
        ))}
      </nav>
    </Layout>
  );
}

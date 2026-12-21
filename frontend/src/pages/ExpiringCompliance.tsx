import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { format } from 'date-fns';
import { reportsApi, ComplianceRow } from '../api/reports';

// The rows behind the dashboard's "DBS / training expiring" tile.
//
// The tile used to drop you on the whole staff list, which left you to work
// out which people it meant. The backend builds this list and the tile's
// number from the same function (expiringComplianceRows), so the row count
// here always equals the number you clicked.
function dueLabel(daysLeft: number) {
  if (daysLeft < 0) return { text: `Expired ${Math.abs(daysLeft)} ${Math.abs(daysLeft) === 1 ? 'day' : 'days'} ago`, tone: 'bg-red-100 text-red-700' };
  if (daysLeft === 0) return { text: 'Expires today', tone: 'bg-red-100 text-red-700' };
  if (daysLeft <= 7) return { text: `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left`, tone: 'bg-amber-100 text-amber-800' };
  return { text: `${daysLeft} days left`, tone: 'bg-gray-100 text-gray-600' };
}

export default function ExpiringCompliance() {
  const navigate = useNavigate();
  const { data: rows = [], isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['expiring-compliance'],
    queryFn: reportsApi.expiringCompliance,
  });

  const expired = rows.filter((r) => r.daysLeft < 0).length;

  // Group by staff member, keeping the most urgent person first — one carer
  // with eight courses due is a single conversation, not eight.
  const groups = useMemo(() => {
    const byStaff = new Map<string, { userId: string; staffName: string; items: ComplianceRow[] }>();
    for (const r of rows) {
      const g = byStaff.get(r.userId) ?? { userId: r.userId, staffName: r.staffName, items: [] };
      g.items.push(r);
      byStaff.set(r.userId, g);
    }
    return [...byStaff.values()];
  }, [rows]);

  return (
    <div className="space-y-5">
      <div>
        <button onClick={() => navigate('/')} className="text-sm text-blue-600 hover:underline mb-2">← Dashboard</button>
        <h1 className="text-2xl font-bold text-gray-900">Expiring compliance</h1>
        <p className="text-sm text-gray-500">
          Training that has lapsed or expires within 30 days, plus staff important dates falling due.
          {rows.length > 0 && <> {rows.length} item{rows.length === 1 ? '' : 's'} across {groups.length} staff member{groups.length === 1 ? '' : 's'}{expired > 0 && <span className="text-red-600 font-medium"> · {expired} already expired</span>}.</>}
        </p>
        <p className="text-xs text-gray-400 mt-1">
          A DBS over three years old is not counted here — see the DBS Register for renewals.
        </p>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-8"><div className="animate-spin h-8 w-8 border-b-2 border-blue-600 rounded-full" /></div>
      ) : isError ? (
        <div className="card text-center py-12">
          <p className="text-4xl mb-3">⚠️</p>
          <p className="text-gray-700 font-medium">Couldn't load the list.</p>
          <p className="text-sm text-gray-500 mt-1 mb-4">
            This is not an all-clear — the dashboard tile still has the count.
          </p>
          <button onClick={() => refetch()} disabled={isFetching} className="btn btn-secondary">
            {isFetching ? 'Trying…' : 'Try again'}
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="card text-center py-16 text-gray-400">
          <p className="text-5xl mb-3">✅</p>
          <p className="text-gray-600 font-medium">Nothing expiring in the next 30 days.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <div key={g.userId} className="card p-0 overflow-hidden">
              <button
                onClick={() => navigate(`/users/${g.userId}`)}
                className="w-full flex items-center justify-between gap-3 px-4 py-3 bg-gray-50 border-b hover:bg-gray-100 text-left"
              >
                <span className="font-medium text-gray-900">{g.staffName}</span>
                <span className="text-sm text-gray-500">
                  {g.items.length} item{g.items.length === 1 ? '' : 's'} · open staff file →
                </span>
              </button>
              <table className="w-full text-sm">
                <thead className="border-b">
                  <tr>
                    <th className="text-left px-4 py-2 font-medium text-gray-600">What</th>
                    <th className="text-left px-4 py-2 font-medium text-gray-600">Type</th>
                    <th className="text-left px-4 py-2 font-medium text-gray-600">Date</th>
                    <th className="text-left px-4 py-2 font-medium text-gray-600">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {g.items.map((r) => {
                    const due = dueLabel(r.daysLeft);
                    return (
                      <tr key={r.id} className="hover:bg-gray-50">
                        <td className="px-4 py-2.5 text-gray-900">{r.item}</td>
                        <td className="px-4 py-2.5 text-gray-500">{r.kind === 'TRAINING' ? 'Training' : 'Important date'}</td>
                        <td className="px-4 py-2.5 text-gray-600">{format(new Date(r.date), 'dd MMM yyyy')}</td>
                        <td className="px-4 py-2.5">
                          <span className={`inline-flex px-2 py-0.5 rounded text-xs font-medium ${due.tone}`}>{due.text}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

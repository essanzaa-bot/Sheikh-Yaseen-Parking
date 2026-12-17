import React, { useCallback, useEffect, useState } from 'react';
import { History, KeyRound } from 'lucide-react';
import type { AuthUser, EntryModificationRecord, LoginHistoryRecord } from '../../types/parking';
import { fetchStaffActivityLogs } from '../../services/api';
import { subscribeRealtimeEvents } from '../../services/realtime';
import { formatPkr, formatPktDate, formatPktShortTime } from '../../utils/pktTime';

interface StaffActivityViewProps {
  user: AuthUser;
}

export const StaffActivityView: React.FC<StaffActivityViewProps> = ({ user }) => {
  const [modifications, setModifications] = useState<EntryModificationRecord[]>([]);
  const [loginHistory, setLoginHistory] = useState<LoginHistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const deptLabel =
    user.department === 'both' ? 'All Vehicles' : user.department === 'motorcycle' ? 'Motorcycle' : 'Car';
  const showFinancial = user.permissions.viewFinancialReports;

  const loadLogs = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const res = await fetchStaffActivityLogs();
      setModifications(res.modifications);
      setLoginHistory(res.loginHistory);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Failed to load department activity logs.');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLogs(false);
  }, [loadLogs]);

  useEffect(() => {
    return subscribeRealtimeEvents((evt) => {
      if (
        evt.type === 'entry_updated' ||
        evt.type === 'entry_deleted' ||
        evt.type === 'staff_updated' ||
        evt.type === 'permissions_updated'
      ) {
        void loadLogs(true);
      }
    });
  }, [loadLogs]);

  return (
    <main className="max-w-6xl w-full mx-auto px-6 py-8 space-y-6">
      <div>
        <div className="text-xs font-semibold uppercase tracking-wider text-[#B5892E]">
          {deptLabel} Management Department
        </div>
        <h1 className="text-2xl font-bold text-[#0B192C] mt-0.5">Department Activity Logs</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Audit trail of {deptLabel.toLowerCase()} entry edits, undo restorations, deletions, and login attempts
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}

      {/* Entry Modification Audit Trail */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center gap-2">
          <History className="w-4 h-4 text-[#B5892E]" />
          <h2 className="text-base font-bold text-[#0B192C]">{deptLabel} Entry Modifications &amp; Undo History</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
              <tr>
                <th className="text-left font-semibold px-5 py-3">Date &amp; Time (PKT)</th>
                <th className="text-left font-semibold px-5 py-3">Ticket</th>
                <th className="text-left font-semibold px-5 py-3">Action</th>
                <th className="text-left font-semibold px-5 py-3">Change</th>
                <th className="text-left font-semibold px-5 py-3">Performed By</th>
                <th className="text-left font-semibold px-5 py-3">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && modifications.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-400">
                    Loading modification history...
                  </td>
                </tr>
              ) : modifications.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                    No {deptLabel.toLowerCase()} entry edits or deletions logged yet.
                  </td>
                </tr>
              ) : (
                modifications.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {formatPktDate(m.createdAt)} {formatPktShortTime(m.createdAt)}
                    </td>
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-600">{m.ticketNumber}</td>
                    <td className="px-5 py-2.5 text-xs font-bold uppercase text-[#B5892E]">
                      {m.action.replace('_', ' ')}
                      {m.isUndone && <span className="ml-1 text-slate-400 font-normal">(Undone)</span>}
                    </td>
                    <td className="px-5 py-2.5 font-mono text-xs text-[#0B192C]">
                      {m.previousVehicleRegistration}
                      {showFinancial ? ` (${formatPkr(m.previousParkingAmount)})` : ''} &rarr;{' '}
                      <strong>{m.newVehicleRegistration}</strong>
                      {showFinancial && m.action !== 'delete' ? ` (${formatPkr(m.newParkingAmount)})` : ''}
                    </td>
                    <td className="px-5 py-2.5 text-xs text-slate-700">{m.modifiedByName}</td>
                    <td className="px-5 py-2.5 text-xs text-slate-500">{m.reason || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Department Login History */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-[#B5892E]" />
          <h2 className="text-base font-bold text-[#0B192C]">{deptLabel} Panel Login History</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
              <tr>
                <th className="text-left font-semibold px-5 py-3">Date &amp; Time (PKT)</th>
                <th className="text-left font-semibold px-5 py-3">Username</th>
                <th className="text-left font-semibold px-5 py-3">Staff Name</th>
                <th className="text-left font-semibold px-5 py-3">Status</th>
                <th className="text-left font-semibold px-5 py-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loginHistory.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                    No {deptLabel.toLowerCase()} panel logins recorded yet.
                  </td>
                </tr>
              ) : (
                loginHistory.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {formatPktDate(log.createdAt)} {formatPktShortTime(log.createdAt)}
                    </td>
                    <td className="px-5 py-2.5 font-mono text-xs font-semibold text-[#0B192C]">{log.username}</td>
                    <td className="px-5 py-2.5 text-xs text-slate-700">{log.fullName || '—'}</td>
                    <td className="px-5 py-2.5 text-xs font-semibold">
                      <span
                        className={
                          log.status === 'success' ? 'text-emerald-700' : 'text-red-700'
                        }
                      >
                        {log.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="px-5 py-2.5 text-xs text-slate-600">{log.reason}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
};

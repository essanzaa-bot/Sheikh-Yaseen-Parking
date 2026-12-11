import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Database, Download, HardDriveDownload, Shield, Trash2 } from 'lucide-react';
import type { AuditLogEntry, AuthUser } from '../../types/parking';
import {
  clearAllParkingData,
  downloadBackupFile,
  fetchAuditLogs,
  setAuthToken,
  updateOwnerCredentials,
} from '../../services/api';
import { clearOfflineEntriesAndCounters } from '../../services/offlineStore';
import { subscribeRealtimeEvents } from '../../services/realtime';
import { formatPktDate, formatPktShortTime } from '../../utils/pktTime';

interface OwnerSecurityViewProps {
  user: AuthUser;
  onUserUpdated: (user: AuthUser) => void;
}

export const OwnerSecurityView: React.FC<OwnerSecurityViewProps> = ({ user, onUserUpdated }) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newUsername, setNewUsername] = useState(user.username);
  const [newPassword, setNewPassword] = useState('');
  const [secMsg, setSecMsg] = useState('');
  const [secError, setSecError] = useState('');
  const [secSaving, setSecSaving] = useState(false);

  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [backupMsg, setBackupMsg] = useState('');

  // Clear All Data modal state
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [clearConfirmText, setClearConfirmText] = useState('');
  const [clearPassword, setClearPassword] = useState('');
  const [clearError, setClearError] = useState('');
  const [clearSuccess, setClearSuccess] = useState('');
  const [clearing, setClearing] = useState(false);

  const loadLogs = useCallback(async () => {
    try {
      const res = await fetchAuditLogs();
      setLogs(res.logs);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  useEffect(() => {
    return subscribeRealtimeEvents((evt) => {
      if (
        evt.type === 'settings_updated' ||
        evt.type === 'staff_updated' ||
        evt.type === 'data_cleared' ||
        evt.type === 'entry_updated' ||
        evt.type === 'entry_deleted' ||
        evt.type === 'permissions_updated'
      ) {
        void loadLogs();
      }
    });
  }, [loadLogs]);

  const handleUpdateCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setSecMsg('');
    setSecError('');
    setSecSaving(true);
    try {
      const res = await updateOwnerCredentials({
        currentPassword,
        newUsername,
        newPassword: newPassword || undefined,
      });
      setAuthToken(res.token);
      onUserUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      setSecMsg('Owner credentials updated successfully.');
      loadLogs();
    } catch (err) {
      setSecError(err instanceof Error ? err.message : 'Failed to update owner credentials.');
    } finally {
      setSecSaving(false);
    }
  };

  const handleBackup = async (kind: 'sqlite' | 'json') => {
    setBackupMsg('');
    try {
      await downloadBackupFile(kind);
      setBackupMsg(`Downloaded ${kind === 'sqlite' ? 'SQLite (.db)' : 'JSON archive'} backup.`);
      loadLogs();
    } catch (err) {
      setBackupMsg(err instanceof Error ? err.message : 'Backup failed.');
    }
  };

  const handleClearAllData = async (e: React.FormEvent) => {
    e.preventDefault();
    setClearError('');
    setClearSuccess('');
    setClearing(true);
    try {
      const res = await clearAllParkingData(clearPassword, clearConfirmText);
      await clearOfflineEntriesAndCounters();
      setClearModalOpen(false);
      setClearConfirmText('');
      setClearPassword('');
      setClearSuccess(
        `Cleared ${res.deletedEntries} parking records and reset daily token counters to #1. Staff accounts and settings were preserved.`
      );
      loadLogs();
    } catch (err) {
      setClearError(err instanceof Error ? err.message : 'Failed to clear parking data.');
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#0B192C]">Security Settings, Backups &amp; Audit Logs</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Manage Owner access credentials, download database backups, and inspect administrative logs
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Owner Credentials */}
        <form onSubmit={handleUpdateCredentials} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <Shield className="w-4 h-4 text-[#B5892E]" />
            <h2 className="text-base font-bold text-[#0B192C]">Change Owner Username &amp; Password</h2>
          </div>

          {secError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{secError}</div>
          )}
          {secMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
              {secMsg}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Owner Username</label>
            <input
              type="text"
              required
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Current Password</label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              New Password (leave blank to keep current)
            </label>
            <input
              type="password"
              minLength={6}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Min 6 characters"
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
            />
          </div>

          <button
            type="submit"
            disabled={secSaving}
            className="rounded-lg bg-[#0B192C] text-white px-5 py-2.5 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
          >
            {secSaving ? 'Updating...' : 'Update Owner Credentials'}
          </button>
        </form>

        {/* Database Backups & Data Reset */}
        <div className="space-y-6 flex flex-col justify-between">
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div>
              <div className="flex items-center gap-2 border-b border-slate-100 pb-3 mb-4">
                <Database className="w-4 h-4 text-[#B5892E]" />
                <h2 className="text-base font-bold text-[#0B192C]">Database Backup &amp; Archival</h2>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed">
                Download an atomic hot backup of the live SQLite database (<code>parking.db</code>) containing all
                historical parking entries, daily token counters, settings, and staff accounts, or download a complete
                JSON archive for external auditing.
              </p>
              {backupMsg && (
                <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
                  {backupMsg}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                onClick={() => handleBackup('sqlite')}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#0B192C] text-white py-3 px-4 text-xs font-semibold hover:bg-[#132948] cursor-pointer"
              >
                <HardDriveDownload className="w-4 h-4 text-[#E8C56E]" />
                Download SQLite (.db)
              </button>
              <button
                type="button"
                onClick={() => handleBackup('json')}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white text-[#0B192C] py-3 px-4 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                Download JSON Archive
              </button>
            </div>
          </div>

          {/* Clear All Parking Data */}
          <div className="bg-white border border-red-200 rounded-xl p-6 space-y-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600" />
              <h2 className="text-base font-bold text-red-800">Clear All Parking Data</h2>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Permanently deletes all saved vehicle entries and resets daily token counters back to #1. Owner &amp;
              Staff accounts, rates, working hours, and audit logs remain intact. Recommended to download a backup first.
            </p>
            {clearSuccess && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
                {clearSuccess}
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                setClearError('');
                setClearConfirmText('');
                setClearPassword('');
                setClearModalOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-red-600 text-white px-4 py-2.5 text-xs font-semibold hover:bg-red-700 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear All Data
            </button>
          </div>
        </div>
      </div>

      {/* Confirmation Modal */}
      {clearModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-6 space-y-4">
            <div className="flex items-center gap-2 text-red-700">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-base font-bold">Confirm Clear All Parking Data</h3>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              This will permanently remove every car and motorcycle entry and reset today&apos;s token counter to{' '}
              <strong>#1</strong>. This cannot be undone.
            </p>

            {clearError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {clearError}
              </div>
            )}

            <form onSubmit={handleClearAllData} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Type <strong>CLEAR</strong> to confirm
                </label>
                <input
                  type="text"
                  required
                  value={clearConfirmText}
                  onChange={(e) => setClearConfirmText(e.target.value)}
                  placeholder="CLEAR"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-mono uppercase focus:outline-none focus:border-red-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Owner Password</label>
                <input
                  type="password"
                  required
                  value={clearPassword}
                  onChange={(e) => setClearPassword(e.target.value)}
                  placeholder="Enter Owner password"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:border-red-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => setClearModalOpen(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={clearing}
                  className="rounded-lg bg-red-600 text-white px-4 py-2 text-xs font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                >
                  {clearing ? 'Clearing...' : 'Confirm & Clear All Data'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Audit Logs */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100">
          <h2 className="text-base font-bold text-[#0B192C]">Administrative Audit Log</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
              <tr>
                <th className="text-left font-semibold px-5 py-3">Date &amp; Time (PKT)</th>
                <th className="text-left font-semibold px-5 py-3">Actor</th>
                <th className="text-left font-semibold px-5 py-3">Action</th>
                <th className="text-left font-semibold px-5 py-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-5 py-8 text-center text-slate-500">
                    No administrative actions logged yet.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {formatPktDate(log.createdAt)} {formatPktShortTime(log.createdAt)}
                    </td>
                    <td className="px-5 py-2.5 font-semibold text-[#0B192C]">{log.actorUsername}</td>
                    <td className="px-5 py-2.5 font-mono text-xs text-[#B5892E] font-semibold">{log.action}</td>
                    <td className="px-5 py-2.5 text-slate-700">{log.details}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

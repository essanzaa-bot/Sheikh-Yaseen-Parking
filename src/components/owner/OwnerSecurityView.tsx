import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Database,
  Download,
  FolderOpen,
  HardDriveDownload,
  RefreshCw,
  RotateCcw,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AuditLogEntry,
  AuthUser,
  DriveFileItem,
  ParkingSettings,
  RestorePreviewSummary,
} from '../../types/parking';
import {
  checkOwnerDriveConnection,
  clearAllParkingData,
  downloadBackupFile,
  executeDriveRestore,
  executeJsonRestore,
  fetchAuditLogs,
  fetchOwnerRecords,
  fetchStaffAccounts,
  listOwnerDriveFiles,
  previewDriveRestore,
  previewJsonRestore,
  setAuthToken,
  triggerManualDriveBackup,
  updateOwnerCredentials,
} from '../../services/api';
import { useFirebaseSync } from '../../services/firebaseSync';
import { clearOfflineEntriesAndCounters } from '../../services/offlineStore';
import { subscribeRealtimeEvents } from '../../services/realtime';
import { formatPktDate, formatPktShortTime } from '../../utils/pktTime';

interface OwnerSecurityViewProps {
  user: AuthUser;
  settings: ParkingSettings;
  onUserUpdated: (user: AuthUser) => void;
}

const GoogleMarkSvg: React.FC = () => (
  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
    />
    <path
      fill="#FBBC05"
      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
    />
  </svg>
);

export const OwnerSecurityView: React.FC<OwnerSecurityViewProps> = ({
  user,
  settings,
  onUserUpdated,
}) => {
  const {
    firebaseUser,
    cloudRole,
    cloudStatus,
    cloudError,
    cloudEntries,
    carCounterValue,
    motorcycleCounterValue,
    driveTokenReady,
    driveSyncing,
    driveError,
    driveStatusSummary,
    connectGoogleCloud,
    connectGoogleDrive,
    disconnectGoogleCloud,
    refreshDriveStatus,
    flushDriveSyncQueue,
    syncRecordsToCloud,
    runDiagnostic,
  } = useFirebaseSync();

  const [cloudMsg, setCloudMsg] = useState('');
  const [cloudErr, setCloudErr] = useState('');
  const [cloudBusy, setCloudBusy] = useState(false);

  // Google Drive Admin Controls
  const [driveNotice, setDriveNotice] = useState('');
  const [driveActionError, setDriveActionError] = useState('');
  const [driveBusy, setDriveBusy] = useState(false);

  // Restore Modal State (Google Drive OR Local JSON Archive)
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [restoreTab, setRestoreTab] = useState<'drive' | 'json'>('drive');
  const [driveFiles, setDriveFiles] = useState<DriveFileItem[]>([]);
  const [loadingDriveFiles, setLoadingDriveFiles] = useState(false);
  const [selectedDriveFileId, setSelectedDriveFileId] = useState('');
  const [uploadedJsonName, setUploadedJsonName] = useState('');
  const [uploadedJsonPayload, setUploadedJsonPayload] = useState<unknown>(null);
  const [restorePreview, setRestorePreview] = useState<RestorePreviewSummary | null>(null);
  const [restoreError, setRestoreError] = useState('');
  const [restoreResultMsg, setRestoreResultMsg] = useState('');
  const [restoring, setRestoring] = useState(false);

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
    void refreshDriveStatus();
  }, [loadLogs, refreshDriveStatus]);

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
      if (
        evt.type === 'entry_created' ||
        evt.type === 'entry_updated' ||
        evt.type === 'entry_deleted' ||
        evt.type === 'entries_synced' ||
        evt.type === 'drive_sync_updated'
      ) {
        void refreshDriveStatus();
      }
    });
  }, [loadLogs, refreshDriveStatus]);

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
      void loadLogs();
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
      void loadLogs();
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
      void loadLogs();
      void refreshDriveStatus();
    } catch (err) {
      setClearError(err instanceof Error ? err.message : 'Failed to clear parking data.');
    } finally {
      setClearing(false);
    }
  };

  const handleConnectCloud = async () => {
    setCloudMsg('');
    setCloudErr('');
    setCloudBusy(true);
    try {
      await connectGoogleCloud();
      setCloudMsg('Google Cloud session connected.');
    } catch (err) {
      setCloudErr(err instanceof Error ? err.message : 'Google Cloud sign-in failed.');
    } finally {
      setCloudBusy(false);
    }
  };

  const handleRunCloudDiagnostic = async () => {
    setCloudMsg('');
    setCloudErr('');
    setCloudBusy(true);
    try {
      const res = await runDiagnostic();
      if (res.connected) {
        setCloudMsg(res.message);
      } else {
        setCloudErr(res.message);
      }
    } finally {
      setCloudBusy(false);
    }
  };

  const handleSyncToCloud = async () => {
    setCloudMsg('');
    setCloudErr('');
    setCloudBusy(true);
    try {
      const [recRes, staffRes] = await Promise.all([
        fetchOwnerRecords({ limit: 5000 }),
        fetchStaffAccounts(),
      ]);
      const result = await syncRecordsToCloud({
        entries: recRes.records,
        settings,
        staff: staffRes.staff,
      });
      setCloudMsg(
        `Cloud sync complete: ${result.uploadedEntries} new entries uploaded, settings synced, ${result.uploadedStaff} staff profiles updated.`
      );
    } catch (err) {
      setCloudErr(err instanceof Error ? err.message : 'Cloud sync failed.');
    } finally {
      setCloudBusy(false);
    }
  };

  const handleConnectDrive = async () => {
    setDriveNotice('');
    setDriveActionError('');
    setDriveBusy(true);
    try {
      const token = await connectGoogleDrive();
      if (!token) {
        setDriveActionError('Google Drive permission was not granted. Please sign in and allow Google Drive access.');
        return;
      }
      const check = await checkOwnerDriveConnection(token);
      await refreshDriveStatus();
      setDriveNotice(
        `Connected Google Drive (${check.email}). Folder "${check.rootFolderName}" verified.${
          !check.matchesTargetAccount ? ' Note: Target admin account is essanzaa@gmail.com.' : ''
        }`
      );
      await flushDriveSyncQueue();
    } catch (err) {
      setDriveActionError(err instanceof Error ? err.message : 'Failed to connect Google Drive.');
    } finally {
      setDriveBusy(false);
    }
  };

  const handleCheckDriveConnection = async () => {
    setDriveNotice('');
    setDriveActionError('');
    setDriveBusy(true);
    try {
      const check = await checkOwnerDriveConnection();
      await refreshDriveStatus();
      setDriveNotice(
        `Verified Google Drive connection as ${check.email}. Root folder "${check.rootFolderName}" is ready.`
      );
    } catch (err) {
      setDriveActionError(err instanceof Error ? err.message : 'Google Drive connection check failed.');
    } finally {
      setDriveBusy(false);
    }
  };

  const handleSyncPendingDrive = async () => {
    setDriveNotice('');
    setDriveActionError('');
    setDriveBusy(true);
    try {
      await flushDriveSyncQueue();
      await refreshDriveStatus();
      setDriveNotice('Pending parking records verified and synchronized to Google Drive.');
      void loadLogs();
    } catch (err) {
      setDriveActionError(err instanceof Error ? err.message : 'Drive sync failed.');
    } finally {
      setDriveBusy(false);
    }
  };

  const handleManualDriveBackup = async () => {
    setDriveNotice('');
    setDriveActionError('');
    setDriveBusy(true);
    try {
      const res = await triggerManualDriveBackup();
      await refreshDriveStatus();
      setDriveNotice(
        `Manual Google Drive backup completed (${res.verifiedEmail}): ${res.totalRecordsBackedUp} records saved across ${res.datesBackedUp} date files plus snapshot "${res.snapshotFileName}".`
      );
      void loadLogs();
    } catch (err) {
      setDriveActionError(err instanceof Error ? err.message : 'Manual Google Drive backup failed.');
    } finally {
      setDriveBusy(false);
    }
  };

  const openRestoreModal = async () => {
    setRestoreModalOpen(true);
    setRestoreError('');
    setRestorePreview(null);
    setRestoreResultMsg('');
    setSelectedDriveFileId('');
    setUploadedJsonName('');
    setUploadedJsonPayload(null);

    if (driveTokenReady) {
      setRestoreTab('drive');
      setLoadingDriveFiles(true);
      try {
        const res = await listOwnerDriveFiles();
        setDriveFiles(res.files);
      } catch (err) {
        setRestoreError(err instanceof Error ? err.message : 'Could not load Google Drive backup files.');
      } finally {
        setLoadingDriveFiles(false);
      }
    } else {
      setRestoreTab('json');
    }
  };

  const handleRefreshDriveFiles = async () => {
    setRestoreError('');
    setLoadingDriveFiles(true);
    try {
      const res = await listOwnerDriveFiles();
      setDriveFiles(res.files);
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Could not load Google Drive backup files.');
    } finally {
      setLoadingDriveFiles(false);
    }
  };

  const handlePreviewDriveFile = async (fileId: string) => {
    setSelectedDriveFileId(fileId);
    setRestorePreview(null);
    setRestoreError('');
    setRestoreResultMsg('');
    try {
      const res = await previewDriveRestore(fileId);
      setRestorePreview(res.preview);
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Failed to inspect Drive backup file.');
    }
  };

  const handleLocalJsonSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoreError('');
    setRestorePreview(null);
    setRestoreResultMsg('');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      setUploadedJsonName(file.name);
      setUploadedJsonPayload(parsed);
      const res = await previewJsonRestore(file.name, parsed);
      setRestorePreview(res.preview);
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Invalid JSON backup file.');
    }
  };

  const handleConfirmRestore = async () => {
    if (!restorePreview) return;
    setRestoring(true);
    setRestoreError('');
    setRestoreResultMsg('');
    try {
      if (restoreTab === 'drive' && selectedDriveFileId) {
        const res = await executeDriveRestore(selectedDriveFileId, true);
        setRestoreResultMsg(
          `Restored ${res.insertedCount} missing records from "${res.preview.fileName}" (${res.duplicatesSkipped} existing duplicates skipped, ${res.reconciledCount} token conflicts reconciled).`
        );
      } else if (restoreTab === 'json' && uploadedJsonPayload) {
        const res = await executeJsonRestore(uploadedJsonName, uploadedJsonPayload, true);
        setRestoreResultMsg(
          `Restored ${res.insertedCount} missing records from "${res.preview.fileName}" (${res.duplicatesSkipped} existing duplicates skipped, ${res.reconciledCount} token conflicts reconciled).`
        );
      }
      setRestorePreview(null);
      await refreshDriveStatus();
      void loadLogs();
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Restore failed.');
    } finally {
      setRestoring(false);
    }
  };

  const pendingTotal = (driveStatusSummary?.pendingCount || 0) + (driveStatusSummary?.failedCount || 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#0B192C]">
          Google Drive Backup, Cloud Sync, Security Settings &amp; Audit Logs
        </h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Admin-only Google Drive automatic backup ({driveStatusSummary?.targetAdminEmail || 'essanzaa@gmail.com'}),
          multi-device synchronization, credentials, and logs
        </p>
      </div>

      {/* Admin-Only Google Drive Automatic Backup & Restore Section */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <FolderOpen className="w-4 h-4 text-[#B5892E]" />
            <div>
              <h2 className="text-base font-bold text-[#0B192C]">
                Google Drive Automatic Backup &amp; Restore (Admin Only)
              </h2>
              <p className="text-[11px] text-slate-500">
                Folder structure: <code>Sheikh Yaseen Tower Parking Records / Year / Month / parking-records-YYYY-MM-DD.json &amp; .csv</code>
              </p>
            </div>
          </div>
          <span
            className={`text-xs font-bold px-2.5 py-1 rounded-md border ${
              driveSyncing || driveBusy
                ? 'border-amber-200 bg-amber-50 text-amber-800'
                : driveTokenReady
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-slate-300 bg-slate-100 text-slate-700'
            }`}
          >
            {driveSyncing || driveBusy
              ? 'Drive Status: Syncing...'
              : driveTokenReady
              ? 'Drive Status: Connected & Auto-Syncing'
              : 'Drive Status: Authorization Needed'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
            <div className="text-slate-500 font-medium">Admin Drive Account</div>
            <div className="font-semibold text-[#0B192C] mt-0.5 truncate">
              {driveStatusSummary?.connectedEmail || 'Not Verified Yet'}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              Target: {driveStatusSummary?.targetAdminEmail || 'essanzaa@gmail.com'}
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
            <div className="text-slate-500 font-medium">Last Successful Backup</div>
            <div className="font-mono font-semibold text-[#0B192C] mt-0.5">
              {driveStatusSummary?.lastSuccessfulBackupAt
                ? `${formatPktDate(driveStatusSummary.lastSuccessfulBackupAt)} ${formatPktShortTime(
                    driveStatusSummary.lastSuccessfulBackupAt
                  )}`
                : 'No Drive backup yet'}
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
            <div className="text-slate-500 font-medium">Pending Drive Sync Queue</div>
            <div
              className={`font-mono font-bold mt-0.5 ${
                pendingTotal > 0 ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {pendingTotal} pending ({driveStatusSummary?.syncedCount || 0} backed up)
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
            <div className="text-slate-500 font-medium">Database Lifetime Records</div>
            <div className="font-mono font-bold text-[#0B192C] mt-0.5">
              {driveStatusSummary?.totalEntriesCount ?? 0} total entries
            </div>
          </div>
        </div>

        {(driveActionError || driveError || driveStatusSummary?.lastError) && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {driveActionError || driveError || driveStatusSummary?.lastError}
          </div>
        )}
        {driveNotice && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{driveNotice}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={driveBusy || driveSyncing}
            onClick={() => void handleConnectDrive()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white text-[#0B192C] px-4 py-2 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 cursor-pointer shadow-xs"
          >
            <GoogleMarkSvg />
            {driveTokenReady ? 'Reconnect Google Drive' : 'Connect Google Drive (essanzaa@gmail.com)'}
          </button>

          {driveTokenReady && (
            <>
              <button
                type="button"
                disabled={driveBusy || driveSyncing}
                onClick={() => void handleCheckDriveConnection()}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white text-[#0B192C] px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                Check Connection
              </button>

              <button
                type="button"
                disabled={driveBusy || driveSyncing}
                onClick={() => void handleSyncPendingDrive()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#0B192C] text-white px-4 py-2 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[#E8C56E] ${driveSyncing ? 'animate-spin' : ''}`} />
                Sync Pending ({pendingTotal})
              </button>

              <button
                type="button"
                disabled={driveBusy || driveSyncing}
                onClick={() => void handleManualDriveBackup()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#C89B3C] text-[#0B192C] px-4 py-2 text-xs font-bold hover:bg-[#D9AD4E] disabled:opacity-50 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Start Manual Full Backup
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => void openRestoreModal()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white text-[#0B192C] px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 text-[#B5892E]" />
            Restore Historical Backup
          </button>
        </div>

        {/* Google Drive Backup History Table */}
        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-bold text-[#0B192C]">Google Drive Backup &amp; Restore History</span>
            <span className="text-[11px] text-slate-500">
              Verified HTTP 200 uploads only · Historical records preserved
            </span>
          </div>
          <div className="overflow-x-auto max-h-60">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-100">
                <tr>
                  <th className="text-left font-semibold px-3 py-2">Date &amp; Time (PKT)</th>
                  <th className="text-left font-semibold px-3 py-2">Type</th>
                  <th className="text-left font-semibold px-3 py-2">Folder &amp; File</th>
                  <th className="text-right font-semibold px-3 py-2">Records</th>
                  <th className="text-left font-semibold px-3 py-2">Status</th>
                  <th className="text-left font-semibold px-3 py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {!driveStatusSummary || driveStatusSummary.recentHistory.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                      No Google Drive backup events recorded yet. Connect Google Drive above to begin automatic backups.
                    </td>
                  </tr>
                ) : (
                  driveStatusSummary.recentHistory.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono text-slate-600 whitespace-nowrap">
                        {formatPktDate(item.createdAt)} {formatPktShortTime(item.createdAt)}
                      </td>
                      <td className="px-3 py-2 font-semibold text-[#0B192C] uppercase">{item.backupType}</td>
                      <td className="px-3 py-2 font-mono text-slate-700">
                        {item.folderPath}/{item.fileName}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-[#0B192C]">
                        {item.recordCount}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`font-bold uppercase ${
                            item.status === 'success' ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {item.status}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        {item.errorMessage ? (
                          <span className="text-red-700">{item.errorMessage}</span>
                        ) : (
                          <span>
                            {item.dateRange} · by {item.actorUsername}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Firebase Cloud Multi-Device Sync Card */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Cloud className="w-4 h-4 text-[#B5892E]" />
            <h2 className="text-base font-bold text-[#0B192C]">Firebase Cloud Multi-Device Sync</h2>
          </div>
          <span
            className={`text-xs font-bold px-2.5 py-1 rounded-md border ${
              cloudStatus === 'ONLINE'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : cloudStatus === 'SYNC ERROR'
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-amber-200 bg-amber-50 text-amber-800'
            }`}
          >
            Status: {cloudStatus}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
            <div className="text-slate-500 font-medium">Google Account</div>
            <div className="font-semibold text-[#0B192C] mt-0.5 truncate">
              {firebaseUser?.email || 'Not Connected'}
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
            <div className="text-slate-500 font-medium">Cloud Access Role</div>
            <div className="font-bold uppercase text-[#0B192C] mt-0.5">{cloudRole}</div>
          </div>
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
            <div className="text-slate-500 font-medium">Cloud Entries Loaded</div>
            <div className="font-mono font-bold text-[#0B192C] mt-0.5">{cloudEntries.length}</div>
          </div>
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
            <div className="text-slate-500 font-medium">Cloud Token Counters</div>
            <div className="font-mono font-bold text-[#0B192C] mt-0.5">
              Car #{carCounterValue} · Bike #{motorcycleCounterValue}
            </div>
          </div>
        </div>

        {(cloudErr || cloudError) && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {cloudErr || cloudError}
          </div>
        )}
        {cloudMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
            {cloudMsg}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          {!firebaseUser ? (
            <button
              type="button"
              disabled={cloudBusy}
              onClick={() => void handleConnectCloud()}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0B192C] text-white px-4 py-2.5 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
            >
              <Cloud className="w-3.5 h-3.5 text-[#E8C56E]" />
              Connect Google Cloud Admin
            </button>
          ) : (
            <button
              type="button"
              disabled={cloudBusy}
              onClick={() => void disconnectGoogleCloud()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white text-slate-700 px-4 py-2.5 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
            >
              Disconnect Google Cloud
            </button>
          )}

          <button
            type="button"
            disabled={cloudBusy}
            onClick={() => void handleRunCloudDiagnostic()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white text-[#0B192C] px-4 py-2.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            Test Cloud Connection
          </button>

          {cloudRole === 'admin' && (
            <button
              type="button"
              disabled={cloudBusy}
              onClick={() => void handleSyncToCloud()}
              className="inline-flex items-center gap-2 rounded-lg bg-[#C89B3C] text-[#0B192C] px-4 py-2.5 text-xs font-bold hover:bg-[#D9AD4E] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${cloudBusy ? 'animate-spin' : ''}`} />
              {cloudBusy ? 'Syncing...' : 'Sync SQLite Records, Settings & Staff to Cloud'}
            </button>
          )}
        </div>
      </section>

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
                <h2 className="text-base font-bold text-[#0B192C]">Local Database Backup &amp; Archival</h2>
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

      {/* Historical Backup Restore Modal */}
      {restoreModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-[#0B192C]">Restore Historical Parking Backup</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Checks for duplicates first and merges only missing records — existing records are never overwritten.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRestoreModalOpen(false)}
                className="text-xs font-semibold text-slate-500 hover:text-[#0B192C] cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setRestoreTab('drive');
                  setRestorePreview(null);
                  setRestoreError('');
                  setRestoreResultMsg('');
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                  restoreTab === 'drive'
                    ? 'bg-[#0B192C] text-white border-[#0B192C]'
                    : 'bg-slate-50 text-slate-700 border-slate-200'
                }`}
              >
                From Google Drive
              </button>
              <button
                type="button"
                onClick={() => {
                  setRestoreTab('json');
                  setRestorePreview(null);
                  setRestoreError('');
                  setRestoreResultMsg('');
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                  restoreTab === 'json'
                    ? 'bg-[#0B192C] text-white border-[#0B192C]'
                    : 'bg-slate-50 text-slate-700 border-slate-200'
                }`}
              >
                From Downloaded JSON File
              </button>
            </div>

            {restoreError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {restoreError}
              </div>
            )}
            {restoreResultMsg && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 font-medium">
                {restoreResultMsg}
              </div>
            )}

            {restoreTab === 'drive' ? (
              <div className="space-y-3">
                {!driveTokenReady ? (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800 space-y-2">
                    <p>Connect Google Drive first to browse backup files from your Drive folder.</p>
                    <button
                      type="button"
                      onClick={() => void handleConnectDrive()}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white text-[#0B192C] px-3.5 py-2 text-xs font-semibold cursor-pointer"
                    >
                      <GoogleMarkSvg />
                      Connect Google Drive
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-600">
                        Select Backup File in Google Drive
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleRefreshDriveFiles()}
                        className="text-xs font-semibold text-[#0B192C] hover:underline cursor-pointer"
                      >
                        {loadingDriveFiles ? 'Loading...' : 'Refresh List'}
                      </button>
                    </div>
                    <div className="border border-slate-200 rounded-lg max-h-48 overflow-y-auto divide-y divide-slate-100 text-xs">
                      {loadingDriveFiles ? (
                        <div className="p-4 text-center text-slate-400">Listing Google Drive backup files...</div>
                      ) : driveFiles.length === 0 ? (
                        <div className="p-4 text-center text-slate-500">
                          No JSON backup files found inside Sheikh Yaseen Tower Parking Records yet.
                        </div>
                      ) : (
                        driveFiles.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => void handlePreviewDriveFile(f.id)}
                            className={`w-full text-left px-3 py-2 flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer ${
                              selectedDriveFileId === f.id ? 'bg-slate-100 font-semibold' : ''
                            }`}
                          >
                            <div>
                              <div className="font-mono text-[#0B192C]">{f.name}</div>
                              <div className="text-[11px] text-slate-500">{f.folderPath}</div>
                            </div>
                            <span className="text-[11px] font-mono text-slate-500 shrink-0">
                              {Math.max(1, Math.round(f.sizeBytes / 1024))} KB
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-600">
                  Choose a Sheikh Yaseen Tower JSON Backup File (.json)
                </label>
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleLocalJsonSelect(e)}
                  className="block w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border file:border-slate-300 file:text-xs file:font-semibold file:bg-slate-50 file:text-[#0B192C] hover:file:bg-slate-100"
                />
              </div>
            )}

            {restorePreview && (
              <div className="rounded-lg border border-[#C89B3C]/50 bg-amber-50/50 p-4 space-y-3 text-xs">
                <div className="font-bold text-[#0B192C]">
                  Restore Preview: {restorePreview.fileName} ({restorePreview.sourceLabel})
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <div>
                    Total in File: <strong className="font-mono">{restorePreview.totalInFile}</strong>
                  </div>
                  <div>
                    New Missing Records: <strong className="font-mono text-emerald-700">{restorePreview.newRecords}</strong>
                  </div>
                  <div>
                    Duplicates Skipped: <strong className="font-mono">{restorePreview.duplicatesSkipped}</strong>
                  </div>
                  <div>
                    Date Range:{' '}
                    <strong className="font-mono">
                      {restorePreview.dateRangeStart || '-'} to {restorePreview.dateRangeEnd || '-'}
                    </strong>
                  </div>
                  <div>
                    Cars / Bikes:{' '}
                    <strong className="font-mono">
                      {restorePreview.carCount} / {restorePreview.motorcycleCount}
                    </strong>
                  </div>
                  <div>
                    Token Reconciliations: <strong className="font-mono">{restorePreview.tokenConflictsReconciled}</strong>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-amber-200/60">
                  <button
                    type="button"
                    onClick={() => setRestorePreview(null)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={restoring || restorePreview.newRecords === 0}
                    onClick={() => void handleConfirmRestore()}
                    className="rounded-lg bg-[#0B192C] text-white px-4 py-1.5 font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
                  >
                    {restoring
                      ? 'Restoring...'
                      : restorePreview.newRecords === 0
                      ? 'All Records Already Present'
                      : `Confirm & Restore ${restorePreview.newRecords} Missing Records`}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Confirmation Modal for Clear All Data */}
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

import type {
  AnalyticsResponse,
  AuditLogEntry,
  AuthUser,
  DepartmentPanelStatus,
  DriveFileItem,
  DriveStatusSummary,
  EntryModificationRecord,
  HistoryDatePreset,
  HistoryPeriodSummary,
  HistorySortOption,
  LoginHistoryRecord,
  ParkingEntry,
  ParkingSettings,
  PermissionAuditRecord,
  PrinterMode,
  RestorePreviewSummary,
  StaffAccount,
  StaffDepartment,
  StaffPermissions,
  VehicleType,
} from '../types/parking';
import { getDriveAccessToken } from './firebase';
import {
  getAnyOfflineDeviceSyncInfo,
  getPendingOfflineEntries,
  markEntriesSynced,
} from './offlineStore';

const AUTH_TOKEN_STORAGE_KEY = 'syt_auth_token';

function readStoredToken(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

let inMemoryToken: string | null = readStoredToken();
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
  try {
    if (typeof window !== 'undefined') {
      if (token) {
        window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
      } else {
        window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage restriction
  }
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

let inFlightDeviceRefresh: Promise<{ token: string; user: AuthUser } | null> | null = null;

async function apiFetch<T>(url: string, options: RequestInit = {}, allowRefreshRetry = true): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) message = String(data.error);
    } catch {
      // ignore json parse error
    }
    const isLoginAttempt =
      url.startsWith('/api/auth/owner/login') ||
      url.startsWith('/api/auth/staff/login') ||
      url.startsWith('/api/auth/bootstrap') ||
      url.startsWith('/api/auth/device-refresh');

    if (res.status === 401 && !isLoginAttempt && allowRefreshRetry) {
      if (!inFlightDeviceRefresh) {
        inFlightDeviceRefresh = refreshDeviceSession().finally(() => {
          inFlightDeviceRefresh = null;
        });
      }
      const refreshed = await inFlightDeviceRefresh;
      if (refreshed?.token) {
        return apiFetch<T>(url, options, false);
      }
    }

    if (res.status === 401 && !isLoginAttempt) {
      setAuthToken(null);
      unauthorizedHandler?.();
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export async function fetchCurrentUser(): Promise<{ user: AuthUser }> {
  return apiFetch('/api/auth/me');
}

export async function refreshDeviceSession(): Promise<{ token: string; user: AuthUser } | null> {
  const devInfo = await getAnyOfflineDeviceSyncInfo();
  if (!devInfo) {
    return null;
  }
  try {
    const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/device-refresh', {
      method: 'POST',
      body: JSON.stringify({
        deviceId: devInfo.deviceId,
        deviceSyncToken: devInfo.deviceSyncToken,
      }),
    });
    setAuthToken(res.token);
    return res;
  } catch {
    return null;
  }
}

export async function fetchPublicPanelStatus(): Promise<{
  car: DepartmentPanelStatus;
  motorcycle: DepartmentPanelStatus;
}> {
  return apiFetch('/api/auth/panel-status');
}

export async function fetchBootstrapStatus(): Promise<{
  needsInitialSetup: boolean;
  hasEnvOwner: boolean;
  hasStaff: boolean;
}> {
  return apiFetch('/api/auth/bootstrap-status');
}

export async function submitInitialBootstrap(payload: {
  ownerUsername: string;
  ownerFullName: string;
  ownerPassword: string;
  carPanelPassword: string;
  motorcyclePanelPassword: string;
  carRate: number;
  motorcycleRate: number;
}): Promise<{ token: string; user: AuthUser }> {
  return apiFetch('/api/auth/bootstrap', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function loginOwner(
  username: string,
  password: string,
  deviceId = 'web-terminal'
): Promise<{ token: string; user: AuthUser }> {
  return apiFetch('/api/auth/owner/login', {
    method: 'POST',
    body: JSON.stringify({ username, password, deviceId }),
  });
}

export async function loginStaff(payload: {
  department: StaffDepartment;
  password: string;
  deviceId: string;
}): Promise<{ token: string; deviceSyncToken: string; user: AuthUser }> {
  return apiFetch('/api/auth/staff/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchSettings(): Promise<{ settings: ParkingSettings; dataResetAt?: string | null }> {
  return apiFetch('/api/settings');
}

export async function fetchStaffSummary(): Promise<{
  pktDate: string;
  department: StaffDepartment | null;
  financialAllowed: boolean;
  carCount: number;
  motorcycleCount: number;
  totalVehicles: number;
  carRevenue: number;
  motorcycleRevenue: number;
  lastAssignedToken: number;
  carLastAssignedToken?: number;
  motorcycleLastAssignedToken?: number;
  recentEntries: ParkingEntry[];
}> {
  return apiFetch('/api/staff/summary');
}

export async function createOnlineEntry(payload: {
  vehicleRegistration: string;
  vehicleType: VehicleType;
  clientEntryId: string;
  deviceId: string;
}): Promise<{ entry: ParkingEntry; duplicatePrevented: boolean }> {
  return apiFetch('/api/entries', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function syncPendingOfflineEntries(): Promise<{
  syncedCount: number;
  reconciledCount: number;
  remainingCount: number;
  entries: ParkingEntry[];
}> {
  const pending = await getPendingOfflineEntries();
  if (pending.length === 0) {
    return { syncedCount: 0, reconciledCount: 0, remainingCount: 0, entries: [] };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (inMemoryToken) {
    headers['Authorization'] = `Bearer ${inMemoryToken}`;
  } else {
    const devInfo = await getAnyOfflineDeviceSyncInfo();
    if (!devInfo) {
      return { syncedCount: 0, reconciledCount: 0, remainingCount: pending.length, entries: [] };
    }
    headers['X-Device-Id'] = devInfo.deviceId;
    headers['X-Device-Sync-Token'] = devInfo.deviceSyncToken;
  }

  const res = await fetch('/api/entries/sync', {
    method: 'POST',
    headers,
    body: JSON.stringify({ entries: pending }),
  });

  if (!res.ok) {
    throw new Error('Failed to sync offline entries');
  }

  const data = (await res.json()) as {
    results: Array<{
      clientEntryId: string;
      status: 'synced' | 'reconciled' | 'already_synced' | 'discarded_pre_reset';
      entry: ParkingEntry;
    }>;
  };

  await markEntriesSynced(data.results || []);

  const remaining = await getPendingOfflineEntries();
  const activeResults = (data.results || []).filter((r) => r.status !== 'discarded_pre_reset');
  const reconciledCount = activeResults.filter((r) => r.status === 'reconciled').length;
  const syncedCount = activeResults.length - reconciledCount;

  return {
    syncedCount,
    reconciledCount,
    remainingCount: remaining.length,
    entries: activeResults.map((r) => r.entry),
  };
}

export async function reconcileCloudEntriesToServer(entries: ParkingEntry[]): Promise<number> {
  if (!entries.length || !inMemoryToken) return 0;
  try {
    const res = await fetch('/api/entries/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${inMemoryToken}`,
      },
      body: JSON.stringify({ entries }),
    });
    if (!res.ok) return 0;
    const data = (await res.json()) as {
      results?: Array<{ status: string }>;
    };
    return (data.results || []).filter((r) => r.status !== 'already_synced').length;
  } catch {
    return 0;
  }
}

// Department-Scoped Staff Workspace APIs
export async function fetchStaffEntries(query: {
  search?: string;
  vehicleType?: 'car' | 'motorcycle' | 'all';
  datePreset?: HistoryDatePreset | '';
  startDate?: string;
  endDate?: string;
  exactDate?: string;
  startTime?: string;
  endTime?: string;
  sort?: HistorySortOption;
  limit?: number;
  offset?: number;
}): Promise<{
  department: StaffDepartment | null;
  financialAllowed: boolean;
  totalCount: number;
  carCount: number;
  motorcycleCount: number;
  totalAmount: number;
  carAmount: number;
  motorcycleAmount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  startDate: string;
  endDate: string;
  records: ParkingEntry[];
  periodSummaries: HistoryPeriodSummary;
}> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.vehicleType && query.vehicleType !== 'all') params.set('vehicleType', query.vehicleType);
  if (query.datePreset) params.set('datePreset', query.datePreset);
  if (query.startDate) params.set('startDate', query.startDate);
  if (query.endDate) params.set('endDate', query.endDate);
  if (query.exactDate) params.set('exactDate', query.exactDate);
  if (query.startTime) params.set('startTime', query.startTime);
  if (query.endTime) params.set('endTime', query.endTime);
  if (query.sort) params.set('sort', query.sort);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  return apiFetch(`/api/staff/entries?${params.toString()}`);
}

export async function fetchStaffEntryHistory(entryId: number): Promise<{ history: EntryModificationRecord[] }> {
  return apiFetch(`/api/staff/entries/${entryId}/history`);
}

export async function editStaffEntry(
  entryId: number,
  payload: { vehicleRegistration: string; reason?: string }
): Promise<{ entry: ParkingEntry }> {
  return apiFetch(`/api/staff/entries/${entryId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function undoStaffEntryEdit(entryId: number, reason?: string): Promise<{ entry: ParkingEntry }> {
  return apiFetch(`/api/staff/entries/${entryId}/undo`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function deleteStaffEntry(entryId: number, reason?: string): Promise<{ ok: boolean; entry?: ParkingEntry }> {
  return apiFetch(`/api/staff/entries/${entryId}`, {
    method: 'DELETE',
    body: JSON.stringify({ reason }),
  });
}

export async function fetchStaffReports(
  range: 'daily' | 'weekly' | 'monthly' | 'annual',
  vehicleType?: 'car' | 'motorcycle' | 'all'
): Promise<{
  range: string;
  department: StaffDepartment | null;
  startDate: string;
  endDate: string;
  financialAllowed: boolean;
  totals: {
    carCount: number;
    motorcycleCount: number;
    totalVehicles: number;
    carIncome: number;
    motorcycleIncome: number;
    totalIncome: number;
  };
  series: Array<{
    label: string;
    dateKey: string;
    carCount: number;
    motorcycleCount: number;
    totalVehicles: number;
    carIncome: number;
    motorcycleIncome: number;
    totalIncome: number;
  }>;
}> {
  const params = new URLSearchParams({ range });
  if (vehicleType && vehicleType !== 'all') params.set('vehicleType', vehicleType);
  return apiFetch(`/api/staff/reports?${params.toString()}`);
}

export async function fetchStaffExportRecords(query: {
  search?: string;
  vehicleType?: 'car' | 'motorcycle' | 'all';
  startDate?: string;
  endDate?: string;
}): Promise<{ financialAllowed: boolean; records: ParkingEntry[] }> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.vehicleType && query.vehicleType !== 'all') params.set('vehicleType', query.vehicleType);
  if (query.startDate) params.set('startDate', query.startDate);
  if (query.endDate) params.set('endDate', query.endDate);
  return apiFetch(`/api/staff/reports/export?${params.toString()}`);
}

export async function fetchStaffActivityLogs(): Promise<{
  modifications: EntryModificationRecord[];
  loginHistory: LoginHistoryRecord[];
}> {
  return apiFetch('/api/staff/activity-logs');
}

export async function fetchStaffTeam(): Promise<{ team: StaffAccount[] }> {
  return apiFetch('/api/staff/team');
}

export async function createStaffTeamMember(payload: {
  username: string;
  fullName: string;
  password: string;
}): Promise<{ staff: StaffAccount }> {
  return apiFetch('/api/staff/team', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateStaffTeamMember(
  id: number,
  payload: { fullName?: string; isActive?: boolean; password?: string }
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/staff/team/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

// Owner APIs
export async function fetchOwnerAnalytics(
  period: string,
  startDate?: string,
  endDate?: string
): Promise<AnalyticsResponse> {
  const params = new URLSearchParams({ period });
  if (startDate) params.set('startDate', startDate);
  if (endDate) params.set('endDate', endDate);
  return apiFetch(`/api/owner/analytics?${params.toString()}`);
}

export async function fetchOwnerRecords(query: {
  search?: string;
  vehicleType?: string;
  staffId?: string;
  datePreset?: HistoryDatePreset | '';
  startDate?: string;
  endDate?: string;
  exactDate?: string;
  startTime?: string;
  endTime?: string;
  includeDeleted?: boolean;
  sort?: HistorySortOption;
  limit?: number;
  offset?: number;
}): Promise<{
  totalCount: number;
  carCount: number;
  motorcycleCount: number;
  totalAmount: number;
  carAmount: number;
  motorcycleAmount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  startDate: string;
  endDate: string;
  records: ParkingEntry[];
  periodSummaries: HistoryPeriodSummary;
}> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.vehicleType) params.set('vehicleType', query.vehicleType);
  if (query.staffId) params.set('staffId', query.staffId);
  if (query.datePreset) params.set('datePreset', query.datePreset);
  if (query.startDate) params.set('startDate', query.startDate);
  if (query.endDate) params.set('endDate', query.endDate);
  if (query.exactDate) params.set('exactDate', query.exactDate);
  if (query.startTime) params.set('startTime', query.startTime);
  if (query.endTime) params.set('endTime', query.endTime);
  if (query.includeDeleted) params.set('includeDeleted', '1');
  if (query.sort) params.set('sort', query.sort);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  return apiFetch(`/api/owner/records?${params.toString()}`);
}

export async function editOwnerEntry(
  entryId: number,
  payload: { vehicleRegistration: string; vehicleType?: VehicleType; parkingAmount?: number; reason?: string }
): Promise<{ entry: ParkingEntry }> {
  return apiFetch(`/api/owner/entries/${entryId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function undoOwnerEntryEdit(entryId: number, reason?: string): Promise<{ entry: ParkingEntry }> {
  return apiFetch(`/api/owner/entries/${entryId}/undo`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function deleteOwnerEntry(entryId: number, reason?: string): Promise<{ ok: boolean; entry?: ParkingEntry }> {
  return apiFetch(`/api/owner/entries/${entryId}`, {
    method: 'DELETE',
    body: JSON.stringify({ reason }),
  });
}

export async function restoreOwnerEntry(entryId: number): Promise<{ entry: ParkingEntry }> {
  return apiFetch(`/api/owner/entries/${entryId}/restore`, {
    method: 'POST',
  });
}

export async function fetchOwnerEntryHistory(entryId: number): Promise<{ history: EntryModificationRecord[] }> {
  return apiFetch(`/api/owner/entries/${entryId}/history`);
}

export async function updateRates(carRate: number, motorcycleRate: number): Promise<{ settings: ParkingSettings }> {
  return apiFetch('/api/owner/settings/rates', {
    method: 'PUT',
    body: JSON.stringify({ carRate, motorcycleRate }),
  });
}

export async function updateWorkingHours(
  serviceStartTime: string,
  serviceEndTime: string,
  is24_7: boolean
): Promise<{ settings: ParkingSettings }> {
  return apiFetch('/api/owner/settings/hours', {
    method: 'PUT',
    body: JSON.stringify({ serviceStartTime, serviceEndTime, is24_7 }),
  });
}

export async function updatePrinterSettings(
  printerPaperWidth: '80mm' | '58mm',
  printerMode: PrinterMode,
  qzPrinterName: string
): Promise<{ settings: ParkingSettings }> {
  return apiFetch('/api/owner/settings/printer', {
    method: 'PUT',
    body: JSON.stringify({ printerPaperWidth, printerMode, qzPrinterName }),
  });
}

export async function updateGeneralSettings(payload: {
  businessName: string;
  receiptHeader: string;
  receiptFooter: string;
  receiptShowCharges: boolean;
  carTokenStart: number;
  motorcycleTokenStart: number;
  carTokenPrefix: string;
  motorcycleTokenPrefix: string;
  tokenResetDaily: boolean;
}): Promise<{ settings: ParkingSettings }> {
  return apiFetch('/api/owner/settings/general', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function fetchStaffAccounts(): Promise<{
  staff: StaffAccount[];
  summary: {
    total: number;
    active: number;
    inactive: number;
    revoked: number;
    carCount: number;
    motorcycleCount: number;
    bothCount?: number;
  };
}> {
  return apiFetch('/api/owner/staff');
}

export async function fetchOwnerDepartmentPanels(): Promise<{
  panels: {
    car: DepartmentPanelStatus;
    motorcycle: DepartmentPanelStatus;
  };
}> {
  return apiFetch('/api/owner/department-panels');
}

export async function updateOwnerDepartmentPanel(
  department: StaffDepartment,
  payload: {
    password?: string;
    resetPassword?: boolean;
    isEnabled?: boolean;
  }
): Promise<{
  panel: DepartmentPanelStatus;
  panels: {
    car: DepartmentPanelStatus;
    motorcycle: DepartmentPanelStatus;
  };
}> {
  return apiFetch(`/api/owner/department-panels/${department}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function createStaffAccount(payload: {
  username: string;
  fullName: string;
  password: string;
  department: StaffDepartment;
  permissions?: StaffPermissions;
}): Promise<{ staff: StaffAccount }> {
  return apiFetch('/api/owner/staff', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateStaffAccount(
  id: number,
  payload: {
    fullName?: string;
    department?: StaffDepartment;
    isActive?: boolean;
    password?: string;
  }
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/owner/staff/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function updateStaffPermissions(
  id: number,
  permissions: StaffPermissions
): Promise<{ ok: boolean; permissions: StaffPermissions }> {
  return apiFetch(`/api/owner/staff/${id}/permissions`, {
    method: 'PUT',
    body: JSON.stringify({ permissions }),
  });
}

export async function revokeStaffAccess(id: number): Promise<{ ok: boolean; revokedAt: string }> {
  return apiFetch(`/api/owner/staff/${id}/revoke`, {
    method: 'POST',
  });
}

export async function fetchStaffMemberActivity(id: number): Promise<{
  entries: ParkingEntry[];
  modifications: EntryModificationRecord[];
  loginHistory: LoginHistoryRecord[];
  permissionAudits: PermissionAuditRecord[];
}> {
  return apiFetch(`/api/owner/staff/${id}/activity`);
}

export async function fetchOwnerControlCenter(): Promise<{
  modifications: EntryModificationRecord[];
  loginHistory: LoginHistoryRecord[];
  permissionAudits: PermissionAuditRecord[];
}> {
  return apiFetch('/api/owner/control-center');
}

export async function updateOwnerCredentials(payload: {
  currentPassword: string;
  newUsername?: string;
  newPassword?: string;
}): Promise<{ token: string; user: AuthUser }> {
  return apiFetch('/api/owner/security', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function fetchAuditLogs(): Promise<{ logs: AuditLogEntry[] }> {
  return apiFetch('/api/owner/audit-logs');
}

export async function downloadBackupFile(kind: 'sqlite' | 'json'): Promise<void> {
  const headers = new Headers();
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  const res = await fetch(`/api/owner/backup/${kind}`, { headers });
  if (!res.ok) {
    throw new Error('Backup download failed.');
  }
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] || `sheikh-yaseen-tower-parking.${kind === 'sqlite' ? 'db' : 'json'}`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function clearAllParkingData(
  password: string,
  confirmText: string
): Promise<{ ok: boolean; deletedEntries: number }> {
  return apiFetch('/api/owner/data/clear', {
    method: 'POST',
    body: JSON.stringify({ password, confirmText }),
  });
}

function getDriveHeaders(tokenOverride?: string | null): Record<string, string> {
  const token = tokenOverride || getDriveAccessToken();
  if (!token) return {};
  return { 'X-Google-Drive-Token': token };
}

export async function fetchOwnerDriveStatus(): Promise<DriveStatusSummary> {
  return apiFetch('/api/owner/drive/status');
}

export async function checkOwnerDriveConnection(tokenOverride?: string | null): Promise<{
  ok: boolean;
  email: string;
  displayName: string;
  rootFolderId: string;
  rootFolderName: string;
  matchesTargetAccount: boolean;
}> {
  return apiFetch('/api/owner/drive/check', {
    method: 'POST',
    headers: getDriveHeaders(tokenOverride),
  });
}

export async function syncPendingToDrive(tokenOverride?: string | null): Promise<{
  ok: boolean;
  verifiedEmail: string;
  syncedDates: string[];
  syncedEntriesCount: number;
  failedDates: string[];
  lastError: string | null;
  status: DriveStatusSummary;
}> {
  return apiFetch('/api/owner/drive/sync', {
    method: 'POST',
    headers: getDriveHeaders(tokenOverride),
  });
}

export async function triggerManualDriveBackup(params?: {
  startDate?: string;
  endDate?: string;
  tokenOverride?: string | null;
}): Promise<{
  ok: boolean;
  verifiedEmail: string;
  datesBackedUp: number;
  totalRecordsBackedUp: number;
  snapshotFileId: string;
  snapshotFileName: string;
  status: DriveStatusSummary;
}> {
  return apiFetch('/api/owner/drive/backup-now', {
    method: 'POST',
    headers: getDriveHeaders(params?.tokenOverride),
    body: JSON.stringify({
      startDate: params?.startDate,
      endDate: params?.endDate,
    }),
  });
}

export async function listOwnerDriveFiles(tokenOverride?: string | null): Promise<{ files: DriveFileItem[] }> {
  return apiFetch('/api/owner/drive/files', {
    headers: getDriveHeaders(tokenOverride),
  });
}

export async function previewDriveRestore(
  fileId: string,
  tokenOverride?: string | null
): Promise<{ preview: RestorePreviewSummary }> {
  return apiFetch('/api/owner/drive/restore-preview', {
    method: 'POST',
    headers: getDriveHeaders(tokenOverride),
    body: JSON.stringify({ fileId }),
  });
}

export async function executeDriveRestore(
  fileId: string,
  confirm: boolean,
  tokenOverride?: string | null
): Promise<{
  ok: boolean;
  preview: RestorePreviewSummary;
  insertedCount: number;
  duplicatesSkipped: number;
  reconciledCount: number;
  affectedDates: string[];
  status: DriveStatusSummary;
}> {
  return apiFetch('/api/owner/drive/restore', {
    method: 'POST',
    headers: getDriveHeaders(tokenOverride),
    body: JSON.stringify({ fileId, confirm }),
  });
}

export async function previewJsonRestore(
  fileName: string,
  backupData: unknown
): Promise<{ preview: RestorePreviewSummary }> {
  return apiFetch('/api/owner/backup/restore-preview', {
    method: 'POST',
    body: JSON.stringify({ fileName, backupData }),
  });
}

export async function executeJsonRestore(
  fileName: string,
  backupData: unknown,
  confirm: boolean
): Promise<{
  ok: boolean;
  preview: RestorePreviewSummary;
  insertedCount: number;
  duplicatesSkipped: number;
  reconciledCount: number;
  affectedDates: string[];
  status: DriveStatusSummary;
}> {
  return apiFetch('/api/owner/backup/restore', {
    method: 'POST',
    body: JSON.stringify({ fileName, backupData, confirm }),
  });
}


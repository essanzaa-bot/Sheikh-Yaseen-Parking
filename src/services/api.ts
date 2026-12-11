import type {
  AnalyticsResponse,
  AuditLogEntry,
  AuthUser,
  EntryModificationRecord,
  LoginHistoryRecord,
  ParkingEntry,
  ParkingSettings,
  PermissionAuditRecord,
  PrinterMode,
  StaffAccount,
  StaffDepartment,
  StaffPermissions,
  VehicleType,
} from '../types/parking';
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

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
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
  staffUsername: string;
  staffFullName: string;
  staffPassword: string;
  staffPin?: string;
  staffDepartment?: StaffDepartment;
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
  username: string;
  password?: string;
  passcode?: string;
  deviceId: string;
}): Promise<{ token: string; deviceSyncToken: string; user: AuthUser }> {
  return apiFetch('/api/auth/staff/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchSettings(): Promise<{ settings: ParkingSettings }> {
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
}> {
  const pending = await getPendingOfflineEntries();
  if (pending.length === 0) {
    return { syncedCount: 0, reconciledCount: 0, remainingCount: 0 };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (inMemoryToken) {
    headers['Authorization'] = `Bearer ${inMemoryToken}`;
  } else {
    const devInfo = await getAnyOfflineDeviceSyncInfo();
    if (!devInfo) {
      return { syncedCount: 0, reconciledCount: 0, remainingCount: pending.length };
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
      status: 'synced' | 'reconciled' | 'already_synced';
      entry: ParkingEntry;
    }>;
  };

  await markEntriesSynced(data.results || []);

  const remaining = await getPendingOfflineEntries();
  const reconciledCount = (data.results || []).filter((r) => r.status === 'reconciled').length;
  const syncedCount = (data.results || []).length - reconciledCount;

  return {
    syncedCount,
    reconciledCount,
    remainingCount: remaining.length,
  };
}

// Department-Scoped Staff Workspace APIs
export async function fetchStaffEntries(query: {
  search?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  department: StaffDepartment | null;
  financialAllowed: boolean;
  totalCount: number;
  totalAmount: number;
  records: ParkingEntry[];
}> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.startDate) params.set('startDate', query.startDate);
  if (query.endDate) params.set('endDate', query.endDate);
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

export async function deleteStaffEntry(entryId: number, reason?: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/staff/entries/${entryId}`, {
    method: 'DELETE',
    body: JSON.stringify({ reason }),
  });
}

export async function fetchStaffReports(range: 'daily' | 'weekly' | 'monthly' | 'annual'): Promise<{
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
  return apiFetch(`/api/staff/reports?range=${encodeURIComponent(range)}`);
}

export async function fetchStaffExportRecords(query: {
  search?: string;
  startDate?: string;
  endDate?: string;
}): Promise<{ financialAllowed: boolean; records: ParkingEntry[] }> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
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
  pin?: string;
}): Promise<{ staff: StaffAccount }> {
  return apiFetch('/api/staff/team', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateStaffTeamMember(
  id: number,
  payload: { fullName?: string; isActive?: boolean; password?: string; pin?: string }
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
  startDate?: string;
  endDate?: string;
  includeDeleted?: boolean;
  limit?: number;
  offset?: number;
}): Promise<{ totalCount: number; totalAmount: number; records: ParkingEntry[] }> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.vehicleType) params.set('vehicleType', query.vehicleType);
  if (query.staffId) params.set('staffId', query.staffId);
  if (query.startDate) params.set('startDate', query.startDate);
  if (query.endDate) params.set('endDate', query.endDate);
  if (query.includeDeleted) params.set('includeDeleted', '1');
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

export async function deleteOwnerEntry(entryId: number, reason?: string): Promise<{ ok: boolean }> {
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

export async function fetchStaffAccounts(): Promise<{
  staff: StaffAccount[];
  summary: {
    total: number;
    active: number;
    inactive: number;
    revoked: number;
    carCount: number;
    motorcycleCount: number;
  };
}> {
  return apiFetch('/api/owner/staff');
}

export async function createStaffAccount(payload: {
  username: string;
  fullName: string;
  password: string;
  pin?: string;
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
    pin?: string;
    clearPin?: boolean;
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

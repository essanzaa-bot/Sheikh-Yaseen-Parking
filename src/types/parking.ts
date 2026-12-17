export type VehicleType = 'car' | 'motorcycle';

export type StaffDepartment = 'car' | 'motorcycle' | 'both';

export type UserRole = 'owner' | 'staff';

export type PrinterPaperWidth = '80mm' | '58mm';

export type PrinterMode = 'browser_auto' | 'local_bridge' | 'qz_tray' | 'web_serial' | 'preview_only';

export type SyncStatus = 'synced' | 'pending_offline' | 'reconciled';

export interface StaffPermissions {
  viewDashboard: boolean;
  addEntry: boolean;
  editEntry: boolean;
  undoEditEntry: boolean;
  deleteEntry: boolean;
  viewHistory: boolean;
  viewDailyReports: boolean;
  viewWeeklyReports: boolean;
  viewMonthlyReports: boolean;
  viewAnnualReports: boolean;
  viewFinancialReports: boolean;
  printReceipts: boolean;
  exportReports: boolean;
  viewStaffActivityLogs: boolean;
  manageOtherStaff: boolean;
}

export type StaffPermissionKey = keyof StaffPermissions;

export const EMPTY_STAFF_PERMISSIONS: StaffPermissions = {
  viewDashboard: false,
  addEntry: false,
  editEntry: false,
  undoEditEntry: false,
  deleteEntry: false,
  viewHistory: false,
  viewDailyReports: false,
  viewWeeklyReports: false,
  viewMonthlyReports: false,
  viewAnnualReports: false,
  viewFinancialReports: false,
  printReceipts: false,
  exportReports: false,
  viewStaffActivityLogs: false,
  manageOtherStaff: false,
};

export const FULL_OWNER_PERMISSIONS: StaffPermissions = {
  viewDashboard: true,
  addEntry: true,
  editEntry: true,
  undoEditEntry: true,
  deleteEntry: true,
  viewHistory: true,
  viewDailyReports: true,
  viewWeeklyReports: true,
  viewMonthlyReports: true,
  viewAnnualReports: true,
  viewFinancialReports: true,
  printReceipts: true,
  exportReports: true,
  viewStaffActivityLogs: true,
  manageOtherStaff: true,
};

export interface PermissionDefinition {
  key: StaffPermissionKey;
  label: string;
  description: string;
  category: 'operations' | 'entries' | 'reports' | 'administration';
}

export const STAFF_PERMISSION_DEFINITIONS: PermissionDefinition[] = [
  {
    key: 'viewDashboard',
    label: 'View Dashboard',
    description: 'Open department operational overview and daily vehicle summary',
    category: 'operations',
  },
  {
    key: 'addEntry',
    label: 'Add Parking Entry',
    description: 'Register incoming vehicles in assigned department',
    category: 'entries',
  },
  {
    key: 'editEntry',
    label: 'Edit Parking Entry',
    description: 'Modify saved vehicle entry details with full edit audit trail',
    category: 'entries',
  },
  {
    key: 'undoEditEntry',
    label: 'Undo Edited Entry',
    description: 'Restore previous entry snapshot before a recorded edit',
    category: 'entries',
  },
  {
    key: 'deleteEntry',
    label: 'Delete Parking Entry',
    description: 'Remove erroneous entries (original record preserved in audit history)',
    category: 'entries',
  },
  {
    key: 'viewHistory',
    label: 'View Parking History',
    description: 'Search and browse past vehicle entries for assigned department',
    category: 'operations',
  },
  {
    key: 'printReceipts',
    label: 'Print Parking Receipts',
    description: 'Auto-print and reprint thermal parking tickets',
    category: 'operations',
  },
  {
    key: 'viewDailyReports',
    label: 'View Daily Reports',
    description: 'Access today and daily department traffic breakdown',
    category: 'reports',
  },
  {
    key: 'viewWeeklyReports',
    label: 'View Weekly Reports',
    description: 'Access 7-day department traffic trends',
    category: 'reports',
  },
  {
    key: 'viewMonthlyReports',
    label: 'View Monthly Reports',
    description: 'Access 30-day department reports',
    category: 'reports',
  },
  {
    key: 'viewAnnualReports',
    label: 'View Annual Reports',
    description: 'Access 12-month annual department reports',
    category: 'reports',
  },
  {
    key: 'viewFinancialReports',
    label: 'View Financial Reports',
    description: 'View PKR fee amounts, daily collection, and revenue figures',
    category: 'reports',
  },
  {
    key: 'exportReports',
    label: 'Export Reports',
    description: 'Download CSV and Excel spreadsheets of department records',
    category: 'reports',
  },
  {
    key: 'viewStaffActivityLogs',
    label: 'View Staff Activity Logs',
    description: 'Inspect department modification and login activity logs',
    category: 'administration',
  },
  {
    key: 'manageOtherStaff',
    label: 'Manage Other Staff',
    description: 'Create or toggle other staff within same department (cannot alter permissions)',
    category: 'administration',
  },
];

export interface AuthUser {
  id: number;
  username: string;
  fullName: string;
  role: UserRole;
  department: StaffDepartment | null;
  isActive: boolean;
  permissions: StaffPermissions;
}

export interface DepartmentPanelStatus {
  department: StaffDepartment;
  isEnabled: boolean;
  hasPassword: boolean;
  updatedAt: string;
  linkedStaffId?: number | null;
  linkedStaffName?: string | null;
}

export interface ParkingSettings {
  businessName: string;
  carRate: number;
  motorcycleRate: number;
  serviceStartTime: string; // HH:mm
  serviceEndTime: string; // HH:mm
  is24_7: boolean;
  currency: string;
  timezone: string;
  printerPaperWidth: PrinterPaperWidth;
  printerMode: PrinterMode;
  qzPrinterName: string;
  receiptHeader?: string;
  receiptFooter?: string;
  receiptShowCharges?: boolean;
  carTokenStart?: number;
  motorcycleTokenStart?: number;
  carTokenPrefix?: string;
  motorcycleTokenPrefix?: string;
  tokenResetDaily?: boolean;
  updatedAt: string;
}

export type HistoryDatePreset =
  | 'today'
  | 'yesterday'
  | 'last7days'
  | 'last30days'
  | 'lastWeek'
  | 'lastMonth'
  | 'lastYear'
  | 'thisMonth'
  | 'thisYear'
  | 'all'
  | 'custom';

export type HistorySortOption = 'date_desc' | 'date_asc' | 'token_desc' | 'token_asc';

export interface HistoryPeriodSummary {
  daily: { count: number; carCount: number; motorcycleCount: number; amount: number; date: string };
  weekly: { count: number; carCount: number; motorcycleCount: number; amount: number; startDate: string; endDate: string };
  monthly: { count: number; carCount: number; motorcycleCount: number; amount: number; startDate: string; endDate: string };
  yearly: { count: number; carCount: number; motorcycleCount: number; amount: number; startDate: string; endDate: string };
}

export interface DriveBackupHistoryRecord {
  id: number;
  backupType: 'auto_entry' | 'manual_full' | 'manual_month' | 'restore';
  status: 'success' | 'failed';
  folderPath: string;
  fileName: string;
  driveFileId: string;
  recordCount: number;
  dateRange: string;
  errorMessage: string;
  actorUsername: string;
  createdAt: string;
}

export interface DriveStatusSummary {
  targetAdminEmail: string;
  connectedEmail: string | null;
  lastSuccessfulBackupAt: string | null;
  lastError: string | null;
  pendingCount: number;
  failedCount: number;
  syncedCount: number;
  totalEntriesCount: number;
  rootFolderName: string;
  recentHistory: DriveBackupHistoryRecord[];
}

export interface DriveFileItem {
  id: string;
  name: string;
  folderPath: string;
  mimeType: string;
  modifiedTime: string;
  sizeBytes: number;
}

export interface RestorePreviewSummary {
  sourceLabel: string;
  fileName: string;
  totalInFile: number;
  newRecords: number;
  duplicatesSkipped: number;
  deletedInBackupSkipped: number;
  tokenConflictsReconciled: number;
  dateRangeStart: string | null;
  dateRangeEnd: string | null;
  carCount: number;
  motorcycleCount: number;
}

export interface ParkingEntry {
  id?: number;
  clientEntryId: string;
  ticketNumber: string;
  dailyTokenNumber: number;
  offlineTokenRef?: number | null;
  tokenDate: string; // YYYY-MM-DD (Asia/Karachi)
  vehicleRegistration: string;
  vehicleType: VehicleType;
  parkingAmount: number;
  entryDatetime: string; // ISO string
  entryPktDate: string; // YYYY-MM-DD (Asia/Karachi)
  staffId: number;
  staffName: string;
  syncStatus: SyncStatus;
  deviceId: string;
  driveSyncStatus?: 'pending' | 'syncing' | 'synced' | 'failed' | null;
  driveSyncedAt?: string | null;
  driveLastError?: string | null;
  isDeleted?: boolean;
  editCount?: number;
  hasUndoableEdit?: boolean;
  lastEditedByName?: string | null;
  updatedAt?: string | null;
}

export interface StaffAccount {
  id: number;
  username: string;
  fullName: string;
  role: UserRole;
  department: StaffDepartment;
  isActive: boolean;
  revokedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
  permissions: StaffPermissions;
  totalEntries?: number;
  totalIncome?: number;
  lastEntryAt?: string | null;
}

export interface EntryModificationRecord {
  id: number;
  entryId: number;
  ticketNumber: string;
  action: 'edit' | 'undo_edit' | 'delete' | 'restore';
  previousVehicleRegistration: string;
  previousVehicleType: VehicleType;
  previousParkingAmount: number;
  newVehicleRegistration: string;
  newVehicleType: VehicleType;
  newParkingAmount: number;
  modifiedById: number;
  modifiedByUsername: string;
  modifiedByName: string;
  modifiedByRole: string;
  reason: string;
  isUndone: boolean;
  undoneAt: string | null;
  undoneByName: string | null;
  createdAt: string;
}

export interface LoginHistoryRecord {
  id: number;
  userId: number | null;
  username: string;
  fullName: string;
  role: string;
  department: StaffDepartment | null;
  panelSelected: string;
  status: 'success' | 'failed' | 'denied_department' | 'denied_revoked' | 'denied_inactive';
  reason: string;
  deviceId: string;
  ipAddress: string;
  createdAt: string;
}

export interface PermissionAuditRecord {
  id: number;
  staffId: number;
  staffUsername: string;
  staffName: string;
  actorId: number;
  actorUsername: string;
  changes: Record<string, { from: boolean; to: boolean }>;
  summary: string;
  createdAt: string;
}

export interface AuditLogEntry {
  id: number;
  actorId: number | null;
  actorUsername: string;
  actorRole: string;
  action: string;
  details: string;
  createdAt: string;
}

export interface AnalyticsPeriodTotals {
  carCount: number;
  motorcycleCount: number;
  totalVehicles: number;
  carIncome: number;
  motorcycleIncome: number;
  totalIncome: number;
}

export interface AnalyticsTimeSeriesPoint {
  label: string;
  dateKey: string;
  carCount: number;
  motorcycleCount: number;
  totalVehicles: number;
  carIncome: number;
  motorcycleIncome: number;
  totalIncome: number;
}

export interface LiveAnalyticsSummary {
  todayCars: number;
  todayMotorcycles: number;
  todayVehicles: number;
  todayIncome: number;
  todayCarIncome: number;
  todayMotorcycleIncome: number;
  monthIncome: number;
  overallIncome: number;
  overallCarIncome: number;
  overallMotorcycleIncome: number;
}

export interface AnalyticsResponse {
  period: string;
  startDate: string;
  endDate: string;
  financialAllowed?: boolean;
  liveSummary?: LiveAnalyticsSummary;
  totals: AnalyticsPeriodTotals;
  previousTotals: AnalyticsPeriodTotals;
  dailySeries: AnalyticsTimeSeriesPoint[];
  monthlySeries: AnalyticsTimeSeriesPoint[];
  staffBreakdown: Array<{
    staffId: number;
    staffName: string;
    carCount: number;
    motorcycleCount: number;
    totalVehicles: number;
    totalIncome: number;
  }>;
}

export interface OfflineStaffProfile {
  staffId: number;
  username: string;
  fullName: string;
  department: StaffDepartment;
  pinSalt: string;
  pinVerifier: string;
  deviceId: string;
  deviceSyncToken: string;
  permissions?: StaffPermissions;
  updatedAt: string;
}

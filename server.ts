import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { backup } from 'node:sqlite';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { hashSecret, hashToken, signSessionToken, verifySecret, verifySessionToken } from './server/auth.ts';
import { db, enqueueDriveSync, getDataResetAt, recordLoginAttempt, setAppMeta, withImmediateTx, writeAuditLog } from './server/db.ts';
import {
  DriveApiError,
  executeRecordsRestore,
  getDriveBackupStatusSummary,
  listDriveBackupFiles,
  previewDriveBackupRestore,
  previewParsedRestore,
  runManualDriveBackup,
  syncPendingDatesToDrive,
  verifyDriveConnection,
} from './server/driveService.ts';
import {
  EMPTY_STAFF_PERMISSIONS,
  FULL_OWNER_PERMISSIONS,
  type HistoryDatePreset,
  type HistorySortOption,
  type StaffDepartment,
  type StaffPermissionKey,
  type StaffPermissions,
} from './src/types/parking.ts';
import { getPktCompactDate, getPktDateStr, normalizePlate } from './src/utils/pktTime.ts';

dotenv.config();

interface AuthedRequest extends Request {
  user?: {
    id: number;
    username: string;
    fullName: string;
    role: 'owner' | 'staff';
    department: StaffDepartment | null;
    permissions: StaffPermissions;
  };
}

const PERMISSION_COLUMN_MAP: Record<StaffPermissionKey, string> = {
  viewDashboard: 'view_dashboard',
  addEntry: 'add_entry',
  editEntry: 'edit_entry',
  undoEditEntry: 'undo_edit_entry',
  deleteEntry: 'delete_entry',
  viewHistory: 'view_history',
  viewDailyReports: 'view_daily_reports',
  viewWeeklyReports: 'view_weekly_reports',
  viewMonthlyReports: 'view_monthly_reports',
  viewAnnualReports: 'view_annual_reports',
  viewFinancialReports: 'view_financial_reports',
  printReceipts: 'print_receipts',
  exportReports: 'export_reports',
  viewStaffActivityLogs: 'view_staff_activity_logs',
  manageOtherStaff: 'manage_other_staff',
};

const ALL_PERMISSION_KEYS = Object.keys(PERMISSION_COLUMN_MAP) as StaffPermissionKey[];

function parsePermissionsRow(row: Record<string, unknown> | undefined): StaffPermissions {
  if (!row) {
    return { ...EMPTY_STAFF_PERMISSIONS };
  }
  const perms = { ...EMPTY_STAFF_PERMISSIONS };
  for (const key of ALL_PERMISSION_KEYS) {
    const col = PERMISSION_COLUMN_MAP[key];
    perms[key] = Boolean(Number(row[col] || 0));
  }
  return perms;
}

function getStaffPermissions(staffId: number): StaffPermissions {
  const row = db.prepare('SELECT * FROM staff_permissions WHERE staff_id = ?').get(staffId) as
    | Record<string, unknown>
    | undefined;
  return parsePermissionsRow(row);
}

function sanitizeRequestedPermissions(input: unknown): StaffPermissions {
  const perms = { ...EMPTY_STAFF_PERMISSIONS };
  if (!input || typeof input !== 'object') {
    return perms;
  }
  const obj = input as Record<string, unknown>;
  for (const key of ALL_PERMISSION_KEYS) {
    perms[key] = obj[key] === true;
  }
  return perms;
}

function upsertStaffPermissions(staffId: number, perms: StaffPermissions): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO staff_permissions (
       staff_id,
       view_dashboard, add_entry, edit_entry, undo_edit_entry, delete_entry,
       view_history, view_daily_reports, view_weekly_reports, view_monthly_reports,
       view_annual_reports, view_financial_reports, print_receipts, export_reports,
       view_staff_activity_logs, manage_other_staff, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(staff_id) DO UPDATE SET
       view_dashboard = excluded.view_dashboard,
       add_entry = excluded.add_entry,
       edit_entry = excluded.edit_entry,
       undo_edit_entry = excluded.undo_edit_entry,
       delete_entry = excluded.delete_entry,
       view_history = excluded.view_history,
       view_daily_reports = excluded.view_daily_reports,
       view_weekly_reports = excluded.view_weekly_reports,
       view_monthly_reports = excluded.view_monthly_reports,
       view_annual_reports = excluded.view_annual_reports,
       view_financial_reports = excluded.view_financial_reports,
       print_receipts = excluded.print_receipts,
       export_reports = excluded.export_reports,
       view_staff_activity_logs = excluded.view_staff_activity_logs,
       manage_other_staff = excluded.manage_other_staff,
       updated_at = excluded.updated_at`
  ).run(
    staffId,
    perms.viewDashboard ? 1 : 0,
    perms.addEntry ? 1 : 0,
    perms.editEntry ? 1 : 0,
    perms.undoEditEntry ? 1 : 0,
    perms.deleteEntry ? 1 : 0,
    perms.viewHistory ? 1 : 0,
    perms.viewDailyReports ? 1 : 0,
    perms.viewWeeklyReports ? 1 : 0,
    perms.viewMonthlyReports ? 1 : 0,
    perms.viewAnnualReports ? 1 : 0,
    perms.viewFinancialReports ? 1 : 0,
    perms.printReceipts ? 1 : 0,
    perms.exportReports ? 1 : 0,
    perms.viewStaffActivityLogs ? 1 : 0,
    perms.manageOtherStaff ? 1 : 0,
    now
  );
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return String(req.ip || req.socket.remoteAddress || '').slice(0, 64);
}

function mapSettingsRow(row: Record<string, unknown>) {
  return {
    businessName: String(row.business_name),
    carRate: Number(row.car_rate),
    motorcycleRate: Number(row.motorcycle_rate),
    serviceStartTime: String(row.service_start_time),
    serviceEndTime: String(row.service_end_time),
    is24_7: Boolean(row.is_24_7),
    currency: String(row.currency),
    timezone: String(row.timezone),
    printerPaperWidth: String(row.printer_paper_width) as '80mm' | '58mm',
    printerMode: String(row.printer_mode) as 'browser_auto' | 'local_bridge' | 'qz_tray' | 'web_serial' | 'preview_only',
    qzPrinterName: String(row.qz_printer_name),
    receiptHeader: String(row.receipt_header || 'PARKING RECEIPT'),
    receiptFooter: String(row.receipt_footer || 'Thankyou For parking'),
    receiptShowCharges: row.receipt_show_charges === undefined ? true : Boolean(Number(row.receipt_show_charges)),
    carTokenStart: Math.max(1, Number(row.car_token_start || 1)),
    motorcycleTokenStart: Math.max(1, Number(row.motorcycle_token_start || 1)),
    carTokenPrefix: String(row.car_token_prefix || 'C'),
    motorcycleTokenPrefix: String(row.motorcycle_token_prefix || 'M'),
    tokenResetDaily: row.token_reset_daily === undefined ? true : Boolean(Number(row.token_reset_daily)),
    updatedAt: String(row.updated_at),
  };
}

function mapEntryRow(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    clientEntryId: String(row.client_entry_id),
    ticketNumber: String(row.ticket_number),
    dailyTokenNumber: Number(row.daily_token_number),
    offlineTokenRef: row.offline_token_ref === null || row.offline_token_ref === undefined ? null : Number(row.offline_token_ref),
    tokenDate: String(row.token_date),
    vehicleRegistration: String(row.vehicle_registration),
    vehicleType: String(row.vehicle_type) as 'car' | 'motorcycle',
    parkingAmount: Number(row.parking_amount),
    entryDatetime: String(row.entry_datetime),
    entryPktDate: String(row.entry_pkt_date),
    staffId: Number(row.staff_id),
    staffName: String(row.staff_name),
    syncStatus: String(row.sync_status) as 'synced' | 'reconciled',
    deviceId: String(row.device_id),
    driveSyncStatus: row.drive_sync_status
      ? (String(row.drive_sync_status) as 'pending' | 'syncing' | 'synced' | 'failed')
      : null,
    driveSyncedAt: row.drive_synced_at ? String(row.drive_synced_at) : null,
    driveLastError: row.drive_last_error ? String(row.drive_last_error) : null,
    isDeleted: Boolean(row.is_deleted),
    editCount: Number(row.edit_count || 0),
    hasUndoableEdit: Boolean(row.has_undoable_edit),
    lastEditedByName: row.last_edited_by_name ? String(row.last_edited_by_name) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
  };
}

function mapModificationRow(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    entryId: Number(row.entry_id),
    ticketNumber: String(row.ticket_number),
    action: String(row.action) as 'edit' | 'undo_edit' | 'delete' | 'restore',
    previousVehicleRegistration: String(row.previous_vehicle_registration),
    previousVehicleType: String(row.previous_vehicle_type) as 'car' | 'motorcycle',
    previousParkingAmount: Number(row.previous_parking_amount),
    newVehicleRegistration: String(row.new_vehicle_registration),
    newVehicleType: String(row.new_vehicle_type) as 'car' | 'motorcycle',
    newParkingAmount: Number(row.new_parking_amount),
    modifiedById: Number(row.modified_by_id),
    modifiedByUsername: String(row.modified_by_username),
    modifiedByName: String(row.modified_by_name),
    modifiedByRole: String(row.modified_by_role),
    reason: String(row.reason || ''),
    isUndone: Boolean(row.is_undone),
    undoneAt: row.undone_at ? String(row.undone_at) : null,
    undoneByName: row.undone_by_name ? String(row.undone_by_name) : null,
    createdAt: String(row.created_at),
  };
}

function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function resolvePktPresetRange(
  presetRaw: string,
  customStart: string,
  customEnd: string,
  exactDate: string
): { startDate: string; endDate: string } {
  if (/^\d{4}-\d{2}-\d{2}$/.test(exactDate)) {
    return { startDate: exactDate, endDate: exactDate };
  }
  const todayPkt = getPktDateStr();
  const preset = (presetRaw || '').trim() as HistoryDatePreset | '';

  if (preset === 'today') {
    return { startDate: todayPkt, endDate: todayPkt };
  }
  if (preset === 'yesterday') {
    const y = shiftDateStr(todayPkt, -1);
    return { startDate: y, endDate: y };
  }
  if (preset === 'last7days') {
    return { startDate: shiftDateStr(todayPkt, -6), endDate: todayPkt };
  }
  if (preset === 'last30days') {
    return { startDate: shiftDateStr(todayPkt, -29), endDate: todayPkt };
  }
  if (preset === 'lastWeek') {
    const dt = new Date(`${todayPkt}T00:00:00Z`);
    const daysSinceMon = (dt.getUTCDay() + 6) % 7;
    const thisMon = shiftDateStr(todayPkt, -daysSinceMon);
    return { startDate: shiftDateStr(thisMon, -7), endDate: shiftDateStr(thisMon, -1) };
  }
  if (preset === 'thisMonth') {
    return { startDate: `${todayPkt.slice(0, 7)}-01`, endDate: todayPkt };
  }
  if (preset === 'lastMonth') {
    const [y, m] = todayPkt.split('-').map(Number);
    const prevM = m === 1 ? 12 : m - 1;
    const prevY = m === 1 ? y - 1 : y;
    const lastDay = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();
    return {
      startDate: `${prevY}-${String(prevM).padStart(2, '0')}-01`,
      endDate: `${prevY}-${String(prevM).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    };
  }
  if (preset === 'thisYear') {
    return { startDate: `${todayPkt.slice(0, 4)}-01-01`, endDate: todayPkt };
  }
  if (preset === 'lastYear') {
    const prevYear = Number(todayPkt.slice(0, 4)) - 1;
    return { startDate: `${prevYear}-01-01`, endDate: `${prevYear}-12-31` };
  }
  if (preset === 'all') {
    return { startDate: '', endDate: '' };
  }

  let s = /^\d{4}-\d{2}-\d{2}$/.test(customStart) ? customStart : '';
  let e = /^\d{4}-\d{2}-\d{2}$/.test(customEnd) ? customEnd : '';
  if (s && e && s > e) {
    const tmp = s;
    s = e;
    e = tmp;
  }
  return { startDate: s, endDate: e };
}

function executeHistoryQuery(params: {
  search: string;
  vehicleType: string;
  staffId: string;
  datePreset: string;
  startDate: string;
  endDate: string;
  exactDate: string;
  startTime: string;
  endTime: string;
  includeDeleted: boolean;
  sort: string;
  limit: number;
  offset: number;
  financialAllowed: boolean;
  scopedDepartment?: 'car' | 'motorcycle' | null;
}) {
  const { startDate, endDate } = resolvePktPresetRange(
    params.datePreset,
    params.startDate,
    params.endDate,
    params.exactDate
  );

  const whereClauses: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (!params.includeDeleted) {
    whereClauses.push('COALESCE(pe.is_deleted, 0) = 0');
  }
  if (params.scopedDepartment) {
    whereClauses.push('pe.vehicle_type = ?');
    sqlParams.push(params.scopedDepartment);
  } else if (params.vehicleType === 'car' || params.vehicleType === 'motorcycle') {
    whereClauses.push('pe.vehicle_type = ?');
    sqlParams.push(params.vehicleType);
  }
  if (params.staffId && params.staffId !== 'all' && /^\d+$/.test(params.staffId)) {
    whereClauses.push('pe.staff_id = ?');
    sqlParams.push(Number(params.staffId));
  }
  if (startDate) {
    whereClauses.push('pe.entry_pkt_date >= ?');
    sqlParams.push(startDate);
  }
  if (endDate) {
    whereClauses.push('pe.entry_pkt_date <= ?');
    sqlParams.push(endDate);
  }

  const startTime = /^\d{2}:\d{2}$/.test(params.startTime) ? params.startTime : '';
  const endTime = /^\d{2}:\d{2}$/.test(params.endTime) ? params.endTime : '';
  const pktTimeExpr = "substr(time(pe.entry_datetime, '+5 hours'), 1, 5)";
  if (startTime && endTime) {
    if (startTime <= endTime) {
      whereClauses.push(`(${pktTimeExpr} >= ? AND ${pktTimeExpr} <= ?)`);
      sqlParams.push(startTime, endTime);
    } else {
      whereClauses.push(`(${pktTimeExpr} >= ? OR ${pktTimeExpr} <= ?)`);
      sqlParams.push(startTime, endTime);
    }
  } else if (startTime) {
    whereClauses.push(`${pktTimeExpr} >= ?`);
    sqlParams.push(startTime);
  } else if (endTime) {
    whereClauses.push(`${pktTimeExpr} <= ?`);
    sqlParams.push(endTime);
  }

  const cleanSearch = params.search.trim().toUpperCase();
  if (cleanSearch) {
    const cleanToken = cleanSearch.replace(/^#/, '');
    const dmyMatch = cleanSearch.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    const isoFromDmy = dmyMatch ? `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}` : null;
    if (isoFromDmy) {
      whereClauses.push(
        '(UPPER(pe.vehicle_registration) LIKE ? OR UPPER(pe.ticket_number) LIKE ? OR pe.entry_pkt_date = ?)'
      );
      sqlParams.push(`%${cleanSearch}%`, `%${cleanSearch}%`, isoFromDmy);
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(cleanSearch)) {
      whereClauses.push(
        '(UPPER(pe.vehicle_registration) LIKE ? OR UPPER(pe.ticket_number) LIKE ? OR pe.entry_pkt_date = ?)'
      );
      sqlParams.push(`%${cleanSearch}%`, `%${cleanSearch}%`, cleanSearch);
    } else if (/^\d+$/.test(cleanToken)) {
      whereClauses.push(
        '(UPPER(pe.vehicle_registration) LIKE ? OR UPPER(pe.ticket_number) LIKE ? OR CAST(pe.daily_token_number AS TEXT) = ?)'
      );
      sqlParams.push(`%${cleanSearch}%`, `%${cleanSearch}%`, cleanToken);
    } else {
      whereClauses.push('(UPPER(pe.vehicle_registration) LIKE ? OR UPPER(pe.ticket_number) LIKE ?)');
      sqlParams.push(`%${cleanSearch}%`, `%${cleanSearch}%`);
    }
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const sort = (params.sort || 'date_desc') as HistorySortOption;
  let orderBySql = 'pe.entry_datetime DESC, pe.id DESC';
  if (sort === 'date_asc') {
    orderBySql = 'pe.entry_datetime ASC, pe.id ASC';
  } else if (sort === 'token_desc') {
    orderBySql = 'pe.daily_token_number DESC, pe.entry_datetime DESC';
  } else if (sort === 'token_asc') {
    orderBySql = 'pe.daily_token_number ASC, pe.entry_datetime ASC';
  }

  const summaryRow = db
    .prepare(
      `SELECT
         COUNT(*) as total_count,
         COALESCE(SUM(CASE WHEN pe.vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_count,
         COALESCE(SUM(CASE WHEN pe.vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as motorcycle_count,
         COALESCE(SUM(CASE WHEN COALESCE(pe.is_deleted, 0) = 0 THEN pe.parking_amount ELSE 0 END), 0) as total_amount,
         COALESCE(SUM(CASE WHEN COALESCE(pe.is_deleted, 0) = 0 AND pe.vehicle_type = 'car' THEN pe.parking_amount ELSE 0 END), 0) as car_amount,
         COALESCE(SUM(CASE WHEN COALESCE(pe.is_deleted, 0) = 0 AND pe.vehicle_type = 'motorcycle' THEN pe.parking_amount ELSE 0 END), 0) as motorcycle_amount
       FROM parking_entries pe ${whereSql}`
    )
    .get(...sqlParams) as Record<string, unknown>;

  const totalCount = Number(summaryRow.total_count || 0);
  const pageSize = Math.max(1, params.limit);
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const page = Math.floor(params.offset / pageSize) + 1;

  const rows = db
    .prepare(
      `SELECT pe.*,
              dsq.status as drive_sync_status,
              dsq.synced_at as drive_synced_at,
              dsq.last_error as drive_last_error
       FROM parking_entries pe
       LEFT JOIN drive_sync_queue dsq ON dsq.client_entry_id = pe.client_entry_id
       ${whereSql}
       ORDER BY ${orderBySql}
       LIMIT ? OFFSET ?`
    )
    .all(...sqlParams, params.limit, params.offset) as Array<Record<string, unknown>>;

  // Period summaries (Daily, Weekly, Monthly, Yearly) scoped by department if staff
  const todayPkt = getPktDateStr();
  const weekStart = shiftDateStr(todayPkt, -6);
  const monthStart = `${todayPkt.slice(0, 7)}-01`;
  const yearStart = `${todayPkt.slice(0, 4)}-01-01`;

  const queryPeriodTotals = (pStart: string, pEnd: string) => {
    const pWhere = ['COALESCE(is_deleted, 0) = 0', 'entry_pkt_date BETWEEN ? AND ?'];
    const pParams: Array<string> = [pStart, pEnd];
    if (params.scopedDepartment) {
      pWhere.push('vehicle_type = ?');
      pParams.push(params.scopedDepartment);
    }
    const r = db
      .prepare(
        `SELECT
           COUNT(*) as cnt,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_cnt,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as moto_cnt,
           COALESCE(SUM(parking_amount), 0) as amt
         FROM parking_entries WHERE ${pWhere.join(' AND ')}`
      )
      .get(...pParams) as Record<string, unknown>;
    return {
      count: Number(r.cnt || 0),
      carCount: Number(r.car_cnt || 0),
      motorcycleCount: Number(r.moto_cnt || 0),
      amount: params.financialAllowed ? Number(r.amt || 0) : 0,
    };
  };

  const dailyTotals = queryPeriodTotals(todayPkt, todayPkt);
  const weeklyTotals = queryPeriodTotals(weekStart, todayPkt);
  const monthlyTotals = queryPeriodTotals(monthStart, todayPkt);
  const yearlyTotals = queryPeriodTotals(yearStart, todayPkt);

  return {
    totalCount,
    carCount: Number(summaryRow.car_count || 0),
    motorcycleCount: Number(summaryRow.motorcycle_count || 0),
    totalAmount: params.financialAllowed ? Number(summaryRow.total_amount || 0) : 0,
    carAmount: params.financialAllowed ? Number(summaryRow.car_amount || 0) : 0,
    motorcycleAmount: params.financialAllowed ? Number(summaryRow.motorcycle_amount || 0) : 0,
    page,
    pageSize,
    totalPages,
    startDate,
    endDate,
    records: rows.map((r) => {
      const mapped = mapEntryRow(r);
      if (!params.financialAllowed) {
        return { ...mapped, parkingAmount: 0 };
      }
      return mapped;
    }),
    periodSummaries: {
      daily: { ...dailyTotals, date: todayPkt },
      weekly: { ...weeklyTotals, startDate: weekStart, endDate: todayPkt },
      monthly: { ...monthlyTotals, startDate: monthStart, endDate: todayPkt },
      yearly: { ...yearlyTotals, startDate: yearStart, endDate: todayPkt },
    },
  };
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const userRow = db
    .prepare('SELECT id, username, full_name, role, department, is_active, revoked_at FROM users WHERE id = ?')
    .get(payload.userId) as Record<string, unknown> | undefined;

  if (!userRow || userRow.revoked_at || Number(userRow.is_active) !== 1) {
    res.status(401).json({ error: 'Session is invalid, deactivated, or revoked.' });
    return;
  }

  const role = String(userRow.role) as 'owner' | 'staff';
  const department =
    role === 'staff' ? ((String(userRow.department || 'car') as StaffDepartment)) : null;

  if (role === 'staff' && department && !isDepartmentPanelEnabled(department)) {
    res.status(401).json({ error: 'Access to this department panel has been disabled by the Admin.' });
    return;
  }

  const permissions = role === 'owner' ? { ...FULL_OWNER_PERMISSIONS } : getStaffPermissions(Number(userRow.id));

  req.user = {
    id: Number(userRow.id),
    username: String(userRow.username),
    fullName: String(userRow.full_name),
    role,
    department,
    permissions,
  };
  next();
}

function requireOwner(req: AuthedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (!req.user || req.user.role !== 'owner') {
      if (req.user) {
        writeAuditLog(
          req.user.id,
          req.user.username,
          req.user.role,
          'UNAUTHORIZED_OWNER_ROUTE',
          `Denied access to owner route ${req.method} ${req.path}`
        );
      }
      res.status(403).json({ error: 'Owner authorization required.' });
      return;
    }
    next();
  });
}

function requirePermission(permission: StaffPermissionKey) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.user.role === 'owner' || req.user.permissions[permission]) {
      next();
      return;
    }
    writeAuditLog(
      req.user.id,
      req.user.username,
      req.user.role,
      'UNAUTHORIZED_ACTION_BLOCKED',
      `Blocked ${req.method} ${req.path} (missing permission: ${permission})`
    );
    res.status(403).json({ error: `Permission denied: "${permission}" is required for this action.` });
  };
}

function isDepartmentPanelEnabled(department: StaffDepartment): boolean {
  if (department === 'both') {
    return isDepartmentPanelEnabled('car') || isDepartmentPanelEnabled('motorcycle');
  }
  const row = db
    .prepare('SELECT is_enabled FROM department_panels WHERE department = ?')
    .get(department) as { is_enabled?: number } | undefined;
  if (!row) return true;
  return Number(row.is_enabled) === 1;
}

function getDepartmentPanelRow(department: StaffDepartment): Record<string, unknown> | undefined {
  return db
    .prepare('SELECT * FROM department_panels WHERE department = ?')
    .get(department) as Record<string, unknown> | undefined;
}

function formatDepartmentPanelStatus(department: StaffDepartment) {
  const row = getDepartmentPanelRow(department);
  const staffId = row?.staff_id ? Number(row.staff_id) : null;
  const staffRow = staffId
    ? (db
        .prepare("SELECT id, username, full_name FROM users WHERE id = ? AND role = 'staff' AND revoked_at IS NULL")
        .get(staffId) as { id: number; username: string; full_name: string } | undefined)
    : undefined;

  return {
    department,
    isEnabled: row ? Number(row.is_enabled) === 1 : true,
    hasPassword: Boolean(row?.password_hash),
    updatedAt: row?.updated_at ? String(row.updated_at) : new Date().toISOString(),
    linkedStaffId: staffRow ? Number(staffRow.id) : null,
    linkedStaffName: staffRow ? String(staffRow.full_name) : null,
  };
}

function ensureDepartmentPanelStaff(
  department: StaffDepartment,
  passwordHashForCreate?: string | null
): Record<string, unknown> {
  const panel = getDepartmentPanelRow(department);
  if (panel?.staff_id) {
    const existing = db
      .prepare("SELECT * FROM users WHERE id = ? AND role = 'staff' AND department = ? AND revoked_at IS NULL")
      .get(Number(panel.staff_id), department) as Record<string, unknown> | undefined;
    if (existing) {
      const permRow = db.prepare('SELECT staff_id FROM staff_permissions WHERE staff_id = ?').get(Number(existing.id));
      if (!permRow) {
        upsertStaffPermissions(Number(existing.id), {
          ...EMPTY_STAFF_PERMISSIONS,
          viewDashboard: true,
          addEntry: true,
          printReceipts: true,
        });
      }
      return existing;
    }
  }

  const fallbackExisting = db
    .prepare(
      `SELECT * FROM users
       WHERE role = 'staff' AND department = ? AND revoked_at IS NULL
       ORDER BY is_active DESC, id ASC
       LIMIT 1`
    )
    .get(department) as Record<string, unknown> | undefined;

  const now = new Date().toISOString();
  if (fallbackExisting) {
    const permRow = db
      .prepare('SELECT staff_id FROM staff_permissions WHERE staff_id = ?')
      .get(Number(fallbackExisting.id));
    if (!permRow) {
      upsertStaffPermissions(Number(fallbackExisting.id), {
        ...EMPTY_STAFF_PERMISSIONS,
        viewDashboard: true,
        addEntry: true,
        printReceipts: true,
      });
    }
    db.prepare('UPDATE department_panels SET staff_id = ?, updated_at = ? WHERE department = ?').run(
      Number(fallbackExisting.id),
      now,
      department
    );
    return fallbackExisting;
  }

  let baseUsername = department === 'car' ? 'car_panel' : 'motorcycle_panel';
  let candidateUsername = baseUsername;
  let suffix = 1;
  while (db.prepare('SELECT id FROM users WHERE username = ?').get(candidateUsername)) {
    suffix++;
    candidateUsername = `${baseUsername}_${suffix}`;
  }
  const fullName = department === 'car' ? 'Car Parking Staff' : 'Motorcycle Parking Staff';
  const storedHash =
    passwordHashForCreate ||
    (panel?.password_hash ? String(panel.password_hash) : hashSecret(crypto.randomBytes(24).toString('hex')));

  const insertRes = db
    .prepare(
      `INSERT INTO users (username, full_name, password_hash, pin_hash, role, department, is_active, created_at, updated_at)
       VALUES (?, ?, ?, NULL, 'staff', ?, 1, ?, ?)`
    )
    .run(candidateUsername, fullName, storedHash, department, now, now);

  const newStaffId = Number(insertRes.lastInsertRowid);
  upsertStaffPermissions(newStaffId, {
    ...EMPTY_STAFF_PERMISSIONS,
    viewDashboard: true,
    addEntry: true,
    printReceipts: true,
  });

  db.prepare(
    `INSERT INTO department_panels (department, password_hash, is_enabled, staff_id, updated_at)
     VALUES (?, ?, 1, ?, ?)
     ON CONFLICT(department) DO UPDATE SET
       staff_id = excluded.staff_id,
       updated_at = excluded.updated_at`
  ).run(department, panel?.password_hash ? String(panel.password_hash) : null, newStaffId, now);

  return db.prepare('SELECT * FROM users WHERE id = ?').get(newStaffId) as Record<string, unknown>;
}

type RealtimeEventType =
  | 'entry_created'
  | 'entry_updated'
  | 'entry_deleted'
  | 'entries_synced'
  | 'drive_sync_updated'
  | 'settings_updated'
  | 'data_cleared'
  | 'day_rollover'
  | 'staff_updated'
  | 'permissions_updated';

interface SseClient {
  res: Response;
  userId: number;
  role: 'owner' | 'staff';
  department: StaffDepartment | null;
}

const sseClients = new Set<SseClient>();

function broadcastRealtimeEvent(type: RealtimeEventType, payload: Record<string, unknown> = {}): void {
  if (sseClients.size === 0) return;
  const serialized = JSON.stringify({
    type,
    at: new Date().toISOString(),
    ...payload,
  });
  const frame = `event: ${type}\ndata: ${serialized}\n\n`;
  for (const client of sseClients) {
    try {
      client.res.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

const PKT_FIXED_OFFSET_MS = 5 * 60 * 60 * 1000;

function msUntilNextPktMidnight(): number {
  const nowMs = Date.now();
  const pktDayIndex = Math.floor((nowMs + PKT_FIXED_OFFSET_MS) / 86400000);
  const nextMidnightUtcMs = (pktDayIndex + 1) * 86400000 - PKT_FIXED_OFFSET_MS;
  return Math.max(250, nextMidnightUtcMs - nowMs + 150);
}

/**
 * Automatic PKT (Asia/Karachi) midnight rollover engine.
 * - Preserves ALL historical parking_entries, staff accounts, passwords, and settings untouched.
 * - Records completed previous day totals into daily_archives.
 * - Ensures daily_token_counters for the new PKT day starts cleanly at 0 (or max existing if already entered).
 * - Broadcasts 'day_rollover' over SSE when transitioning across PKT calendar days.
 */
function ensurePktMidnightRollover(reason: 'startup' | 'scheduled_midnight' | 'request_guard'): {
  rolledOver: boolean;
  pktDate: string;
  previousPktDate: string | null;
} {
  const currentPktDate = getPktDateStr();
  const quickMeta = db
    .prepare("SELECT value FROM app_meta WHERE key = 'last_pkt_rollover_date'")
    .get() as { value?: string } | undefined;

  if (quickMeta?.value === currentPktDate) {
    return { rolledOver: false, pktDate: currentPktDate, previousPktDate: null };
  }

  const outcome = withImmediateTx(() => {
    const metaRow = db
      .prepare("SELECT value FROM app_meta WHERE key = 'last_pkt_rollover_date'")
      .get() as { value?: string } | undefined;
    const prevDate = metaRow?.value ? String(metaRow.value) : null;

    if (prevDate === currentPktDate) {
      return { rolledOver: false, previousPktDate: null as string | null, archivedDates: [] as string[] };
    }

    const nowIso = new Date().toISOString();
    const unarchivedRows = db
      .prepare(
        `SELECT DISTINCT entry_pkt_date
         FROM parking_entries
         WHERE entry_pkt_date < ?
           AND entry_pkt_date NOT IN (SELECT archive_date FROM daily_archives)
         ORDER BY entry_pkt_date ASC`
      )
      .all(currentPktDate) as Array<{ entry_pkt_date: string }>;

    const datesToArchive = new Set<string>(unarchivedRows.map((r) => String(r.entry_pkt_date)));
    if (prevDate && prevDate < currentPktDate) {
      datesToArchive.add(prevDate);
    }

    const archivedDates: string[] = [];
    for (const dateKey of Array.from(datesToArchive).sort()) {
      const stats = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_count,
             COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as motorcycle_count,
             COUNT(*) as total_vehicles,
             COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN parking_amount ELSE 0 END), 0) as car_income,
             COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN parking_amount ELSE 0 END), 0) as motorcycle_income,
             COALESCE(SUM(parking_amount), 0) as total_income
           FROM parking_entries
           WHERE entry_pkt_date = ? AND COALESCE(is_deleted, 0) = 0`
        )
        .get(dateKey) as Record<string, unknown>;

      db.prepare(
        `INSERT INTO daily_archives (
           archive_date, car_count, motorcycle_count, total_vehicles,
           car_income, motorcycle_income, total_income, archived_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(archive_date) DO UPDATE SET
           car_count = excluded.car_count,
           motorcycle_count = excluded.motorcycle_count,
           total_vehicles = excluded.total_vehicles,
           car_income = excluded.car_income,
           motorcycle_income = excluded.motorcycle_income,
           total_income = excluded.total_income,
           archived_at = excluded.archived_at`
      ).run(
        dateKey,
        Number(stats.car_count || 0),
        Number(stats.motorcycle_count || 0),
        Number(stats.total_vehicles || 0),
        Number(stats.car_income || 0),
        Number(stats.motorcycle_income || 0),
        Number(stats.total_income || 0),
        nowIso
      );
      archivedDates.push(dateKey);
    }

    const settingsRow = db
      .prepare('SELECT token_reset_daily FROM settings WHERE id = 1')
      .get() as { token_reset_daily?: number } | undefined;
    const tokenResetDaily =
      settingsRow?.token_reset_daily === undefined ? true : Boolean(Number(settingsRow.token_reset_daily));

    if (tokenResetDaily) {
      for (const vType of ['car', 'motorcycle'] as const) {
        const existingMaxRow = db
          .prepare(
            'SELECT COALESCE(MAX(daily_token_number), 0) as max_tok FROM parking_entries WHERE token_date = ? AND vehicle_type = ?'
          )
          .get(currentPktDate, vType) as { max_tok?: number } | undefined;
        const maxTok = Number(existingMaxRow?.max_tok || 0);
        db.prepare(
          `INSERT INTO daily_token_counters (token_date, vehicle_type, last_assigned_number, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(token_date, vehicle_type) DO UPDATE SET
             last_assigned_number = MAX(daily_token_counters.last_assigned_number, excluded.last_assigned_number),
             updated_at = excluded.updated_at`
        ).run(currentPktDate, vType, maxTok, nowIso);
      }
    }

    db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('last_pkt_rollover_date', ?)").run(
      currentPktDate
    );

    if (prevDate && prevDate !== currentPktDate) {
      writeAuditLog(
        null,
        'system',
        'system',
        'MIDNIGHT_ROLLOVER',
        `Automatic PKT rollover (${reason}): archived [${archivedDates.join(', ') || prevDate}] permanently and reset daily counters for ${currentPktDate}`
      );
    }

    return {
      rolledOver: Boolean(prevDate && prevDate !== currentPktDate),
      previousPktDate: prevDate,
      archivedDates,
    };
  });

  if (outcome.rolledOver && outcome.previousPktDate) {
    broadcastRealtimeEvent('day_rollover', {
      pktDate: currentPktDate,
      previousPktDate: outcome.previousPktDate,
    });
  }

  return {
    rolledOver: outcome.rolledOver,
    pktDate: currentPktDate,
    previousPktDate: outcome.previousPktDate,
  };
}

async function startServer() {
  ensurePktMidnightRollover('startup');

  let midnightTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleMidnightTimer = () => {
    if (midnightTimer) clearTimeout(midnightTimer);
    midnightTimer = setTimeout(() => {
      ensurePktMidnightRollover('scheduled_midnight');
      scheduleMidnightTimer();
    }, msUntilNextPktMidnight());
    midnightTimer.unref?.();
  };
  scheduleMidnightTimer();

  const midnightFallbackInterval = setInterval(() => {
    const res = ensurePktMidnightRollover('scheduled_midnight');
    if (res.rolledOver) {
      scheduleMidnightTimer();
    }
  }, 15000);
  midnightFallbackInterval.unref?.();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '15mb' }));

  // Health Check
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      serverTime: new Date().toISOString(),
      pktDate: getPktDateStr(),
    });
  });

  // Public Non-Sensitive Panel Availability Status (Enabled / Password Configured)
  app.get('/api/auth/panel-status', (_req, res) => {
    const car = getDepartmentPanelRow('car');
    const motorcycle = getDepartmentPanelRow('motorcycle');
    res.json({
      car: {
        department: 'car',
        isEnabled: car ? Number(car.is_enabled) === 1 : true,
        hasPassword: Boolean(car?.password_hash),
        updatedAt: car?.updated_at ? String(car.updated_at) : new Date().toISOString(),
      },
      motorcycle: {
        department: 'motorcycle',
        isEnabled: motorcycle ? Number(motorcycle.is_enabled) === 1 : true,
        hasPassword: Boolean(motorcycle?.password_hash),
        updatedAt: motorcycle?.updated_at ? String(motorcycle.updated_at) : new Date().toISOString(),
      },
    });
  });

  // Bootstrap Status (First-Run Owner Setup)
  app.get('/api/auth/bootstrap-status', (_req, res) => {
    const ownerRow = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'owner' AND is_active = 1 AND revoked_at IS NULL").get() as { cnt: number };
    const panelRow = db
      .prepare('SELECT COUNT(*) as cnt FROM department_panels WHERE password_hash IS NOT NULL')
      .get() as { cnt: number };
    res.json({
      needsInitialSetup: Number(ownerRow.cnt) === 0,
      hasEnvOwner: false,
      hasStaff: Number(panelRow.cnt) > 0,
    });
  });

  // One-time Initial Setup (locks immediately once an Owner exists)
  app.post('/api/auth/bootstrap', (req, res) => {
    const preCheckOwner = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'owner'").get() as { cnt: number };
    if (Number(preCheckOwner.cnt) > 0) {
      res.status(409).json({ error: 'System is already initialized. Please sign in.' });
      return;
    }

    const {
      ownerUsername,
      ownerFullName,
      ownerPassword,
      carPanelPassword,
      motorcyclePanelPassword,
      carRate,
      motorcycleRate,
    } = req.body || {};

    const cleanOwnerUser = String(ownerUsername || '').trim().toLowerCase();
    const cleanOwnerName = String(ownerFullName || 'Tower Owner').trim();
    const cleanOwnerPass = String(ownerPassword || '');
    const cleanCarPass = String(carPanelPassword || '');
    const cleanMotoPass = String(motorcyclePanelPassword || '');

    if (cleanOwnerUser.length < 3 || cleanOwnerPass.length < 6) {
      res.status(400).json({ error: 'Owner username (min 3 chars) and password (min 6 chars) are required.' });
      return;
    }
    if (cleanCarPass.length < 4) {
      res.status(400).json({ error: 'Car Parking panel password must be at least 4 characters.' });
      return;
    }
    if (cleanMotoPass.length < 4) {
      res.status(400).json({ error: 'Motorcycle Parking panel password must be at least 4 characters.' });
      return;
    }

    const parsedCarRate = Number(carRate ?? 100);
    const parsedMotoRate = Number(motorcycleRate ?? 50);
    if (!Number.isFinite(parsedCarRate) || parsedCarRate < 0 || !Number.isFinite(parsedMotoRate) || parsedMotoRate < 0) {
      res.status(400).json({ error: 'Rates must be valid non-negative PKR amounts.' });
      return;
    }

    try {
      db.exec('BEGIN IMMEDIATE');
      const existingOwner = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'owner'").get() as { cnt: number };
      if (Number(existingOwner.cnt) > 0) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'System is already initialized. Please sign in.' });
        return;
      }

      const now = new Date().toISOString();
      const ownerRes = db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, pin_hash, role, department, is_active, created_at, updated_at, last_login_at)
           VALUES (?, ?, ?, NULL, 'owner', NULL, 1, ?, ?, ?)`
        )
        .run(cleanOwnerUser, cleanOwnerName, hashSecret(cleanOwnerPass), now, now, now);

      const carHash = hashSecret(cleanCarPass);
      const carStaffRes = db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, pin_hash, role, department, is_active, created_at, updated_at)
           VALUES ('car_panel', 'Car Parking Staff', ?, NULL, 'staff', 'car', 1, ?, ?)`
        )
        .run(carHash, now, now);
      const carStaffId = Number(carStaffRes.lastInsertRowid);
      upsertStaffPermissions(carStaffId, {
        ...EMPTY_STAFF_PERMISSIONS,
        viewDashboard: true,
        addEntry: true,
        printReceipts: true,
      });
      db.prepare(
        `INSERT INTO department_panels (department, password_hash, is_enabled, staff_id, updated_at)
         VALUES ('car', ?, 1, ?, ?)
         ON CONFLICT(department) DO UPDATE SET
           password_hash = excluded.password_hash,
           is_enabled = 1,
           staff_id = excluded.staff_id,
           updated_at = excluded.updated_at`
      ).run(carHash, carStaffId, now);

      const motoHash = hashSecret(cleanMotoPass);
      const motoStaffRes = db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, pin_hash, role, department, is_active, created_at, updated_at)
           VALUES ('motorcycle_panel', 'Motorcycle Parking Staff', ?, NULL, 'staff', 'motorcycle', 1, ?, ?)`
        )
        .run(motoHash, now, now);
      const motoStaffId = Number(motoStaffRes.lastInsertRowid);
      upsertStaffPermissions(motoStaffId, {
        ...EMPTY_STAFF_PERMISSIONS,
        viewDashboard: true,
        addEntry: true,
        printReceipts: true,
      });
      db.prepare(
        `INSERT INTO department_panels (department, password_hash, is_enabled, staff_id, updated_at)
         VALUES ('motorcycle', ?, 1, ?, ?)
         ON CONFLICT(department) DO UPDATE SET
           password_hash = excluded.password_hash,
           is_enabled = 1,
           staff_id = excluded.staff_id,
           updated_at = excluded.updated_at`
      ).run(motoHash, motoStaffId, now);

      db.prepare(`UPDATE settings SET car_rate = ?, motorcycle_rate = ?, updated_at = ? WHERE id = 1`).run(
        Math.round(parsedCarRate),
        Math.round(parsedMotoRate),
        now
      );

      const ownerId = Number(ownerRes.lastInsertRowid);
      writeAuditLog(
        ownerId,
        cleanOwnerUser,
        'owner',
        'INITIAL_SETUP',
        'Initialized owner and password-only Car & Motorcycle staff panels'
      );
      recordLoginAttempt({
        userId: ownerId,
        username: cleanOwnerUser,
        fullName: cleanOwnerName,
        role: 'owner',
        department: null,
        panelSelected: 'owner',
        status: 'success',
        reason: 'Initial system setup',
        ipAddress: getClientIp(req),
      });
      db.exec('COMMIT');

      const token = signSessionToken({
        userId: ownerId,
        username: cleanOwnerUser,
        fullName: cleanOwnerName,
        role: 'owner',
        department: null,
      });

      res.status(201).json({
        token,
        user: {
          id: ownerId,
          username: cleanOwnerUser,
          fullName: cleanOwnerName,
          role: 'owner',
          department: null,
          isActive: true,
          permissions: { ...FULL_OWNER_PERMISSIONS },
        },
      });
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      console.error('Bootstrap error:', err);
      res.status(500).json({ error: 'Failed to complete initial setup.' });
    }
  });

  // Panel 3: Owner / Admin Login
  app.post('/api/auth/owner/login', (req, res) => {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const deviceId = String(req.body?.deviceId || 'web-terminal').trim().slice(0, 64);
    const ipAddress = getClientIp(req);

    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    const now = new Date().toISOString();
    const userRow = db
      .prepare(
        "SELECT id, username, full_name, password_hash, role, is_active, revoked_at FROM users WHERE username = ? AND role = 'owner'"
      )
      .get(username) as Record<string, unknown> | undefined;

    if (
      !userRow ||
      Number(userRow.is_active) !== 1 ||
      Boolean(userRow.revoked_at) ||
      !verifySecret(password, String(userRow.password_hash))
    ) {
      recordLoginAttempt({
        userId: userRow ? Number(userRow.id) : null,
        username,
        fullName: userRow ? String(userRow.full_name) : username,
        role: 'owner',
        department: null,
        panelSelected: 'owner',
        status: 'failed',
        reason: 'Invalid owner credentials',
        deviceId,
        ipAddress,
      });
      res.status(401).json({ error: 'Invalid owner username or password.' });
      return;
    }

    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, Number(userRow.id));

    const user = {
      id: Number(userRow.id),
      username: String(userRow.username),
      fullName: String(userRow.full_name),
      role: 'owner' as const,
      department: null,
      isActive: true,
      permissions: { ...FULL_OWNER_PERMISSIONS },
    };

    recordLoginAttempt({
      userId: user.id,
      username: user.username,
      fullName: user.fullName,
      role: 'owner',
      department: null,
      panelSelected: 'owner',
      status: 'success',
      deviceId,
      ipAddress,
    });

    const token = signSessionToken({
      userId: user.id,
      username: user.username,
      fullName: user.fullName,
      role: 'owner',
      department: null,
    });
    res.json({ token, user });
  });

  // Panels 1 & 2: Password-Only Staff Login (Strictly Department-Isolated: Car Management OR Motorcycle Management)
  app.post('/api/auth/staff/login', (req, res) => {
    const departmentRaw = String(req.body?.department || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const deviceId = String(req.body?.deviceId || 'web-terminal').trim().slice(0, 64);
    const ipAddress = getClientIp(req);

    if (departmentRaw !== 'car' && departmentRaw !== 'motorcycle') {
      res.status(400).json({ error: 'Valid login panel department (car or motorcycle) is required.' });
      return;
    }
    const requestedDepartment = departmentRaw as StaffDepartment;
    const otherDepartment: StaffDepartment = requestedDepartment === 'car' ? 'motorcycle' : 'car';
    const deptLabel = requestedDepartment === 'car' ? 'Car Parking Panel' : 'Motorcycle Parking Panel';

    if (!password) {
      res.status(400).json({ error: 'Password is required.' });
      return;
    }

    const panel = getDepartmentPanelRow(requestedDepartment);
    if (!panel || Number(panel.is_enabled) !== 1) {
      recordLoginAttempt({
        userId: panel?.staff_id ? Number(panel.staff_id) : null,
        username: `${requestedDepartment}_panel`,
        fullName: deptLabel,
        role: 'staff',
        department: requestedDepartment,
        panelSelected: requestedDepartment,
        status: 'denied_inactive',
        reason: `${deptLabel} disabled by Admin`,
        deviceId,
        ipAddress,
      });
      res.status(403).json({
        error: `Access to the ${deptLabel} is currently disabled by the Admin.`,
      });
      return;
    }

    const storedHash = panel.password_hash ? String(panel.password_hash) : '';
    if (!storedHash) {
      recordLoginAttempt({
        userId: panel.staff_id ? Number(panel.staff_id) : null,
        username: `${requestedDepartment}_panel`,
        fullName: deptLabel,
        role: 'staff',
        department: requestedDepartment,
        panelSelected: requestedDepartment,
        status: 'failed',
        reason: `${deptLabel} password has not been set or was reset`,
        deviceId,
        ipAddress,
      });
      res.status(403).json({
        error: `${deptLabel} password is not set. Contact the Admin to set a password.`,
      });
      return;
    }

    if (!verifySecret(password, storedHash)) {
      const otherPanel = getDepartmentPanelRow(otherDepartment);
      const matchedOtherDept =
        otherPanel?.password_hash && verifySecret(password, String(otherPanel.password_hash));

      recordLoginAttempt({
        userId: panel.staff_id ? Number(panel.staff_id) : null,
        username: `${requestedDepartment}_panel`,
        fullName: deptLabel,
        role: 'staff',
        department: matchedOtherDept ? otherDepartment : requestedDepartment,
        panelSelected: requestedDepartment,
        status: matchedOtherDept ? 'denied_department' : 'failed',
        reason: matchedOtherDept
          ? `Attempted ${requestedDepartment} panel with ${otherDepartment} panel password`
          : `Incorrect password entered on ${deptLabel}`,
        deviceId,
        ipAddress,
      });
      if (matchedOtherDept) {
        writeAuditLog(
          null,
          `${requestedDepartment}_panel`,
          'staff',
          'DEPARTMENT_LOGIN_MISMATCH',
          `Blocked cross-department password attempt on ${deptLabel}`
        );
      }
      res.status(401).json({ error: `Incorrect password for ${deptLabel}. Please try again.` });
      return;
    }

    const staffRow = ensureDepartmentPanelStaff(requestedDepartment, storedHash);
    const staffId = Number(staffRow.id);
    const staffUsername = String(staffRow.username);
    const staffFullName = String(staffRow.full_name);

    if (staffRow.revoked_at) {
      recordLoginAttempt({
        userId: staffId,
        username: staffUsername,
        fullName: staffFullName,
        role: 'staff',
        department: requestedDepartment,
        panelSelected: requestedDepartment,
        status: 'denied_revoked',
        reason: 'Linked operator access revoked',
        deviceId,
        ipAddress,
      });
      res.status(403).json({ error: 'Access permanently revoked. Contact the Admin.' });
      return;
    }

    if (Number(staffRow.is_active) !== 1) {
      db.prepare('UPDATE users SET is_active = 1 WHERE id = ?').run(staffId);
    }

    const permissions = getStaffPermissions(staffId);
    const rawDeviceToken = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();

    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, staffId);
    db.prepare(
      `INSERT INTO staff_devices (device_id, staff_id, device_token_hash, last_seen_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(device_id, staff_id) DO UPDATE SET
         device_token_hash = excluded.device_token_hash,
         last_seen_at = excluded.last_seen_at`
    ).run(deviceId, staffId, hashToken(rawDeviceToken), now);

    recordLoginAttempt({
      userId: staffId,
      username: staffUsername,
      fullName: staffFullName,
      role: 'staff',
      department: requestedDepartment,
      panelSelected: requestedDepartment,
      status: 'success',
      reason: `Password-only login to ${deptLabel}`,
      deviceId,
      ipAddress,
    });

    const token = signSessionToken({
      userId: staffId,
      username: staffUsername,
      fullName: staffFullName,
      role: 'staff',
      department: requestedDepartment,
    });

    res.json({
      token,
      deviceSyncToken: rawDeviceToken,
      user: {
        id: staffId,
        username: staffUsername,
        fullName: staffFullName,
        role: 'staff',
        department: requestedDepartment,
        isActive: true,
        permissions,
      },
    });
  });

  // Refresh Staff JWT Using Registered Offline Device Sync Token
  app.post('/api/auth/device-refresh', (req, res) => {
    const deviceId = String(req.body?.deviceId || req.headers['x-device-id'] || '').trim().slice(0, 64);
    const deviceSyncToken = String(req.body?.deviceSyncToken || req.headers['x-device-sync-token'] || '').trim();

    if (!deviceId || !deviceSyncToken) {
      res.status(400).json({ error: 'Device credentials are required.' });
      return;
    }

    const tokenHash = hashToken(deviceSyncToken);
    const devRow = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.role, u.department, u.is_active, u.revoked_at
         FROM staff_devices sd
         JOIN users u ON u.id = sd.staff_id
         WHERE sd.device_id = ? AND sd.device_token_hash = ? AND u.role = 'staff'`
      )
      .get(deviceId, tokenHash) as Record<string, unknown> | undefined;

    if (!devRow || devRow.revoked_at || Number(devRow.is_active) !== 1) {
      res.status(401).json({ error: 'Device session is invalid, deactivated, or permanently revoked.' });
      return;
    }

    const staffDept = String(devRow.department || 'car') as StaffDepartment;
    if (!isDepartmentPanelEnabled(staffDept)) {
      res.status(401).json({ error: 'Department panel is currently disabled by the Admin.' });
      return;
    }

    const staffId = Number(devRow.id);
    const staffUsername = String(devRow.username);
    const staffFullName = String(devRow.full_name);
    const permissions = getStaffPermissions(staffId);

    db.prepare('UPDATE staff_devices SET last_seen_at = ? WHERE device_id = ? AND staff_id = ?').run(
      new Date().toISOString(),
      deviceId,
      staffId
    );

    const token = signSessionToken({
      userId: staffId,
      username: staffUsername,
      fullName: staffFullName,
      role: 'staff',
      department: staffDept,
    });

    res.json({
      token,
      user: {
        id: staffId,
        username: staffUsername,
        fullName: staffFullName,
        role: 'staff',
        department: staffDept,
        isActive: true,
        permissions,
      },
    });
  });

  // Current Authenticated User (Always reflects live DB permissions & status)
  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: { ...req.user, isActive: true } });
  });

  // Live Cross-Device Event Stream (SSE)
  app.get('/api/events', requireAuth, (req: AuthedRequest, res) => {
    req.socket?.setNoDelay?.(true);
    res.socket?.setNoDelay?.(true);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const client: SseClient = {
      res,
      userId: req.user!.id,
      role: req.user!.role,
      department: req.user!.department,
    };
    sseClients.add(client);

    try {
      res.write(`retry: 3000\nevent: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    } catch {
      sseClients.delete(client);
      return;
    }

    const heartbeat = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(client);
      }
    }, 15000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(client);
    });
  });

  // Operational Settings (Safe read for Staff & Owner)
  app.get('/api/settings', (_req, res) => {
    const row = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown>;
    res.json({ settings: mapSettingsRow(row), dataResetAt: getDataResetAt() });
  });

  // Department-Scoped Staff Dashboard Summary (Permission: viewDashboard; Revenue gated by viewFinancialReports)
  app.get('/api/staff/summary', requireAuth, requirePermission('viewDashboard'), (req: AuthedRequest, res) => {
    ensurePktMidnightRollover('request_guard');
    const user = req.user!;
    const todayPkt = getPktDateStr();
    const isScopedDept = user.role === 'staff' && Boolean(user.department) && user.department !== 'both';
    const deptFilterSql = isScopedDept ? 'AND vehicle_type = ?' : '';
    const deptParams = isScopedDept && user.department ? [todayPkt, user.department] : [todayPkt];

    const counts = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_count,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as motorcycle_count,
           COUNT(*) as total_vehicles,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN parking_amount ELSE 0 END), 0) as car_revenue,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN parking_amount ELSE 0 END), 0) as motorcycle_revenue
         FROM parking_entries
         WHERE entry_pkt_date = ? AND COALESCE(is_deleted, 0) = 0 ${deptFilterSql}`
      )
      .get(...deptParams) as Record<string, unknown>;

    const settingsRow = db.prepare('SELECT token_reset_daily FROM settings WHERE id = 1').get() as
      | { token_reset_daily?: number }
      | undefined;
    const tokenResetDaily = settingsRow?.token_reset_daily === undefined ? true : Boolean(Number(settingsRow.token_reset_daily));
    const counterScope = tokenResetDaily ? todayPkt : 'ALL';

    const carCounterRow = db
      .prepare("SELECT last_assigned_number FROM daily_token_counters WHERE token_date = ? AND vehicle_type = 'car'")
      .get(counterScope) as Record<string, unknown> | undefined;
    const motoCounterRow = db
      .prepare("SELECT last_assigned_number FROM daily_token_counters WHERE token_date = ? AND vehicle_type = 'motorcycle'")
      .get(counterScope) as Record<string, unknown> | undefined;

    const carLastAssignedToken = carCounterRow ? Number(carCounterRow.last_assigned_number) : 0;
    const motorcycleLastAssignedToken = motoCounterRow ? Number(motoCounterRow.last_assigned_number) : 0;
    const lastAssignedToken =
      user.department === 'motorcycle'
        ? motorcycleLastAssignedToken
        : user.department === 'car'
        ? carLastAssignedToken
        : Math.max(carLastAssignedToken, motorcycleLastAssignedToken);

    const recentRows = db
      .prepare(
        `SELECT * FROM parking_entries
         WHERE entry_pkt_date = ? AND COALESCE(is_deleted, 0) = 0 ${deptFilterSql}
         ORDER BY id DESC
         LIMIT 25`
      )
      .all(...deptParams) as Array<Record<string, unknown>>;

    const financialAllowed = user.role === 'owner' || user.permissions.viewFinancialReports;

    res.json({
      pktDate: todayPkt,
      department: user.department,
      financialAllowed,
      carCount: Number(counts.car_count),
      motorcycleCount: Number(counts.motorcycle_count),
      totalVehicles: Number(counts.total_vehicles),
      carRevenue: financialAllowed ? Number(counts.car_revenue) : 0,
      motorcycleRevenue: financialAllowed ? Number(counts.motorcycle_revenue) : 0,
      lastAssignedToken,
      carLastAssignedToken,
      motorcycleLastAssignedToken,
      recentEntries: recentRows.map(mapEntryRow),
    });
  });

  // Create Entry (Independent Car vs Motorcycle Token Counters, Department-Isolated)
  app.post('/api/entries', requireAuth, requirePermission('addEntry'), (req: AuthedRequest, res) => {
    const user = req.user!;
    const rawPlate = String(req.body?.vehicleRegistration || '');
    const vehicleRegistration = normalizePlate(rawPlate);
    const vehicleType = String(req.body?.vehicleType || '');
    const clientEntryId = String(req.body?.clientEntryId || crypto.randomUUID()).trim();
    const deviceId = String(req.body?.deviceId || 'web-terminal').trim().slice(0, 64);

    if (!vehicleRegistration || vehicleRegistration.length < 2 || vehicleRegistration.length > 24) {
      res.status(400).json({ error: 'Enter a valid vehicle registration number (2–24 characters).' });
      return;
    }
    if (!/^[A-Z0-9\-\s]+$/.test(vehicleRegistration)) {
      res.status(400).json({ error: 'Registration number may only contain letters, numbers, spaces, and hyphens.' });
      return;
    }
    if (vehicleType !== 'car' && vehicleType !== 'motorcycle') {
      res.status(400).json({ error: 'Vehicle type must be car or motorcycle.' });
      return;
    }

    if (user.role === 'staff' && user.department !== 'both' && user.department !== vehicleType) {
      writeAuditLog(
        user.id,
        user.username,
        'staff',
        'DEPARTMENT_MISMATCH_ENTRY',
        `Denied ${user.department} staff ${user.username} from creating ${vehicleType} entry (${vehicleRegistration})`
      );
      res.status(403).json({
        error: `Access denied: Your account is restricted to ${user.department} entries only.`,
      });
      return;
    }

    ensurePktMidnightRollover('request_guard');

    try {
      const txResult = withImmediateTx(() => {
        // 1. Idempotency check by clientEntryId
        const existingByClient = db
          .prepare('SELECT * FROM parking_entries WHERE client_entry_id = ?')
          .get(clientEntryId) as Record<string, unknown> | undefined;
        if (existingByClient) {
          return { entry: mapEntryRow(existingByClient), duplicatePrevented: true };
        }

        const now = new Date();
        const nowIso = now.toISOString();
        const pktDate = getPktDateStr(now);
        const compactDate = getPktCompactDate(now);

        // 2. Rapid double-ENTER protection (within 3 seconds for identical plate & vehicleType on same PKT day)
        const recentCutoff = new Date(now.getTime() - 3000).toISOString();
        const recentDuplicate = db
          .prepare(
            `SELECT * FROM parking_entries
             WHERE vehicle_registration = ? AND vehicle_type = ? AND entry_pkt_date = ? AND COALESCE(is_deleted, 0) = 0 AND created_at >= ?
             ORDER BY id DESC LIMIT 1`
          )
          .get(vehicleRegistration, vehicleType, pktDate, recentCutoff) as Record<string, unknown> | undefined;
        if (recentDuplicate) {
          return { entry: mapEntryRow(recentDuplicate), duplicatePrevented: true };
        }

        // 3. Snapshot current parking rate and token configuration at entry time
        const settingsRow = db
          .prepare(
            `SELECT car_rate, motorcycle_rate, car_token_start, motorcycle_token_start,
                    car_token_prefix, motorcycle_token_prefix, token_reset_daily
             FROM settings WHERE id = 1`
          )
          .get() as Record<string, unknown>;

        const parkingAmount =
          vehicleType === 'car' ? Number(settingsRow.car_rate) : Number(settingsRow.motorcycle_rate);
        const tokenResetDaily =
          settingsRow.token_reset_daily === undefined ? true : Boolean(Number(settingsRow.token_reset_daily));
        const startNum = Math.max(
          1,
          Math.round(
            vehicleType === 'car'
              ? Number(settingsRow.car_token_start || 1)
              : Number(settingsRow.motorcycle_token_start || 1)
          )
        );
        const rawPrefix =
          vehicleType === 'car'
            ? String(settingsRow.car_token_prefix || 'C')
            : String(settingsRow.motorcycle_token_prefix || 'M');
        const prefix =
          rawPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) ||
          (vehicleType === 'car' ? 'C' : 'M');

        const counterScope = tokenResetDaily ? pktDate : 'ALL';

        // 4. Atomic independent Car / Motorcycle sequential token increment grounded against existing entries
        const maxEntryRow = (
          tokenResetDaily
            ? db
                .prepare(
                  'SELECT COALESCE(MAX(daily_token_number), 0) as max_tok FROM parking_entries WHERE token_date = ? AND vehicle_type = ?'
                )
                .get(pktDate, vehicleType)
            : db
                .prepare(
                  'SELECT COALESCE(MAX(daily_token_number), 0) as max_tok FROM parking_entries WHERE vehicle_type = ?'
                )
                .get(vehicleType)
        ) as { max_tok?: number } | undefined;
        const maxExistingToken = Number(maxEntryRow?.max_tok || 0);

        db.prepare(
          `INSERT OR IGNORE INTO daily_token_counters (token_date, vehicle_type, last_assigned_number, updated_at)
           VALUES (?, ?, 0, ?)`
        ).run(counterScope, vehicleType, nowIso);

        const counterBefore = db
          .prepare('SELECT last_assigned_number FROM daily_token_counters WHERE token_date = ? AND vehicle_type = ?')
          .get(counterScope, vehicleType) as { last_assigned_number: number } | undefined;

        const lastAssigned = Math.max(Number(counterBefore?.last_assigned_number || 0), maxExistingToken);
        let dailyTokenNumber =
          lastAssigned === 0 ? startNum : Math.max(lastAssigned + 1, startNum);

        // Guard against collision with an existing entry on the same date & vehicle type
        while (
          db
            .prepare('SELECT id FROM parking_entries WHERE token_date = ? AND vehicle_type = ? AND daily_token_number = ?')
            .get(pktDate, vehicleType, dailyTokenNumber)
        ) {
          dailyTokenNumber++;
        }

        db.prepare(
          `UPDATE daily_token_counters
           SET last_assigned_number = ?, updated_at = ?
           WHERE token_date = ? AND vehicle_type = ?`
        ).run(dailyTokenNumber, nowIso, counterScope, vehicleType);

        const ticketNumber = `SYT-${prefix}-${compactDate}-${String(dailyTokenNumber).padStart(4, '0')}`;

        const insertRes = db
          .prepare(
            `INSERT INTO parking_entries (
               client_entry_id, ticket_number, daily_token_number, offline_token_ref,
               token_date, vehicle_registration, vehicle_type, parking_amount,
               entry_datetime, entry_pkt_date, staff_id, staff_name, sync_status, device_id, created_at
             ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, ?)`
          )
          .run(
            clientEntryId,
            ticketNumber,
            dailyTokenNumber,
            pktDate,
            vehicleRegistration,
            vehicleType,
            parkingAmount,
            nowIso,
            pktDate,
            user.id,
            user.fullName,
            deviceId,
            nowIso
          );

        const createdRow = db
          .prepare('SELECT * FROM parking_entries WHERE id = ?')
          .get(Number(insertRes.lastInsertRowid)) as Record<string, unknown>;

        enqueueDriveSync(clientEntryId, pktDate, 'upsert');

        return { entry: mapEntryRow(createdRow), duplicatePrevented: false };
      });

      if (txResult.duplicatePrevented) {
        res.status(200).json(txResult);
        return;
      }

      broadcastRealtimeEvent('entry_created', { entry: txResult.entry });
      res.status(201).json(txResult);
    } catch (err) {
      console.error('Create entry error:', err);
      res.status(500).json({ error: 'Failed to save parking entry.' });
    }
  });

  // Sync Offline Entries (Idempotent, Revocation-Safe, Department-Validated)
  app.post('/api/entries/sync', (req, res) => {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const deviceSyncToken = String(req.headers['x-device-sync-token'] || '');
    const headerDeviceId = String(req.headers['x-device-id'] || '');

    let authorizedUser: {
      id: number;
      username: string;
      fullName: string;
      role: 'owner' | 'staff';
      department: StaffDepartment | null;
      permissions: StaffPermissions;
    } | null = null;

    const payload = verifySessionToken(bearerToken);
    if (payload) {
      const userRow = db
        .prepare('SELECT id, username, full_name, role, department, is_active, revoked_at FROM users WHERE id = ?')
        .get(payload.userId) as Record<string, unknown> | undefined;
      if (userRow && !userRow.revoked_at && Number(userRow.is_active) === 1) {
        const role = String(userRow.role) as 'owner' | 'staff';
        const dept = role === 'staff' ? ((String(userRow.department || 'car') as StaffDepartment)) : null;
        if (role !== 'staff' || !dept || isDepartmentPanelEnabled(dept)) {
          authorizedUser = {
            id: Number(userRow.id),
            username: String(userRow.username),
            fullName: String(userRow.full_name),
            role,
            department: dept,
            permissions: role === 'owner' ? { ...FULL_OWNER_PERMISSIONS } : getStaffPermissions(Number(userRow.id)),
          };
        }
      }
    } else if (deviceSyncToken && headerDeviceId) {
      const tokenHash = hashToken(deviceSyncToken);
      const devRow = db
        .prepare(
          `SELECT u.id, u.username, u.full_name, u.role, u.department, u.is_active, u.revoked_at
           FROM staff_devices sd
           JOIN users u ON u.id = sd.staff_id
           WHERE sd.device_id = ? AND sd.device_token_hash = ?`
        )
        .get(headerDeviceId, tokenHash) as Record<string, unknown> | undefined;
      if (devRow && !devRow.revoked_at && Number(devRow.is_active) === 1) {
        const role = String(devRow.role) as 'owner' | 'staff';
        const dept = role === 'staff' ? ((String(devRow.department || 'car') as StaffDepartment)) : null;
        if (role !== 'staff' || !dept || isDepartmentPanelEnabled(dept)) {
          authorizedUser = {
            id: Number(devRow.id),
            username: String(devRow.username),
            fullName: String(devRow.full_name),
            role,
            department: dept,
            permissions: role === 'owner' ? { ...FULL_OWNER_PERMISSIONS } : getStaffPermissions(Number(devRow.id)),
          };
          db.prepare('UPDATE staff_devices SET last_seen_at = ? WHERE device_id = ? AND staff_id = ?').run(
            new Date().toISOString(),
            headerDeviceId,
            authorizedUser.id
          );
        }
      }
    }

    if (!authorizedUser) {
      res.status(401).json({ error: 'Valid staff session or registered device token required for sync.' });
      return;
    }

    if (authorizedUser.role === 'staff' && !authorizedUser.permissions.addEntry) {
      writeAuditLog(
        authorizedUser.id,
        authorizedUser.username,
        'staff',
        'UNAUTHORIZED_SYNC_BLOCKED',
        `Blocked offline sync attempt by ${authorizedUser.username} (addEntry permission disabled)`
      );
      res.status(403).json({ error: 'Permission denied: addEntry permission is disabled.' });
      return;
    }

    const rawEntries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    if (rawEntries.length === 0) {
      res.json({ synced: [], reconciled: [] });
      return;
    }

    try {
      const syncedResults = withImmediateTx(() => {
        const results: Array<{
          clientEntryId: string;
          status: 'synced' | 'reconciled' | 'already_synced' | 'discarded_pre_reset';
          entry: unknown;
        }> = [];
        const nowIso = new Date().toISOString();
        const dataResetAt = getDataResetAt();

        for (const item of rawEntries) {
          const clientEntryId = String(item?.clientEntryId || '').trim();
          const vehicleRegistration = normalizePlate(String(item?.vehicleRegistration || ''));
          const vehicleType = String(item?.vehicleType || '');
          const parkingAmount = Math.round(Number(item?.parkingAmount || 0));
          const entryDatetime = String(item?.entryDatetime || nowIso);
          const entryPktDate = String(item?.entryPktDate || getPktDateStr(new Date(entryDatetime)));
          const offlineTokenNumber = Math.max(1, Math.round(Number(item?.dailyTokenNumber || item?.offlineTokenNumber || 1)));
          const deviceId = String(item?.deviceId || headerDeviceId || 'offline-device').slice(0, 64);

          if (!clientEntryId || !vehicleRegistration || (vehicleType !== 'car' && vehicleType !== 'motorcycle')) {
            continue;
          }
          if (dataResetAt && entryDatetime < dataResetAt) {
            results.push({
              clientEntryId,
              status: 'discarded_pre_reset',
              entry: item,
            });
            continue;
          }
          if (authorizedUser.role === 'staff' && authorizedUser.department !== 'both' && authorizedUser.department !== vehicleType) {
            writeAuditLog(
              authorizedUser.id,
              authorizedUser.username,
              'staff',
              'DEPARTMENT_MISMATCH_SYNC',
              `Skipped offline ${vehicleType} entry (${vehicleRegistration}) for ${authorizedUser.department} staff`
            );
            continue;
          }

          const existing = db
            .prepare('SELECT * FROM parking_entries WHERE client_entry_id = ?')
            .get(clientEntryId) as Record<string, unknown> | undefined;
          if (existing) {
            const hasCloudMeta = typeof item?.editCount === 'number' || typeof item?.isDeleted === 'boolean';
            if (hasCloudMeta) {
              const existingEditCount = Number(existing.edit_count || 0);
              const existingDeleted = Boolean(Number(existing.is_deleted || 0));
              const existingUpdatedAt = existing.updated_at ? String(existing.updated_at) : String(existing.created_at || '');
              const incomingEditCount = typeof item?.editCount === 'number' ? Math.max(0, Math.round(item.editCount)) : existingEditCount;
              const incomingDeleted = typeof item?.isDeleted === 'boolean' ? Boolean(item.isDeleted) : existingDeleted;
              const incomingUpdatedAt = item?.updatedAt ? String(item.updatedAt) : '';

              const isNewerEdit = incomingEditCount > existingEditCount;
              const isNewerToggle =
                incomingDeleted !== existingDeleted &&
                incomingEditCount >= existingEditCount &&
                Boolean(incomingUpdatedAt) &&
                (!existing.updated_at || incomingUpdatedAt > existingUpdatedAt);

              if (isNewerEdit || isNewerToggle) {
                const effectiveUpdatedAt = incomingUpdatedAt || nowIso;
                db.prepare(
                  `UPDATE parking_entries
                   SET vehicle_registration = ?,
                       vehicle_type = ?,
                       parking_amount = ?,
                       is_deleted = ?,
                       edit_count = ?,
                       has_undoable_edit = ?,
                       last_edited_by_name = ?,
                       updated_at = ?
                   WHERE id = ?`
                ).run(
                  vehicleRegistration,
                  vehicleType,
                  parkingAmount,
                  incomingDeleted ? 1 : 0,
                  Math.max(existingEditCount, incomingEditCount),
                  typeof item?.hasUndoableEdit === 'boolean' ? (item.hasUndoableEdit ? 1 : 0) : Number(existing.has_undoable_edit || 0),
                  item?.lastEditedByName !== undefined
                    ? item.lastEditedByName
                      ? String(item.lastEditedByName).slice(0, 64)
                      : null
                    : existing.last_edited_by_name
                    ? String(existing.last_edited_by_name)
                    : null,
                  effectiveUpdatedAt,
                  Number(existing.id)
                );
                const updatedRow = db
                  .prepare('SELECT * FROM parking_entries WHERE id = ?')
                  .get(Number(existing.id)) as Record<string, unknown>;
                const mappedUpdated = mapEntryRow(updatedRow);
                enqueueDriveSync(clientEntryId, mappedUpdated.entryPktDate, mappedUpdated.isDeleted ? 'delete' : 'upsert');
                results.push({
                  clientEntryId,
                  status: 'reconciled',
                  entry: mappedUpdated,
                });
                continue;
              }
            }

            results.push({
              clientEntryId,
              status: 'already_synced',
              entry: mapEntryRow(existing),
            });
            continue;
          }

          const entryStaffId = authorizedUser.id;
          const entryStaffName = authorizedUser.fullName;

          const syncSettings = db
            .prepare(
              'SELECT car_token_start, motorcycle_token_start, car_token_prefix, motorcycle_token_prefix, token_reset_daily FROM settings WHERE id = 1'
            )
            .get() as Record<string, unknown>;
          const tokenResetDaily =
            syncSettings?.token_reset_daily === undefined ? true : Boolean(Number(syncSettings.token_reset_daily));
          const counterScope = tokenResetDaily ? entryPktDate : 'ALL';
          const startNum = Math.max(
            1,
            Math.round(
              vehicleType === 'car'
                ? Number(syncSettings?.car_token_start || 1)
                : Number(syncSettings?.motorcycle_token_start || 1)
            )
          );
          const rawPrefix =
            vehicleType === 'car'
              ? String(syncSettings?.car_token_prefix || 'C')
              : String(syncSettings?.motorcycle_token_prefix || 'M');
          const prefix =
            rawPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) ||
            (vehicleType === 'car' ? 'C' : 'M');

          db.prepare(
            `INSERT OR IGNORE INTO daily_token_counters (token_date, vehicle_type, last_assigned_number, updated_at)
             VALUES (?, ?, 0, ?)`
          ).run(counterScope, vehicleType, nowIso);

          const tokenCollision = db
            .prepare('SELECT id FROM parking_entries WHERE token_date = ? AND vehicle_type = ? AND daily_token_number = ?')
            .get(entryPktDate, vehicleType, offlineTokenNumber);

          let finalTokenNumber = offlineTokenNumber;
          let offlineTokenRef: number | null = null;
          let syncStatus: 'synced' | 'reconciled' = 'synced';

          if (tokenCollision) {
            const maxEntryRow = (
              tokenResetDaily
                ? db
                    .prepare(
                      'SELECT COALESCE(MAX(daily_token_number), 0) as max_tok FROM parking_entries WHERE token_date = ? AND vehicle_type = ?'
                    )
                    .get(entryPktDate, vehicleType)
                : db
                    .prepare(
                      'SELECT COALESCE(MAX(daily_token_number), 0) as max_tok FROM parking_entries WHERE vehicle_type = ?'
                    )
                    .get(vehicleType)
            ) as { max_tok?: number } | undefined;
            const counterRow = db
              .prepare('SELECT last_assigned_number FROM daily_token_counters WHERE token_date = ? AND vehicle_type = ?')
              .get(counterScope, vehicleType) as { last_assigned_number: number } | undefined;
            const lastAssigned = Math.max(Number(counterRow?.last_assigned_number || 0), Number(maxEntryRow?.max_tok || 0));
            finalTokenNumber = Math.max(lastAssigned + 1, startNum);
            while (
              db
                .prepare('SELECT id FROM parking_entries WHERE token_date = ? AND vehicle_type = ? AND daily_token_number = ?')
                .get(entryPktDate, vehicleType, finalTokenNumber)
            ) {
              finalTokenNumber++;
            }
            db.prepare(
              `UPDATE daily_token_counters
               SET last_assigned_number = ?, updated_at = ?
               WHERE token_date = ? AND vehicle_type = ?`
            ).run(finalTokenNumber, nowIso, counterScope, vehicleType);
            offlineTokenRef = offlineTokenNumber;
            syncStatus = 'reconciled';
          } else {
            db.prepare(
              `UPDATE daily_token_counters
               SET last_assigned_number = MAX(last_assigned_number, ?), updated_at = ?
               WHERE token_date = ? AND vehicle_type = ?`
            ).run(finalTokenNumber, nowIso, counterScope, vehicleType);
          }

          const compactDate = entryPktDate.replace(/-/g, '');
          const ticketNumber = `SYT-${prefix}-${compactDate}-${String(finalTokenNumber).padStart(4, '0')}`;

          const insertRes = db
            .prepare(
              `INSERT INTO parking_entries (
                 client_entry_id, ticket_number, daily_token_number, offline_token_ref,
                 token_date, vehicle_registration, vehicle_type, parking_amount,
                 entry_datetime, entry_pkt_date, staff_id, staff_name, sync_status, device_id, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              clientEntryId,
              ticketNumber,
              finalTokenNumber,
              offlineTokenRef,
              entryPktDate,
              vehicleRegistration,
              vehicleType,
              parkingAmount,
              entryDatetime,
              entryPktDate,
              entryStaffId,
              entryStaffName,
              syncStatus,
              deviceId,
              nowIso
            );

          const insertedRow = db
            .prepare('SELECT * FROM parking_entries WHERE id = ?')
            .get(Number(insertRes.lastInsertRowid)) as Record<string, unknown>;

          enqueueDriveSync(clientEntryId, entryPktDate, 'upsert');

          results.push({
            clientEntryId,
            status: syncStatus,
            entry: mapEntryRow(insertedRow),
          });
        }
        return results;
      });

      const changed = syncedResults.filter((r) => r.status !== 'already_synced' && r.status !== 'discarded_pre_reset');
      if (changed.length > 0) {
        for (const item of changed) {
          const entryObj = item.entry as Record<string, unknown> | undefined;
          if (item.status === 'reconciled' && entryObj && Boolean(entryObj.isDeleted)) {
            broadcastRealtimeEvent('entry_deleted', { entryId: Number(entryObj.id || 0), entry: entryObj });
          } else if (item.status === 'reconciled' && entryObj) {
            broadcastRealtimeEvent('entry_updated', { entry: entryObj });
          }
        }
        broadcastRealtimeEvent('entries_synced', { count: changed.length });
      }
      res.json({ results: syncedResults });
    } catch (err) {
      console.error('Offline sync error:', err);
      res.status(500).json({ error: 'Failed to synchronize offline entries.' });
    }
  });

  // Shared Transaction Helpers for Entry Edit, Undo Edit, Soft-Delete & Restore
  function handleEditEntry(req: AuthedRequest, res: Response, isOwnerRoute: boolean): void {
    const user = req.user!;
    const entryId = Number(req.params.id);
    if (!Number.isInteger(entryId) || entryId <= 0) {
      res.status(400).json({ error: 'Invalid entry ID.' });
      return;
    }

    const existing = db.prepare('SELECT * FROM parking_entries WHERE id = ?').get(entryId) as
      | Record<string, unknown>
      | undefined;
    if (!existing || Number(existing.is_deleted || 0) === 1) {
      res.status(404).json({ error: 'Parking entry not found or already deleted.' });
      return;
    }

    const currentDept = String(existing.vehicle_type) as 'car' | 'motorcycle';
    if (!isOwnerRoute && user.role === 'staff' && user.department !== 'both' && user.department !== currentDept) {
      writeAuditLog(
        user.id,
        user.username,
        'staff',
        'DEPARTMENT_MISMATCH_EDIT',
        `Denied ${user.department} staff ${user.username} from editing ${currentDept} entry #${entryId}`
      );
      res.status(403).json({ error: 'Access denied: Cannot edit entries belonging to another department.' });
      return;
    }

    const nextReg = normalizePlate(String(req.body?.vehicleRegistration || existing.vehicle_registration));
    const reason = String(req.body?.reason || '').trim().slice(0, 200);
    if (!nextReg || nextReg.length < 2 || nextReg.length > 24 || !/^[A-Z0-9\-\s]+$/.test(nextReg)) {
      res.status(400).json({ error: 'Enter a valid vehicle registration number (2–24 characters).' });
      return;
    }

    let nextType = currentDept;
    let nextAmount = Number(existing.parking_amount);
    if (isOwnerRoute) {
      if (req.body?.vehicleType === 'car' || req.body?.vehicleType === 'motorcycle') {
        nextType = req.body.vehicleType;
      }
      if (req.body?.parkingAmount !== undefined) {
        const parsedAmt = Number(req.body.parkingAmount);
        if (!Number.isFinite(parsedAmt) || parsedAmt < 0) {
          res.status(400).json({ error: 'Parking amount must be a valid non-negative number.' });
          return;
        }
        nextAmount = Math.round(parsedAmt);
      }
    }

    const prevReg = String(existing.vehicle_registration);
    const prevAmount = Number(existing.parking_amount);
    if (nextReg === prevReg && nextType === currentDept && nextAmount === prevAmount) {
      res.status(400).json({ error: 'No changes detected on this entry.' });
      return;
    }

    const now = new Date().toISOString();
    try {
      const mapped = withImmediateTx(() => {
        const entryTokenDate = String(existing.token_date);
        let nextTokenNumber = Number(existing.daily_token_number);
        let nextTicketNumber = String(existing.ticket_number);

        if (nextType !== currentDept) {
          const collision = db
            .prepare(
              'SELECT id FROM parking_entries WHERE token_date = ? AND vehicle_type = ? AND daily_token_number = ? AND id != ?'
            )
            .get(entryTokenDate, nextType, nextTokenNumber, entryId);
          if (collision) {
            const settingsRow = db
              .prepare(
                'SELECT car_token_start, motorcycle_token_start, car_token_prefix, motorcycle_token_prefix, token_reset_daily FROM settings WHERE id = 1'
              )
              .get() as Record<string, unknown>;
            const tokenResetDaily =
              settingsRow?.token_reset_daily === undefined ? true : Boolean(Number(settingsRow.token_reset_daily));
            const counterScope = tokenResetDaily ? entryTokenDate : 'ALL';
            const startNum = Math.max(
              1,
              Math.round(
                nextType === 'car'
                  ? Number(settingsRow?.car_token_start || 1)
                  : Number(settingsRow?.motorcycle_token_start || 1)
              )
            );
            const rawPrefix =
              nextType === 'car'
                ? String(settingsRow?.car_token_prefix || 'C')
                : String(settingsRow?.motorcycle_token_prefix || 'M');
            const prefix =
              rawPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) ||
              (nextType === 'car' ? 'C' : 'M');
            const maxEntryRow = (
              tokenResetDaily
                ? db
                    .prepare(
                      'SELECT COALESCE(MAX(daily_token_number), 0) as max_tok FROM parking_entries WHERE token_date = ? AND vehicle_type = ?'
                    )
                    .get(entryTokenDate, nextType)
                : db
                    .prepare(
                      'SELECT COALESCE(MAX(daily_token_number), 0) as max_tok FROM parking_entries WHERE vehicle_type = ?'
                    )
                    .get(nextType)
            ) as { max_tok?: number } | undefined;
            db.prepare(
              `INSERT OR IGNORE INTO daily_token_counters (token_date, vehicle_type, last_assigned_number, updated_at)
               VALUES (?, ?, 0, ?)`
            ).run(counterScope, nextType, now);
            const counterRow = db
              .prepare('SELECT last_assigned_number FROM daily_token_counters WHERE token_date = ? AND vehicle_type = ?')
              .get(counterScope, nextType) as { last_assigned_number: number } | undefined;
            const lastAssigned = Math.max(Number(counterRow?.last_assigned_number || 0), Number(maxEntryRow?.max_tok || 0));
            nextTokenNumber = lastAssigned === 0 ? startNum : Math.max(lastAssigned + 1, startNum);
            while (
              db
                .prepare('SELECT id FROM parking_entries WHERE token_date = ? AND vehicle_type = ? AND daily_token_number = ?')
                .get(entryTokenDate, nextType, nextTokenNumber)
            ) {
              nextTokenNumber++;
            }
            db.prepare(
              `UPDATE daily_token_counters
               SET last_assigned_number = MAX(last_assigned_number, ?), updated_at = ?
               WHERE token_date = ? AND vehicle_type = ?`
            ).run(nextTokenNumber, now, counterScope, nextType);
            nextTicketNumber = `SYT-${prefix}-${entryTokenDate.replace(/-/g, '')}-${String(nextTokenNumber).padStart(4, '0')}`;
          }
        }

        db.prepare(
          `INSERT INTO entry_modification_history (
             entry_id, ticket_number, action,
             previous_vehicle_registration, previous_vehicle_type, previous_parking_amount,
             new_vehicle_registration, new_vehicle_type, new_parking_amount,
             modified_by_id, modified_by_username, modified_by_name, modified_by_role,
             reason, is_undone, created_at
           ) VALUES (?, ?, 'edit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
        ).run(
          entryId,
          nextTicketNumber,
          prevReg,
          currentDept,
          prevAmount,
          nextReg,
          nextType,
          nextAmount,
          user.id,
          user.username,
          user.fullName,
          user.role,
          reason,
          now
        );

        db.prepare(
          `UPDATE parking_entries
           SET vehicle_registration = ?,
               vehicle_type = ?,
               parking_amount = ?,
               daily_token_number = ?,
               ticket_number = ?,
               updated_at = ?,
               last_edited_by_id = ?,
               last_edited_by_name = ?,
               edit_count = COALESCE(edit_count, 0) + 1,
               has_undoable_edit = 1
           WHERE id = ?`
        ).run(nextReg, nextType, nextAmount, nextTokenNumber, nextTicketNumber, now, user.id, user.fullName, entryId);

        writeAuditLog(
          user.id,
          user.username,
          user.role,
          'EDIT_ENTRY',
          `Edited ${nextTicketNumber}: ${prevReg} (${currentDept}, Rs.${prevAmount}) -> ${nextReg} (${nextType}, Rs.${nextAmount})${reason ? ` [${reason}]` : ''}`
        );

        enqueueDriveSync(String(existing.client_entry_id), String(existing.entry_pkt_date), 'upsert');

        const updatedRow = db.prepare('SELECT * FROM parking_entries WHERE id = ?').get(entryId) as Record<
          string,
          unknown
        >;
        return mapEntryRow(updatedRow);
      });

      broadcastRealtimeEvent('entry_updated', { entry: mapped });
      res.json({ entry: mapped });
    } catch (err) {
      console.error('Edit entry error:', err);
      res.status(500).json({ error: 'Failed to update parking entry.' });
    }
  }

  function handleUndoEditEntry(req: AuthedRequest, res: Response, isOwnerRoute: boolean): void {
    const user = req.user!;
    const entryId = Number(req.params.id);
    if (!Number.isInteger(entryId) || entryId <= 0) {
      res.status(400).json({ error: 'Invalid entry ID.' });
      return;
    }

    const existing = db.prepare('SELECT * FROM parking_entries WHERE id = ?').get(entryId) as
      | Record<string, unknown>
      | undefined;
    if (!existing || Number(existing.is_deleted || 0) === 1) {
      res.status(404).json({ error: 'Parking entry not found or deleted.' });
      return;
    }

    const currentDept = String(existing.vehicle_type) as 'car' | 'motorcycle';
    if (!isOwnerRoute && user.role === 'staff' && user.department !== 'both' && user.department !== currentDept) {
      writeAuditLog(
        user.id,
        user.username,
        'staff',
        'DEPARTMENT_MISMATCH_UNDO',
        `Denied ${user.department} staff ${user.username} from undoing edit on ${currentDept} entry #${entryId}`
      );
      res.status(403).json({ error: 'Access denied: Cannot undo edits on entries from another department.' });
      return;
    }

    const latestEdit = db
      .prepare(
        `SELECT * FROM entry_modification_history
         WHERE entry_id = ? AND action = 'edit' AND is_undone = 0
         ORDER BY id DESC LIMIT 1`
      )
      .get(entryId) as Record<string, unknown> | undefined;

    if (!latestEdit) {
      res.status(400).json({ error: 'No active edit snapshot available to undo for this entry.' });
      return;
    }

    const reason = String(req.body?.reason || '').trim().slice(0, 200);
    const prevReg = String(latestEdit.previous_vehicle_registration);
    const prevType = String(latestEdit.previous_vehicle_type) as 'car' | 'motorcycle';
    const prevAmount = Number(latestEdit.previous_parking_amount);
    const curReg = String(existing.vehicle_registration);
    const curAmount = Number(existing.parking_amount);
    const now = new Date().toISOString();

    if (!isOwnerRoute && user.role === 'staff' && user.department !== 'both' && user.department !== prevType) {
      res.status(403).json({ error: 'Cannot undo edit that crosses department boundaries.' });
      return;
    }

    try {
      const mapped = withImmediateTx(() => {
        const entryTokenDate = String(existing.token_date);
        let nextTokenNumber = Number(existing.daily_token_number);
        let nextTicketNumber = String(existing.ticket_number);

        if (prevType !== currentDept) {
          const collision = db
            .prepare(
              'SELECT id FROM parking_entries WHERE token_date = ? AND vehicle_type = ? AND daily_token_number = ? AND id != ?'
            )
            .get(entryTokenDate, prevType, nextTokenNumber, entryId);
          if (collision) {
            const settingsRow = db
              .prepare(
                'SELECT car_token_start, motorcycle_token_start, car_token_prefix, motorcycle_token_prefix, token_reset_daily FROM settings WHERE id = 1'
              )
              .get() as Record<string, unknown>;
            const tokenResetDaily =
              settingsRow?.token_reset_daily === undefined ? true : Boolean(Number(settingsRow.token_reset_daily));
            const counterScope = tokenResetDaily ? entryTokenDate : 'ALL';
            const startNum = Math.max(
              1,
              Math.round(
                prevType === 'car'
                  ? Number(settingsRow?.car_token_start || 1)
                  : Number(settingsRow?.motorcycle_token_start || 1)
              )
            );
            const rawPrefix =
              prevType === 'car'
                ? String(settingsRow?.car_token_prefix || 'C')
                : String(settingsRow?.motorcycle_token_prefix || 'M');
            const prefix =
              rawPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) ||
              (prevType === 'car' ? 'C' : 'M');
            const maxEntryRow = (
              tokenResetDaily
                ? db
                    .prepare(
                      'SELECT COALESCE(MAX(daily_token_number), 0) as max_tok FROM parking_entries WHERE token_date = ? AND vehicle_type = ?'
                    )
                    .get(entryTokenDate, prevType)
                : db
                    .prepare(
                      'SELECT COALESCE(MAX(daily_token_number), 0) as max_tok FROM parking_entries WHERE vehicle_type = ?'
                    )
                    .get(prevType)
            ) as { max_tok?: number } | undefined;
            db.prepare(
              `INSERT OR IGNORE INTO daily_token_counters (token_date, vehicle_type, last_assigned_number, updated_at)
               VALUES (?, ?, 0, ?)`
            ).run(counterScope, prevType, now);
            const counterRow = db
              .prepare('SELECT last_assigned_number FROM daily_token_counters WHERE token_date = ? AND vehicle_type = ?')
              .get(counterScope, prevType) as { last_assigned_number: number } | undefined;
            const lastAssigned = Math.max(Number(counterRow?.last_assigned_number || 0), Number(maxEntryRow?.max_tok || 0));
            nextTokenNumber = lastAssigned === 0 ? startNum : Math.max(lastAssigned + 1, startNum);
            while (
              db
                .prepare('SELECT id FROM parking_entries WHERE token_date = ? AND vehicle_type = ? AND daily_token_number = ?')
                .get(entryTokenDate, prevType, nextTokenNumber)
            ) {
              nextTokenNumber++;
            }
            db.prepare(
              `UPDATE daily_token_counters
               SET last_assigned_number = MAX(last_assigned_number, ?), updated_at = ?
               WHERE token_date = ? AND vehicle_type = ?`
            ).run(nextTokenNumber, now, counterScope, prevType);
            nextTicketNumber = `SYT-${prefix}-${entryTokenDate.replace(/-/g, '')}-${String(nextTokenNumber).padStart(4, '0')}`;
          }
        }

        db.prepare(
          `UPDATE entry_modification_history
           SET is_undone = 1, undone_at = ?, undone_by_id = ?, undone_by_name = ?
           WHERE id = ?`
        ).run(now, user.id, user.fullName, Number(latestEdit.id));

        const remainingRow = db
          .prepare(
            `SELECT COUNT(*) as cnt FROM entry_modification_history
             WHERE entry_id = ? AND action = 'edit' AND is_undone = 0`
          )
          .get(entryId) as { cnt: number };
        const stillHasUndoable = Number(remainingRow.cnt) > 0 ? 1 : 0;

        db.prepare(
          `INSERT INTO entry_modification_history (
             entry_id, ticket_number, action,
             previous_vehicle_registration, previous_vehicle_type, previous_parking_amount,
             new_vehicle_registration, new_vehicle_type, new_parking_amount,
             modified_by_id, modified_by_username, modified_by_name, modified_by_role,
             reason, is_undone, created_at
           ) VALUES (?, ?, 'undo_edit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
        ).run(
          entryId,
          nextTicketNumber,
          curReg,
          currentDept,
          curAmount,
          prevReg,
          prevType,
          prevAmount,
          user.id,
          user.username,
          user.fullName,
          user.role,
          reason || `Restored prior snapshot #${Number(latestEdit.id)}`,
          now
        );

        db.prepare(
          `UPDATE parking_entries
           SET vehicle_registration = ?,
               vehicle_type = ?,
               parking_amount = ?,
               daily_token_number = ?,
               ticket_number = ?,
               updated_at = ?,
               last_edited_by_id = ?,
               last_edited_by_name = ?,
               has_undoable_edit = ?
           WHERE id = ?`
        ).run(prevReg, prevType, prevAmount, nextTokenNumber, nextTicketNumber, now, user.id, user.fullName, stillHasUndoable, entryId);

        writeAuditLog(
          user.id,
          user.username,
          user.role,
          'UNDO_EDIT_ENTRY',
          `Undid edit on ${nextTicketNumber}: restored ${curReg} -> ${prevReg}`
        );

        enqueueDriveSync(String(existing.client_entry_id), String(existing.entry_pkt_date), 'upsert');

        const updatedRow = db.prepare('SELECT * FROM parking_entries WHERE id = ?').get(entryId) as Record<
          string,
          unknown
        >;
        return mapEntryRow(updatedRow);
      });

      broadcastRealtimeEvent('entry_updated', { entry: mapped });
      res.json({ entry: mapped });
    } catch (err) {
      console.error('Undo entry edit error:', err);
      res.status(500).json({ error: 'Failed to undo edit.' });
    }
  }

  function handleDeleteEntry(req: AuthedRequest, res: Response, isOwnerRoute: boolean): void {
    const user = req.user!;
    const entryId = Number(req.params.id);
    if (!Number.isInteger(entryId) || entryId <= 0) {
      res.status(400).json({ error: 'Invalid entry ID.' });
      return;
    }

    const existing = db.prepare('SELECT * FROM parking_entries WHERE id = ?').get(entryId) as
      | Record<string, unknown>
      | undefined;
    if (!existing || Number(existing.is_deleted || 0) === 1) {
      res.status(404).json({ error: 'Parking entry not found or already deleted.' });
      return;
    }

    const currentDept = String(existing.vehicle_type) as 'car' | 'motorcycle';
    if (!isOwnerRoute && user.role === 'staff' && user.department !== 'both' && user.department !== currentDept) {
      writeAuditLog(
        user.id,
        user.username,
        'staff',
        'DEPARTMENT_MISMATCH_DELETE',
        `Denied ${user.department} staff ${user.username} from deleting ${currentDept} entry #${entryId}`
      );
      res.status(403).json({ error: 'Access denied: Cannot delete entries from another department.' });
      return;
    }

    const reason = String(req.body?.reason || req.query.reason || '').trim().slice(0, 200);
    const now = new Date().toISOString();

    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(
        `UPDATE parking_entries
         SET is_deleted = 1, deleted_at = ?, deleted_by_id = ?, deleted_by_name = ?, updated_at = ?
         WHERE id = ?`
      ).run(now, user.id, user.fullName, now, entryId);

      db.prepare(
        `INSERT INTO entry_modification_history (
           entry_id, ticket_number, action,
           previous_vehicle_registration, previous_vehicle_type, previous_parking_amount,
           new_vehicle_registration, new_vehicle_type, new_parking_amount,
           modified_by_id, modified_by_username, modified_by_name, modified_by_role,
           reason, is_undone, created_at
         ) VALUES (?, ?, 'delete', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 0, ?)`
      ).run(
        entryId,
        String(existing.ticket_number),
        String(existing.vehicle_registration),
        currentDept,
        Number(existing.parking_amount),
        String(existing.vehicle_registration),
        currentDept,
        user.id,
        user.username,
        user.fullName,
        user.role,
        reason,
        now
      );

      writeAuditLog(
        user.id,
        user.username,
        user.role,
        'DELETE_ENTRY',
        `Deleted ${String(existing.ticket_number)} (${String(existing.vehicle_registration)})${reason ? ` [${reason}]` : ''}`
      );
      enqueueDriveSync(String(existing.client_entry_id), String(existing.entry_pkt_date), 'delete');

      const deletedRow = db.prepare('SELECT * FROM parking_entries WHERE id = ?').get(entryId) as
        | Record<string, unknown>
        | undefined;
      db.exec('COMMIT');

      const mappedDeleted = deletedRow ? mapEntryRow(deletedRow) : undefined;
      broadcastRealtimeEvent('entry_deleted', {
        entryId,
        entry: mappedDeleted,
      });
      res.json({ ok: true, entryId, entry: mappedDeleted });
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      console.error('Delete entry error:', err);
      res.status(500).json({ error: 'Failed to delete entry.' });
    }
  }

  // =========================================================================
  // DEPARTMENT-SCOPED & PERMISSION-GATED STAFF API ROUTES
  // =========================================================================

  // Staff Parking History (Permission: viewHistory)
  app.get('/api/staff/entries', requireAuth, requirePermission('viewHistory'), (req: AuthedRequest, res) => {
    const user = req.user!;
    const financialAllowed = user.role === 'owner' || user.permissions.viewFinancialReports;
    const isScopedSingleDept = user.role === 'staff' && Boolean(user.department) && user.department !== 'both';
    const scopedDepartment = isScopedSingleDept && user.department ? (user.department as 'car' | 'motorcycle') : null;

    const result = executeHistoryQuery({
      search: String(req.query.search || ''),
      vehicleType: String(req.query.vehicleType || 'all').toLowerCase(),
      staffId: 'all',
      datePreset: String(req.query.datePreset || ''),
      startDate: String(req.query.startDate || ''),
      endDate: String(req.query.endDate || ''),
      exactDate: String(req.query.exactDate || ''),
      startTime: String(req.query.startTime || ''),
      endTime: String(req.query.endTime || ''),
      includeDeleted: false,
      sort: String(req.query.sort || 'date_desc'),
      limit: Math.min(5000, Math.max(1, Number(req.query.limit || 50))),
      offset: Math.max(0, Number(req.query.offset || 0)),
      financialAllowed,
      scopedDepartment,
    });

    res.json({
      department: user.department,
      financialAllowed,
      ...result,
    });
  });

  // Entry Modification History (for an entry in staff's department)
  app.get('/api/staff/entries/:id/history', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const allowed =
      user.role === 'owner' ||
      user.permissions.viewHistory ||
      user.permissions.editEntry ||
      user.permissions.undoEditEntry ||
      user.permissions.deleteEntry ||
      user.permissions.viewStaffActivityLogs;

    if (!allowed) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    const entryId = Number(req.params.id);
    if (!Number.isInteger(entryId) || entryId <= 0) {
      res.status(400).json({ error: 'Invalid entry ID.' });
      return;
    }

    const entryRow = db.prepare('SELECT id, vehicle_type FROM parking_entries WHERE id = ?').get(entryId) as
      | Record<string, unknown>
      | undefined;
    if (!entryRow) {
      res.status(404).json({ error: 'Entry not found.' });
      return;
    }
    if (user.role === 'staff' && user.department !== 'both' && user.department !== String(entryRow.vehicle_type)) {
      res.status(403).json({ error: 'Access denied: Cross-department history access blocked.' });
      return;
    }

    const historyRows = db
      .prepare('SELECT * FROM entry_modification_history WHERE entry_id = ? ORDER BY id DESC')
      .all(entryId) as Array<Record<string, unknown>>;

    res.json({ history: historyRows.map(mapModificationRow) });
  });

  // Staff Edit Entry (Permission: editEntry)
  app.put('/api/staff/entries/:id', requireAuth, requirePermission('editEntry'), (req: AuthedRequest, res) => {
    handleEditEntry(req, res, false);
  });

  // Staff Undo Edit Entry (Permission: undoEditEntry)
  app.post('/api/staff/entries/:id/undo', requireAuth, requirePermission('undoEditEntry'), (req: AuthedRequest, res) => {
    handleUndoEditEntry(req, res, false);
  });

  // Staff Delete Entry (Permission: deleteEntry)
  app.delete('/api/staff/entries/:id', requireAuth, requirePermission('deleteEntry'), (req: AuthedRequest, res) => {
    handleDeleteEntry(req, res, false);
  });

  // Staff Department Reports (Daily / Weekly / Monthly / Annual + Financial gating)
  app.get('/api/staff/reports', requireAuth, (req: AuthedRequest, res) => {
    ensurePktMidnightRollover('request_guard');
    const user = req.user!;
    const range = String(req.query.range || 'daily');
    let requiredPerm: StaffPermissionKey = 'viewDailyReports';
    if (range === 'weekly') requiredPerm = 'viewWeeklyReports';
    else if (range === 'monthly') requiredPerm = 'viewMonthlyReports';
    else if (range === 'annual') requiredPerm = 'viewAnnualReports';
    else if (range !== 'daily') {
      res.status(400).json({ error: 'Invalid report range. Must be daily, weekly, monthly, or annual.' });
      return;
    }

    if (user.role !== 'owner' && !user.permissions[requiredPerm]) {
      writeAuditLog(
        user.id,
        user.username,
        user.role,
        'UNAUTHORIZED_REPORT_ACCESS',
        `Blocked ${range} report access for ${user.username} (missing ${requiredPerm})`
      );
      res.status(403).json({ error: `Permission denied: "${requiredPerm}" is required.` });
      return;
    }

    const todayPkt = getPktDateStr();
    let startDate = todayPkt;
    const endDate = todayPkt;
    if (range === 'weekly') startDate = shiftDateStr(todayPkt, -6);
    else if (range === 'monthly') startDate = shiftDateStr(todayPkt, -29);
    else if (range === 'annual') startDate = shiftDateStr(todayPkt, -364);

    const requestedVehicleType = String(req.query.vehicleType || '').trim().toLowerCase();
    const isScopedSingleDept = user.role === 'staff' && Boolean(user.department) && user.department !== 'both';
    const effectiveDept =
      isScopedSingleDept && user.department
        ? user.department
        : requestedVehicleType === 'car' || requestedVehicleType === 'motorcycle'
        ? requestedVehicleType
        : null;
    const deptClause = effectiveDept ? 'AND vehicle_type = ?' : '';
    const baseParams: Array<string> = effectiveDept ? [startDate, endDate, effectiveDept] : [startDate, endDate];

    const totalsRow = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_count,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as motorcycle_count,
           COUNT(*) as total_vehicles,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN parking_amount ELSE 0 END), 0) as car_income,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN parking_amount ELSE 0 END), 0) as motorcycle_income,
           COALESCE(SUM(parking_amount), 0) as total_income
         FROM parking_entries
         WHERE entry_pkt_date BETWEEN ? AND ? AND COALESCE(is_deleted, 0) = 0 ${deptClause}`
      )
      .get(...baseParams) as Record<string, unknown>;

    const groupExpr = range === 'annual' ? 'substr(entry_pkt_date, 1, 7)' : 'entry_pkt_date';
    const seriesRows = db
      .prepare(
        `SELECT
           ${groupExpr} as date_key,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_count,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as motorcycle_count,
           COUNT(*) as total_vehicles,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN parking_amount ELSE 0 END), 0) as car_income,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN parking_amount ELSE 0 END), 0) as motorcycle_income,
           COALESCE(SUM(parking_amount), 0) as total_income
         FROM parking_entries
         WHERE entry_pkt_date BETWEEN ? AND ? AND COALESCE(is_deleted, 0) = 0 ${deptClause}
         GROUP BY ${groupExpr}
         ORDER BY date_key ASC`
      )
      .all(...baseParams) as Array<Record<string, unknown>>;

    const financialAllowed = user.role === 'owner' || user.permissions.viewFinancialReports;

    const mapPoint = (r: Record<string, unknown>, label: string, dateKey: string) => ({
      label,
      dateKey,
      carCount: Number(r.car_count),
      motorcycleCount: Number(r.motorcycle_count),
      totalVehicles: Number(r.total_vehicles),
      carIncome: financialAllowed ? Number(r.car_income) : 0,
      motorcycleIncome: financialAllowed ? Number(r.motorcycle_income) : 0,
      totalIncome: financialAllowed ? Number(r.total_income) : 0,
    });

    res.json({
      range,
      department: user.department,
      startDate,
      endDate,
      financialAllowed,
      totals: {
        carCount: Number(totalsRow.car_count),
        motorcycleCount: Number(totalsRow.motorcycle_count),
        totalVehicles: Number(totalsRow.total_vehicles),
        carIncome: financialAllowed ? Number(totalsRow.car_income) : 0,
        motorcycleIncome: financialAllowed ? Number(totalsRow.motorcycle_income) : 0,
        totalIncome: financialAllowed ? Number(totalsRow.total_income) : 0,
      },
      series: seriesRows.map((r) => {
        const key = String(r.date_key);
        if (range === 'annual') {
          return mapPoint(r, key, key);
        }
        const [y, m, d] = key.split('-');
        return mapPoint(r, `${d}-${m}-${y}`, key);
      }),
    });
  });

  // Staff Report Export Data (Permission: exportReports)
  app.get('/api/staff/reports/export', requireAuth, requirePermission('exportReports'), (req: AuthedRequest, res) => {
    const user = req.user!;
    const startDate = String(req.query.startDate || '');
    const endDate = String(req.query.endDate || '');
    const search = String(req.query.search || '').trim().toUpperCase();
    const requestedVehicleType = String(req.query.vehicleType || '').trim().toLowerCase();

    const whereClauses: string[] = ['COALESCE(is_deleted, 0) = 0'];
    const params: Array<string | number> = [];

    if (user.role === 'staff' && user.department && user.department !== 'both') {
      whereClauses.push('vehicle_type = ?');
      params.push(user.department);
    } else if (requestedVehicleType === 'car' || requestedVehicleType === 'motorcycle') {
      whereClauses.push('vehicle_type = ?');
      params.push(requestedVehicleType);
    }
    if (search) {
      whereClauses.push('(UPPER(vehicle_registration) LIKE ? OR UPPER(ticket_number) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      whereClauses.push('entry_pkt_date >= ?');
      params.push(startDate);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      whereClauses.push('entry_pkt_date <= ?');
      params.push(endDate);
    }

    const whereSql = `WHERE ${whereClauses.join(' AND ')}`;
    const rows = db
      .prepare(`SELECT * FROM parking_entries ${whereSql} ORDER BY id DESC LIMIT 10000`)
      .all(...params) as Array<Record<string, unknown>>;

    const financialAllowed = user.role === 'owner' || user.permissions.viewFinancialReports;

    writeAuditLog(
      user.id,
      user.username,
      user.role,
      'EXPORT_DEPARTMENT_RECORDS',
      `Exported ${rows.length} ${user.department || 'all'} records (financial=${financialAllowed})`
    );

    res.json({
      financialAllowed,
      records: rows.map((r) => {
        const mapped = mapEntryRow(r);
        if (!financialAllowed) {
          return { ...mapped, parkingAmount: 0 };
        }
        return mapped;
      }),
    });
  });

  // Staff Activity Logs (Permission: viewStaffActivityLogs; strictly scoped to same department)
  app.get('/api/staff/activity-logs', requireAuth, requirePermission('viewStaffActivityLogs'), (req: AuthedRequest, res) => {
    const user = req.user!;
    const isScopedSingleDept = user.role === 'staff' && Boolean(user.department) && user.department !== 'both';

    const modRows = isScopedSingleDept
      ? (db
          .prepare(
            `SELECT emh.* FROM entry_modification_history emh
             JOIN parking_entries pe ON pe.id = emh.entry_id
             WHERE pe.vehicle_type = ?
             ORDER BY emh.id DESC LIMIT 150`
          )
          .all(user.department!) as Array<Record<string, unknown>>)
      : (db
          .prepare('SELECT * FROM entry_modification_history ORDER BY id DESC LIMIT 150')
          .all() as Array<Record<string, unknown>>);

    const loginRows = isScopedSingleDept
      ? (db
          .prepare(
            `SELECT * FROM login_history
             WHERE role = 'staff' AND (department = ? OR panel_selected = ?)
             ORDER BY id DESC LIMIT 100`
          )
          .all(user.department!, user.department!) as Array<Record<string, unknown>>)
      : (db.prepare('SELECT * FROM login_history ORDER BY id DESC LIMIT 100').all() as Array<Record<string, unknown>>);

    res.json({
      modifications: modRows.map(mapModificationRow),
      loginHistory: loginRows.map((r) => ({
        id: Number(r.id),
        userId: r.user_id === null ? null : Number(r.user_id),
        username: String(r.username),
        fullName: String(r.full_name),
        role: String(r.role),
        department: r.department ? (String(r.department) as StaffDepartment) : null,
        panelSelected: String(r.panel_selected),
        status: String(r.status),
        reason: String(r.reason || ''),
        deviceId: String(r.device_id || ''),
        ipAddress: String(r.ip_address || ''),
        createdAt: String(r.created_at),
      })),
    });
  });

  // Staff Team Management (Permission: manageOtherStaff; strictly same department, NEVER modifies permissions)
  app.get('/api/staff/team', requireAuth, requirePermission('manageOtherStaff'), (req: AuthedRequest, res) => {
    const user = req.user!;
    const isScopedSingleDept = user.role === 'staff' && Boolean(user.department) && user.department !== 'both';
    const deptFilter = isScopedSingleDept ? 'AND u.department = ?' : '';
    const params = isScopedSingleDept && user.department ? [user.department] : [];

    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.role, u.department, u.is_active, u.revoked_at, u.last_login_at, u.created_at, u.updated_at,
                COUNT(CASE WHEN COALESCE(pe.is_deleted, 0) = 0 THEN pe.id END) as total_entries
         FROM users u
         LEFT JOIN parking_entries pe ON pe.staff_id = u.id
         WHERE u.role = 'staff' AND u.revoked_at IS NULL ${deptFilter}
         GROUP BY u.id
         ORDER BY u.id ASC`
      )
      .all(...params) as Array<Record<string, unknown>>;

    res.json({
      team: rows.map((r) => ({
        id: Number(r.id),
        username: String(r.username),
        fullName: String(r.full_name),
        role: 'staff',
        department: String(r.department || 'car') as StaffDepartment,
        isActive: Boolean(r.is_active),
        revokedAt: null,
        lastLoginAt: r.last_login_at ? String(r.last_login_at) : null,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
        totalEntries: Number(r.total_entries),
        permissions: { ...EMPTY_STAFF_PERMISSIONS },
      })),
    });
  });

  app.post('/api/staff/team', requireAuth, requirePermission('manageOtherStaff'), (req: AuthedRequest, res) => {
    const user = req.user!;
    if (req.body?.permissions !== undefined) {
      writeAuditLog(
        user.id,
        user.username,
        user.role,
        'UNAUTHORIZED_PERMISSION_ASSIGNMENT',
        `Staff ${user.username} attempted to assign permissions while creating team account`
      );
      res.status(403).json({ error: 'Only the Owner / Admin can assign staff permissions.' });
      return;
    }

    const username = String(req.body?.username || '').trim().toLowerCase();
    const fullName = String(req.body?.fullName || '').trim();
    const password = String(req.body?.password || '');
    const targetDept: StaffDepartment =
      user.role === 'staff' && user.department && user.department !== 'both'
        ? user.department
        : req.body?.department === 'motorcycle'
        ? 'motorcycle'
        : req.body?.department === 'both' && (user.role === 'owner' || user.department === 'both')
        ? 'both'
        : 'car';

    if (
      user.role === 'staff' &&
      user.department !== 'both' &&
      req.body?.department &&
      req.body.department !== user.department
    ) {
      res.status(403).json({ error: `You can only create staff within the ${user.department} department.` });
      return;
    }
    if (username.length < 3 || !/^[a-z0-9_.-]+$/.test(username)) {
      res.status(400).json({ error: 'Username must be at least 3 characters (letters, numbers, _, ., -).' });
      return;
    }
    if (fullName.length < 2) {
      res.status(400).json({ error: 'Full name is required.' });
      return;
    }
    if (password.length < 4) {
      res.status(400).json({ error: 'Password must be at least 4 characters.' });
      return;
    }
    if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
      res.status(409).json({ error: 'Username already exists.' });
      return;
    }

    const now = new Date().toISOString();
    const insertRes = db
      .prepare(
        `INSERT INTO users (username, full_name, password_hash, pin_hash, role, department, is_active, created_at, updated_at)
         VALUES (?, ?, ?, NULL, 'staff', ?, 1, ?, ?)`
      )
      .run(username, fullName, hashSecret(password), targetDept, now, now);

    const newId = Number(insertRes.lastInsertRowid);
    // New accounts created by delegated staff always receive zero permissions (Owner grants permissions)
    upsertStaffPermissions(newId, { ...EMPTY_STAFF_PERMISSIONS });
    writeAuditLog(
      user.id,
      user.username,
      user.role,
      'STAFF_CREATED_BY_MANAGER',
      `Created ${targetDept} staff ${username} (${fullName}) with zero permissions`
    );
    broadcastRealtimeEvent('staff_updated', { action: 'created', staffId: newId });

    res.status(201).json({
      staff: {
        id: newId,
        username,
        fullName,
        role: 'staff',
        department: targetDept,
        isActive: true,
        revokedAt: null,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
        permissions: { ...EMPTY_STAFF_PERMISSIONS },
      },
    });
  });

  app.put('/api/staff/team/:id', requireAuth, requirePermission('manageOtherStaff'), (req: AuthedRequest, res) => {
    const user = req.user!;
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      res.status(400).json({ error: 'Invalid staff ID.' });
      return;
    }
    if (targetId === user.id) {
      res.status(403).json({ error: 'You cannot modify your own account or status.' });
      return;
    }
    if (req.body?.permissions !== undefined || req.body?.department !== undefined) {
      writeAuditLog(
        user.id,
        user.username,
        user.role,
        'UNAUTHORIZED_PERMISSION_OR_DEPT_CHANGE',
        `Staff ${user.username} attempted to alter permissions/department for staff #${targetId}`
      );
      res.status(403).json({ error: 'Only the Owner / Admin can modify staff permissions or departments.' });
      return;
    }

    const existing = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'staff'").get(targetId) as
      | Record<string, unknown>
      | undefined;
    if (!existing || existing.revoked_at) {
      res.status(404).json({ error: 'Staff account not found or permanently revoked.' });
      return;
    }
    if (
      user.role === 'staff' &&
      user.department !== 'both' &&
      user.department !== String(existing.department || 'car')
    ) {
      res.status(403).json({ error: 'Access denied: Cannot manage staff from another department.' });
      return;
    }

    const fullName = req.body?.fullName !== undefined ? String(req.body.fullName).trim() : String(existing.full_name);
    const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : Boolean(existing.is_active);
    const newPassword = req.body?.password ? String(req.body.password) : '';

    if (fullName.length < 2) {
      res.status(400).json({ error: 'Full name must be at least 2 characters.' });
      return;
    }
    if (newPassword && newPassword.length < 4) {
      res.status(400).json({ error: 'New password must be at least 4 characters.' });
      return;
    }

    const passwordHash = newPassword ? hashSecret(newPassword) : String(existing.password_hash);
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE users SET full_name = ?, is_active = ?, password_hash = ?, pin_hash = NULL, updated_at = ? WHERE id = ?`
    ).run(fullName, isActive ? 1 : 0, passwordHash, now, targetId);

    writeAuditLog(
      user.id,
      user.username,
      user.role,
      'STAFF_UPDATED_BY_MANAGER',
      `Updated staff ${String(existing.username)} (active=${isActive})`
    );
    broadcastRealtimeEvent('staff_updated', { action: 'updated', staffId: targetId });
    broadcastRealtimeEvent('permissions_updated', { staffId: targetId });
    res.json({ ok: true });
  });

  // =========================================================================
  // OWNER-ONLY PROTECTED API ROUTES
  // =========================================================================

  // Analytics Dashboard (Excludes soft-deleted entries)
  app.get('/api/owner/analytics', requireOwner, (req, res) => {
    ensurePktMidnightRollover('request_guard');
    const period = String(req.query.period || 'today');
    const todayPkt = getPktDateStr();
    let startDate = todayPkt;
    let endDate = todayPkt;

    if (period === 'today') {
      startDate = todayPkt;
      endDate = todayPkt;
    } else if (period === 'yesterday') {
      startDate = shiftDateStr(todayPkt, -1);
      endDate = startDate;
    } else if (period === 'last7days') {
      startDate = shiftDateStr(todayPkt, -6);
      endDate = todayPkt;
    } else if (period === 'lastMonth') {
      startDate = shiftDateStr(todayPkt, -29);
      endDate = todayPkt;
    } else if (period === 'last3months') {
      startDate = shiftDateStr(todayPkt, -89);
      endDate = todayPkt;
    } else if (period === 'last6months') {
      startDate = shiftDateStr(todayPkt, -179);
      endDate = todayPkt;
    } else if (period === 'lastYear') {
      startDate = shiftDateStr(todayPkt, -364);
      endDate = todayPkt;
    } else if (period === 'last2years') {
      startDate = shiftDateStr(todayPkt, -729);
      endDate = todayPkt;
    } else if (period === 'last3years') {
      startDate = shiftDateStr(todayPkt, -1094);
      endDate = todayPkt;
    } else if (period === 'custom') {
      const qStart = String(req.query.startDate || todayPkt);
      const qEnd = String(req.query.endDate || todayPkt);
      startDate = /^\d{4}-\d{2}-\d{2}$/.test(qStart) ? qStart : todayPkt;
      endDate = /^\d{4}-\d{2}-\d{2}$/.test(qEnd) ? qEnd : todayPkt;
      if (startDate > endDate) {
        const tmp = startDate;
        startDate = endDate;
        endDate = tmp;
      }
    }

    const startMs = Date.parse(`${startDate}T00:00:00Z`);
    const endMs = Date.parse(`${endDate}T00:00:00Z`);
    const spanDays = Math.max(1, Math.round((endMs - startMs) / 86400000) + 1);
    const prevEndDate = shiftDateStr(startDate, -1);
    const prevStartDate = shiftDateStr(prevEndDate, -(spanDays - 1));

    const totalsQuery = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_count,
        COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as motorcycle_count,
        COUNT(*) as total_vehicles,
        COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN parking_amount ELSE 0 END), 0) as car_income,
        COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN parking_amount ELSE 0 END), 0) as motorcycle_income,
        COALESCE(SUM(parking_amount), 0) as total_income
      FROM parking_entries
      WHERE entry_pkt_date BETWEEN ? AND ? AND COALESCE(is_deleted, 0) = 0
    `);

    const cur = totalsQuery.get(startDate, endDate) as Record<string, unknown>;
    const prev = totalsQuery.get(prevStartDate, prevEndDate) as Record<string, unknown>;

    const todayRow = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_count,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as motorcycle_count,
           COUNT(*) as total_vehicles,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN parking_amount ELSE 0 END), 0) as car_income,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN parking_amount ELSE 0 END), 0) as motorcycle_income,
           COALESCE(SUM(parking_amount), 0) as total_income
         FROM parking_entries
         WHERE entry_pkt_date = ? AND COALESCE(is_deleted, 0) = 0`
      )
      .get(todayPkt) as Record<string, unknown>;

    const monthPrefix = `${todayPkt.slice(0, 7)}-`;
    const monthRow = db
      .prepare(
        `SELECT COALESCE(SUM(parking_amount), 0) as month_income
         FROM parking_entries
         WHERE entry_pkt_date LIKE ? AND COALESCE(is_deleted, 0) = 0`
      )
      .get(`${monthPrefix}%`) as Record<string, unknown>;

    const overallRow = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN parking_amount ELSE 0 END), 0) as overall_car_income,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN parking_amount ELSE 0 END), 0) as overall_motorcycle_income,
           COALESCE(SUM(parking_amount), 0) as overall_income
         FROM parking_entries
         WHERE COALESCE(is_deleted, 0) = 0`
      )
      .get() as Record<string, unknown>;

    const dailyRows = db
      .prepare(
        `SELECT
           entry_pkt_date as date_key,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_count,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as motorcycle_count,
           COUNT(*) as total_vehicles,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN parking_amount ELSE 0 END), 0) as car_income,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN parking_amount ELSE 0 END), 0) as motorcycle_income,
           COALESCE(SUM(parking_amount), 0) as total_income
         FROM parking_entries
         WHERE entry_pkt_date BETWEEN ? AND ? AND COALESCE(is_deleted, 0) = 0
         GROUP BY entry_pkt_date
         ORDER BY entry_pkt_date ASC`
      )
      .all(startDate, endDate) as Array<Record<string, unknown>>;

    const monthlyRows = db
      .prepare(
        `SELECT
           substr(entry_pkt_date, 1, 7) as date_key,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_count,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as motorcycle_count,
           COUNT(*) as total_vehicles,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN parking_amount ELSE 0 END), 0) as car_income,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN parking_amount ELSE 0 END), 0) as motorcycle_income,
           COALESCE(SUM(parking_amount), 0) as total_income
         FROM parking_entries
         WHERE entry_pkt_date BETWEEN ? AND ? AND COALESCE(is_deleted, 0) = 0
         GROUP BY substr(entry_pkt_date, 1, 7)
         ORDER BY date_key ASC`
      )
      .all(startDate, endDate) as Array<Record<string, unknown>>;

    const staffRows = db
      .prepare(
        `SELECT
           staff_id,
           staff_name,
           COALESCE(SUM(CASE WHEN vehicle_type = 'car' THEN 1 ELSE 0 END), 0) as car_count,
           COALESCE(SUM(CASE WHEN vehicle_type = 'motorcycle' THEN 1 ELSE 0 END), 0) as motorcycle_count,
           COUNT(*) as total_vehicles,
           COALESCE(SUM(parking_amount), 0) as total_income
         FROM parking_entries
         WHERE entry_pkt_date BETWEEN ? AND ? AND COALESCE(is_deleted, 0) = 0
         GROUP BY staff_id, staff_name
         ORDER BY total_income DESC`
      )
      .all(startDate, endDate) as Array<Record<string, unknown>>;

    const mapTotals = (r: Record<string, unknown>) => ({
      carCount: Number(r.car_count),
      motorcycleCount: Number(r.motorcycle_count),
      totalVehicles: Number(r.total_vehicles),
      carIncome: Number(r.car_income),
      motorcycleIncome: Number(r.motorcycle_income),
      totalIncome: Number(r.total_income),
    });

    res.json({
      period,
      startDate,
      endDate,
      liveSummary: {
        todayCars: Number(todayRow.car_count),
        todayMotorcycles: Number(todayRow.motorcycle_count),
        todayVehicles: Number(todayRow.total_vehicles),
        todayIncome: Number(todayRow.total_income),
        todayCarIncome: Number(todayRow.car_income),
        todayMotorcycleIncome: Number(todayRow.motorcycle_income),
        monthIncome: Number(monthRow.month_income),
        overallIncome: Number(overallRow.overall_income),
        overallCarIncome: Number(overallRow.overall_car_income),
        overallMotorcycleIncome: Number(overallRow.overall_motorcycle_income),
      },
      totals: mapTotals(cur),
      previousTotals: mapTotals(prev),
      dailySeries: dailyRows.map((r) => {
        const key = String(r.date_key);
        const [y, m, d] = key.split('-');
        return {
          label: `${d}-${m}-${y}`,
          dateKey: key,
          ...mapTotals(r),
        };
      }),
      monthlySeries: monthlyRows.map((r) => ({
        label: String(r.date_key),
        dateKey: String(r.date_key),
        ...mapTotals(r),
      })),
      staffBreakdown: staffRows.map((r) => ({
        staffId: Number(r.staff_id),
        staffName: String(r.staff_name),
        carCount: Number(r.car_count),
        motorcycleCount: Number(r.motorcycle_count),
        totalVehicles: Number(r.total_vehicles),
        totalIncome: Number(r.total_income),
      })),
    });
  });

  // Searchable Parking Records (Parameterized SQL, All Presets, Time Range, Sorting & Pagination)
  app.get('/api/owner/records', requireOwner, (req, res) => {
    const result = executeHistoryQuery({
      search: String(req.query.search || ''),
      vehicleType: String(req.query.vehicleType || 'all').toLowerCase(),
      staffId: String(req.query.staffId || 'all'),
      datePreset: String(req.query.datePreset || ''),
      startDate: String(req.query.startDate || ''),
      endDate: String(req.query.endDate || ''),
      exactDate: String(req.query.exactDate || ''),
      startTime: String(req.query.startTime || ''),
      endTime: String(req.query.endTime || ''),
      includeDeleted: req.query.includeDeleted === '1',
      sort: String(req.query.sort || 'date_desc'),
      limit: Math.min(10000, Math.max(1, Number(req.query.limit || 50))),
      offset: Math.max(0, Number(req.query.offset || 0)),
      financialAllowed: true,
    });

    res.json(result);
  });

  // Owner Entry Edit, Undo Edit, History, Soft-Delete & Restore
  app.put('/api/owner/entries/:id', requireOwner, (req: AuthedRequest, res) => {
    handleEditEntry(req, res, true);
  });

  app.post('/api/owner/entries/:id/undo', requireOwner, (req: AuthedRequest, res) => {
    handleUndoEditEntry(req, res, true);
  });

  app.delete('/api/owner/entries/:id', requireOwner, (req: AuthedRequest, res) => {
    handleDeleteEntry(req, res, true);
  });

  app.post('/api/owner/entries/:id/restore', requireOwner, (req: AuthedRequest, res) => {
    const user = req.user!;
    const entryId = Number(req.params.id);
    if (!Number.isInteger(entryId) || entryId <= 0) {
      res.status(400).json({ error: 'Invalid entry ID.' });
      return;
    }
    const existing = db.prepare('SELECT * FROM parking_entries WHERE id = ?').get(entryId) as
      | Record<string, unknown>
      | undefined;
    if (!existing || Number(existing.is_deleted || 0) !== 1) {
      res.status(404).json({ error: 'Deleted entry not found.' });
      return;
    }

    const now = new Date().toISOString();
    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(
        `UPDATE parking_entries
         SET is_deleted = 0, deleted_at = NULL, deleted_by_id = NULL, deleted_by_name = NULL, updated_at = ?
         WHERE id = ?`
      ).run(now, entryId);

      db.prepare(
        `INSERT INTO entry_modification_history (
           entry_id, ticket_number, action,
           previous_vehicle_registration, previous_vehicle_type, previous_parking_amount,
           new_vehicle_registration, new_vehicle_type, new_parking_amount,
           modified_by_id, modified_by_username, modified_by_name, modified_by_role,
           reason, is_undone, created_at
         ) VALUES (?, ?, 'restore', ?, ?, 0, ?, ?, ?, ?, ?, ?, 'owner', 'Restored by Owner', 0, ?)`
      ).run(
        entryId,
        String(existing.ticket_number),
        String(existing.vehicle_registration),
        String(existing.vehicle_type),
        String(existing.vehicle_registration),
        String(existing.vehicle_type),
        Number(existing.parking_amount),
        user.id,
        user.username,
        user.fullName,
        now
      );

      writeAuditLog(
        user.id,
        user.username,
        'owner',
        'RESTORE_ENTRY',
        `Restored deleted entry ${String(existing.ticket_number)} (${String(existing.vehicle_registration)})`
      );
      enqueueDriveSync(String(existing.client_entry_id), String(existing.entry_pkt_date), 'upsert');

      const restored = db.prepare('SELECT * FROM parking_entries WHERE id = ?').get(entryId) as Record<
        string,
        unknown
      >;
      db.exec('COMMIT');

      const mapped = mapEntryRow(restored);
      broadcastRealtimeEvent('entry_updated', { entry: mapped });
      res.json({ entry: mapped });
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      console.error('Restore entry error:', err);
      res.status(500).json({ error: 'Failed to restore deleted entry.' });
    }
  });

  app.get('/api/owner/entries/:id/history', requireOwner, (req, res) => {
    const entryId = Number(req.params.id);
    if (!Number.isInteger(entryId) || entryId <= 0) {
      res.status(400).json({ error: 'Invalid entry ID.' });
      return;
    }
    const historyRows = db
      .prepare('SELECT * FROM entry_modification_history WHERE entry_id = ? ORDER BY id DESC')
      .all(entryId) as Array<Record<string, unknown>>;
    res.json({ history: historyRows.map(mapModificationRow) });
  });

  // Update Parking Rates (Future entries only; historical entries stay untouched)
  app.put('/api/owner/settings/rates', requireOwner, (req: AuthedRequest, res) => {
    const carRate = Number(req.body?.carRate);
    const motorcycleRate = Number(req.body?.motorcycleRate);

    if (!Number.isFinite(carRate) || carRate < 0 || !Number.isFinite(motorcycleRate) || motorcycleRate < 0) {
      res.status(400).json({ error: 'Parking rates must be valid non-negative PKR amounts.' });
      return;
    }

    const roundedCar = Math.round(carRate);
    const roundedMoto = Math.round(motorcycleRate);
    const now = new Date().toISOString();

    db.prepare(`UPDATE settings SET car_rate = ?, motorcycle_rate = ?, updated_at = ? WHERE id = 1`).run(
      roundedCar,
      roundedMoto,
      now
    );

    writeAuditLog(
      req.user!.id,
      req.user!.username,
      'owner',
      'UPDATE_RATES',
      `Updated rates: Car = Rs. ${roundedCar}, Motorcycle = Rs. ${roundedMoto}`
    );

    const row = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown>;
    const mapped = mapSettingsRow(row);
    broadcastRealtimeEvent('settings_updated', { settings: mapped });
    res.json({ settings: mapped });
  });

  // Update Working Hours & 24/7 Service Settings
  app.put('/api/owner/settings/hours', requireOwner, (req: AuthedRequest, res) => {
    const serviceStartTime = String(req.body?.serviceStartTime || '07:00');
    const serviceEndTime = String(req.body?.serviceEndTime || '22:00');
    const is24_7 = Boolean(req.body?.is24_7);

    if (!/^\d{2}:\d{2}$/.test(serviceStartTime) || !/^\d{2}:\d{2}$/.test(serviceEndTime)) {
      res.status(400).json({ error: 'Invalid time format. Use HH:MM.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE settings SET service_start_time = ?, service_end_time = ?, is_24_7 = ?, updated_at = ? WHERE id = 1`
    ).run(serviceStartTime, serviceEndTime, is24_7 ? 1 : 0, now);

    writeAuditLog(
      req.user!.id,
      req.user!.username,
      'owner',
      'UPDATE_HOURS',
      is24_7 ? 'Enabled 24/7 service' : `Updated service hours: ${serviceStartTime} to ${serviceEndTime}`
    );

    const row = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown>;
    const mapped = mapSettingsRow(row);
    broadcastRealtimeEvent('settings_updated', { settings: mapped });
    res.json({ settings: mapped });
  });

  // Update Printer Settings
  app.put('/api/owner/settings/printer', requireOwner, (req: AuthedRequest, res) => {
    const printerPaperWidth = String(req.body?.printerPaperWidth || '80mm');
    const printerMode = String(req.body?.printerMode || 'browser_auto');
    const qzPrinterName = String(req.body?.qzPrinterName || 'POS-80').trim().slice(0, 80);

    if (printerPaperWidth !== '80mm' && printerPaperWidth !== '58mm') {
      res.status(400).json({ error: 'Paper width must be 80mm or 58mm.' });
      return;
    }
    if (!['browser_auto', 'local_bridge', 'qz_tray', 'web_serial', 'preview_only'].includes(printerMode)) {
      res.status(400).json({ error: 'Invalid printer mode.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE settings SET printer_paper_width = ?, printer_mode = ?, qz_printer_name = ?, updated_at = ? WHERE id = 1`
    ).run(printerPaperWidth, printerMode, qzPrinterName || 'POS-80', now);

    writeAuditLog(
      req.user!.id,
      req.user!.username,
      'owner',
      'UPDATE_PRINTER',
      `Printer width=${printerPaperWidth}, mode=${printerMode}, qzPrinter=${qzPrinterName}`
    );

    const row = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown>;
    const mapped = mapSettingsRow(row);
    broadcastRealtimeEvent('settings_updated', { settings: mapped });
    res.json({ settings: mapped });
  });

  // Update Business Name, Receipt Layout & Token Sequence Settings
  app.put('/api/owner/settings/general', requireOwner, (req: AuthedRequest, res) => {
    const existingRow = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown>;
    const businessName = String(req.body?.businessName ?? existingRow.business_name ?? 'SHEIKH YASEEN TOWER')
      .trim()
      .slice(0, 64);
    const receiptHeader = String(req.body?.receiptHeader ?? existingRow.receipt_header ?? 'PARKING RECEIPT')
      .trim()
      .slice(0, 64);
    const receiptFooter = String(req.body?.receiptFooter ?? existingRow.receipt_footer ?? 'Thankyou For parking')
      .trim()
      .slice(0, 80);
    const receiptShowCharges =
      req.body?.receiptShowCharges !== undefined
        ? Boolean(req.body.receiptShowCharges)
        : Boolean(Number(existingRow.receipt_show_charges ?? 1));

    const carTokenStart = Math.max(1, Math.round(Number(req.body?.carTokenStart ?? existingRow.car_token_start ?? 1)));
    const motorcycleTokenStart = Math.max(
      1,
      Math.round(Number(req.body?.motorcycleTokenStart ?? existingRow.motorcycle_token_start ?? 1))
    );
    const carTokenPrefix =
      String(req.body?.carTokenPrefix ?? existingRow.car_token_prefix ?? 'C')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 4) || 'C';
    const motorcycleTokenPrefix =
      String(req.body?.motorcycleTokenPrefix ?? existingRow.motorcycle_token_prefix ?? 'M')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 4) || 'M';
    const tokenResetDaily =
      req.body?.tokenResetDaily !== undefined
        ? Boolean(req.body.tokenResetDaily)
        : Boolean(Number(existingRow.token_reset_daily ?? 1));

    if (!businessName) {
      res.status(400).json({ error: 'Business name cannot be empty.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE settings
       SET business_name = ?,
           receipt_header = ?,
           receipt_footer = ?,
           receipt_show_charges = ?,
           car_token_start = ?,
           motorcycle_token_start = ?,
           car_token_prefix = ?,
           motorcycle_token_prefix = ?,
           token_reset_daily = ?,
           updated_at = ?
       WHERE id = 1`
    ).run(
      businessName,
      receiptHeader || 'PARKING RECEIPT',
      receiptFooter || 'Thankyou For parking',
      receiptShowCharges ? 1 : 0,
      carTokenStart,
      motorcycleTokenStart,
      carTokenPrefix,
      motorcycleTokenPrefix,
      tokenResetDaily ? 1 : 0,
      now
    );

    writeAuditLog(
      req.user!.id,
      req.user!.username,
      'owner',
      'UPDATE_GENERAL_SETTINGS',
      `Business=${businessName}, CarStart=${carTokenStart}(${carTokenPrefix}), MotoStart=${motorcycleTokenStart}(${motorcycleTokenPrefix}), ResetDaily=${tokenResetDaily}`
    );

    const row = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown>;
    const mapped = mapSettingsRow(row);
    broadcastRealtimeEvent('settings_updated', { settings: mapped });
    res.json({ settings: mapped });
  });

  // Staff Control Center: List All Staff + Department, Revocation, Permissions & Activity Stats
  app.get('/api/owner/staff', requireOwner, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT
           u.id, u.username, u.full_name, u.role, u.department, u.is_active, u.revoked_at, u.last_login_at, u.created_at, u.updated_at,
           COUNT(CASE WHEN COALESCE(pe.is_deleted, 0) = 0 THEN pe.id END) as total_entries,
           COALESCE(SUM(CASE WHEN COALESCE(pe.is_deleted, 0) = 0 THEN pe.parking_amount ELSE 0 END), 0) as total_income,
           MAX(CASE WHEN COALESCE(pe.is_deleted, 0) = 0 THEN pe.entry_datetime END) as last_entry_at
         FROM users u
         LEFT JOIN parking_entries pe ON pe.staff_id = u.id
         WHERE u.role = 'staff'
         GROUP BY u.id
         ORDER BY u.id ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const permRows = db.prepare('SELECT * FROM staff_permissions').all() as Array<Record<string, unknown>>;
    const permByStaffId = new Map<number, StaffPermissions>();
    for (const pr of permRows) {
      permByStaffId.set(Number(pr.staff_id), parsePermissionsRow(pr));
    }

    const mapped = rows.map((r) => {
      const id = Number(r.id);
      return {
        id,
        username: String(r.username),
        fullName: String(r.full_name),
        role: 'staff' as const,
        department: String(r.department || 'car') as StaffDepartment,
        isActive: Boolean(r.is_active) && !r.revoked_at,
        revokedAt: r.revoked_at ? String(r.revoked_at) : null,
        lastLoginAt: r.last_login_at ? String(r.last_login_at) : null,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
        permissions: permByStaffId.get(id) || { ...EMPTY_STAFF_PERMISSIONS },
        totalEntries: Number(r.total_entries),
        totalIncome: Number(r.total_income),
        lastEntryAt: r.last_entry_at ? String(r.last_entry_at) : null,
      };
    });

    res.json({
      staff: mapped,
      summary: {
        total: mapped.length,
        active: mapped.filter((s) => s.isActive && !s.revokedAt).length,
        inactive: mapped.filter((s) => !s.isActive && !s.revokedAt).length,
        revoked: mapped.filter((s) => Boolean(s.revokedAt)).length,
        carCount: mapped.filter((s) => s.department === 'car').length,
        motorcycleCount: mapped.filter((s) => s.department === 'motorcycle').length,
        bothCount: mapped.filter((s) => s.department === 'both').length,
      },
    });
  });

  // Owner: Manage Car & Motorcycle Panel Passwords and Enable/Disable Access
  app.get('/api/owner/department-panels', requireOwner, (_req, res) => {
    res.json({
      panels: {
        car: formatDepartmentPanelStatus('car'),
        motorcycle: formatDepartmentPanelStatus('motorcycle'),
      },
    });
  });

  app.put('/api/owner/department-panels/:department', requireOwner, (req: AuthedRequest, res) => {
    const deptRaw = String(req.params.department || '').trim().toLowerCase();
    if (deptRaw !== 'car' && deptRaw !== 'motorcycle') {
      res.status(400).json({ error: 'Department must be car or motorcycle.' });
      return;
    }
    const department = deptRaw as StaffDepartment;
    const deptLabel = department === 'car' ? 'Car Parking Panel' : 'Motorcycle Parking Panel';

    const hasPasswordField = typeof req.body?.password === 'string' && req.body.password.length > 0;
    const resetPassword = Boolean(req.body?.resetPassword);
    const hasIsEnabled = typeof req.body?.isEnabled === 'boolean';

    if (!hasPasswordField && !resetPassword && !hasIsEnabled) {
      res.status(400).json({ error: 'Provide a new password, reset request, or enable/disable toggle.' });
      return;
    }

    if (hasPasswordField && String(req.body.password).length < 4) {
      res.status(400).json({ error: `${deptLabel} password must be at least 4 characters.` });
      return;
    }

    const now = new Date().toISOString();
    const existingPanel = getDepartmentPanelRow(department);
    const currentEnabled = existingPanel ? Number(existingPanel.is_enabled) === 1 : true;
    const nextEnabled = hasIsEnabled ? Boolean(req.body.isEnabled) : currentEnabled;

    let nextPasswordHash = existingPanel?.password_hash ? String(existingPanel.password_hash) : null;
    const auditActions: string[] = [];

    if (resetPassword) {
      nextPasswordHash = null;
      auditActions.push('password reset/cleared');
    } else if (hasPasswordField) {
      nextPasswordHash = hashSecret(String(req.body.password));
      auditActions.push('password updated');
    }

    if (hasIsEnabled && nextEnabled !== currentEnabled) {
      auditActions.push(nextEnabled ? 'panel enabled' : 'panel disabled');
    }

    const staffRow = ensureDepartmentPanelStaff(department, nextPasswordHash);
    const staffId = Number(staffRow.id);

    if (hasPasswordField && nextPasswordHash) {
      db.prepare('UPDATE users SET password_hash = ?, pin_hash = NULL, is_active = 1, updated_at = ? WHERE id = ?').run(
        nextPasswordHash,
        now,
        staffId
      );
    } else if (hasIsEnabled && nextEnabled) {
      db.prepare('UPDATE users SET is_active = 1, updated_at = ? WHERE id = ?').run(now, staffId);
    }

    if (resetPassword) {
      db.prepare('DELETE FROM staff_devices WHERE staff_id = ?').run(staffId);
    }

    db.prepare(
      `INSERT INTO department_panels (department, password_hash, is_enabled, staff_id, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(department) DO UPDATE SET
         password_hash = excluded.password_hash,
         is_enabled = excluded.is_enabled,
         staff_id = excluded.staff_id,
         updated_at = excluded.updated_at`
    ).run(department, nextPasswordHash, nextEnabled ? 1 : 0, staffId, now);

    writeAuditLog(
      req.user!.id,
      req.user!.username,
      'owner',
      'UPDATE_DEPARTMENT_PANEL',
      `${deptLabel}: ${auditActions.join(', ')}`
    );

    broadcastRealtimeEvent('staff_updated', { action: 'panel_updated', department, staffId });
    broadcastRealtimeEvent('permissions_updated', { staffId });

    res.json({
      panel: formatDepartmentPanelStatus(department),
      panels: {
        car: formatDepartmentPanelStatus('car'),
        motorcycle: formatDepartmentPanelStatus('motorcycle'),
      },
    });
  });

  // Staff Control Center: Create Staff Member (with Department & Explicit Owner-Assigned Permissions)
  app.post('/api/owner/staff', requireOwner, (req: AuthedRequest, res) => {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const fullName = String(req.body?.fullName || '').trim();
    const password = String(req.body?.password || '');
    const departmentRaw = String(req.body?.department || '').trim().toLowerCase();
    const requestedPermissions = sanitizeRequestedPermissions(req.body?.permissions);

    if (departmentRaw !== 'car' && departmentRaw !== 'motorcycle' && departmentRaw !== 'both') {
      res.status(400).json({ error: 'Department must be car, motorcycle, or both.' });
      return;
    }
    const department = departmentRaw as StaffDepartment;

    if (username.length < 3 || !/^[a-z0-9_.-]+$/.test(username)) {
      res.status(400).json({ error: 'Staff username must be at least 3 characters (letters, numbers, _, ., -).' });
      return;
    }
    if (fullName.length < 2) {
      res.status(400).json({ error: 'Staff full name is required.' });
      return;
    }
    if (password.length < 4) {
      res.status(400).json({ error: 'Staff password must be at least 4 characters.' });
      return;
    }

    const existingUser = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existingUser) {
      res.status(409).json({ error: 'Username already exists.' });
      return;
    }

    const now = new Date().toISOString();
    const insertRes = db
      .prepare(
        `INSERT INTO users (username, full_name, password_hash, pin_hash, role, department, is_active, created_at, updated_at)
         VALUES (?, ?, ?, NULL, 'staff', ?, 1, ?, ?)`
      )
      .run(username, fullName, hashSecret(password), department, now, now);

    const newId = Number(insertRes.lastInsertRowid);
    upsertStaffPermissions(newId, requestedPermissions);

    const enabledList = ALL_PERMISSION_KEYS.filter((k) => requestedPermissions[k]);
    if (enabledList.length > 0) {
      const changes: Record<string, { from: boolean; to: boolean }> = {};
      for (const k of enabledList) {
        changes[k] = { from: false, to: true };
      }
      db.prepare(
        `INSERT INTO permission_audit_logs (staff_id, staff_username, staff_name, actor_id, actor_username, changes_json, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        newId,
        username,
        fullName,
        req.user!.id,
        req.user!.username,
        JSON.stringify(changes),
        `Initial grant: ${enabledList.join(', ')}`,
        now
      );
    }

    writeAuditLog(
      req.user!.id,
      req.user!.username,
      'owner',
      'CREATE_STAFF',
      `Created ${department} staff account: ${username} (${fullName})`
    );

    const newStaff = {
      id: newId,
      username,
      fullName,
      role: 'staff' as const,
      department,
      isActive: true,
      revokedAt: null,
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
      permissions: requestedPermissions,
      totalEntries: 0,
      totalIncome: 0,
      lastEntryAt: null,
    };
    broadcastRealtimeEvent('staff_updated', { action: 'created', staffId: newId });

    res.status(201).json({ staff: newStaff });
  });

  // Staff Control Center: Update Staff Account (Name, Department, Status, Password)
  app.put('/api/owner/staff/:id', requireOwner, (req: AuthedRequest, res) => {
    const staffId = Number(req.params.id);
    if (!Number.isInteger(staffId) || staffId <= 0) {
      res.status(400).json({ error: 'Invalid staff ID.' });
      return;
    }

    const existing = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'staff'").get(staffId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Staff account not found.' });
      return;
    }
    if (existing.revoked_at) {
      res.status(400).json({ error: 'This staff account has been permanently revoked and cannot be reactivated.' });
      return;
    }

    const fullName = req.body?.fullName !== undefined ? String(req.body.fullName).trim() : String(existing.full_name);
    const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : Boolean(existing.is_active);
    const departmentRaw =
      req.body?.department !== undefined ? String(req.body.department).trim().toLowerCase() : String(existing.department || 'car');
    const newPassword = req.body?.password ? String(req.body.password) : '';

    if (departmentRaw !== 'car' && departmentRaw !== 'motorcycle' && departmentRaw !== 'both') {
      res.status(400).json({ error: 'Department must be car, motorcycle, or both.' });
      return;
    }
    if (fullName.length < 2) {
      res.status(400).json({ error: 'Full name must be at least 2 characters.' });
      return;
    }
    if (newPassword && newPassword.length < 4) {
      res.status(400).json({ error: 'New password must be at least 4 characters.' });
      return;
    }

    const passwordHash = newPassword ? hashSecret(newPassword) : String(existing.password_hash);
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE users SET full_name = ?, department = ?, is_active = ?, password_hash = ?, pin_hash = NULL, updated_at = ? WHERE id = ?`
    ).run(fullName, departmentRaw, isActive ? 1 : 0, passwordHash, now, staffId);

    if (newPassword) {
      db.prepare('UPDATE department_panels SET password_hash = ?, updated_at = ? WHERE staff_id = ?').run(
        passwordHash,
        now,
        staffId
      );
    }

    const changes: string[] = [];
    if (Boolean(existing.is_active) !== isActive) changes.push(isActive ? 'activated' : 'deactivated');
    if (departmentRaw !== String(existing.department || 'car')) changes.push(`department=${departmentRaw}`);
    if (newPassword) changes.push('password updated');
    if (fullName !== String(existing.full_name)) changes.push(`renamed to ${fullName}`);

    writeAuditLog(
      req.user!.id,
      req.user!.username,
      'owner',
      'UPDATE_STAFF',
      `Updated staff ${String(existing.username)}: ${changes.join(', ') || 'profile saved'}`
    );

    broadcastRealtimeEvent('staff_updated', { action: 'updated', staffId });
    broadcastRealtimeEvent('permissions_updated', { staffId });
    res.json({ ok: true });
  });

  // Staff Control Center: Update All 15 Granular Staff Permissions (Owner Only)
  app.put('/api/owner/staff/:id/permissions', requireOwner, (req: AuthedRequest, res) => {
    const staffId = Number(req.params.id);
    if (!Number.isInteger(staffId) || staffId <= 0) {
      res.status(400).json({ error: 'Invalid staff ID.' });
      return;
    }

    const existing = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'staff'").get(staffId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Staff account not found.' });
      return;
    }
    if (existing.revoked_at) {
      res.status(400).json({ error: 'Cannot change permissions for a permanently revoked account.' });
      return;
    }

    const previous = getStaffPermissions(staffId);
    const next = sanitizeRequestedPermissions(req.body?.permissions);

    const changes: Record<string, { from: boolean; to: boolean }> = {};
    const changedLabels: string[] = [];
    for (const key of ALL_PERMISSION_KEYS) {
      if (previous[key] !== next[key]) {
        changes[key] = { from: previous[key], to: next[key] };
        changedLabels.push(`${key}: ${next[key] ? 'ALLOW' : 'DENY'}`);
      }
    }

    upsertStaffPermissions(staffId, next);

    if (changedLabels.length > 0) {
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO permission_audit_logs (staff_id, staff_username, staff_name, actor_id, actor_username, changes_json, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        staffId,
        String(existing.username),
        String(existing.full_name),
        req.user!.id,
        req.user!.username,
        JSON.stringify(changes),
        changedLabels.join(', '),
        now
      );

      writeAuditLog(
        req.user!.id,
        req.user!.username,
        'owner',
        'UPDATE_STAFF_PERMISSIONS',
        `Updated permissions for ${String(existing.username)}: ${changedLabels.join(', ')}`
      );
    }

    broadcastRealtimeEvent('permissions_updated', { staffId });
    broadcastRealtimeEvent('staff_updated', { action: 'permissions', staffId });
    res.json({ ok: true, permissions: next });
  });

  // Staff Control Center: Permanently Revoke Access
  app.post('/api/owner/staff/:id/revoke', requireOwner, (req: AuthedRequest, res) => {
    const staffId = Number(req.params.id);
    if (!Number.isInteger(staffId) || staffId <= 0) {
      res.status(400).json({ error: 'Invalid staff ID.' });
      return;
    }
    const existing = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'staff'").get(staffId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Staff account not found.' });
      return;
    }

    const now = new Date().toISOString();
    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare('UPDATE users SET is_active = 0, revoked_at = ?, updated_at = ? WHERE id = ?').run(now, now, staffId);
      db.prepare('UPDATE department_panels SET staff_id = NULL, updated_at = ? WHERE staff_id = ?').run(now, staffId);
      db.prepare('DELETE FROM staff_devices WHERE staff_id = ?').run(staffId);
      upsertStaffPermissions(staffId, { ...EMPTY_STAFF_PERMISSIONS });
      writeAuditLog(
        req.user!.id,
        req.user!.username,
        'owner',
        'REVOKE_STAFF_ACCESS',
        `Permanently revoked access for ${String(existing.username)} (${String(existing.full_name)})`
      );
      db.exec('COMMIT');

      broadcastRealtimeEvent('permissions_updated', { staffId });
      broadcastRealtimeEvent('staff_updated', { action: 'revoked', staffId });
      res.json({ ok: true, revokedAt: now });
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      console.error('Revoke staff error:', err);
      res.status(500).json({ error: 'Failed to revoke staff access.' });
    }
  });

  // Staff Control Center: Detailed Staff Profile, Entries, Modifications, Logins & Permission History
  app.get('/api/owner/staff/:id/activity', requireOwner, (req, res) => {
    const staffId = Number(req.params.id);
    if (!Number.isInteger(staffId) || staffId <= 0) {
      res.status(400).json({ error: 'Invalid staff ID.' });
      return;
    }

    const staffRow = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'staff'").get(staffId) as
      | Record<string, unknown>
      | undefined;
    if (!staffRow) {
      res.status(404).json({ error: 'Staff account not found.' });
      return;
    }

    const entries = db
      .prepare('SELECT * FROM parking_entries WHERE staff_id = ? ORDER BY id DESC LIMIT 100')
      .all(staffId) as Array<Record<string, unknown>>;

    const modifications = db
      .prepare('SELECT * FROM entry_modification_history WHERE modified_by_id = ? ORDER BY id DESC LIMIT 100')
      .all(staffId) as Array<Record<string, unknown>>;

    const logins = db
      .prepare('SELECT * FROM login_history WHERE user_id = ? OR username = ? ORDER BY id DESC LIMIT 100')
      .all(staffId, String(staffRow.username)) as Array<Record<string, unknown>>;

    const permAudits = db
      .prepare('SELECT * FROM permission_audit_logs WHERE staff_id = ? ORDER BY id DESC LIMIT 100')
      .all(staffId) as Array<Record<string, unknown>>;

    res.json({
      entries: entries.map(mapEntryRow),
      modifications: modifications.map(mapModificationRow),
      loginHistory: logins.map((r) => ({
        id: Number(r.id),
        userId: r.user_id === null ? null : Number(r.user_id),
        username: String(r.username),
        fullName: String(r.full_name),
        role: String(r.role),
        department: r.department ? (String(r.department) as StaffDepartment) : null,
        panelSelected: String(r.panel_selected),
        status: String(r.status),
        reason: String(r.reason || ''),
        deviceId: String(r.device_id || ''),
        ipAddress: String(r.ip_address || ''),
        createdAt: String(r.created_at),
      })),
      permissionAudits: permAudits.map((r) => ({
        id: Number(r.id),
        staffId: Number(r.staff_id),
        staffUsername: String(r.staff_username),
        staffName: String(r.staff_name),
        actorId: Number(r.actor_id),
        actorUsername: String(r.actor_username),
        changes: JSON.parse(String(r.changes_json || '{}')),
        summary: String(r.summary),
        createdAt: String(r.created_at),
      })),
    });
  });

  // Owner Global Control Center Logs (Modifications, Logins, Permission Audits)
  app.get('/api/owner/control-center', requireOwner, (_req, res) => {
    const modifications = db
      .prepare('SELECT * FROM entry_modification_history ORDER BY id DESC LIMIT 200')
      .all() as Array<Record<string, unknown>>;
    const logins = db
      .prepare('SELECT * FROM login_history ORDER BY id DESC LIMIT 200')
      .all() as Array<Record<string, unknown>>;
    const permAudits = db
      .prepare('SELECT * FROM permission_audit_logs ORDER BY id DESC LIMIT 200')
      .all() as Array<Record<string, unknown>>;

    res.json({
      modifications: modifications.map(mapModificationRow),
      loginHistory: logins.map((r) => ({
        id: Number(r.id),
        userId: r.user_id === null ? null : Number(r.user_id),
        username: String(r.username),
        fullName: String(r.full_name),
        role: String(r.role),
        department: r.department ? (String(r.department) as StaffDepartment) : null,
        panelSelected: String(r.panel_selected),
        status: String(r.status),
        reason: String(r.reason || ''),
        deviceId: String(r.device_id || ''),
        ipAddress: String(r.ip_address || ''),
        createdAt: String(r.created_at),
      })),
      permissionAudits: permAudits.map((r) => ({
        id: Number(r.id),
        staffId: Number(r.staff_id),
        staffUsername: String(r.staff_username),
        staffName: String(r.staff_name),
        actorId: Number(r.actor_id),
        actorUsername: String(r.actor_username),
        changes: JSON.parse(String(r.changes_json || '{}')),
        summary: String(r.summary),
        createdAt: String(r.created_at),
      })),
    });
  });

  // Owner Security Settings (Change Owner Username / Password)
  app.put('/api/owner/security', requireOwner, (req: AuthedRequest, res) => {
    const currentPassword = String(req.body?.currentPassword || '');
    const newUsername = String(req.body?.newUsername || '').trim().toLowerCase();
    const newPassword = String(req.body?.newPassword || '');

    const ownerRow = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'owner'").get(req.user!.id) as
      | Record<string, unknown>
      | undefined;
    if (!ownerRow || !verifySecret(currentPassword, String(ownerRow.password_hash))) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }

    const targetUsername = newUsername || String(ownerRow.username);
    if (targetUsername.length < 3) {
      res.status(400).json({ error: 'Username must be at least 3 characters.' });
      return;
    }
    if (newPassword && newPassword.length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters.' });
      return;
    }

    if (targetUsername !== String(ownerRow.username)) {
      const conflict = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(targetUsername, req.user!.id);
      if (conflict) {
        res.status(409).json({ error: 'Username is already taken.' });
        return;
      }
    }

    const passwordHash = newPassword ? hashSecret(newPassword) : String(ownerRow.password_hash);
    const now = new Date().toISOString();

    db.prepare('UPDATE users SET username = ?, password_hash = ?, updated_at = ? WHERE id = ?').run(
      targetUsername,
      passwordHash,
      now,
      req.user!.id
    );

    writeAuditLog(req.user!.id, targetUsername, 'owner', 'UPDATE_OWNER_CREDENTIALS', 'Updated owner login credentials');

    const refreshedToken = signSessionToken({
      userId: req.user!.id,
      username: targetUsername,
      fullName: req.user!.fullName,
      role: 'owner',
      department: null,
    });

    res.json({
      token: refreshedToken,
      user: {
        id: req.user!.id,
        username: targetUsername,
        fullName: req.user!.fullName,
        role: 'owner',
        department: null,
        isActive: true,
        permissions: { ...FULL_OWNER_PERMISSIONS },
      },
    });
  });

  // Audit Logs
  app.get('/api/owner/audit-logs', requireOwner, (_req, res) => {
    const rows = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200').all() as Array<Record<string, unknown>>;
    res.json({
      logs: rows.map((r) => ({
        id: Number(r.id),
        actorId: r.actor_id === null ? null : Number(r.actor_id),
        actorUsername: String(r.actor_username),
        actorRole: String(r.actor_role),
        action: String(r.action),
        details: String(r.details),
        createdAt: String(r.created_at),
      })),
    });
  });

  // SQLite Hot Database Backup Download
  app.get('/api/owner/backup/sqlite', requireOwner, async (req: AuthedRequest, res) => {
    const tmpFile = path.join(os.tmpdir(), `syt-parking-backup-${Date.now()}.db`);
    try {
      await backup(db, tmpFile);
      writeAuditLog(req.user!.id, req.user!.username, 'owner', 'BACKUP_SQLITE', 'Downloaded SQLite database backup');
      const filename = `sheikh-yaseen-tower-parking-${getPktDateStr()}.db`;
      res.download(tmpFile, filename, (err) => {
        if (err) {
          console.error('Backup download error:', err);
        }
        fs.unlink(tmpFile, () => {});
      });
    } catch (err) {
      fs.unlink(tmpFile, () => {});
      console.error('SQLite backup error:', err);
      res.status(500).json({ error: 'Failed to create SQLite database backup.' });
    }
  });

  // Full JSON Archive Backup Download
  app.get('/api/owner/backup/json', requireOwner, (req: AuthedRequest, res) => {
    const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get();
    const users = db
      .prepare('SELECT id, username, full_name, role, department, is_active, revoked_at, last_login_at, created_at, updated_at FROM users')
      .all();
    const staffPermissions = db.prepare('SELECT * FROM staff_permissions ORDER BY staff_id ASC').all();
    const entries = db.prepare('SELECT * FROM parking_entries ORDER BY id ASC').all();
    const counters = db.prepare('SELECT * FROM daily_token_counters ORDER BY token_date ASC').all();
    const dailyArchives = db.prepare('SELECT * FROM daily_archives ORDER BY archive_date ASC').all();
    const entryModifications = db.prepare('SELECT * FROM entry_modification_history ORDER BY id ASC').all();
    const loginHistory = db.prepare('SELECT * FROM login_history ORDER BY id ASC').all();
    const permissionAudits = db.prepare('SELECT * FROM permission_audit_logs ORDER BY id ASC').all();
    const auditLogs = db.prepare('SELECT * FROM audit_logs ORDER BY id ASC').all();

    writeAuditLog(req.user!.id, req.user!.username, 'owner', 'BACKUP_JSON', 'Downloaded full JSON database backup');

    const filename = `sheikh-yaseen-tower-parking-${getPktDateStr()}.json`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'application/json');
    res.send(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          timezone: 'Asia/Karachi',
          businessName: 'SHEIKH YASEEN TOWER',
          settings,
          users,
          staffPermissions,
          dailyTokenCounters: counters,
          dailyArchives,
          parkingEntries: entries,
          entryModificationHistory: entryModifications,
          loginHistory,
          permissionAuditLogs: permissionAudits,
          auditLogs,
        },
        null,
        2
      )
    );
  });

  // Clear All Parking Data (Owner Password + Confirmation Protected; Keeps Users & Settings)
  app.post('/api/owner/data/clear', requireOwner, (req: AuthedRequest, res) => {
    const password = String(req.body?.password || '');
    const confirmText = String(req.body?.confirmText || '').trim().toUpperCase();

    if (confirmText !== 'CLEAR') {
      res.status(400).json({ error: 'Type CLEAR in the confirmation box to proceed.' });
      return;
    }
    if (!password) {
      res.status(400).json({ error: 'Owner password is required to clear all parking data.' });
      return;
    }

    const ownerRow = db.prepare("SELECT password_hash FROM users WHERE id = ? AND role = 'owner'").get(req.user!.id) as
      | { password_hash?: string }
      | undefined;
    if (!ownerRow || !verifySecret(password, ownerRow.password_hash ? String(ownerRow.password_hash) : null)) {
      res.status(401).json({ error: 'Incorrect owner password.' });
      return;
    }

    try {
      const resetIso = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      const countRow = db.prepare('SELECT COUNT(*) as cnt FROM parking_entries').get() as { cnt: number };
      const deletedCount = Number(countRow.cnt || 0);

      db.exec(`
        DELETE FROM entry_modification_history;
        DELETE FROM parking_entries;
        DELETE FROM daily_token_counters;
        DELETE FROM sqlite_sequence WHERE name IN ('parking_entries', 'entry_modification_history');
      `);
      db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('data_reset_at', ?)").run(resetIso);
      writeAuditLog(
        req.user!.id,
        req.user!.username,
        'owner',
        'CLEAR_ALL_PARKING_DATA',
        `Cleared ${deletedCount} parking entries and reset daily token counters (users & settings preserved)`
      );
      db.exec('COMMIT');

      broadcastRealtimeEvent('data_cleared', { deletedEntries: deletedCount, resetAt: resetIso });
      res.json({
        ok: true,
        deletedEntries: deletedCount,
        resetAt: resetIso,
      });
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      console.error('Clear all data error:', err);
      res.status(500).json({ error: 'Failed to clear parking data.' });
    }
  });

  // =========================================================================
  // ADMIN-ONLY GOOGLE DRIVE BACKUP & RESTORE ROUTES (Never exposed to Staff)
  // =========================================================================

  function extractDriveAccessToken(req: Request): string {
    const headerToken = String(req.headers['x-google-drive-token'] || '').trim();
    const bodyToken = typeof req.body?.driveAccessToken === 'string' ? req.body.driveAccessToken.trim() : '';
    return headerToken || bodyToken;
  }

  app.get('/api/owner/drive/status', requireOwner, (_req, res) => {
    res.json(getDriveBackupStatusSummary(db));
  });

  app.post('/api/owner/drive/check', requireOwner, async (req: AuthedRequest, res) => {
    const token = extractDriveAccessToken(req);
    if (!token) {
      res.status(400).json({ error: 'Google Drive authorization token is missing. Please sign in with Google Drive.' });
      return;
    }
    try {
      const info = await verifyDriveConnection(token, db);
      setAppMeta('drive_last_error', '');
      res.json({ ok: true, ...info });
    } catch (err) {
      const status = err instanceof DriveApiError ? err.status : 500;
      const msg = err instanceof Error ? err.message : 'Google Drive connection check failed.';
      setAppMeta('drive_last_error', msg.slice(0, 300));
      res.status(status === 401 || status === 403 ? status : 502).json({ error: msg });
    }
  });

  app.post('/api/owner/drive/sync', requireOwner, async (req: AuthedRequest, res) => {
    const token = extractDriveAccessToken(req);
    if (!token) {
      res.status(400).json({ error: 'Google Drive authorization token is missing. Connect Google Drive first.' });
      return;
    }
    try {
      const result = await syncPendingDatesToDrive({
        accessToken: token,
        database: db,
        actorUsername: req.user!.username,
      });
      broadcastRealtimeEvent('drive_sync_updated', { count: result.syncedDates.length });
      res.json({
        ok: result.failedDates.length === 0,
        ...result,
        status: getDriveBackupStatusSummary(db),
      });
    } catch (err) {
      const status = err instanceof DriveApiError ? err.status : 500;
      const msg = err instanceof Error ? err.message : 'Google Drive sync failed.';
      setAppMeta('drive_last_error', msg.slice(0, 300));
      res.status(status === 401 || status === 403 ? status : 502).json({ error: msg });
    }
  });

  app.post('/api/owner/drive/backup-now', requireOwner, async (req: AuthedRequest, res) => {
    const token = extractDriveAccessToken(req);
    if (!token) {
      res.status(400).json({ error: 'Google Drive authorization token is missing. Connect Google Drive first.' });
      return;
    }
    const startDate = typeof req.body?.startDate === 'string' ? req.body.startDate.trim() : undefined;
    const endDate = typeof req.body?.endDate === 'string' ? req.body.endDate.trim() : undefined;

    try {
      const result = await runManualDriveBackup({
        accessToken: token,
        database: db,
        actorUsername: req.user!.username,
        startDate,
        endDate,
      });
      writeAuditLog(
        req.user!.id,
        req.user!.username,
        'owner',
        'GOOGLE_DRIVE_MANUAL_BACKUP',
        `Backed up ${result.totalRecordsBackedUp} records across ${result.datesBackedUp} date files + ${result.snapshotFileName} to Google Drive (${result.verifiedEmail})`
      );
      broadcastRealtimeEvent('drive_sync_updated', { count: result.totalRecordsBackedUp });
      res.json({
        ok: true,
        ...result,
        status: getDriveBackupStatusSummary(db),
      });
    } catch (err) {
      const status = err instanceof DriveApiError ? err.status : 500;
      const msg = err instanceof Error ? err.message : 'Google Drive manual backup failed.';
      setAppMeta('drive_last_error', msg.slice(0, 300));
      res.status(status === 401 || status === 403 ? status : 502).json({ error: msg });
    }
  });

  app.get('/api/owner/drive/files', requireOwner, async (req: AuthedRequest, res) => {
    const token = extractDriveAccessToken(req);
    if (!token) {
      res.status(400).json({ error: 'Google Drive authorization token is missing. Connect Google Drive first.' });
      return;
    }
    try {
      const files = await listDriveBackupFiles(token, db);
      res.json({ files });
    } catch (err) {
      const status = err instanceof DriveApiError ? err.status : 500;
      const msg = err instanceof Error ? err.message : 'Failed to list Google Drive backups.';
      res.status(status === 401 || status === 403 ? status : 502).json({ error: msg });
    }
  });

  app.post('/api/owner/drive/restore-preview', requireOwner, async (req: AuthedRequest, res) => {
    const token = extractDriveAccessToken(req);
    const fileId = String(req.body?.fileId || '').trim();
    if (!token || !fileId) {
      res.status(400).json({ error: 'Google Drive token and fileId are required.' });
      return;
    }
    try {
      const { preview } = await previewDriveBackupRestore(token, db, fileId);
      res.json({ preview });
    } catch (err) {
      const status = err instanceof DriveApiError ? err.status : 400;
      const msg = err instanceof Error ? err.message : 'Failed to inspect Google Drive backup file.';
      res.status(status === 401 || status === 403 || status === 400 ? status : 502).json({ error: msg });
    }
  });

  app.post('/api/owner/drive/restore', requireOwner, async (req: AuthedRequest, res) => {
    const token = extractDriveAccessToken(req);
    const fileId = String(req.body?.fileId || '').trim();
    const confirm = req.body?.confirm === true;
    if (!confirm) {
      res.status(400).json({ error: 'Explicit administrator confirmation is required before restoring backup data.' });
      return;
    }
    if (!token || !fileId) {
      res.status(400).json({ error: 'Google Drive token and fileId are required.' });
      return;
    }
    try {
      const { preview, records } = await previewDriveBackupRestore(token, db, fileId);
      const outcome = executeRecordsRestore({
        database: db,
        records,
        actorId: req.user!.id,
        actorUsername: req.user!.username,
        sourceLabel: 'Google Drive',
        fileName: preview.fileName,
        driveFileId: fileId,
      });
      writeAuditLog(
        req.user!.id,
        req.user!.username,
        'owner',
        'RESTORE_FROM_DRIVE',
        `Restored ${outcome.insertedCount} records from Google Drive file "${preview.fileName}" (${outcome.duplicatesSkipped} duplicates skipped, ${outcome.reconciledCount} token conflicts reconciled)`
      );
      broadcastRealtimeEvent('entries_synced', { count: outcome.insertedCount });
      broadcastRealtimeEvent('drive_sync_updated', { count: outcome.insertedCount });
      res.json({ ok: true, preview, ...outcome, status: getDriveBackupStatusSummary(db) });
    } catch (err) {
      const status = err instanceof DriveApiError ? err.status : 400;
      const msg = err instanceof Error ? err.message : 'Failed to restore from Google Drive backup.';
      res.status(status === 401 || status === 403 || status === 400 ? status : 502).json({ error: msg });
    }
  });

  app.post('/api/owner/backup/restore-preview', requireOwner, (req: AuthedRequest, res) => {
    const fileName = String(req.body?.fileName || 'uploaded-backup.json').slice(0, 120);
    try {
      const { preview } = previewParsedRestore(db, 'Local JSON Upload', fileName, req.body?.backupData);
      res.json({ preview });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid backup JSON file.' });
    }
  });

  app.post('/api/owner/backup/restore', requireOwner, (req: AuthedRequest, res) => {
    if (req.body?.confirm !== true) {
      res.status(400).json({ error: 'Explicit administrator confirmation is required before restoring backup data.' });
      return;
    }
    const fileName = String(req.body?.fileName || 'uploaded-backup.json').slice(0, 120);
    try {
      const { preview, records } = previewParsedRestore(db, 'Local JSON Upload', fileName, req.body?.backupData);
      const outcome = executeRecordsRestore({
        database: db,
        records,
        actorId: req.user!.id,
        actorUsername: req.user!.username,
        sourceLabel: 'Local JSON Upload',
        fileName,
      });
      writeAuditLog(
        req.user!.id,
        req.user!.username,
        'owner',
        'RESTORE_FROM_JSON',
        `Restored ${outcome.insertedCount} records from "${fileName}" (${outcome.duplicatesSkipped} duplicates skipped, ${outcome.reconciledCount} reconciled)`
      );
      broadcastRealtimeEvent('entries_synced', { count: outcome.insertedCount });
      broadcastRealtimeEvent('drive_sync_updated', { count: outcome.insertedCount });
      res.json({ ok: true, preview, ...outcome, status: getDriveBackupStatusSummary(db) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to restore JSON backup.' });
    }
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const httpServer = http.createServer(app);

  // Vite / Static Frontend Serving
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : { server: httpServer },
        ws: hmrDisabled ? false : { server: httpServer },
      },
      plugins: hmrDisabled
        ? [
            {
              name: 'disable-vite-client-hmr-ws',
              enforce: 'post',
              transform(code: string, id: string) {
                const cleanId = id.split('?')[0].replace(/\\/g, '/');
                if (cleanId.endsWith('/vite/dist/client/client.mjs')) {
                  return {
                    code: code.replace(
                      'transport.connect(createHMRHandler(handleMessage));',
                      '/* HMR WebSocket disabled when DISABLE_HMR=true */'
                    ),
                    map: null,
                  };
                }
                return null;
              },
            },
          ]
        : [],
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distPath, {
        maxAge: '1y',
        immutable: true,
        setHeaders(res, filePath) {
          if (filePath.endsWith('index.html') || filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Sheikh Yaseen Tower Parking Management server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});

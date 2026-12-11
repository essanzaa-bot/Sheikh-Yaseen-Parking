import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup } from 'node:sqlite';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { hashSecret, hashToken, signSessionToken, verifySecret, verifySessionToken } from './server/auth.ts';
import { db, recordLoginAttempt, writeAuditLog } from './server/db.ts';
import {
  EMPTY_STAFF_PERMISSIONS,
  FULL_OWNER_PERMISSIONS,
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

function getEnvOwnerConfig(): { username: string; password: string } | null {
  const username = (process.env.OWNER_USERNAME || '').trim();
  const password = process.env.OWNER_PASSWORD || '';
  if (username && password) {
    return { username, password };
  }
  return null;
}

function safeEqualText(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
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

function isStaffPinInUse(pin: string, excludeUserId?: number): boolean {
  const staffRows = db
    .prepare("SELECT id, pin_hash FROM users WHERE role = 'staff' AND pin_hash IS NOT NULL AND revoked_at IS NULL")
    .all() as Array<Record<string, unknown>>;
  for (const row of staffRows) {
    if (excludeUserId !== undefined && Number(row.id) === excludeUserId) {
      continue;
    }
    if (verifySecret(pin, String(row.pin_hash))) {
      return true;
    }
  }
  return false;
}

type RealtimeEventType =
  | 'entry_created'
  | 'entry_updated'
  | 'entry_deleted'
  | 'entries_synced'
  | 'settings_updated'
  | 'data_cleared'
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

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Health Check
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      serverTime: new Date().toISOString(),
      pktDate: getPktDateStr(),
    });
  });

  // Bootstrap Status (First-Run Owner Setup)
  app.get('/api/auth/bootstrap-status', (_req, res) => {
    const envOwner = getEnvOwnerConfig();
    const ownerRow = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'owner'").get() as { cnt: number };
    const staffRow = db
      .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'staff' AND revoked_at IS NULL")
      .get() as { cnt: number };
    res.json({
      needsInitialSetup: !envOwner && Number(ownerRow.cnt) === 0,
      hasEnvOwner: Boolean(envOwner),
      hasStaff: Number(staffRow.cnt) > 0,
    });
  });

  // One-time Initial Setup (locks immediately once an Owner exists or env vars are set)
  app.post('/api/auth/bootstrap', (req, res) => {
    const envOwner = getEnvOwnerConfig();
    if (envOwner) {
      res.status(403).json({ error: 'Owner credentials are managed via environment variables.' });
      return;
    }

    const preCheckOwner = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'owner'").get() as { cnt: number };
    if (Number(preCheckOwner.cnt) > 0) {
      res.status(409).json({ error: 'System is already initialized. Please sign in.' });
      return;
    }

    const {
      ownerUsername,
      ownerFullName,
      ownerPassword,
      staffUsername,
      staffFullName,
      staffPassword,
      staffPin,
      staffDepartment,
      carRate,
      motorcycleRate,
    } = req.body || {};

    const cleanOwnerUser = String(ownerUsername || '').trim().toLowerCase();
    const cleanOwnerName = String(ownerFullName || 'Tower Owner').trim();
    const cleanOwnerPass = String(ownerPassword || '');

    const cleanStaffUser = String(staffUsername || 'gate1').trim().toLowerCase();
    const cleanStaffName = String(staffFullName || 'Gate Attendant').trim();
    const cleanStaffPass = String(staffPassword || '');
    const cleanStaffPin = String(staffPin || '').trim();
    const cleanStaffDept: StaffDepartment = staffDepartment === 'motorcycle' ? 'motorcycle' : 'car';

    if (cleanOwnerUser.length < 3 || cleanOwnerPass.length < 6) {
      res.status(400).json({ error: 'Owner username (min 3 chars) and password (min 6 chars) are required.' });
      return;
    }
    if (cleanStaffPin && !/^\d{4,8}$/.test(cleanStaffPin)) {
      res.status(400).json({ error: 'Initial staff passcode must be 4 to 8 digits.' });
      return;
    }
    if (cleanStaffUser.length < 3 || cleanStaffPass.length < 4) {
      res.status(400).json({ error: 'Initial staff username (min 3 chars) and password (min 4 chars) are required.' });
      return;
    }
    if (cleanOwnerUser === cleanStaffUser) {
      res.status(400).json({ error: 'Owner and staff usernames must be different.' });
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

      const staffRes = db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, pin_hash, role, department, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'staff', ?, 1, ?, ?)`
        )
        .run(
          cleanStaffUser,
          cleanStaffName,
          hashSecret(cleanStaffPass),
          cleanStaffPin ? hashSecret(cleanStaffPin) : null,
          cleanStaffDept,
          now,
          now
        );

      upsertStaffPermissions(Number(staffRes.lastInsertRowid), { ...EMPTY_STAFF_PERMISSIONS });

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
        `Initialized owner and ${cleanStaffDept} staff (${cleanStaffUser})`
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
    const envOwner = getEnvOwnerConfig();
    if (envOwner && safeEqualText(username, envOwner.username.toLowerCase()) && safeEqualText(password, envOwner.password)) {
      let row = db.prepare("SELECT id, username, full_name, role, is_active FROM users WHERE username = ? AND role = 'owner'").get(username) as
        | Record<string, unknown>
        | undefined;
      if (!row) {
        const insertRes = db
          .prepare(
            `INSERT INTO users (username, full_name, password_hash, pin_hash, role, department, is_active, created_at, updated_at, last_login_at)
             VALUES (?, 'Tower Owner', ?, NULL, 'owner', NULL, 1, ?, ?, ?)`
          )
          .run(username, hashSecret(password), now, now, now);
        row = {
          id: Number(insertRes.lastInsertRowid),
          username,
          full_name: 'Tower Owner',
          role: 'owner',
          is_active: 1,
        };
      } else {
        db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, Number(row.id));
      }

      const user = {
        id: Number(row.id),
        username: String(row.username),
        fullName: String(row.full_name),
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
      return;
    }

    const userRow = db
      .prepare("SELECT id, username, full_name, password_hash, role, is_active FROM users WHERE username = ? AND role = 'owner'")
      .get(username) as Record<string, unknown> | undefined;

    if (!userRow || Number(userRow.is_active) !== 1 || !verifySecret(password, String(userRow.password_hash))) {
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

  // Panels 1 & 2: Staff Login (Strictly Department-Isolated: Car Management OR Motorcycle Management)
  app.post('/api/auth/staff/login', (req, res) => {
    const departmentRaw = String(req.body?.department || '').trim().toLowerCase();
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const passcode = String(req.body?.passcode || '').trim();
    const deviceId = String(req.body?.deviceId || 'web-terminal').trim().slice(0, 64);
    const ipAddress = getClientIp(req);

    if (departmentRaw !== 'car' && departmentRaw !== 'motorcycle') {
      res.status(400).json({ error: 'Valid login panel department (car or motorcycle) is required.' });
      return;
    }
    const requestedDepartment = departmentRaw as StaffDepartment;
    const deptLabel = requestedDepartment === 'car' ? 'Car Management' : 'Motorcycle Management';

    if (!password && !passcode) {
      res.status(400).json({ error: 'Enter your staff password (or numeric gate passcode).' });
      return;
    }

    let matchedRow: Record<string, unknown> | undefined;

    if (password) {
      if (!username) {
        res.status(400).json({ error: 'Username and password are required.' });
        return;
      }
      const row = db
        .prepare(
          "SELECT id, username, full_name, password_hash, pin_hash, role, department, is_active, revoked_at FROM users WHERE username = ? AND role = 'staff'"
        )
        .get(username) as Record<string, unknown> | undefined;

      if (!row || !verifySecret(password, String(row.password_hash))) {
        recordLoginAttempt({
          userId: row ? Number(row.id) : null,
          username,
          fullName: row ? String(row.full_name) : username,
          role: 'staff',
          department: row ? String(row.department || '') : null,
          panelSelected: requestedDepartment,
          status: 'failed',
          reason: 'Invalid username or password',
          deviceId,
          ipAddress,
        });
        res.status(401).json({ error: 'Invalid staff username or password.' });
        return;
      }
      matchedRow = row;
    } else {
      // Optional quick numeric passcode sign-in (with optional username filter)
      const candidates = username
        ? (db
            .prepare(
              "SELECT id, username, full_name, password_hash, pin_hash, role, department, is_active, revoked_at FROM users WHERE username = ? AND role = 'staff'"
            )
            .all(username) as Array<Record<string, unknown>>)
        : (db
            .prepare(
              "SELECT id, username, full_name, password_hash, pin_hash, role, department, is_active, revoked_at FROM users WHERE role = 'staff' AND pin_hash IS NOT NULL"
            )
            .all() as Array<Record<string, unknown>>);

      matchedRow = candidates.find((row) => verifySecret(passcode, row.pin_hash ? String(row.pin_hash) : null));
      if (!matchedRow) {
        recordLoginAttempt({
          userId: null,
          username: username || 'pin-login',
          fullName: username || 'Passcode Login',
          role: 'staff',
          department: null,
          panelSelected: requestedDepartment,
          status: 'failed',
          reason: 'Invalid gate passcode',
          deviceId,
          ipAddress,
        });
        res.status(401).json({ error: 'Invalid staff passcode.' });
        return;
      }
    }

    const staffId = Number(matchedRow.id);
    const staffUsername = String(matchedRow.username);
    const staffFullName = String(matchedRow.full_name);
    const staffDept = String(matchedRow.department || 'car') as StaffDepartment;
    const assignedDeptLabel = staffDept === 'car' ? 'Car Management' : 'Motorcycle Management';

    if (matchedRow.revoked_at) {
      recordLoginAttempt({
        userId: staffId,
        username: staffUsername,
        fullName: staffFullName,
        role: 'staff',
        department: staffDept,
        panelSelected: requestedDepartment,
        status: 'denied_revoked',
        reason: 'Permanently revoked staff attempted sign-in',
        deviceId,
        ipAddress,
      });
      writeAuditLog(
        staffId,
        staffUsername,
        'staff',
        'REVOKED_LOGIN_ATTEMPT',
        `Revoked staff ${staffUsername} attempted sign-in on ${deptLabel} panel`
      );
      res.status(403).json({ error: 'Access permanently revoked. Contact the Owner / Admin.' });
      return;
    }

    if (Number(matchedRow.is_active) !== 1) {
      recordLoginAttempt({
        userId: staffId,
        username: staffUsername,
        fullName: staffFullName,
        role: 'staff',
        department: staffDept,
        panelSelected: requestedDepartment,
        status: 'denied_inactive',
        reason: 'Deactivated staff attempted sign-in',
        deviceId,
        ipAddress,
      });
      writeAuditLog(
        staffId,
        staffUsername,
        'staff',
        'INACTIVE_LOGIN_ATTEMPT',
        `Deactivated staff ${staffUsername} attempted sign-in on ${deptLabel} panel`
      );
      res.status(403).json({ error: 'Your staff account is currently deactivated. Contact the Owner / Admin.' });
      return;
    }

    if (staffDept !== requestedDepartment) {
      recordLoginAttempt({
        userId: staffId,
        username: staffUsername,
        fullName: staffFullName,
        role: 'staff',
        department: staffDept,
        panelSelected: requestedDepartment,
        status: 'denied_department',
        reason: `Assigned to ${assignedDeptLabel}; attempted ${deptLabel} panel`,
        deviceId,
        ipAddress,
      });
      writeAuditLog(
        staffId,
        staffUsername,
        'staff',
        'DEPARTMENT_LOGIN_MISMATCH',
        `Denied ${staffUsername} (${assignedDeptLabel}) from logging into ${deptLabel} panel`
      );
      res.status(403).json({
        error: `Access denied: Your account belongs to ${assignedDeptLabel}. Please use the ${assignedDeptLabel} login panel.`,
      });
      return;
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
      department: staffDept,
      panelSelected: requestedDepartment,
      status: 'success',
      deviceId,
      ipAddress,
    });

    const token = signSessionToken({
      userId: staffId,
      username: staffUsername,
      fullName: staffFullName,
      role: 'staff',
      department: staffDept,
    });

    res.json({
      token,
      deviceSyncToken: rawDeviceToken,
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

    const staffId = Number(devRow.id);
    const staffUsername = String(devRow.username);
    const staffFullName = String(devRow.full_name);
    const staffDept = String(devRow.department || 'car') as StaffDepartment;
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
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(client);
    });
  });

  // Operational Settings (Safe read for Staff & Owner)
  app.get('/api/settings', (_req, res) => {
    const row = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown>;
    res.json({ settings: mapSettingsRow(row) });
  });

  // Department-Scoped Staff Dashboard Summary (Permission: viewDashboard; Revenue gated by viewFinancialReports)
  app.get('/api/staff/summary', requireAuth, requirePermission('viewDashboard'), (req: AuthedRequest, res) => {
    const user = req.user!;
    const todayPkt = getPktDateStr();
    const isStaff = user.role === 'staff';
    const deptFilterSql = isStaff ? 'AND vehicle_type = ?' : '';
    const deptParams = isStaff && user.department ? [todayPkt, user.department] : [todayPkt];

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

    const counterRow = db
      .prepare('SELECT last_assigned_number FROM daily_token_counters WHERE token_date = ?')
      .get(todayPkt) as Record<string, unknown> | undefined;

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
      lastAssignedToken: counterRow ? Number(counterRow.last_assigned_number) : 0,
      recentEntries: recentRows.map(mapEntryRow),
    });
  });

  // Create Entry (STRICTLY ENTRY-ONLY, Department-Isolated, Atomic Daily Token Transaction)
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

    if (user.role === 'staff' && user.department !== vehicleType) {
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

    try {
      db.exec('BEGIN IMMEDIATE');

      // 1. Idempotency check by clientEntryId
      const existingByClient = db
        .prepare('SELECT * FROM parking_entries WHERE client_entry_id = ?')
        .get(clientEntryId) as Record<string, unknown> | undefined;
      if (existingByClient) {
        db.exec('COMMIT');
        res.status(200).json({ entry: mapEntryRow(existingByClient), duplicatePrevented: true });
        return;
      }

      // 2. Rapid double-ENTER protection (within 3 seconds for identical plate & vehicleType)
      const recentCutoff = new Date(Date.now() - 3000).toISOString();
      const recentDuplicate = db
        .prepare(
          `SELECT * FROM parking_entries
           WHERE vehicle_registration = ? AND vehicle_type = ? AND COALESCE(is_deleted, 0) = 0 AND created_at >= ?
           ORDER BY id DESC LIMIT 1`
        )
        .get(vehicleRegistration, vehicleType, recentCutoff) as Record<string, unknown> | undefined;
      if (recentDuplicate) {
        db.exec('COMMIT');
        res.status(200).json({ entry: mapEntryRow(recentDuplicate), duplicatePrevented: true });
        return;
      }

      // 3. Snapshot current parking rate at entry time
      const settingsRow = db.prepare('SELECT car_rate, motorcycle_rate FROM settings WHERE id = 1').get() as Record<
        string,
        unknown
      >;
      const parkingAmount =
        vehicleType === 'car' ? Number(settingsRow.car_rate) : Number(settingsRow.motorcycle_rate);

      const now = new Date();
      const nowIso = now.toISOString();
      const pktDate = getPktDateStr(now);
      const compactDate = getPktCompactDate(now);

      // 4. Atomic daily token increment (auto-resets to 1 when pktDate changes at midnight PKT)
      db.prepare(
        `INSERT OR IGNORE INTO daily_token_counters (token_date, last_assigned_number, updated_at)
         VALUES (?, 0, ?)`
      ).run(pktDate, nowIso);

      db.prepare(
        `UPDATE daily_token_counters
         SET last_assigned_number = last_assigned_number + 1, updated_at = ?
         WHERE token_date = ?`
      ).run(nowIso, pktDate);

      const counterRow = db
        .prepare('SELECT last_assigned_number FROM daily_token_counters WHERE token_date = ?')
        .get(pktDate) as { last_assigned_number: number };
      const dailyTokenNumber = Number(counterRow.last_assigned_number);

      const ticketNumber = `SYT-${compactDate}-${String(dailyTokenNumber).padStart(4, '0')}`;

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

      db.exec('COMMIT');
      const mappedEntry = mapEntryRow(createdRow);
      broadcastRealtimeEvent('entry_created', { entry: mappedEntry });
      res.status(201).json({ entry: mappedEntry, duplicatePrevented: false });
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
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
        authorizedUser = {
          id: Number(userRow.id),
          username: String(userRow.username),
          fullName: String(userRow.full_name),
          role,
          department: role === 'staff' ? ((String(userRow.department || 'car') as StaffDepartment)) : null,
          permissions: role === 'owner' ? { ...FULL_OWNER_PERMISSIONS } : getStaffPermissions(Number(userRow.id)),
        };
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
        authorizedUser = {
          id: Number(devRow.id),
          username: String(devRow.username),
          fullName: String(devRow.full_name),
          role,
          department: role === 'staff' ? ((String(devRow.department || 'car') as StaffDepartment)) : null,
          permissions: role === 'owner' ? { ...FULL_OWNER_PERMISSIONS } : getStaffPermissions(Number(devRow.id)),
        };
        db.prepare('UPDATE staff_devices SET last_seen_at = ? WHERE device_id = ? AND staff_id = ?').run(
          new Date().toISOString(),
          headerDeviceId,
          authorizedUser.id
        );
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

    const syncedResults: Array<{ clientEntryId: string; status: 'synced' | 'reconciled' | 'already_synced'; entry: unknown }> = [];

    try {
      db.exec('BEGIN IMMEDIATE');
      const nowIso = new Date().toISOString();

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
        if (authorizedUser.role === 'staff' && authorizedUser.department !== vehicleType) {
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
          syncedResults.push({
            clientEntryId,
            status: 'already_synced',
            entry: mapEntryRow(existing),
          });
          continue;
        }

        const entryStaffId = authorizedUser.id;
        const entryStaffName = authorizedUser.fullName;

        db.prepare(
          `INSERT OR IGNORE INTO daily_token_counters (token_date, last_assigned_number, updated_at)
           VALUES (?, 0, ?)`
        ).run(entryPktDate, nowIso);

        const tokenCollision = db
          .prepare('SELECT id FROM parking_entries WHERE token_date = ? AND daily_token_number = ?')
          .get(entryPktDate, offlineTokenNumber);

        let finalTokenNumber = offlineTokenNumber;
        let offlineTokenRef: number | null = null;
        let syncStatus: 'synced' | 'reconciled' = 'synced';

        if (tokenCollision) {
          db.prepare(
            `UPDATE daily_token_counters
             SET last_assigned_number = last_assigned_number + 1, updated_at = ?
             WHERE token_date = ?`
          ).run(nowIso, entryPktDate);
          const counterRow = db
            .prepare('SELECT last_assigned_number FROM daily_token_counters WHERE token_date = ?')
            .get(entryPktDate) as { last_assigned_number: number };
          finalTokenNumber = Number(counterRow.last_assigned_number);
          offlineTokenRef = offlineTokenNumber;
          syncStatus = 'reconciled';
        } else {
          db.prepare(
            `UPDATE daily_token_counters
             SET last_assigned_number = MAX(last_assigned_number, ?), updated_at = ?
             WHERE token_date = ?`
          ).run(finalTokenNumber, nowIso, entryPktDate);
        }

        const compactDate = entryPktDate.replace(/-/g, '');
        const ticketNumber = `SYT-${compactDate}-${String(finalTokenNumber).padStart(4, '0')}`;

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

        syncedResults.push({
          clientEntryId,
          status: syncStatus,
          entry: mapEntryRow(insertedRow),
        });
      }

      db.exec('COMMIT');
      const changedCount = syncedResults.filter((r) => r.status !== 'already_synced').length;
      if (changedCount > 0) {
        broadcastRealtimeEvent('entries_synced', { count: changedCount });
      }
      res.json({ results: syncedResults });
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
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

    const currentDept = String(existing.vehicle_type) as StaffDepartment;
    if (!isOwnerRoute && user.role === 'staff' && user.department !== currentDept) {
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
      db.exec('BEGIN IMMEDIATE');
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
        String(existing.ticket_number),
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
             updated_at = ?,
             last_edited_by_id = ?,
             last_edited_by_name = ?,
             edit_count = COALESCE(edit_count, 0) + 1,
             has_undoable_edit = 1
         WHERE id = ?`
      ).run(nextReg, nextType, nextAmount, now, user.id, user.fullName, entryId);

      writeAuditLog(
        user.id,
        user.username,
        user.role,
        'EDIT_ENTRY',
        `Edited ${String(existing.ticket_number)}: ${prevReg} (${currentDept}, Rs.${prevAmount}) -> ${nextReg} (${nextType}, Rs.${nextAmount})${reason ? ` [${reason}]` : ''}`
      );

      const updatedRow = db.prepare('SELECT * FROM parking_entries WHERE id = ?').get(entryId) as Record<
        string,
        unknown
      >;
      db.exec('COMMIT');

      const mapped = mapEntryRow(updatedRow);
      broadcastRealtimeEvent('entry_updated', { entry: mapped });
      res.json({ entry: mapped });
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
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

    const currentDept = String(existing.vehicle_type) as StaffDepartment;
    if (!isOwnerRoute && user.role === 'staff' && user.department !== currentDept) {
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
    const prevType = String(latestEdit.previous_vehicle_type) as StaffDepartment;
    const prevAmount = Number(latestEdit.previous_parking_amount);
    const curReg = String(existing.vehicle_registration);
    const curAmount = Number(existing.parking_amount);
    const now = new Date().toISOString();

    if (!isOwnerRoute && user.role === 'staff' && user.department !== prevType) {
      res.status(403).json({ error: 'Cannot undo edit that crosses department boundaries.' });
      return;
    }

    try {
      db.exec('BEGIN IMMEDIATE');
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
        String(existing.ticket_number),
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
             updated_at = ?,
             last_edited_by_id = ?,
             last_edited_by_name = ?,
             has_undoable_edit = ?
         WHERE id = ?`
      ).run(prevReg, prevType, prevAmount, now, user.id, user.fullName, stillHasUndoable, entryId);

      writeAuditLog(
        user.id,
        user.username,
        user.role,
        'UNDO_EDIT_ENTRY',
        `Undid edit on ${String(existing.ticket_number)}: restored ${curReg} -> ${prevReg}`
      );

      const updatedRow = db.prepare('SELECT * FROM parking_entries WHERE id = ?').get(entryId) as Record<
        string,
        unknown
      >;
      db.exec('COMMIT');

      const mapped = mapEntryRow(updatedRow);
      broadcastRealtimeEvent('entry_updated', { entry: mapped });
      res.json({ entry: mapped });
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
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

    const currentDept = String(existing.vehicle_type) as StaffDepartment;
    if (!isOwnerRoute && user.role === 'staff' && user.department !== currentDept) {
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
      db.exec('COMMIT');

      broadcastRealtimeEvent('entry_deleted', { entryId });
      res.json({ ok: true, entryId });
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
    const search = String(req.query.search || '').trim().toUpperCase();
    const startDate = String(req.query.startDate || '');
    const endDate = String(req.query.endDate || '');
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit || 200)));
    const offset = Math.max(0, Number(req.query.offset || 0));

    const whereClauses: string[] = ['COALESCE(is_deleted, 0) = 0'];
    const params: Array<string | number> = [];

    if (user.role === 'staff' && user.department) {
      whereClauses.push('vehicle_type = ?');
      params.push(user.department);
    }
    if (search) {
      whereClauses.push('(UPPER(vehicle_registration) LIKE ? OR UPPER(ticket_number) LIKE ? OR CAST(daily_token_number AS TEXT) = ?)');
      params.push(`%${search}%`, `%${search}%`, search);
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
    const summary = db
      .prepare(`SELECT COUNT(*) as total_count, COALESCE(SUM(parking_amount), 0) as total_amount FROM parking_entries ${whereSql}`)
      .get(...params) as Record<string, unknown>;

    const rows = db
      .prepare(`SELECT * FROM parking_entries ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Array<Record<string, unknown>>;

    const financialAllowed = user.role === 'owner' || user.permissions.viewFinancialReports;

    res.json({
      department: user.department,
      financialAllowed,
      totalCount: Number(summary.total_count),
      totalAmount: financialAllowed ? Number(summary.total_amount) : 0,
      records: rows.map(mapEntryRow),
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
    if (user.role === 'staff' && user.department !== String(entryRow.vehicle_type)) {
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

    const isStaff = user.role === 'staff';
    const deptClause = isStaff && user.department ? 'AND vehicle_type = ?' : '';
    const baseParams: Array<string> = isStaff && user.department ? [startDate, endDate, user.department] : [startDate, endDate];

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

    const whereClauses: string[] = ['COALESCE(is_deleted, 0) = 0'];
    const params: Array<string | number> = [];

    if (user.role === 'staff' && user.department) {
      whereClauses.push('vehicle_type = ?');
      params.push(user.department);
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
      .prepare(`SELECT * FROM parking_entries ${whereSql} ORDER BY id DESC LIMIT 2000`)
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
    const isStaff = user.role === 'staff' && Boolean(user.department);

    const modRows = isStaff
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

    const loginRows = isStaff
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
    const deptFilter = user.role === 'staff' && user.department ? 'AND u.department = ?' : '';
    const params = user.role === 'staff' && user.department ? [user.department] : [];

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
    const pin = String(req.body?.pin || '').trim();
    const targetDept: StaffDepartment =
      user.role === 'staff' && user.department
        ? user.department
        : req.body?.department === 'motorcycle'
        ? 'motorcycle'
        : 'car';

    if (user.role === 'staff' && req.body?.department && req.body.department !== user.department) {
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
    if (pin && !/^\d{4,8}$/.test(pin)) {
      res.status(400).json({ error: 'Optional passcode must be 4 to 8 digits.' });
      return;
    }
    if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
      res.status(409).json({ error: 'Username already exists.' });
      return;
    }
    if (pin && isStaffPinInUse(pin)) {
      res.status(409).json({ error: 'This passcode is already assigned to another staff member.' });
      return;
    }

    const now = new Date().toISOString();
    const insertRes = db
      .prepare(
        `INSERT INTO users (username, full_name, password_hash, pin_hash, role, department, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'staff', ?, 1, ?, ?)`
      )
      .run(username, fullName, hashSecret(password), pin ? hashSecret(pin) : null, targetDept, now, now);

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
    if (user.role === 'staff' && user.department !== String(existing.department || 'car')) {
      res.status(403).json({ error: 'Access denied: Cannot manage staff from another department.' });
      return;
    }

    const fullName = req.body?.fullName !== undefined ? String(req.body.fullName).trim() : String(existing.full_name);
    const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : Boolean(existing.is_active);
    const newPassword = req.body?.password ? String(req.body.password) : '';
    const newPin = req.body?.pin ? String(req.body.pin).trim() : '';

    if (fullName.length < 2) {
      res.status(400).json({ error: 'Full name must be at least 2 characters.' });
      return;
    }
    if (newPassword && newPassword.length < 4) {
      res.status(400).json({ error: 'New password must be at least 4 characters.' });
      return;
    }
    if (newPin && !/^\d{4,8}$/.test(newPin)) {
      res.status(400).json({ error: 'New passcode must be 4 to 8 digits.' });
      return;
    }
    if (newPin && isStaffPinInUse(newPin, targetId)) {
      res.status(409).json({ error: 'This passcode is already assigned to another staff member.' });
      return;
    }

    const passwordHash = newPassword ? hashSecret(newPassword) : String(existing.password_hash);
    const pinHash = newPin ? hashSecret(newPin) : existing.pin_hash ? String(existing.pin_hash) : null;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE users SET full_name = ?, is_active = ?, password_hash = ?, pin_hash = ?, updated_at = ? WHERE id = ?`
    ).run(fullName, isActive ? 1 : 0, passwordHash, pinHash, now, targetId);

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

  // Searchable Parking Records (Parameterized SQL, No Exit Records)
  app.get('/api/owner/records', requireOwner, (req, res) => {
    const search = String(req.query.search || '').trim().toUpperCase();
    const vehicleType = String(req.query.vehicleType || 'all');
    const staffId = String(req.query.staffId || 'all');
    const startDate = String(req.query.startDate || '');
    const endDate = String(req.query.endDate || '');
    const includeDeleted = req.query.includeDeleted === '1';
    const limit = Math.min(2000, Math.max(1, Number(req.query.limit || 100)));
    const offset = Math.max(0, Number(req.query.offset || 0));

    const whereClauses: string[] = [];
    const params: Array<string | number> = [];

    if (!includeDeleted) {
      whereClauses.push('COALESCE(is_deleted, 0) = 0');
    }
    if (search) {
      whereClauses.push('(UPPER(vehicle_registration) LIKE ? OR UPPER(ticket_number) LIKE ? OR CAST(daily_token_number AS TEXT) = ?)');
      params.push(`%${search}%`, `%${search}%`, search);
    }
    if (vehicleType === 'car' || vehicleType === 'motorcycle') {
      whereClauses.push('vehicle_type = ?');
      params.push(vehicleType);
    }
    if (staffId !== 'all' && /^\d+$/.test(staffId)) {
      whereClauses.push('staff_id = ?');
      params.push(Number(staffId));
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      whereClauses.push('entry_pkt_date >= ?');
      params.push(startDate);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      whereClauses.push('entry_pkt_date <= ?');
      params.push(endDate);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const summary = db
      .prepare(
        `SELECT
           COUNT(*) as total_count,
           COALESCE(SUM(CASE WHEN COALESCE(is_deleted, 0) = 0 THEN parking_amount ELSE 0 END), 0) as total_amount
         FROM parking_entries ${whereSql}`
      )
      .get(...params) as Record<string, unknown>;

    const rows = db
      .prepare(
        `SELECT * FROM parking_entries ${whereSql}
         ORDER BY id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;

    res.json({
      totalCount: Number(summary.total_count),
      totalAmount: Number(summary.total_amount),
      records: rows.map(mapEntryRow),
    });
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
      },
    });
  });

  // Staff Control Center: Create Staff Member (with Department & Explicit Owner-Assigned Permissions)
  app.post('/api/owner/staff', requireOwner, (req: AuthedRequest, res) => {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const fullName = String(req.body?.fullName || '').trim();
    const password = String(req.body?.password || '');
    const pin = String(req.body?.pin || '').trim();
    const departmentRaw = String(req.body?.department || '').trim().toLowerCase();
    const requestedPermissions = sanitizeRequestedPermissions(req.body?.permissions);

    if (departmentRaw !== 'car' && departmentRaw !== 'motorcycle') {
      res.status(400).json({ error: 'Department must be car or motorcycle.' });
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
    if (pin && !/^\d{4,8}$/.test(pin)) {
      res.status(400).json({ error: 'Optional gate passcode must be 4 to 8 digits.' });
      return;
    }

    const existingUser = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existingUser) {
      res.status(409).json({ error: 'Username already exists.' });
      return;
    }

    if (pin && isStaffPinInUse(pin)) {
      res.status(409).json({ error: 'This passcode is already assigned to another staff member. Choose a unique passcode.' });
      return;
    }

    const now = new Date().toISOString();
    const insertRes = db
      .prepare(
        `INSERT INTO users (username, full_name, password_hash, pin_hash, role, department, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'staff', ?, 1, ?, ?)`
      )
      .run(username, fullName, hashSecret(password), pin ? hashSecret(pin) : null, department, now, now);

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

  // Staff Control Center: Update Staff Account (Name, Department, Status, Password, Passcode)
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
    const clearPin = Boolean(req.body?.clearPin);
    const newPin = req.body?.pin ? String(req.body.pin).trim() : '';

    if (departmentRaw !== 'car' && departmentRaw !== 'motorcycle') {
      res.status(400).json({ error: 'Department must be car or motorcycle.' });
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
    if (newPin && !/^\d{4,8}$/.test(newPin)) {
      res.status(400).json({ error: 'New passcode must be 4 to 8 digits.' });
      return;
    }
    if (newPin && isStaffPinInUse(newPin, staffId)) {
      res.status(409).json({ error: 'This passcode is already assigned to another staff member.' });
      return;
    }

    const passwordHash = newPassword ? hashSecret(newPassword) : String(existing.password_hash);
    const pinHash = clearPin
      ? null
      : newPin
      ? hashSecret(newPin)
      : existing.pin_hash
      ? String(existing.pin_hash)
      : null;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE users SET full_name = ?, department = ?, is_active = ?, password_hash = ?, pin_hash = ?, updated_at = ? WHERE id = ?`
    ).run(fullName, departmentRaw, isActive ? 1 : 0, passwordHash, pinHash, now, staffId);

    const changes: string[] = [];
    if (Boolean(existing.is_active) !== isActive) changes.push(isActive ? 'activated' : 'deactivated');
    if (departmentRaw !== String(existing.department || 'car')) changes.push(`department=${departmentRaw}`);
    if (newPin) changes.push('passcode updated');
    if (clearPin) changes.push('passcode cleared');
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
    if (getEnvOwnerConfig()) {
      res.status(400).json({ error: 'Owner credentials are overridden by environment variables.' });
      return;
    }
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

    const envOwner = getEnvOwnerConfig();
    if (envOwner && safeEqualText(req.user!.username, envOwner.username.toLowerCase())) {
      if (!safeEqualText(password, envOwner.password)) {
        res.status(401).json({ error: 'Incorrect owner password.' });
        return;
      }
    } else {
      const ownerRow = db.prepare("SELECT password_hash FROM users WHERE id = ? AND role = 'owner'").get(req.user!.id) as
        | { password_hash?: string }
        | undefined;
      if (!ownerRow || !verifySecret(password, ownerRow.password_hash ? String(ownerRow.password_hash) : null)) {
        res.status(401).json({ error: 'Incorrect owner password.' });
        return;
      }
    }

    try {
      db.exec('BEGIN IMMEDIATE');
      const countRow = db.prepare('SELECT COUNT(*) as cnt FROM parking_entries').get() as { cnt: number };
      const deletedCount = Number(countRow.cnt || 0);

      db.exec('DELETE FROM entry_modification_history; DELETE FROM parking_entries; DELETE FROM daily_token_counters;');
      writeAuditLog(
        req.user!.id,
        req.user!.username,
        'owner',
        'CLEAR_ALL_PARKING_DATA',
        `Cleared ${deletedCount} parking entries and reset daily token counters (users & settings preserved)`
      );
      db.exec('COMMIT');

      broadcastRealtimeEvent('data_cleared', { deletedEntries: deletedCount });
      res.json({
        ok: true,
        deletedEntries: deletedCount,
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

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Vite / Static Frontend Serving
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Sheikh Yaseen Tower Parking Management server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});

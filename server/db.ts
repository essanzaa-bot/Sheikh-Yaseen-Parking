import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const DB_PATH = path.join(DATA_DIR, 'parking.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA temp_store = MEMORY;
  PRAGMA cache_size = -16000;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    pin_hash TEXT,
    role TEXT NOT NULL CHECK(role IN ('owner', 'staff')),
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    business_name TEXT NOT NULL DEFAULT 'SHEIKH YASEEN TOWER',
    car_rate INTEGER NOT NULL DEFAULT 100,
    motorcycle_rate INTEGER NOT NULL DEFAULT 50,
    service_start_time TEXT NOT NULL DEFAULT '07:00',
    service_end_time TEXT NOT NULL DEFAULT '22:00',
    is_24_7 INTEGER NOT NULL DEFAULT 1,
    currency TEXT NOT NULL DEFAULT 'PKR',
    timezone TEXT NOT NULL DEFAULT 'Asia/Karachi',
    printer_paper_width TEXT NOT NULL DEFAULT '80mm' CHECK(printer_paper_width IN ('80mm', '58mm')),
    printer_mode TEXT NOT NULL DEFAULT 'browser_auto' CHECK(printer_mode IN ('browser_auto', 'local_bridge', 'qz_tray', 'web_serial', 'preview_only')),
    qz_printer_name TEXT NOT NULL DEFAULT 'POS-80',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS daily_token_counters (
    token_date TEXT PRIMARY KEY,
    last_assigned_number INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS parking_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_entry_id TEXT UNIQUE NOT NULL,
    ticket_number TEXT UNIQUE NOT NULL,
    daily_token_number INTEGER NOT NULL,
    offline_token_ref INTEGER,
    token_date TEXT NOT NULL,
    vehicle_registration TEXT NOT NULL,
    vehicle_type TEXT NOT NULL CHECK(vehicle_type IN ('car', 'motorcycle')),
    parking_amount INTEGER NOT NULL,
    entry_datetime TEXT NOT NULL,
    entry_pkt_date TEXT NOT NULL,
    staff_id INTEGER NOT NULL,
    staff_name TEXT NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'synced' CHECK(sync_status IN ('synced', 'reconciled')),
    device_id TEXT NOT NULL DEFAULT 'web-terminal',
    created_at TEXT NOT NULL,
    FOREIGN KEY (staff_id) REFERENCES users(id),
    UNIQUE(token_date, daily_token_number)
  );

  CREATE INDEX IF NOT EXISTS idx_entries_pkt_date ON parking_entries(entry_pkt_date);
  CREATE INDEX IF NOT EXISTS idx_entries_pkt_date_id ON parking_entries(entry_pkt_date, id DESC);
  CREATE INDEX IF NOT EXISTS idx_entries_vehicle_type ON parking_entries(vehicle_type);
  CREATE INDEX IF NOT EXISTS idx_entries_staff_id ON parking_entries(staff_id);
  CREATE INDEX IF NOT EXISTS idx_entries_reg ON parking_entries(vehicle_registration);
  CREATE INDEX IF NOT EXISTS idx_entries_ticket ON parking_entries(ticket_number);
  CREATE INDEX IF NOT EXISTS idx_entries_token_date ON parking_entries(token_date);

  CREATE TABLE IF NOT EXISTS staff_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    staff_id INTEGER NOT NULL,
    device_token_hash TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(device_id, staff_id),
    FOREIGN KEY (staff_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER,
    actor_username TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    details TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

// Safely migrate existing settings table if printer_mode CHECK constraint lacks 'local_bridge'
const settingsSchemaRow = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'settings'")
  .get() as { sql?: string } | undefined;

if (settingsSchemaRow?.sql && !settingsSchemaRow.sql.includes("'local_bridge'")) {
  db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE settings_new (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      business_name TEXT NOT NULL DEFAULT 'SHEIKH YASEEN TOWER',
      car_rate INTEGER NOT NULL DEFAULT 100,
      motorcycle_rate INTEGER NOT NULL DEFAULT 50,
      service_start_time TEXT NOT NULL DEFAULT '07:00',
      service_end_time TEXT NOT NULL DEFAULT '22:00',
      is_24_7 INTEGER NOT NULL DEFAULT 1,
      currency TEXT NOT NULL DEFAULT 'PKR',
      timezone TEXT NOT NULL DEFAULT 'Asia/Karachi',
      printer_paper_width TEXT NOT NULL DEFAULT '80mm' CHECK(printer_paper_width IN ('80mm', '58mm')),
      printer_mode TEXT NOT NULL DEFAULT 'browser_auto' CHECK(printer_mode IN ('browser_auto', 'local_bridge', 'qz_tray', 'web_serial', 'preview_only')),
      qz_printer_name TEXT NOT NULL DEFAULT 'POS-80',
      updated_at TEXT NOT NULL
    );
    INSERT INTO settings_new SELECT * FROM settings;
    DROP TABLE settings;
    ALTER TABLE settings_new RENAME TO settings;
    COMMIT;
  `);
}

const nowIso = new Date().toISOString();
db.prepare(`
  INSERT OR IGNORE INTO settings (
    id, business_name, car_rate, motorcycle_rate,
    service_start_time, service_end_time, is_24_7,
    currency, timezone, printer_paper_width, printer_mode, qz_printer_name, updated_at
  ) VALUES (
    1, 'SHEIKH YASEEN TOWER', 100, 50,
    '07:00', '22:00', 1,
    'PKR', 'Asia/Karachi', '80mm', 'browser_auto', 'POS-80', ?
  )
`).run(nowIso);

const generatedSecret = crypto.randomBytes(32).toString('hex');
db.prepare(`INSERT OR IGNORE INTO app_meta (key, value) VALUES ('session_secret', ?)`).run(generatedSecret);

// Safe additive column migrations for existing databases (never drops or loses records)
function ensureColumn(tableName: string, columnName: string, definitionSql: string): void {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definitionSql}`);
  }
}

ensureColumn('users', 'department', "TEXT CHECK(department IN ('car', 'motorcycle'))");
ensureColumn('users', 'revoked_at', 'TEXT');
ensureColumn('users', 'last_login_at', 'TEXT');

ensureColumn('parking_entries', 'is_deleted', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('parking_entries', 'deleted_at', 'TEXT');
ensureColumn('parking_entries', 'deleted_by_id', 'INTEGER');
ensureColumn('parking_entries', 'deleted_by_name', 'TEXT');
ensureColumn('parking_entries', 'updated_at', 'TEXT');
ensureColumn('parking_entries', 'last_edited_by_id', 'INTEGER');
ensureColumn('parking_entries', 'last_edited_by_name', 'TEXT');
ensureColumn('parking_entries', 'edit_count', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('parking_entries', 'has_undoable_edit', 'INTEGER NOT NULL DEFAULT 0');

// Ensure existing staff rows have a valid department without breaking legacy accounts
db.prepare("UPDATE users SET department = 'car' WHERE role = 'staff' AND department IS NULL").run();

db.exec(`
  CREATE TABLE IF NOT EXISTS staff_permissions (
    staff_id INTEGER PRIMARY KEY,
    view_dashboard INTEGER NOT NULL DEFAULT 0,
    add_entry INTEGER NOT NULL DEFAULT 0,
    edit_entry INTEGER NOT NULL DEFAULT 0,
    undo_edit_entry INTEGER NOT NULL DEFAULT 0,
    delete_entry INTEGER NOT NULL DEFAULT 0,
    view_history INTEGER NOT NULL DEFAULT 0,
    view_daily_reports INTEGER NOT NULL DEFAULT 0,
    view_weekly_reports INTEGER NOT NULL DEFAULT 0,
    view_monthly_reports INTEGER NOT NULL DEFAULT 0,
    view_annual_reports INTEGER NOT NULL DEFAULT 0,
    view_financial_reports INTEGER NOT NULL DEFAULT 0,
    print_receipts INTEGER NOT NULL DEFAULT 0,
    export_reports INTEGER NOT NULL DEFAULT 0,
    view_staff_activity_logs INTEGER NOT NULL DEFAULT 0,
    manage_other_staff INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (staff_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS entry_modification_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id INTEGER NOT NULL,
    ticket_number TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('edit', 'undo_edit', 'delete', 'restore')),
    previous_vehicle_registration TEXT NOT NULL,
    previous_vehicle_type TEXT NOT NULL,
    previous_parking_amount INTEGER NOT NULL,
    new_vehicle_registration TEXT NOT NULL,
    new_vehicle_type TEXT NOT NULL,
    new_parking_amount INTEGER NOT NULL,
    modified_by_id INTEGER NOT NULL,
    modified_by_username TEXT NOT NULL,
    modified_by_name TEXT NOT NULL,
    modified_by_role TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    is_undone INTEGER NOT NULL DEFAULT 0,
    undone_at TEXT,
    undone_by_id INTEGER,
    undone_by_name TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (entry_id) REFERENCES parking_entries(id)
  );

  CREATE INDEX IF NOT EXISTS idx_entry_mod_entry_id ON entry_modification_history(entry_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_entry_mod_created ON entry_modification_history(created_at DESC);

  CREATE TABLE IF NOT EXISTS login_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    username TEXT NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL,
    department TEXT,
    panel_selected TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('success', 'failed', 'denied_department', 'denied_revoked', 'denied_inactive')),
    reason TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL DEFAULT 'web-terminal',
    ip_address TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_login_history_user ON login_history(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_login_history_created ON login_history(id DESC);

  CREATE TABLE IF NOT EXISTS permission_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id INTEGER NOT NULL,
    staff_username TEXT NOT NULL,
    staff_name TEXT NOT NULL,
    actor_id INTEGER NOT NULL,
    actor_username TEXT NOT NULL,
    changes_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_perm_audit_staff ON permission_audit_logs(staff_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_entries_is_deleted ON parking_entries(is_deleted);
`);

let cachedDbSecret: string | null = null;

export function getOrCreateSessionSecret(): string {
  if (cachedDbSecret) return cachedDbSecret;
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'session_secret'").get() as
    | { value?: string }
    | undefined;
  if (row?.value) {
    cachedDbSecret = String(row.value);
    return cachedDbSecret;
  }
  const fresh = crypto.randomBytes(32).toString('hex');
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('session_secret', ?)").run(fresh);
  cachedDbSecret = fresh;
  return fresh;
}

export function writeAuditLog(
  actorId: number | null,
  actorUsername: string,
  actorRole: string,
  action: string,
  details: string
): void {
  db.prepare(`
    INSERT INTO audit_logs (actor_id, actor_username, actor_role, action, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(actorId, actorUsername, actorRole, action, details, new Date().toISOString());
}

export function recordLoginAttempt(params: {
  userId: number | null;
  username: string;
  fullName: string;
  role: string;
  department: string | null;
  panelSelected: string;
  status: 'success' | 'failed' | 'denied_department' | 'denied_revoked' | 'denied_inactive';
  reason?: string;
  deviceId?: string;
  ipAddress?: string;
}): void {
  db.prepare(`
    INSERT INTO login_history (
      user_id, username, full_name, role, department, panel_selected,
      status, reason, device_id, ip_address, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    params.userId,
    params.username,
    params.fullName,
    params.role,
    params.department,
    params.panelSelected,
    params.status,
    params.reason || '',
    params.deviceId || 'web-terminal',
    params.ipAddress || '',
    new Date().toISOString()
  );
}

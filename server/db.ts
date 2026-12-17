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
  PRAGMA busy_timeout = 8000;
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

  CREATE TABLE IF NOT EXISTS daily_archives (
    archive_date TEXT PRIMARY KEY,
    car_count INTEGER NOT NULL DEFAULT 0,
    motorcycle_count INTEGER NOT NULL DEFAULT 0,
    total_vehicles INTEGER NOT NULL DEFAULT 0,
    car_income INTEGER NOT NULL DEFAULT 0,
    motorcycle_income INTEGER NOT NULL DEFAULT 0,
    total_income INTEGER NOT NULL DEFAULT 0,
    archived_at TEXT NOT NULL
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

ensureColumn('users', 'department', "TEXT CHECK(department IN ('car', 'motorcycle', 'both'))");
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

ensureColumn('settings', 'receipt_header', "TEXT NOT NULL DEFAULT 'PARKING RECEIPT'");
ensureColumn('settings', 'receipt_footer', "TEXT NOT NULL DEFAULT 'Thankyou For parking'");
ensureColumn('settings', 'receipt_show_charges', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('settings', 'car_token_start', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('settings', 'motorcycle_token_start', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('settings', 'car_token_prefix', "TEXT NOT NULL DEFAULT 'C'");
ensureColumn('settings', 'motorcycle_token_prefix', "TEXT NOT NULL DEFAULT 'M'");
ensureColumn('settings', 'token_reset_daily', 'INTEGER NOT NULL DEFAULT 1');

// Ensure existing staff rows have a valid department without breaking legacy accounts
db.prepare("UPDATE users SET department = 'car' WHERE role = 'staff' AND department IS NULL").run();
db.prepare("UPDATE settings SET receipt_footer = 'Thankyou For parking' WHERE receipt_footer = 'Thank you For parking'").run();
const browserPrintMigrated = db
  .prepare("SELECT value FROM app_meta WHERE key = 'migrated_browser_print_v2'")
  .get() as { value?: string } | undefined;
if (!browserPrintMigrated) {
  db.prepare(
    "UPDATE settings SET printer_mode = 'browser_auto' WHERE printer_mode IN ('local_bridge', 'preview_only')"
  ).run();
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('migrated_browser_print_v2', '1')").run();
}

// Non-destructive migration 1: allow 'both' in users.department CHECK constraint
const usersSchemaRow = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
  .get() as { sql?: string } | undefined;

if (usersSchemaRow?.sql && !usersSchemaRow.sql.includes("'both'")) {
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        full_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        pin_hash TEXT,
        role TEXT NOT NULL CHECK(role IN ('owner', 'staff')),
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        department TEXT CHECK(department IN ('car', 'motorcycle', 'both')),
        revoked_at TEXT,
        last_login_at TEXT
      );
      INSERT INTO users_new (id, username, full_name, password_hash, pin_hash, role, is_active, created_at, updated_at, department, revoked_at, last_login_at)
      SELECT id, username, full_name, password_hash, pin_hash, role, is_active, created_at, updated_at, department, revoked_at, last_login_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
      COMMIT;
    `);
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

// Non-destructive migration 2: independent Car & Motorcycle token counters per date
const counterCols = db.prepare('PRAGMA table_info(daily_token_counters)').all() as Array<{ name: string }>;
if (!counterCols.some((c) => c.name === 'vehicle_type')) {
  db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE daily_token_counters_new (
      token_date TEXT NOT NULL,
      vehicle_type TEXT NOT NULL DEFAULT 'car' CHECK(vehicle_type IN ('car', 'motorcycle')),
      last_assigned_number INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (token_date, vehicle_type)
    );
    INSERT INTO daily_token_counters_new (token_date, vehicle_type, last_assigned_number, updated_at)
    SELECT token_date, 'car', last_assigned_number, updated_at FROM daily_token_counters;
    INSERT OR IGNORE INTO daily_token_counters_new (token_date, vehicle_type, last_assigned_number, updated_at)
    SELECT token_date, 'motorcycle', COALESCE(MAX(daily_token_number), 0), COALESCE(MAX(created_at), datetime('now'))
    FROM parking_entries
    WHERE vehicle_type = 'motorcycle'
    GROUP BY token_date;
    DROP TABLE daily_token_counters;
    ALTER TABLE daily_token_counters_new RENAME TO daily_token_counters;
    COMMIT;
  `);
}

// Non-destructive migration 3: allow identical daily_token_number across Car and Motorcycle on same date
const entriesSchemaRow = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'parking_entries'")
  .get() as { sql?: string } | undefined;

if (entriesSchemaRow?.sql && !entriesSchemaRow.sql.includes('UNIQUE(token_date, vehicle_type, daily_token_number)')) {
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE parking_entries_new (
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
        is_deleted INTEGER NOT NULL DEFAULT 0,
        deleted_at TEXT,
        deleted_by_id INTEGER,
        deleted_by_name TEXT,
        updated_at TEXT,
        last_edited_by_id INTEGER,
        last_edited_by_name TEXT,
        edit_count INTEGER NOT NULL DEFAULT 0,
        has_undoable_edit INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (staff_id) REFERENCES users(id),
        UNIQUE(token_date, vehicle_type, daily_token_number)
      );
      INSERT INTO parking_entries_new (
        id, client_entry_id, ticket_number, daily_token_number, offline_token_ref,
        token_date, vehicle_registration, vehicle_type, parking_amount,
        entry_datetime, entry_pkt_date, staff_id, staff_name, sync_status, device_id, created_at,
        is_deleted, deleted_at, deleted_by_id, deleted_by_name, updated_at, last_edited_by_id, last_edited_by_name,
        edit_count, has_undoable_edit
      )
      SELECT
        id, client_entry_id, ticket_number, daily_token_number, offline_token_ref,
        token_date, vehicle_registration, vehicle_type, parking_amount,
        entry_datetime, entry_pkt_date, staff_id, staff_name, sync_status, device_id, created_at,
        COALESCE(is_deleted, 0), deleted_at, deleted_by_id, deleted_by_name, updated_at, last_edited_by_id, last_edited_by_name,
        COALESCE(edit_count, 0), COALESCE(has_undoable_edit, 0)
      FROM parking_entries;
      DROP TABLE parking_entries;
      ALTER TABLE parking_entries_new RENAME TO parking_entries;
      CREATE INDEX IF NOT EXISTS idx_entries_pkt_date ON parking_entries(entry_pkt_date);
      CREATE INDEX IF NOT EXISTS idx_entries_pkt_date_id ON parking_entries(entry_pkt_date, id DESC);
      CREATE INDEX IF NOT EXISTS idx_entries_vehicle_type ON parking_entries(vehicle_type);
      CREATE INDEX IF NOT EXISTS idx_entries_staff_id ON parking_entries(staff_id);
      CREATE INDEX IF NOT EXISTS idx_entries_reg ON parking_entries(vehicle_registration);
      CREATE INDEX IF NOT EXISTS idx_entries_ticket ON parking_entries(ticket_number);
      CREATE INDEX IF NOT EXISTS idx_entries_token_date ON parking_entries(token_date);
      CREATE INDEX IF NOT EXISTS idx_entries_is_deleted ON parking_entries(is_deleted);
      COMMIT;
    `);
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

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

  CREATE TABLE IF NOT EXISTS department_panels (
    department TEXT PRIMARY KEY CHECK(department IN ('car', 'motorcycle')),
    password_hash TEXT,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    staff_id INTEGER,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (staff_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_perm_audit_staff ON permission_audit_logs(staff_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_entries_is_deleted ON parking_entries(is_deleted);
  CREATE INDEX IF NOT EXISTS idx_entries_dup_guard ON parking_entries(vehicle_registration, vehicle_type, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_entries_pkt_type_del_id ON parking_entries(entry_pkt_date, vehicle_type, is_deleted, id DESC);
  CREATE INDEX IF NOT EXISTS idx_entries_pkt_date_token ON parking_entries(entry_pkt_date, daily_token_number);
  CREATE INDEX IF NOT EXISTS idx_entries_datetime ON parking_entries(entry_datetime);

  CREATE TABLE IF NOT EXISTS drive_sync_queue (
    client_entry_id TEXT PRIMARY KEY,
    entry_pkt_date TEXT NOT NULL,
    action TEXT NOT NULL DEFAULT 'upsert' CHECK(action IN ('upsert', 'delete')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'syncing', 'synced', 'failed')),
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    last_attempt_at TEXT,
    synced_at TEXT,
    drive_file_id TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_drive_queue_status_date ON drive_sync_queue(status, entry_pkt_date);

  CREATE TABLE IF NOT EXISTS drive_backup_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    backup_type TEXT NOT NULL CHECK(backup_type IN ('auto_entry', 'manual_full', 'manual_month', 'restore')),
    status TEXT NOT NULL CHECK(status IN ('success', 'failed')),
    folder_path TEXT NOT NULL,
    file_name TEXT NOT NULL,
    drive_file_id TEXT NOT NULL DEFAULT '',
    record_count INTEGER NOT NULL DEFAULT 0,
    date_range TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    actor_username TEXT NOT NULL DEFAULT 'system',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_drive_backup_history_created ON drive_backup_history(id DESC);

  CREATE TABLE IF NOT EXISTS drive_folder_cache (
    folder_key TEXT PRIMARY KEY,
    drive_folder_id TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

// Safely backfill any existing parking_entries missing from drive_sync_queue
db.prepare(`
  INSERT OR IGNORE INTO drive_sync_queue (client_entry_id, entry_pkt_date, action, status, updated_at)
  SELECT
    client_entry_id,
    entry_pkt_date,
    CASE WHEN COALESCE(is_deleted, 0) = 1 THEN 'delete' ELSE 'upsert' END,
    'pending',
    COALESCE(updated_at, created_at)
  FROM parking_entries
`).run();

// Safely seed department_panels for existing databases without deleting any users or records
for (const dept of ['car', 'motorcycle'] as const) {
  const existingPanel = db
    .prepare('SELECT department FROM department_panels WHERE department = ?')
    .get(dept) as { department?: string } | undefined;

  if (!existingPanel) {
    const primaryStaff = db
      .prepare(
        `SELECT id, password_hash, is_active
         FROM users
         WHERE role = 'staff' AND department = ? AND revoked_at IS NULL
         ORDER BY is_active DESC, id ASC
         LIMIT 1`
      )
      .get(dept) as { id: number; password_hash: string; is_active: number } | undefined;

    if (primaryStaff) {
      db.prepare(
        `INSERT INTO department_panels (department, password_hash, is_enabled, staff_id, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(
        dept,
        String(primaryStaff.password_hash),
        Number(primaryStaff.is_active) === 1 ? 1 : 0,
        Number(primaryStaff.id),
        nowIso
      );
    } else {
      db.prepare(
        `INSERT INTO department_panels (department, password_hash, is_enabled, staff_id, updated_at)
         VALUES (?, NULL, 1, NULL, ?)`
      ).run(dept, nowIso);
    }
  }
}

// Permanent lifetime retention: never automatically clear or reset vehicle records on server startup.
// Non-destructively clear any stale boot-generated official_reset marker so prior records across devices remain accessible.
const lifetimePreserved = db
  .prepare("SELECT value FROM app_meta WHERE key = 'preserve_lifetime_records_20261215_v1'")
  .get() as { value?: string } | undefined;

if (!lifetimePreserved) {
  const preserveIso = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const officialResetMeta = db
      .prepare("SELECT value FROM app_meta WHERE key = 'official_reset_20261213_v1'")
      .get() as { value?: string } | undefined;
    const resetMeta = db
      .prepare("SELECT value FROM app_meta WHERE key = 'data_reset_at'")
      .get() as { value?: string } | undefined;

    if (officialResetMeta?.value && resetMeta?.value === officialResetMeta.value) {
      db.prepare("DELETE FROM app_meta WHERE key = 'data_reset_at'").run();
    }
    db.prepare(
      "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('preserve_lifetime_records_20261215_v1', ?)"
    ).run(preserveIso);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

// One-time idempotent migration: set sole active Admin Panel account ('admin') using salted scrypt hash
const adminCredsResetDone = db
  .prepare("SELECT value FROM app_meta WHERE key = 'admin_creds_reset_20261214_v1'")
  .get() as { value?: string } | undefined;

if (!adminCredsResetDone) {
  const adminSyncIso = new Date().toISOString();
  const adminPasswordHash =
    '82011da5347f904c6cc0c386e7d92cd5:a6b73df9c7e6492987a3a116925e12dc805bcb33f1bd4de35abe3a4b0e6314934520de9e55c5f57fb8db7acb45b55a2a0fe39d86caa7d08c9b0eb007c8d49c5e';
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `UPDATE users
       SET is_active = 0, revoked_at = COALESCE(revoked_at, ?), updated_at = ?
       WHERE role = 'owner' AND username != 'admin'`
    ).run(adminSyncIso, adminSyncIso);

    const existingAdmin = db
      .prepare("SELECT id FROM users WHERE username = 'admin'")
      .get() as { id?: number } | undefined;

    if (existingAdmin?.id) {
      db.prepare(
        `UPDATE users
         SET role = 'owner',
             department = NULL,
             full_name = 'Tower Admin',
             password_hash = ?,
             pin_hash = NULL,
             is_active = 1,
             revoked_at = NULL,
             updated_at = ?
         WHERE id = ?`
      ).run(adminPasswordHash, adminSyncIso, Number(existingAdmin.id));
    } else {
      db.prepare(
        `INSERT INTO users (
           username, full_name, password_hash, pin_hash, role, department, is_active, revoked_at, created_at, updated_at
         ) VALUES ('admin', 'Tower Admin', ?, NULL, 'owner', NULL, 1, NULL, ?, ?)`
      ).run(adminPasswordHash, adminSyncIso, adminSyncIso);
    }

    db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('admin_creds_reset_20261214_v1', ?)").run(
      adminSyncIso
    );
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

export function getDataResetAt(): string | null {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'data_reset_at'").get() as
    | { value?: string }
    | undefined;
  return row?.value ? String(row.value) : null;
}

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

const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

function isSqliteBusyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /SQLITE_BUSY|database is locked|busy/i.test(msg);
}

export function withImmediateTx<T>(fn: () => T): T {
  const maxAttempts = 8;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let began = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      began = true;
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      if (began) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
      }
      if (isSqliteBusyError(err) && attempt < maxAttempts - 1) {
        Atomics.wait(SLEEP_ARRAY, 0, 0, 12 + attempt * 18);
        continue;
      }
      throw err;
    }
  }
  throw new Error('Database busy after retry attempts.');
}

export function getAppMeta(key: string): string | null {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as { value?: string } | undefined;
  return row?.value !== undefined ? String(row.value) : null;
}

export function setAppMeta(key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run(key, value);
}

export function enqueueDriveSync(
  clientEntryId: string,
  entryPktDate: string,
  action: 'upsert' | 'delete' = 'upsert'
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO drive_sync_queue (client_entry_id, entry_pkt_date, action, status, retry_count, last_error, updated_at)
     VALUES (?, ?, ?, 'pending', 0, '', ?)
     ON CONFLICT(client_entry_id) DO UPDATE SET
       entry_pkt_date = excluded.entry_pkt_date,
       action = excluded.action,
       status = 'pending',
       last_error = '',
       updated_at = excluded.updated_at`
  ).run(clientEntryId, entryPktDate, action, now);
}


import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getAppMeta, setAppMeta, withImmediateTx } from './db.ts';
import { formatPktDate, formatPktShortTime, getPktDateStr, normalizePlate } from '../src/utils/pktTime.ts';

export const DRIVE_ROOT_FOLDER_NAME = 'Sheikh Yaseen Tower Parking Records';
export const DRIVE_TARGET_ADMIN_EMAIL = 'essanzaa@gmail.com';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export class DriveApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface BackupEntryRecord {
  clientEntryId: string;
  ticketNumber: string;
  dailyTokenNumber: number;
  offlineTokenRef: number | null;
  tokenDate: string;
  vehicleRegistration: string;
  vehicleType: 'car' | 'motorcycle';
  parkingAmount: number;
  entryDatetime: string;
  entryPktDate: string;
  staffId: number;
  staffName: string;
  syncStatus: 'synced' | 'reconciled';
  deviceId: string;
  isDeleted: boolean;
  editCount: number;
  hasUndoableEdit: boolean;
  lastEditedByName: string | null;
  createdAt: string;
  updatedAt: string | null;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function assertValidDriveId(id: string): string {
  const clean = String(id || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(clean)) {
    throw new DriveApiError(400, 'Invalid Google Drive file identifier.');
  }
  return clean;
}

async function driveJsonFetch<T>(accessToken: string, url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    let message = `Google Drive API error (${res.status})`;
    try {
      const errData = (await res.json()) as { error?: { message?: string } };
      if (errData?.error?.message) {
        message = errData.error.message;
      }
    } catch {
      // ignore parse failure
    }
    throw new DriveApiError(res.status, message);
  }
  return res.json() as Promise<T>;
}

async function verifyCachedFolder(accessToken: string, folderId: string): Promise<boolean> {
  try {
    const data = await driveJsonFetch<{ id?: string; trashed?: boolean }>(
      accessToken,
      `${DRIVE_API_BASE}/files/${encodeURIComponent(folderId)}?fields=id,trashed`
    );
    return Boolean(data.id) && !data.trashed;
  } catch {
    return false;
  }
}

async function getOrCreateFolder(
  accessToken: string,
  database: DatabaseSync,
  cacheKey: string,
  folderName: string,
  parentId?: string
): Promise<string> {
  const cached = database
    .prepare('SELECT drive_folder_id FROM drive_folder_cache WHERE folder_key = ?')
    .get(cacheKey) as { drive_folder_id?: string } | undefined;

  if (cached?.drive_folder_id) {
    const alive = await verifyCachedFolder(accessToken, String(cached.drive_folder_id));
    if (alive) {
      return String(cached.drive_folder_id);
    }
  }

  const escapedName = escapeDriveQueryValue(folderName);
  const parentClause = parentId ? ` and '${escapeDriveQueryValue(parentId)}' in parents` : '';
  const q = `name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false${parentClause}`;

  const searchRes = await driveJsonFetch<{ files?: Array<{ id: string }> }>(
    accessToken,
    `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`
  );

  let folderId = searchRes.files?.[0]?.id;
  if (!folderId) {
    const metadata: Record<string, unknown> = {
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
    };
    if (parentId) {
      metadata.parents = [parentId];
    }
    const created = await driveJsonFetch<{ id: string }>(accessToken, `${DRIVE_API_BASE}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(metadata),
    });
    folderId = created.id;
  }

  database
    .prepare(
      `INSERT INTO drive_folder_cache (folder_key, drive_folder_id, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(folder_key) DO UPDATE SET
         drive_folder_id = excluded.drive_folder_id,
         updated_at = excluded.updated_at`
    )
    .run(cacheKey, folderId, new Date().toISOString());

  return folderId;
}

export async function ensureDriveRootFolder(accessToken: string, database: DatabaseSync): Promise<string> {
  return getOrCreateFolder(accessToken, database, 'root', DRIVE_ROOT_FOLDER_NAME);
}

export async function ensureDriveMonthHierarchy(
  accessToken: string,
  database: DatabaseSync,
  pktDate: string
): Promise<{ rootId: string; yearId: string; monthId: string; yearStr: string; monthName: string; folderPath: string }> {
  const [yearStrRaw, monthStrRaw] = pktDate.split('-');
  const yearStr = /^\d{4}$/.test(yearStrRaw) ? yearStrRaw : getPktDateStr().slice(0, 4);
  const monthIdx = Math.max(0, Math.min(11, Number(monthStrRaw || '1') - 1));
  const monthName = MONTH_NAMES[monthIdx] || 'January';

  const rootId = await ensureDriveRootFolder(accessToken, database);
  const yearId = await getOrCreateFolder(accessToken, database, `year:${yearStr}`, yearStr, rootId);
  const monthId = await getOrCreateFolder(
    accessToken,
    database,
    `month:${yearStr}-${String(monthIdx + 1).padStart(2, '0')}`,
    monthName,
    yearId
  );

  return {
    rootId,
    yearId,
    monthId,
    yearStr,
    monthName,
    folderPath: `${DRIVE_ROOT_FOLDER_NAME}/${yearStr}/${monthName}`,
  };
}

async function findFileInFolder(
  accessToken: string,
  folderId: string,
  fileName: string
): Promise<{ id: string; name: string; modifiedTime?: string } | null> {
  const q = `name = '${escapeDriveQueryValue(fileName)}' and '${escapeDriveQueryValue(folderId)}' in parents and trashed = false`;
  const res = await driveJsonFetch<{ files?: Array<{ id: string; name: string; modifiedTime?: string }> }>(
    accessToken,
    `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&pageSize=5`
  );
  return res.files?.[0] || null;
}

async function downloadDriveFileText(accessToken: string, fileId: string): Promise<string> {
  const cleanId = assertValidDriveId(fileId);
  const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(cleanId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new DriveApiError(res.status, `Failed to download Google Drive file (${res.status}).`);
  }
  return res.text();
}

async function uploadMultipartFile(params: {
  accessToken: string;
  existingFileId?: string | null;
  parentId: string;
  fileName: string;
  mimeType: string;
  content: string;
}): Promise<{ id: string; name: string; modifiedTime?: string }> {
  const boundary = `syt_${crypto.randomBytes(12).toString('hex')}`;
  const metadata = params.existingFileId
    ? { name: params.fileName, mimeType: params.mimeType }
    : { name: params.fileName, parents: [params.parentId], mimeType: params.mimeType };

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${params.mimeType}; charset=UTF-8\r\n\r\n` +
    `${params.content}\r\n` +
    `--${boundary}--`;

  const url = params.existingFileId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(params.existingFileId)}?uploadType=multipart&fields=id,name,modifiedTime`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,modifiedTime`;

  return driveJsonFetch<{ id: string; name: string; modifiedTime?: string }>(params.accessToken, url, {
    method: params.existingFileId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });
}

function rowToBackupRecord(r: Record<string, unknown>): BackupEntryRecord {
  return {
    clientEntryId: String(r.client_entry_id),
    ticketNumber: String(r.ticket_number),
    dailyTokenNumber: Number(r.daily_token_number),
    offlineTokenRef: r.offline_token_ref === null || r.offline_token_ref === undefined ? null : Number(r.offline_token_ref),
    tokenDate: String(r.token_date),
    vehicleRegistration: String(r.vehicle_registration),
    vehicleType: String(r.vehicle_type) === 'motorcycle' ? 'motorcycle' : 'car',
    parkingAmount: Number(r.parking_amount || 0),
    entryDatetime: String(r.entry_datetime),
    entryPktDate: String(r.entry_pkt_date),
    staffId: Number(r.staff_id || 0),
    staffName: String(r.staff_name || 'Staff'),
    syncStatus: String(r.sync_status) === 'reconciled' ? 'reconciled' : 'synced',
    deviceId: String(r.device_id || 'web-terminal'),
    isDeleted: Boolean(Number(r.is_deleted || 0)),
    editCount: Number(r.edit_count || 0),
    hasUndoableEdit: Boolean(Number(r.has_undoable_edit || 0)),
    lastEditedByName: r.last_edited_by_name ? String(r.last_edited_by_name) : null,
    createdAt: String(r.created_at || r.entry_datetime),
    updatedAt: r.updated_at ? String(r.updated_at) : null,
  };
}

function escapeCsvCell(val: string | number): string {
  const s = String(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildDailyCsv(records: BackupEntryRecord[]): string {
  const headers = [
    'No.',
    'Record ID',
    'Ticket Number',
    'Token Number',
    'Vehicle Number',
    'Type',
    'Amount (PKR)',
    'Date',
    'Entry Time',
    'Staff Member',
    'Device ID',
    'Sync Status',
    'Deleted',
  ];
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...records.map((r, idx) =>
      [
        idx + 1,
        r.clientEntryId,
        r.ticketNumber,
        r.dailyTokenNumber,
        r.vehicleRegistration,
        r.vehicleType === 'car' ? 'Car' : 'Motorcycle',
        r.parkingAmount,
        formatPktDate(r.entryDatetime),
        formatPktShortTime(r.entryDatetime),
        r.staffName,
        r.deviceId,
        r.syncStatus,
        r.isDeleted ? 'Yes' : 'No',
      ]
        .map(escapeCsvCell)
        .join(',')
    ),
  ];
  return lines.join('\r\n');
}

function mergeRecordsById(existing: BackupEntryRecord[], incoming: BackupEntryRecord[]): BackupEntryRecord[] {
  const map = new Map<string, BackupEntryRecord>();
  for (const item of existing) {
    if (item?.clientEntryId) {
      map.set(String(item.clientEntryId), item);
    }
  }
  for (const item of incoming) {
    if (!item?.clientEntryId) continue;
    const prev = map.get(item.clientEntryId);
    if (!prev) {
      map.set(item.clientEntryId, item);
      continue;
    }
    const prevEdit = Number(prev.editCount || 0);
    const nextEdit = Number(item.editCount || 0);
    const prevUpd = prev.updatedAt || prev.createdAt || '';
    const nextUpd = item.updatedAt || item.createdAt || '';
    if (nextEdit > prevEdit || nextUpd >= prevUpd) {
      map.set(item.clientEntryId, item);
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    const dtCmp = a.entryDatetime.localeCompare(b.entryDatetime);
    if (dtCmp !== 0) return dtCmp;
    return Number(a.dailyTokenNumber) - Number(b.dailyTokenNumber);
  });
}

function recordBackupHistory(
  database: DatabaseSync,
  params: {
    backupType: 'auto_entry' | 'manual_full' | 'manual_month' | 'restore';
    status: 'success' | 'failed';
    folderPath: string;
    fileName: string;
    driveFileId?: string;
    recordCount: number;
    dateRange: string;
    errorMessage?: string;
    actorUsername?: string;
  }
): void {
  database
    .prepare(
      `INSERT INTO drive_backup_history (
         backup_type, status, folder_path, file_name, drive_file_id,
         record_count, date_range, error_message, actor_username, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.backupType,
      params.status,
      params.folderPath,
      params.fileName,
      params.driveFileId || '',
      params.recordCount,
      params.dateRange,
      params.errorMessage || '',
      params.actorUsername || 'system',
      new Date().toISOString()
    );
}

export async function verifyDriveConnection(
  accessToken: string,
  database: DatabaseSync
): Promise<{
  email: string;
  displayName: string;
  rootFolderId: string;
  rootFolderName: string;
  matchesTargetAccount: boolean;
}> {
  const about = await driveJsonFetch<{ user?: { emailAddress?: string; displayName?: string } }>(
    accessToken,
    `${DRIVE_API_BASE}/about?fields=user(emailAddress,displayName)`
  );
  const email = String(about.user?.emailAddress || '').trim().toLowerCase();
  const displayName = String(about.user?.displayName || email || 'Google Drive User');
  const rootFolderId = await ensureDriveRootFolder(accessToken, database);
  if (email) {
    setAppMeta('drive_connected_email', email);
  }
  return {
    email,
    displayName,
    rootFolderId,
    rootFolderName: DRIVE_ROOT_FOLDER_NAME,
    matchesTargetAccount: email === DRIVE_TARGET_ADMIN_EMAIL,
  };
}

export async function backupSingleDateToDrive(params: {
  accessToken: string;
  database: DatabaseSync;
  pktDate: string;
  backupType: 'auto_entry' | 'manual_full' | 'manual_month';
  actorUsername: string;
}): Promise<{ fileId: string; csvFileId: string; folderPath: string; fileName: string; recordCount: number }> {
  const { accessToken, database, pktDate, backupType, actorUsername } = params;
  const hierarchy = await ensureDriveMonthHierarchy(accessToken, database, pktDate);
  const jsonFileName = `parking-records-${pktDate}.json`;
  const csvFileName = `parking-records-${pktDate}.csv`;

  const dbRows = database
    .prepare('SELECT * FROM parking_entries WHERE entry_pkt_date = ? ORDER BY entry_datetime ASC, daily_token_number ASC')
    .all(pktDate) as Array<Record<string, unknown>>;
  const dbRecords = dbRows.map(rowToBackupRecord);

  try {
    const existingJsonFile = await findFileInFolder(accessToken, hierarchy.monthId, jsonFileName);
    let existingRecords: BackupEntryRecord[] = [];
    if (existingJsonFile) {
      try {
        const rawText = await downloadDriveFileText(accessToken, existingJsonFile.id);
        const parsed = JSON.parse(rawText) as { records?: BackupEntryRecord[]; parkingEntries?: BackupEntryRecord[] };
        if (Array.isArray(parsed.records)) {
          existingRecords = parsed.records;
        } else if (Array.isArray(parsed.parkingEntries)) {
          existingRecords = parsed.parkingEntries;
        }
      } catch {
        // If remote file is unreadable/corrupt, preserve dbRecords safely
      }
    }

    const mergedRecords = mergeRecordsById(existingRecords, dbRecords);
    const activeRecords = mergedRecords.filter((r) => !r.isDeleted);
    const jsonPayload = {
      schemaVersion: 1,
      businessName: 'SHEIKH YASEEN TOWER',
      timezone: 'Asia/Karachi',
      date: pktDate,
      updatedAt: new Date().toISOString(),
      totalRecords: activeRecords.length,
      carCount: activeRecords.filter((r) => r.vehicleType === 'car').length,
      motorcycleCount: activeRecords.filter((r) => r.vehicleType === 'motorcycle').length,
      totalAmount: activeRecords.reduce((acc, r) => acc + Number(r.parkingAmount || 0), 0),
      records: mergedRecords,
    };

    const uploadedJson = await uploadMultipartFile({
      accessToken,
      existingFileId: existingJsonFile?.id,
      parentId: hierarchy.monthId,
      fileName: jsonFileName,
      mimeType: 'application/json',
      content: JSON.stringify(jsonPayload, null, 2),
    });

    const existingCsvFile = await findFileInFolder(accessToken, hierarchy.monthId, csvFileName);
    const uploadedCsv = await uploadMultipartFile({
      accessToken,
      existingFileId: existingCsvFile?.id,
      parentId: hierarchy.monthId,
      fileName: csvFileName,
      mimeType: 'text/csv',
      content: buildDailyCsv(mergedRecords),
    });

    const nowIso = new Date().toISOString();
    database
      .prepare(
        `UPDATE drive_sync_queue
         SET status = 'synced',
             last_error = '',
             last_attempt_at = ?,
             synced_at = ?,
             drive_file_id = ?,
             updated_at = ?
         WHERE entry_pkt_date = ?`
      )
      .run(nowIso, nowIso, uploadedJson.id, nowIso, pktDate);

    setAppMeta('drive_last_success_at', nowIso);
    setAppMeta('drive_last_error', '');

    recordBackupHistory(database, {
      backupType,
      status: 'success',
      folderPath: hierarchy.folderPath,
      fileName: jsonFileName,
      driveFileId: uploadedJson.id,
      recordCount: mergedRecords.length,
      dateRange: pktDate,
      actorUsername,
    });

    return {
      fileId: uploadedJson.id,
      csvFileId: uploadedCsv.id,
      folderPath: hierarchy.folderPath,
      fileName: jsonFileName,
      recordCount: mergedRecords.length,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Google Drive upload failed.';
    const nowIso = new Date().toISOString();
    database
      .prepare(
        `UPDATE drive_sync_queue
         SET status = 'failed',
             retry_count = retry_count + 1,
             last_error = ?,
             last_attempt_at = ?,
             updated_at = ?
         WHERE entry_pkt_date = ? AND status != 'synced'`
      )
      .run(errMsg.slice(0, 300), nowIso, nowIso, pktDate);
    setAppMeta('drive_last_error', errMsg.slice(0, 300));
    recordBackupHistory(database, {
      backupType,
      status: 'failed',
      folderPath: hierarchy.folderPath,
      fileName: jsonFileName,
      recordCount: dbRecords.length,
      dateRange: pktDate,
      errorMessage: errMsg.slice(0, 300),
      actorUsername,
    });
    throw err;
  }
}

export async function syncPendingDatesToDrive(params: {
  accessToken: string;
  database: DatabaseSync;
  actorUsername: string;
}): Promise<{
  verifiedEmail: string;
  syncedDates: string[];
  syncedEntriesCount: number;
  failedDates: string[];
  lastError: string | null;
}> {
  const { accessToken, database, actorUsername } = params;
  const conn = await verifyDriveConnection(accessToken, database);

  const pendingDateRows = database
    .prepare(
      `SELECT DISTINCT entry_pkt_date
       FROM drive_sync_queue
       WHERE status IN ('pending', 'failed', 'syncing')
       ORDER BY entry_pkt_date ASC`
    )
    .all() as Array<{ entry_pkt_date: string }>;

  const syncedDates: string[] = [];
  const failedDates: string[] = [];
  let syncedEntriesCount = 0;
  let lastError: string | null = null;

  for (const row of pendingDateRows) {
    const pktDate = String(row.entry_pkt_date);
    try {
      const res = await backupSingleDateToDrive({
        accessToken,
        database,
        pktDate,
        backupType: 'auto_entry',
        actorUsername,
      });
      syncedDates.push(pktDate);
      syncedEntriesCount += res.recordCount;
    } catch (err) {
      failedDates.push(pktDate);
      lastError = err instanceof Error ? err.message : 'Upload failed.';
      if (err instanceof DriveApiError && (err.status === 401 || err.status === 403)) {
        break;
      }
    }
  }

  return {
    verifiedEmail: conn.email,
    syncedDates,
    syncedEntriesCount,
    failedDates,
    lastError,
  };
}

export async function runManualDriveBackup(params: {
  accessToken: string;
  database: DatabaseSync;
  actorUsername: string;
  startDate?: string;
  endDate?: string;
}): Promise<{
  verifiedEmail: string;
  datesBackedUp: number;
  totalRecordsBackedUp: number;
  snapshotFileId: string;
  snapshotFileName: string;
}> {
  const { accessToken, database, actorUsername, startDate, endDate } = params;
  const conn = await verifyDriveConnection(accessToken, database);

  const whereClauses: string[] = [];
  const sqlParams: string[] = [];
  if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    whereClauses.push('entry_pkt_date >= ?');
    sqlParams.push(startDate);
  }
  if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    whereClauses.push('entry_pkt_date <= ?');
    sqlParams.push(endDate);
  }
  const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const dateRows = database
    .prepare(`SELECT DISTINCT entry_pkt_date FROM parking_entries ${whereSql} ORDER BY entry_pkt_date ASC`)
    .all(...sqlParams) as Array<{ entry_pkt_date: string }>;

  let datesBackedUp = 0;
  for (const r of dateRows) {
    await backupSingleDateToDrive({
      accessToken,
      database,
      pktDate: String(r.entry_pkt_date),
      backupType: startDate || endDate ? 'manual_month' : 'manual_full',
      actorUsername,
    });
    datesBackedUp++;
  }

  // Also upload a timestamped full archive snapshot inside /Sheikh Yaseen Tower Parking Records/Snapshots
  const rootId = await ensureDriveRootFolder(accessToken, database);
  const snapshotsId = await getOrCreateFolder(accessToken, database, 'snapshots', 'Snapshots', rootId);
  const allRows = database
    .prepare(`SELECT * FROM parking_entries ${whereSql} ORDER BY id ASC`)
    .all(...sqlParams) as Array<Record<string, unknown>>;
  const allRecords = allRows.map(rowToBackupRecord);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const snapshotFileName = `full-backup-${stamp}.json`;
  const snapshotPayload = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    businessName: 'SHEIKH YASEEN TOWER',
    timezone: 'Asia/Karachi',
    dateRange: startDate || endDate ? `${startDate || 'start'} to ${endDate || 'now'}` : 'ALL',
    totalRecords: allRecords.length,
    parkingEntries: allRecords,
  };

  const snapshotFile = await uploadMultipartFile({
    accessToken,
    parentId: snapshotsId,
    fileName: snapshotFileName,
    mimeType: 'application/json',
    content: JSON.stringify(snapshotPayload, null, 2),
  });

  const nowIso = new Date().toISOString();
  setAppMeta('drive_last_success_at', nowIso);
  setAppMeta('drive_last_error', '');

  recordBackupHistory(database, {
    backupType: 'manual_full',
    status: 'success',
    folderPath: `${DRIVE_ROOT_FOLDER_NAME}/Snapshots`,
    fileName: snapshotFileName,
    driveFileId: snapshotFile.id,
    recordCount: allRecords.length,
    dateRange: startDate || endDate ? `${startDate || 'ALL'}..${endDate || 'ALL'}` : 'ALL',
    actorUsername,
  });

  return {
    verifiedEmail: conn.email,
    datesBackedUp,
    totalRecordsBackedUp: allRecords.length,
    snapshotFileId: snapshotFile.id,
    snapshotFileName,
  };
}

export async function listDriveBackupFiles(
  accessToken: string,
  database: DatabaseSync
): Promise<
  Array<{
    id: string;
    name: string;
    folderPath: string;
    mimeType: string;
    modifiedTime: string;
    sizeBytes: number;
  }>
> {
  const rootId = await ensureDriveRootFolder(accessToken, database);

  const listChildren = async (parentId: string) => {
    const q = `'${escapeDriveQueryValue(parentId)}' in parents and trashed = false`;
    const res = await driveJsonFetch<{
      files?: Array<{ id: string; name: string; mimeType: string; modifiedTime?: string; size?: string }>;
    }>(
      accessToken,
      `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,modifiedTime,size)&orderBy=modifiedTime desc&pageSize=100`
    );
    return res.files || [];
  };

  const results: Array<{
    id: string;
    name: string;
    folderPath: string;
    mimeType: string;
    modifiedTime: string;
    sizeBytes: number;
  }> = [];

  const topLevel = await listChildren(rootId);
  for (const item of topLevel) {
    if (item.mimeType === 'application/vnd.google-apps.folder') {
      const subItems = await listChildren(item.id);
      for (const sub of subItems) {
        if (sub.mimeType === 'application/vnd.google-apps.folder') {
          const leafFiles = await listChildren(sub.id);
          for (const f of leafFiles) {
            if (f.name.endsWith('.json')) {
              results.push({
                id: f.id,
                name: f.name,
                folderPath: `${DRIVE_ROOT_FOLDER_NAME}/${item.name}/${sub.name}`,
                mimeType: f.mimeType,
                modifiedTime: f.modifiedTime || '',
                sizeBytes: Number(f.size || 0),
              });
            }
          }
        } else if (sub.name.endsWith('.json')) {
          results.push({
            id: sub.id,
            name: sub.name,
            folderPath: `${DRIVE_ROOT_FOLDER_NAME}/${item.name}`,
            mimeType: sub.mimeType,
            modifiedTime: sub.modifiedTime || '',
            sizeBytes: Number(sub.size || 0),
          });
        }
      }
    } else if (item.name.endsWith('.json')) {
      results.push({
        id: item.id,
        name: item.name,
        folderPath: DRIVE_ROOT_FOLDER_NAME,
        mimeType: item.mimeType,
        modifiedTime: item.modifiedTime || '',
        sizeBytes: Number(item.size || 0),
      });
    }
  }

  return results.sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
}

function normalizeParsedBackupRecords(payload: unknown): BackupEntryRecord[] {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid backup JSON format.');
  }
  const obj = payload as Record<string, unknown>;
  const rawArr = Array.isArray(obj.parkingEntries)
    ? obj.parkingEntries
    : Array.isArray(obj.records)
    ? obj.records
    : null;
  if (!rawArr) {
    throw new Error('Backup file does not contain parkingEntries or records.');
  }

  const parsed: BackupEntryRecord[] = [];
  for (const item of rawArr) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const clientEntryId = String(r.clientEntryId ?? r.client_entry_id ?? '').trim();
    const rawPlate = String(r.vehicleRegistration ?? r.vehicle_registration ?? '').trim();
    const vehicleRegistration = normalizePlate(rawPlate);
    const vehicleTypeRaw = String(r.vehicleType ?? r.vehicle_type ?? '').toLowerCase();
    const vehicleType: 'car' | 'motorcycle' = vehicleTypeRaw === 'motorcycle' ? 'motorcycle' : 'car';
    const entryDatetime = String(r.entryDatetime ?? r.entry_datetime ?? '').trim();
    const entryPktDate = String(
      r.entryPktDate ?? r.entry_pkt_date ?? (entryDatetime ? getPktDateStr(new Date(entryDatetime)) : '')
    ).trim();
    const tokenDate = String(r.tokenDate ?? r.token_date ?? entryPktDate).trim();
    const dailyTokenNumber = Math.max(1, Math.round(Number(r.dailyTokenNumber ?? r.daily_token_number ?? 1)));
    const ticketNumber = String(r.ticketNumber ?? r.ticket_number ?? '').trim();
    const parkingAmount = Math.max(0, Math.round(Number(r.parkingAmount ?? r.parking_amount ?? 0)));
    const staffId = Math.max(1, Math.round(Number(r.staffId ?? r.staff_id ?? 1)));
    const staffName = String(r.staffName ?? r.staff_name ?? 'Admin Restore').trim() || 'Admin Restore';
    const syncStatus: 'synced' | 'reconciled' =
      String(r.syncStatus ?? r.sync_status ?? '') === 'reconciled' ? 'reconciled' : 'synced';
    const deviceId = String(r.deviceId ?? r.device_id ?? 'drive-restore').trim() || 'drive-restore';
    const isDeleted = Boolean(Number(r.isDeleted ?? r.is_deleted ?? 0));
    const editCount = Math.max(0, Math.round(Number(r.editCount ?? r.edit_count ?? 0)));
    const createdAt = String(r.createdAt ?? r.created_at ?? entryDatetime ?? new Date().toISOString());
    const updatedAt = r.updatedAt ?? r.updated_at ? String(r.updatedAt ?? r.updated_at) : null;

    if (!clientEntryId || !vehicleRegistration || !entryDatetime || !/^\d{4}-\d{2}-\d{2}$/.test(entryPktDate)) {
      continue;
    }

    parsed.push({
      clientEntryId,
      ticketNumber:
        ticketNumber ||
        `SYT-${vehicleType === 'car' ? 'C' : 'M'}-${entryPktDate.replace(/-/g, '')}-${String(dailyTokenNumber).padStart(4, '0')}`,
      dailyTokenNumber,
      offlineTokenRef:
        r.offlineTokenRef !== undefined && r.offlineTokenRef !== null
          ? Number(r.offlineTokenRef)
          : r.offline_token_ref !== undefined && r.offline_token_ref !== null
          ? Number(r.offline_token_ref)
          : null,
      tokenDate: /^\d{4}-\d{2}-\d{2}$/.test(tokenDate) ? tokenDate : entryPktDate,
      vehicleRegistration,
      vehicleType,
      parkingAmount,
      entryDatetime,
      entryPktDate,
      staffId,
      staffName,
      syncStatus,
      deviceId,
      isDeleted,
      editCount,
      hasUndoableEdit: Boolean(Number(r.hasUndoableEdit ?? r.has_undoable_edit ?? 0)),
      lastEditedByName: r.lastEditedByName
        ? String(r.lastEditedByName)
        : r.last_edited_by_name
        ? String(r.last_edited_by_name)
        : null,
      createdAt,
      updatedAt,
    });
  }
  return parsed;
}

export function previewParsedRestore(
  database: DatabaseSync,
  sourceLabel: string,
  fileName: string,
  payload: unknown
) {
  const parsed = normalizeParsedBackupRecords(payload);
  let newRecords = 0;
  let duplicatesSkipped = 0;
  let deletedInBackupSkipped = 0;
  let tokenConflictsReconciled = 0;
  let carCount = 0;
  let motorcycleCount = 0;
  let dateRangeStart: string | null = null;
  let dateRangeEnd: string | null = null;

  for (const rec of parsed) {
    if (!dateRangeStart || rec.entryPktDate < dateRangeStart) dateRangeStart = rec.entryPktDate;
    if (!dateRangeEnd || rec.entryPktDate > dateRangeEnd) dateRangeEnd = rec.entryPktDate;
    if (rec.vehicleType === 'car') carCount++;
    else motorcycleCount++;

    const exists = database
      .prepare('SELECT id FROM parking_entries WHERE client_entry_id = ?')
      .get(rec.clientEntryId);
    if (exists) {
      duplicatesSkipped++;
      continue;
    }
    if (rec.isDeleted) {
      deletedInBackupSkipped++;
    }
    const tokenOccupied = database
      .prepare('SELECT id FROM parking_entries WHERE token_date = ? AND vehicle_type = ? AND daily_token_number = ?')
      .get(rec.tokenDate, rec.vehicleType, rec.dailyTokenNumber);
    if (tokenOccupied) {
      tokenConflictsReconciled++;
    }
    newRecords++;
  }

  return {
    preview: {
      sourceLabel,
      fileName,
      totalInFile: parsed.length,
      newRecords,
      duplicatesSkipped,
      deletedInBackupSkipped,
      tokenConflictsReconciled,
      dateRangeStart,
      dateRangeEnd,
      carCount,
      motorcycleCount,
    },
    records: parsed,
  };
}

export async function previewDriveBackupRestore(
  accessToken: string,
  database: DatabaseSync,
  fileId: string
) {
  const cleanId = assertValidDriveId(fileId);
  const meta = await driveJsonFetch<{ id: string; name: string }>(
    accessToken,
    `${DRIVE_API_BASE}/files/${encodeURIComponent(cleanId)}?fields=id,name`
  );
  const rawText = await downloadDriveFileText(accessToken, cleanId);
  const parsedJson = JSON.parse(rawText);
  return previewParsedRestore(database, 'Google Drive', meta.name, parsedJson);
}

export function executeRecordsRestore(params: {
  database: DatabaseSync;
  records: BackupEntryRecord[];
  actorId: number;
  actorUsername: string;
  sourceLabel: string;
  fileName: string;
  driveFileId?: string;
}): {
  insertedCount: number;
  duplicatesSkipped: number;
  reconciledCount: number;
  affectedDates: string[];
} {
  const { database, records, actorId, actorUsername, sourceLabel, fileName, driveFileId } = params;
  const fallbackUser = database.prepare("SELECT id FROM users WHERE role = 'owner' ORDER BY id ASC LIMIT 1").get() as
    | { id?: number }
    | undefined;
  const fallbackStaffId = Number(fallbackUser?.id || actorId || 1);

  const outcome = withImmediateTx(() => {
    let insertedCount = 0;
    let duplicatesSkipped = 0;
    let reconciledCount = 0;
    const affectedDatesSet = new Set<string>();
    const nowIso = new Date().toISOString();

    for (const rec of records) {
      const existing = database
        .prepare('SELECT id FROM parking_entries WHERE client_entry_id = ?')
        .get(rec.clientEntryId);
      if (existing) {
        duplicatesSkipped++;
        continue;
      }

      const staffExists = database.prepare('SELECT id FROM users WHERE id = ?').get(rec.staffId);
      const validStaffId = staffExists ? rec.staffId : fallbackStaffId;

      let finalTokenNumber = rec.dailyTokenNumber;
      let offlineTokenRef = rec.offlineTokenRef;
      let finalTicketNumber = rec.ticketNumber;
      let finalSyncStatus: 'synced' | 'reconciled' = rec.syncStatus;

      const tokenOccupied = database
        .prepare('SELECT id FROM parking_entries WHERE token_date = ? AND vehicle_type = ? AND daily_token_number = ?')
        .get(rec.tokenDate, rec.vehicleType, finalTokenNumber);

      if (tokenOccupied) {
        const maxRow = database
          .prepare('SELECT COALESCE(MAX(daily_token_number), 0) as max_tok FROM parking_entries WHERE token_date = ? AND vehicle_type = ?')
          .get(rec.tokenDate, rec.vehicleType) as { max_tok?: number };
        finalTokenNumber = Number(maxRow?.max_tok || 0) + 1;
        while (
          database
            .prepare('SELECT id FROM parking_entries WHERE token_date = ? AND vehicle_type = ? AND daily_token_number = ?')
            .get(rec.tokenDate, rec.vehicleType, finalTokenNumber)
        ) {
          finalTokenNumber++;
        }
        offlineTokenRef = rec.dailyTokenNumber;
        finalSyncStatus = 'reconciled';
        reconciledCount++;
      }

      while (database.prepare('SELECT id FROM parking_entries WHERE ticket_number = ?').get(finalTicketNumber)) {
        finalTicketNumber = `${rec.ticketNumber}-R${finalTokenNumber}`;
        if (database.prepare('SELECT id FROM parking_entries WHERE ticket_number = ?').get(finalTicketNumber)) {
          finalTicketNumber = `${rec.ticketNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        }
      }

      database
        .prepare(
          `INSERT INTO parking_entries (
             client_entry_id, ticket_number, daily_token_number, offline_token_ref,
             token_date, vehicle_registration, vehicle_type, parking_amount,
             entry_datetime, entry_pkt_date, staff_id, staff_name, sync_status, device_id,
             created_at, is_deleted, updated_at, last_edited_by_name, edit_count, has_undoable_edit
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          rec.clientEntryId,
          finalTicketNumber,
          finalTokenNumber,
          offlineTokenRef,
          rec.tokenDate,
          rec.vehicleRegistration,
          rec.vehicleType,
          rec.parkingAmount,
          rec.entryDatetime,
          rec.entryPktDate,
          validStaffId,
          rec.staffName,
          finalSyncStatus,
          rec.deviceId,
          rec.createdAt || rec.entryDatetime,
          rec.isDeleted ? 1 : 0,
          rec.updatedAt || nowIso,
          rec.lastEditedByName,
          rec.editCount || 0,
          rec.hasUndoableEdit ? 1 : 0
        );

      database
        .prepare(
          `INSERT INTO daily_token_counters (token_date, vehicle_type, last_assigned_number, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(token_date, vehicle_type) DO UPDATE SET
             last_assigned_number = MAX(daily_token_counters.last_assigned_number, excluded.last_assigned_number),
             updated_at = excluded.updated_at`
        )
        .run(rec.tokenDate, rec.vehicleType, finalTokenNumber, nowIso);

      database
        .prepare(
          `INSERT INTO drive_sync_queue (client_entry_id, entry_pkt_date, action, status, synced_at, drive_file_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(client_entry_id) DO NOTHING`
        )
        .run(
          rec.clientEntryId,
          rec.entryPktDate,
          rec.isDeleted ? 'delete' : 'upsert',
          driveFileId ? 'synced' : 'pending',
          driveFileId ? nowIso : null,
          driveFileId || null,
          nowIso
        );

      affectedDatesSet.add(rec.entryPktDate);
      insertedCount++;
    }

    const todayPkt = getPktDateStr();
    for (const d of affectedDatesSet) {
      if (d < todayPkt) {
        const stats = database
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
          .get(d) as Record<string, unknown>;

        database
          .prepare(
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
          )
          .run(
            d,
            Number(stats.car_count || 0),
            Number(stats.motorcycle_count || 0),
            Number(stats.total_vehicles || 0),
            Number(stats.car_income || 0),
            Number(stats.motorcycle_income || 0),
            Number(stats.total_income || 0),
            nowIso
          );
      }
    }

    recordBackupHistory(database, {
      backupType: 'restore',
      status: 'success',
      folderPath: sourceLabel,
      fileName,
      driveFileId: driveFileId || '',
      recordCount: insertedCount,
      dateRange:
        affectedDatesSet.size > 0
          ? `${Array.from(affectedDatesSet).sort()[0]}..${Array.from(affectedDatesSet).sort().slice(-1)[0]}`
          : 'NONE',
      actorUsername,
    });

    return {
      insertedCount,
      duplicatesSkipped,
      reconciledCount,
      affectedDates: Array.from(affectedDatesSet).sort(),
    };
  });

  return outcome;
}

export function getDriveBackupStatusSummary(database: DatabaseSync) {
  const queueStats = database
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status IN ('pending', 'syncing') THEN 1 ELSE 0 END), 0) as pending_count,
         COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) as failed_count,
         COALESCE(SUM(CASE WHEN status = 'synced' THEN 1 ELSE 0 END), 0) as synced_count
       FROM drive_sync_queue`
    )
    .get() as Record<string, unknown>;

  const totalEntriesRow = database.prepare('SELECT COUNT(*) as cnt FROM parking_entries').get() as { cnt?: number };
  const historyRows = database
    .prepare('SELECT * FROM drive_backup_history ORDER BY id DESC LIMIT 40')
    .all() as Array<Record<string, unknown>>;

  return {
    targetAdminEmail: DRIVE_TARGET_ADMIN_EMAIL,
    connectedEmail: getAppMeta('drive_connected_email'),
    lastSuccessfulBackupAt: getAppMeta('drive_last_success_at'),
    lastError: getAppMeta('drive_last_error') || null,
    pendingCount: Number(queueStats.pending_count || 0),
    failedCount: Number(queueStats.failed_count || 0),
    syncedCount: Number(queueStats.synced_count || 0),
    totalEntriesCount: Number(totalEntriesRow.cnt || 0),
    rootFolderName: DRIVE_ROOT_FOLDER_NAME,
    recentHistory: historyRows.map((r) => ({
      id: Number(r.id),
      backupType: String(r.backup_type) as 'auto_entry' | 'manual_full' | 'manual_month' | 'restore',
      status: String(r.status) as 'success' | 'failed',
      folderPath: String(r.folder_path),
      fileName: String(r.file_name),
      driveFileId: String(r.drive_file_id || ''),
      recordCount: Number(r.record_count || 0),
      dateRange: String(r.date_range || ''),
      errorMessage: String(r.error_message || ''),
      actorUsername: String(r.actor_username || 'system'),
      createdAt: String(r.created_at),
    })),
  };
}

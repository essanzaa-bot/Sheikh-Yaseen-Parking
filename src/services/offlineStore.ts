import { openDB, type IDBPDatabase } from 'idb';
import type {
  OfflineStaffProfile,
  ParkingEntry,
  ParkingSettings,
  StaffDepartment,
  StaffPermissions,
  VehicleType,
} from '../types/parking';
import { getPktCompactDate, getPktDateStr, normalizePlate } from '../utils/pktTime';

const DB_NAME = 'syt_parking_offline_v1';
const DB_VERSION = 1;

interface OfflineTokenCounter {
  tokenDate: string;
  lastAssignedNumber: number;
}

let dbPromise: Promise<IDBPDatabase> | null = null;
let cachedDeviceId: string | null = null;

function getDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings');
        }
        if (!db.objectStoreNames.contains('offlineStaff')) {
          db.createObjectStore('offlineStaff', { keyPath: 'staffId' });
        }
        if (!db.objectStoreNames.contains('entries')) {
          const entryStore = db.createObjectStore('entries', { keyPath: 'clientEntryId' });
          entryStore.createIndex('entryPktDate', 'entryPktDate');
          entryStore.createIndex('syncStatus', 'syncStatus');
        }
        if (!db.objectStoreNames.contains('tokenCounters')) {
          db.createObjectStore('tokenCounters', { keyPath: 'tokenDate' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta');
        }
      },
    });
  }
  return dbPromise;
}

export async function getOrCreateDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  const db = await getDb();
  const existing = (await db.get('meta', 'deviceId')) as string | undefined;
  if (existing) {
    cachedDeviceId = existing;
    return existing;
  }
  const generated = `TERM-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  await db.put('meta', generated, 'deviceId');
  cachedDeviceId = generated;
  return generated;
}

async function derivePinVerifier(pin: string, saltHex: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const saltBytes = new Uint8Array(saltHex.match(/.{1,2}/g)!.map((b) => parseInt(b, 16)));
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return Array.from(new Uint8Array(bits))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function saveOfflineStaffProfile(params: {
  staffId: number;
  username: string;
  fullName: string;
  department: StaffDepartment;
  permissions?: StaffPermissions;
  secretForOffline: string;
  deviceId: string;
  deviceSyncToken: string;
}): Promise<void> {
  const db = await getDb();
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const pinSalt = Array.from(saltBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const pinVerifier = await derivePinVerifier(params.secretForOffline, pinSalt);

  const profile: OfflineStaffProfile = {
    staffId: params.staffId,
    username: params.username,
    fullName: params.fullName,
    department: params.department,
    permissions: params.permissions,
    pinSalt,
    pinVerifier,
    deviceId: params.deviceId,
    deviceSyncToken: params.deviceSyncToken,
    updatedAt: new Date().toISOString(),
  };
  await db.put('offlineStaff', profile);
}

export async function verifyOfflineStaffSecret(
  secret: string,
  requiredDepartment: 'car' | 'motorcycle'
): Promise<{ profile: OfflineStaffProfile | null; departmentMismatch?: StaffDepartment }> {
  const db = await getDb();
  const profiles = (await db.getAll('offlineStaff')) as OfflineStaffProfile[];
  const sameDeptProfiles = profiles.filter((p) => (p.department || 'car') === requiredDepartment || p.department === 'both');
  const otherDeptProfiles = profiles.filter((p) => (p.department || 'car') !== requiredDepartment && p.department !== 'both');

  for (const profile of sameDeptProfiles) {
    const candidate = await derivePinVerifier(secret, profile.pinSalt);
    if (candidate === profile.pinVerifier) {
      return { profile: { ...profile, department: profile.department === 'both' ? 'both' : requiredDepartment } };
    }
  }

  for (const profile of otherDeptProfiles) {
    const candidate = await derivePinVerifier(secret, profile.pinSalt);
    if (candidate === profile.pinVerifier) {
      return { profile: null, departmentMismatch: profile.department || 'car' };
    }
  }

  return { profile: null };
}

export async function getAnyOfflineDeviceSyncInfo(): Promise<{ deviceId: string; deviceSyncToken: string } | null> {
  const db = await getDb();
  const profiles = (await db.getAll('offlineStaff')) as OfflineStaffProfile[];
  if (profiles.length === 0) return null;
  const latest = profiles.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  return { deviceId: latest.deviceId, deviceSyncToken: latest.deviceSyncToken };
}

export async function cacheSettingsOffline(settings: ParkingSettings): Promise<void> {
  const db = await getDb();
  await db.put('settings', settings, 'current');
}

export async function getCachedSettingsOffline(): Promise<ParkingSettings | null> {
  const db = await getDb();
  return ((await db.get('settings', 'current')) as ParkingSettings | undefined) || null;
}

export async function syncTokenWatermarkOffline(
  tokenDate: string,
  serverMaxToken: number,
  vehicleType?: VehicleType
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('tokenCounters', 'readwrite');
  const key = vehicleType ? `${vehicleType}_${tokenDate}` : tokenDate;
  const existing = (await tx.store.get(key)) as OfflineTokenCounter | undefined;
  const nextVal = Math.max(existing?.lastAssignedNumber || 0, serverMaxToken);
  await tx.store.put({ tokenDate: key, lastAssignedNumber: nextVal });
  await tx.done;
}

export async function resetTokenWatermarkIfServerEmpty(
  tokenDate: string,
  vehicleType?: VehicleType
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('tokenCounters', 'readwrite');
  if (vehicleType) {
    await tx.store.put({ tokenDate: `${vehicleType}_${tokenDate}`, lastAssignedNumber: 0 });
    await tx.store.put({ tokenDate: `${vehicleType}_ALL`, lastAssignedNumber: 0 });
  } else {
    await tx.store.put({ tokenDate, lastAssignedNumber: 0 });
    await tx.store.put({ tokenDate: `car_${tokenDate}`, lastAssignedNumber: 0 });
    await tx.store.put({ tokenDate: `motorcycle_${tokenDate}`, lastAssignedNumber: 0 });
    await tx.store.put({ tokenDate: 'car_ALL', lastAssignedNumber: 0 });
    await tx.store.put({ tokenDate: 'motorcycle_ALL', lastAssignedNumber: 0 });
  }
  await tx.done;
}

export async function saveCachedEntriesFromServer(entries: ParkingEntry[]): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('entries', 'readwrite');
  for (const entry of entries) {
    const existing = (await tx.store.get(entry.clientEntryId)) as ParkingEntry | undefined;
    if (!existing || existing.syncStatus !== 'pending_offline') {
      await tx.store.put(entry);
    }
  }
  await tx.done;
}

export async function upsertCachedEntryOffline(entry: ParkingEntry): Promise<void> {
  const db = await getDb();
  const existing = (await db.get('entries', entry.clientEntryId)) as ParkingEntry | undefined;
  if (!existing || existing.syncStatus !== 'pending_offline') {
    await db.put('entries', entry);
  }
}

export async function markCachedEntryDeletedOffline(clientEntryId: string): Promise<void> {
  const db = await getDb();
  const existing = (await db.get('entries', clientEntryId)) as ParkingEntry | undefined;
  if (existing && existing.syncStatus !== 'pending_offline') {
    await db.put('entries', { ...existing, isDeleted: true });
  }
}

export async function createOfflineEntry(params: {
  vehicleRegistration: string;
  vehicleType: VehicleType;
  staffId: number;
  staffName: string;
  deviceId: string;
  settings: ParkingSettings;
}): Promise<{ entry: ParkingEntry; duplicatePrevented: boolean }> {
  const plate = normalizePlate(params.vehicleRegistration);
  const now = new Date();
  const nowIso = now.toISOString();
  const pktDate = getPktDateStr(now);
  const compactDate = getPktCompactDate(now);

  const db = await getDb();

  // Check rapid duplicate ENTER within 3 seconds
  const todayEntries = (await db.getAllFromIndex('entries', 'entryPktDate', pktDate)) as ParkingEntry[];
  const recentCutoffMs = Date.now() - 3000;
  const recentDup = todayEntries.find(
    (e) =>
      e.vehicleRegistration === plate &&
      e.vehicleType === params.vehicleType &&
      Date.parse(e.entryDatetime) >= recentCutoffMs
  );
  if (recentDup) {
    return { entry: recentDup, duplicatePrevented: true };
  }

  // Atomically increment independent Car or Motorcycle offline token counter
  const tx = db.transaction(['tokenCounters', 'entries'], 'readwrite');
  const counterStore = tx.objectStore('tokenCounters');
  const entryStore = tx.objectStore('entries');

  const resetDaily = params.settings.tokenResetDaily !== false;
  const counterScope = resetDaily ? pktDate : 'ALL';
  const counterKey = `${params.vehicleType}_${counterScope}`;
  const startNum = Math.max(
    1,
    Math.round(
      params.vehicleType === 'car'
        ? params.settings.carTokenStart || 1
        : params.settings.motorcycleTokenStart || 1
    )
  );
  const rawPrefix =
    params.vehicleType === 'car'
      ? params.settings.carTokenPrefix || 'C'
      : params.settings.motorcycleTokenPrefix || 'M';
  const prefix = rawPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || (params.vehicleType === 'car' ? 'C' : 'M');

  const counter = (await counterStore.get(counterKey)) as OfflineTokenCounter | undefined;
  const currentLast = counter?.lastAssignedNumber || 0;
  const nextToken = currentLast === 0 ? startNum : Math.max(currentLast + 1, startNum);
  await counterStore.put({ tokenDate: counterKey, lastAssignedNumber: nextToken });

  const amount = params.vehicleType === 'car' ? params.settings.carRate : params.settings.motorcycleRate;
  const ticketNumber = `OFF-${prefix}-${compactDate}-${String(nextToken).padStart(4, '0')}`;

  const entry: ParkingEntry = {
    clientEntryId: crypto.randomUUID(),
    ticketNumber,
    dailyTokenNumber: nextToken,
    offlineTokenRef: null,
    tokenDate: pktDate,
    vehicleRegistration: plate,
    vehicleType: params.vehicleType,
    parkingAmount: amount,
    entryDatetime: nowIso,
    entryPktDate: pktDate,
    staffId: params.staffId,
    staffName: params.staffName,
    syncStatus: 'pending_offline',
    deviceId: params.deviceId,
  };

  await entryStore.put(entry);
  await tx.done;
  return { entry, duplicatePrevented: false };
}

export async function getPendingOfflineEntries(): Promise<ParkingEntry[]> {
  const db = await getDb();
  return (await db.getAllFromIndex('entries', 'syncStatus', 'pending_offline')) as ParkingEntry[];
}

export async function getOfflineTodaySummary(department?: StaffDepartment | null): Promise<{
  pktDate: string;
  carCount: number;
  motorcycleCount: number;
  totalVehicles: number;
  carRevenue: number;
  motorcycleRevenue: number;
  recentEntries: ParkingEntry[];
  pendingCount: number;
}> {
  const db = await getDb();
  const pktDate = getPktDateStr();
  const rawEntries = (await db.getAllFromIndex('entries', 'entryPktDate', pktDate)) as ParkingEntry[];
  const deptScoped = department && department !== 'both';
  const entries = rawEntries.filter(
    (e) => !e.isDeleted && (!deptScoped || e.vehicleType === department)
  );
  const pendingAll = (await db.getAllFromIndex('entries', 'syncStatus', 'pending_offline')) as ParkingEntry[];
  const pending = deptScoped ? pendingAll.filter((p) => p.vehicleType === department) : pendingAll;

  let carCount = 0;
  let motorcycleCount = 0;
  let carRevenue = 0;
  let motorcycleRevenue = 0;
  for (const e of entries) {
    if (e.vehicleType === 'car') {
      carCount++;
      carRevenue += Number(e.parkingAmount || 0);
    } else if (e.vehicleType === 'motorcycle') {
      motorcycleCount++;
      motorcycleRevenue += Number(e.parkingAmount || 0);
    }
  }

  const sorted = [...entries].sort((a, b) => b.entryDatetime.localeCompare(a.entryDatetime)).slice(0, 25);

  return {
    pktDate,
    carCount,
    motorcycleCount,
    totalVehicles: carCount + motorcycleCount,
    carRevenue,
    motorcycleRevenue,
    recentEntries: sorted,
    pendingCount: pending.length,
  };
}

export async function markEntriesSynced(
  results: Array<{
    clientEntryId: string;
    status: 'synced' | 'reconciled' | 'already_synced' | 'discarded_pre_reset';
    entry: ParkingEntry;
  }>
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('entries', 'readwrite');
  for (const item of results) {
    if (item.status === 'discarded_pre_reset') {
      await tx.store.delete(item.clientEntryId);
    } else {
      await tx.store.put(item.entry);
    }
  }
  await tx.done;
}

export async function purgeEntriesBeforeReset(resetAtIso: string): Promise<boolean> {
  if (!resetAtIso) return false;
  const db = await getDb();
  const handled = (await db.get('meta', 'lastDataResetAt')) as string | undefined;
  if (handled === resetAtIso) return false;

  const tx = db.transaction(['entries', 'tokenCounters', 'meta'], 'readwrite');
  const entryStore = tx.objectStore('entries');
  const allEntries = (await entryStore.getAll()) as ParkingEntry[];
  let keptCount = 0;
  for (const item of allEntries) {
    if (!item.entryDatetime || item.entryDatetime < resetAtIso) {
      await entryStore.delete(item.clientEntryId);
    } else {
      keptCount++;
    }
  }
  if (keptCount === 0) {
    await tx.objectStore('tokenCounters').clear();
  }
  await tx.objectStore('meta').put(resetAtIso, 'lastDataResetAt');
  await tx.done;
  return true;
}

export async function clearOfflineEntriesAndCounters(): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['entries', 'tokenCounters'], 'readwrite');
  await tx.objectStore('entries').clear();
  await tx.objectStore('tokenCounters').clear();
  await tx.done;
}

export async function clearSyncedOfflineCache(): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['entries', 'tokenCounters'], 'readwrite');
  const entryStore = tx.objectStore('entries');
  const allEntries = (await entryStore.getAll()) as ParkingEntry[];
  let hasPending = false;
  for (const item of allEntries) {
    if (item.syncStatus === 'pending_offline') {
      hasPending = true;
    } else {
      await entryStore.delete(item.clientEntryId);
    }
  }
  if (!hasPending) {
    await tx.objectStore('tokenCounters').clear();
  }
  await tx.done;
}

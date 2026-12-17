import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import type {
  DriveStatusSummary,
  ParkingEntry,
  ParkingSettings,
  StaffAccount,
  StaffDepartment,
  VehicleType,
} from '../types/parking';
import { getPktCompactDate, getPktDateStr, normalizePlate } from '../utils/pktTime';
import {
  fetchOwnerDriveStatus,
  getAuthToken,
  syncPendingToDrive,
} from './api';
import {
  ADMIN_BOOTSTRAP_EMAIL,
  clearDriveAccessToken,
  connectGoogleDriveAccount,
  db,
  firebaseAuth,
  getDriveAccessToken,
  handleFirestoreError,
  OperationType,
  signInWithGoogleCloud,
  signOutGoogleCloud,
  testFirestoreConnection,
} from './firebase';
import { subscribeRealtimeEvents } from './realtime';

export type SyncHealthStatus = 'ONLINE' | 'OFFLINE' | 'SYNCHRONIZING' | 'SYNC ERROR';

export interface CloudOperatorProfile {
  uid: string;
  email: string;
  displayName: string;
  role: 'owner' | 'staff';
  department: StaffDepartment;
  isActive: boolean;
  staffId: number;
}

interface FirebaseSyncContextValue {
  authReady: boolean;
  firebaseUser: User | null;
  cloudRole: 'admin' | 'operator' | 'unauthorized' | 'none';
  operatorProfile: CloudOperatorProfile | null;
  cloudStatus: SyncHealthStatus;
  cloudError: string | null;
  cloudEntries: ParkingEntry[];
  cloudSettings: Partial<ParkingSettings> | null;
  cloudOperators: CloudOperatorProfile[];
  carCounterValue: number;
  motorcycleCounterValue: number;
  driveTokenReady: boolean;
  driveSyncing: boolean;
  driveError: string | null;
  driveStatusSummary: DriveStatusSummary | null;
  connectGoogleCloud: () => Promise<void>;
  connectGoogleDrive: () => Promise<string | null>;
  disconnectGoogleCloud: () => Promise<void>;
  refreshDriveStatus: () => Promise<DriveStatusSummary | null>;
  flushDriveSyncQueue: () => Promise<void>;
  saveCloudSettings: (settings: ParkingSettings) => Promise<void>;
  createCloudEntry: (params: {
    clientEntryId: string;
    vehicleRegistration: string;
    vehicleType: VehicleType;
    staffId: number;
    staffName: string;
    deviceId: string;
    settings: ParkingSettings;
  }) => Promise<ParkingEntry | null>;
  mirrorSyncedEntryToCloud: (entry: ParkingEntry) => Promise<void>;
  mirrorEntryUpdateToCloud: (entry: ParkingEntry) => Promise<void>;
  refreshHistoricalCloudEntries: () => Promise<void>;
  backfillEntriesToCloud: (entries: ParkingEntry[]) => Promise<number>;
  syncRecordsToCloud: (params: {
    entries: ParkingEntry[];
    settings: ParkingSettings;
    staff: StaffAccount[];
  }) => Promise<{ uploadedEntries: number; updatedSettings: boolean; uploadedStaff: number }>;
  authorizeOperator: (params: {
    uid: string;
    email: string;
    displayName: string;
    department: StaffDepartment;
    staffId: number;
  }) => Promise<void>;
  toggleOperatorActive: (uid: string, isActive: boolean) => Promise<void>;
  runDiagnostic: () => Promise<{ connected: boolean; offline: boolean; message: string }>;
}

function mapFirestoreEntryDoc(d: DocumentData): ParkingEntry {
  return {
    clientEntryId: String(d.clientEntryId),
    ticketNumber: String(d.ticketNumber),
    dailyTokenNumber: Number(d.dailyTokenNumber),
    tokenDate: String(d.tokenDate),
    vehicleRegistration: String(d.vehicleRegistration),
    vehicleType: d.vehicleType === 'motorcycle' ? 'motorcycle' : 'car',
    parkingAmount: Number(d.parkingAmount || 0),
    entryDatetime: String(d.entryDatetime),
    entryPktDate: String(d.entryPktDate),
    staffId: Number(d.staffId || 0),
    staffName: String(d.staffName || 'Operator'),
    syncStatus: d.syncStatus === 'reconciled' ? 'reconciled' : 'synced',
    deviceId: String(d.deviceId || 'cloud'),
    isDeleted: Boolean(d.isDeleted),
    editCount: Number(d.editCount || 0),
    updatedAt:
      typeof d.updatedAt?.toDate === 'function'
        ? d.updatedAt.toDate().toISOString()
        : typeof d.updatedAt === 'string'
        ? d.updatedAt
        : null,
  };
}

const FirebaseSyncContext = createContext<FirebaseSyncContextValue | null>(null);

export const FirebaseProvider: React.FC<{
  browserOnline: boolean;
  serverSseConnected: boolean;
  dataResetAt?: string | null;
  children: React.ReactNode;
}> = ({ browserOnline, serverSseConnected, dataResetAt = null, children }) => {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [cloudRole, setCloudRole] = useState<'admin' | 'operator' | 'unauthorized' | 'none'>('none');
  const [operatorProfile, setOperatorProfile] = useState<CloudOperatorProfile | null>(null);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [rawCloudEntries, setRawCloudEntries] = useState<ParkingEntry[]>([]);
  const [historicalCloudEntries, setHistoricalCloudEntries] = useState<ParkingEntry[]>([]);
  const [todayPkt, setTodayPkt] = useState<string>(() => getPktDateStr());
  const [cloudSettings, setCloudSettings] = useState<Partial<ParkingSettings> | null>(null);
  const [cloudOperators, setCloudOperators] = useState<CloudOperatorProfile[]>([]);
  const [carCounterState, setCarCounterState] = useState<{
    dateKey: string;
    value: number;
    updatedAt: string | null;
  }>(() => ({
    dateKey: getPktDateStr(),
    value: 0,
    updatedAt: null,
  }));
  const [motoCounterState, setMotoCounterState] = useState<{
    dateKey: string;
    value: number;
    updatedAt: string | null;
  }>(() => ({
    dateKey: getPktDateStr(),
    value: 0,
    updatedAt: null,
  }));
  const cloudSettingsRef = useRef<Partial<ParkingSettings> | null>(null);
  cloudSettingsRef.current = cloudSettings;
  const pendingMirrorsRef = useRef<Map<string, Promise<void>>>(new Map());
  const [driveTokenReady, setDriveTokenReady] = useState<boolean>(() => Boolean(getDriveAccessToken()));
  const [driveSyncing, setDriveSyncing] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [driveStatusSummary, setDriveStatusSummary] = useState<DriveStatusSummary | null>(null);
  const driveSyncInFlightRef = useRef(false);

  // Track PKT calendar date transitions smoothly without clearing historical entries
  useEffect(() => {
    const PKT_FIXED_OFFSET_MS = 5 * 60 * 60 * 1000;
    const msUntilMidnight = () => {
      const nowMs = Date.now();
      const pktDayIndex = Math.floor((nowMs + PKT_FIXED_OFFSET_MS) / 86400000);
      const nextMidnightUtcMs = (pktDayIndex + 1) * 86400000 - PKT_FIXED_OFFSET_MS;
      return Math.max(250, nextMidnightUtcMs - nowMs + 200);
    };

    const applyRolloverIfNeeded = (forcedDate?: string) => {
      const nextPkt = forcedDate || getPktDateStr();
      setTodayPkt((prev) => {
        if (prev === nextPkt) return prev;
        setCarCounterState({ dateKey: nextPkt, value: 0, updatedAt: null });
        setMotoCounterState({ dateKey: nextPkt, value: 0, updatedAt: null });
        return nextPkt;
      });
    };

    let midnightTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleMidnight = () => {
      if (midnightTimer) clearTimeout(midnightTimer);
      midnightTimer = setTimeout(() => {
        applyRolloverIfNeeded();
        scheduleMidnight();
      }, msUntilMidnight());
    };
    scheduleMidnight();

    const checkDateRollover = () => applyRolloverIfNeeded();
    window.addEventListener('focus', checkDateRollover);
    document.addEventListener('visibilitychange', checkDateRollover);
    const interval = setInterval(checkDateRollover, 5000);
    const unsubRealtime = subscribeRealtimeEvents((evt) => {
      if (evt.type === 'day_rollover') {
        applyRolloverIfNeeded(evt.pktDate);
        scheduleMidnight();
      }
    });

    return () => {
      if (midnightTimer) clearTimeout(midnightTimer);
      window.removeEventListener('focus', checkDateRollover);
      document.removeEventListener('visibilitychange', checkDateRollover);
      clearInterval(interval);
      unsubRealtime();
    };
  }, []);

  // Listen to Firebase Auth readiness
  useEffect(() => {
    const unsub = onAuthStateChanged(firebaseAuth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (!user) {
        clearDriveAccessToken();
        setDriveTokenReady(false);
        setCloudRole('none');
        setOperatorProfile(null);
        setRawCloudEntries([]);
        setHistoricalCloudEntries([]);
        setCloudOperators([]);
        setCloudError(null);
      } else {
        setDriveTokenReady(Boolean(getDriveAccessToken()));
      }
    });
    return unsub;
  }, []);

  // Resolve verified role (/admins/{uid} or /operators/{uid}) once authenticated
  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    let cancelled = false;

    async function resolveRole(user: User) {
      if (!user.email || !user.emailVerified) {
        if (!cancelled) {
          setCloudRole('unauthorized');
          setCloudError('Google account email is not verified.');
        }
        return;
      }

      try {
        const isBootstrapAdmin = user.email.toLowerCase() === ADMIN_BOOTSTRAP_EMAIL;
        const adminRef = doc(db, 'admins', user.uid);
        let adminSnap;
        try {
          adminSnap = await getDoc(adminRef);
        } catch (err) {
          if (!isBootstrapAdmin) {
            adminSnap = null;
          } else {
            handleFirestoreError(err, OperationType.GET, `admins/${user.uid}`);
          }
        }

        if (isBootstrapAdmin) {
          if (adminSnap && !adminSnap.exists()) {
            try {
              await setDoc(adminRef, {
                uid: user.uid,
                email: user.email,
                displayName: user.displayName || 'Sheikh Yaseen Tower Admin',
                createdAt: serverTimestamp(),
              });
            } catch (err) {
              handleFirestoreError(err, OperationType.CREATE, `admins/${user.uid}`);
            }
          }
          if (!cancelled) {
            setCloudRole('admin');
            setOperatorProfile(null);
            setCloudError(null);
          }
          return;
        }

        if (adminSnap && adminSnap.exists()) {
          if (!cancelled) {
            setCloudRole('admin');
            setOperatorProfile(null);
            setCloudError(null);
          }
          return;
        }

        const opRef = doc(db, 'operators', user.uid);
        let opSnap;
        try {
          opSnap = await getDoc(opRef);
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, `operators/${user.uid}`);
        }

        if (opSnap && opSnap.exists()) {
          const d = opSnap.data();
          if (d.isActive === true) {
            if (!cancelled) {
              setCloudRole('operator');
              setOperatorProfile({
                uid: String(d.uid),
                email: String(d.email),
                displayName: String(d.displayName),
                role: d.role === 'owner' ? 'owner' : 'staff',
                department: (d.department as StaffDepartment) || 'car',
                isActive: Boolean(d.isActive),
                staffId: Number(d.staffId || 0),
              });
              setCloudError(null);
            }
            return;
          }
        }

        if (!cancelled) {
          setCloudRole('unauthorized');
          setCloudError(
            'Signed-in Google account is not yet authorized in Cloud Operators. Ask Admin to add your Firebase UID.'
          );
        }
      } catch (err) {
        if (!cancelled) {
          setCloudRole('unauthorized');
          setCloudError(err instanceof Error ? err.message : 'Cloud role verification failed.');
        }
      }
    }

    void resolveRole(firebaseUser);
    return () => {
      cancelled = true;
    };
  }, [authReady, firebaseUser]);

  // Real-time Firestore subscriptions (strictly gated on authReady && authorized cloudRole)
  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    if (cloudRole !== 'admin' && cloudRole !== 'operator') return;

    const unsubs: Unsubscribe[] = [];

    // 1. Live global settings listener
    const settingsRef = doc(db, 'settings', 'global');
    unsubs.push(
      onSnapshot(
        settingsRef,
        (snap) => {
          if (!snap.exists()) return;
          const d = snap.data();
          setCloudSettings({
            businessName: typeof d.businessName === 'string' ? d.businessName : undefined,
            carRate: typeof d.carRate === 'number' ? d.carRate : undefined,
            motorcycleRate: typeof d.motorcycleRate === 'number' ? d.motorcycleRate : undefined,
            serviceStartTime: typeof d.serviceStartTime === 'string' ? d.serviceStartTime : undefined,
            serviceEndTime: typeof d.serviceEndTime === 'string' ? d.serviceEndTime : undefined,
            is24_7: typeof d.is24_7 === 'boolean' ? d.is24_7 : undefined,
            printerPaperWidth: d.printerPaperWidth === '58mm' ? '58mm' : '80mm',
            printerMode: typeof d.printerMode === 'string' ? (d.printerMode as ParkingSettings['printerMode']) : undefined,
            qzPrinterName: typeof d.qzPrinterName === 'string' ? d.qzPrinterName : undefined,
            receiptHeader: typeof d.receiptHeader === 'string' ? d.receiptHeader : undefined,
            receiptFooter: typeof d.receiptFooter === 'string' ? d.receiptFooter : undefined,
            receiptShowCharges: typeof d.receiptShowCharges === 'boolean' ? d.receiptShowCharges : undefined,
            carTokenStart: typeof d.carTokenStart === 'number' ? d.carTokenStart : undefined,
            motorcycleTokenStart: typeof d.motorcycleTokenStart === 'number' ? d.motorcycleTokenStart : undefined,
            carTokenPrefix: typeof d.carTokenPrefix === 'string' ? d.carTokenPrefix : undefined,
            motorcycleTokenPrefix: typeof d.motorcycleTokenPrefix === 'string' ? d.motorcycleTokenPrefix : undefined,
            tokenResetDaily: typeof d.tokenResetDaily === 'boolean' ? d.tokenResetDaily : undefined,
            updatedAt:
              typeof d.updatedAt?.toDate === 'function'
                ? d.updatedAt.toDate().toISOString()
                : typeof d.updatedAt === 'string'
                ? d.updatedAt
                : undefined,
          });
        },
        (error) => {
          setCloudError(error.message);
          handleFirestoreError(error, OperationType.GET, 'settings/global');
        }
      )
    );

    // 2. Live entries listener (bounded & department-scoped for operators without requiring composite indexes)
    const entriesCol = collection(db, 'parking_entries');
    const deptFilter =
      cloudRole === 'operator' && operatorProfile && operatorProfile.department !== 'both'
        ? operatorProfile.department
        : null;

    const entriesQuery = deptFilter
      ? query(
          entriesCol,
          where('vehicleType', '==', deptFilter),
          where('entryPktDate', '==', todayPkt),
          limit(500)
        )
      : query(
          entriesCol,
          orderBy('createdAt', 'desc'),
          limit(500)
        );

    unsubs.push(
      onSnapshot(
        entriesQuery,
        (snapshot) => {
          const rows: ParkingEntry[] = [];
          snapshot.forEach((docSnap) => {
            rows.push(mapFirestoreEntryDoc(docSnap.data()));
          });
          rows.sort((a, b) => b.entryDatetime.localeCompare(a.entryDatetime));
          setRawCloudEntries(rows);
        },
        (error) => {
          setCloudError(error.message);
          handleFirestoreError(error, OperationType.LIST, 'parking_entries');
        }
      )
    );

    // 3. Separate Car & Motorcycle token counter listeners
    if (cloudRole === 'admin' || !deptFilter || deptFilter === 'car') {
      const carCounterRef = doc(db, 'token_counters', `car_${todayPkt}`);
      unsubs.push(
        onSnapshot(
          carCounterRef,
          (snap) => {
            if (snap.exists()) {
              const d = snap.data();
              const updatedIso = typeof d.updatedAt?.toDate === 'function' ? d.updatedAt.toDate().toISOString() : null;
              setCarCounterState({ dateKey: todayPkt, value: Number(d.lastAssignedNumber || 0), updatedAt: updatedIso });
            } else {
              setCarCounterState({ dateKey: todayPkt, value: 0, updatedAt: null });
            }
          },
          (error) => {
            setCloudError(error.message);
            handleFirestoreError(error, OperationType.GET, `token_counters/car_${todayPkt}`);
          }
        )
      );
    }

    if (cloudRole === 'admin' || !deptFilter || deptFilter === 'motorcycle') {
      const motoCounterRef = doc(db, 'token_counters', `motorcycle_${todayPkt}`);
      unsubs.push(
        onSnapshot(
          motoCounterRef,
          (snap) => {
            if (snap.exists()) {
              const d = snap.data();
              const updatedIso = typeof d.updatedAt?.toDate === 'function' ? d.updatedAt.toDate().toISOString() : null;
              setMotoCounterState({ dateKey: todayPkt, value: Number(d.lastAssignedNumber || 0), updatedAt: updatedIso });
            } else {
              setMotoCounterState({ dateKey: todayPkt, value: 0, updatedAt: null });
            }
          },
          (error) => {
            setCloudError(error.message);
            handleFirestoreError(error, OperationType.GET, `token_counters/motorcycle_${todayPkt}`);
          }
        )
      );
    }

    // 4. Admin-only cloud operator directory listener
    if (cloudRole === 'admin') {
      const opsQuery = query(collection(db, 'operators'), limit(100));
      unsubs.push(
        onSnapshot(
          opsQuery,
          (snapshot) => {
            const list: CloudOperatorProfile[] = [];
            snapshot.forEach((s) => {
              const d = s.data();
              list.push({
                uid: String(d.uid),
                email: String(d.email),
                displayName: String(d.displayName),
                role: d.role === 'owner' ? 'owner' : 'staff',
                department: (d.department as StaffDepartment) || 'car',
                isActive: Boolean(d.isActive),
                staffId: Number(d.staffId || 0),
              });
            });
            setCloudOperators(list);
          },
          (error) => {
            setCloudError(error.message);
            handleFirestoreError(error, OperationType.LIST, 'operators');
          }
        )
      );
    }

    return () => {
      for (const u of unsubs) {
        u();
      }
    };
  }, [authReady, firebaseUser, cloudRole, operatorProfile, todayPkt]);

  // Paginated lifetime historical loader: preserves & retrieves yesterday's and older records across all days & devices
  const refreshHistoricalCloudEntries = useCallback(async () => {
    if (!authReady || !firebaseUser) return;
    if (cloudRole !== 'admin' && cloudRole !== 'operator') return;

    const deptFilter =
      cloudRole === 'operator' && operatorProfile && operatorProfile.department !== 'both'
        ? operatorProfile.department
        : null;
    const entriesCol = collection(db, 'parking_entries');
    const collected: ParkingEntry[] = [];
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    const MAX_PAGES = 10;

    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const q: Query<DocumentData> = deptFilter
          ? cursor
            ? query(entriesCol, where('vehicleType', '==', deptFilter), startAfter(cursor), limit(500))
            : query(entriesCol, where('vehicleType', '==', deptFilter), limit(500))
          : cursor
          ? query(entriesCol, orderBy('createdAt', 'desc'), startAfter(cursor), limit(500))
          : query(entriesCol, orderBy('createdAt', 'desc'), limit(500));

        const snap: QuerySnapshot<DocumentData> = await getDocs(q);
        if (snap.empty) break;
        snap.forEach((docSnap) => {
          collected.push(mapFirestoreEntryDoc(docSnap.data()));
        });
        if (snap.docs.length < 500) break;
        cursor = snap.docs[snap.docs.length - 1];
      }
      setHistoricalCloudEntries(collected);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'parking_entries');
    }
  }, [authReady, firebaseUser, cloudRole, operatorProfile]);

  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    if (cloudRole !== 'admin' && cloudRole !== 'operator') return;
    void refreshHistoricalCloudEntries().catch(() => {});
  }, [authReady, firebaseUser, cloudRole, refreshHistoricalCloudEntries]);

  const cloudEntries = useMemo(() => {
    const merged = new Map<string, ParkingEntry>();
    for (const e of historicalCloudEntries) {
      merged.set(e.clientEntryId, e);
    }
    for (const e of rawCloudEntries) {
      merged.set(e.clientEntryId, e);
    }
    const all = Array.from(merged.values()).sort((a, b) =>
      b.entryDatetime.localeCompare(a.entryDatetime)
    );
    if (!dataResetAt) return all;
    return all.filter((e) => e.entryDatetime >= dataResetAt);
  }, [historicalCloudEntries, rawCloudEntries, dataResetAt]);

  const carCounterValue = useMemo(() => {
    if (carCounterState.dateKey !== todayPkt) return 0;
    if (!dataResetAt) return carCounterState.value;
    if (!carCounterState.updatedAt || carCounterState.updatedAt < dataResetAt) return 0;
    return carCounterState.value;
  }, [carCounterState, todayPkt, dataResetAt]);

  const motorcycleCounterValue = useMemo(() => {
    if (motoCounterState.dateKey !== todayPkt) return 0;
    if (!dataResetAt) return motoCounterState.value;
    if (!motoCounterState.updatedAt || motoCounterState.updatedAt < dataResetAt) return 0;
    return motoCounterState.value;
  }, [motoCounterState, todayPkt, dataResetAt]);

  const refreshDriveStatus = useCallback(async (): Promise<DriveStatusSummary | null> => {
    if (!getAuthToken()) return null;
    try {
      const status = await fetchOwnerDriveStatus();
      setDriveStatusSummary(status);
      return status;
    } catch {
      return null;
    }
  }, []);

  const flushDriveSyncQueue = useCallback(async () => {
    const driveToken = getDriveAccessToken();
    if (!driveToken || !browserOnline || !getAuthToken() || driveSyncInFlightRef.current) {
      return;
    }
    driveSyncInFlightRef.current = true;
    setDriveSyncing(true);
    try {
      const res = await syncPendingToDrive(driveToken);
      setDriveStatusSummary(res.status);
      if (res.lastError) {
        setDriveError(res.lastError);
      } else {
        setDriveError(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Drive sync failed.';
      setDriveError(msg);
      if (/401|403|invalid credentials|token|expired|unauthorized/i.test(msg)) {
        clearDriveAccessToken();
        setDriveTokenReady(false);
      }
    } finally {
      driveSyncInFlightRef.current = false;
      setDriveSyncing(false);
    }
  }, [browserOnline]);

  // Auto-flush Google Drive queue whenever Admin session + Drive OAuth token are active
  useEffect(() => {
    if (cloudRole !== 'admin' || !driveTokenReady || !browserOnline) return;
    let cancelled = false;

    const tryFlushIfNeeded = async () => {
      if (cancelled || !getAuthToken()) return;
      const status = await refreshDriveStatus();
      if (!cancelled && status && (status.pendingCount > 0 || status.failedCount > 0)) {
        await flushDriveSyncQueue();
      }
    };

    void tryFlushIfNeeded();

    const unsub = subscribeRealtimeEvents((evt) => {
      if (
        evt.type === 'entry_created' ||
        evt.type === 'entry_updated' ||
        evt.type === 'entry_deleted' ||
        evt.type === 'entries_synced'
      ) {
        void tryFlushIfNeeded();
      } else if (evt.type === 'drive_sync_updated') {
        void refreshDriveStatus();
      }
    });

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void tryFlushIfNeeded();
      }
    }, 30000);

    return () => {
      cancelled = true;
      unsub();
      clearInterval(interval);
    };
  }, [cloudRole, driveTokenReady, browserOnline, refreshDriveStatus, flushDriveSyncQueue]);

  const connectGoogleCloud = useCallback(async () => {
    setCloudError(null);
    setCloudSyncing(true);
    try {
      const res = await signInWithGoogleCloud();
      setDriveTokenReady(Boolean(res.driveAccessToken));
      if (res.driveAccessToken) {
        setDriveError(null);
      }
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Google Cloud sign-in cancelled.');
      throw err;
    } finally {
      setCloudSyncing(false);
    }
  }, []);

  const connectGoogleDrive = useCallback(async (): Promise<string | null> => {
    setDriveError(null);
    setCloudError(null);
    setDriveSyncing(true);
    try {
      const res = await connectGoogleDriveAccount();
      const hasToken = Boolean(res.driveAccessToken);
      setDriveTokenReady(hasToken);
      if (!hasToken) {
        setDriveError('Google Drive permission was not granted. Please allow Drive access when signing in.');
      }
      return res.driveAccessToken;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Drive connection failed.';
      setDriveError(msg);
      throw err;
    } finally {
      setDriveSyncing(false);
    }
  }, []);

  const disconnectGoogleCloud = useCallback(async () => {
    clearDriveAccessToken();
    setDriveTokenReady(false);
    setDriveError(null);
    await signOutGoogleCloud();
  }, []);

  const saveCloudSettings = useCallback(
    async (settings: ParkingSettings) => {
      if (!firebaseUser || cloudRole !== 'admin') return;
      const path = 'settings/global';
      setCloudSyncing(true);
      try {
        await setDoc(doc(db, 'settings', 'global'), {
          businessName: settings.businessName || 'SHEIKH YASEEN TOWER',
          carRate: Number(settings.carRate ?? 100),
          motorcycleRate: Number(settings.motorcycleRate ?? 50),
          serviceStartTime: settings.serviceStartTime || '07:00',
          serviceEndTime: settings.serviceEndTime || '22:00',
          is24_7: Boolean(settings.is24_7),
          currency: settings.currency || 'PKR',
          timezone: settings.timezone || 'Asia/Karachi',
          printerPaperWidth: settings.printerPaperWidth === '58mm' ? '58mm' : '80mm',
          printerMode: settings.printerMode || 'browser_auto',
          qzPrinterName: settings.qzPrinterName || 'POS-80',
          receiptHeader: settings.receiptHeader || 'PARKING RECEIPT',
          receiptFooter: settings.receiptFooter || 'Thankyou For parking',
          receiptShowCharges: settings.receiptShowCharges !== false,
          carTokenStart: Math.max(1, Math.round(Number(settings.carTokenStart || 1))),
          motorcycleTokenStart: Math.max(1, Math.round(Number(settings.motorcycleTokenStart || 1))),
          carTokenPrefix: settings.carTokenPrefix || 'C',
          motorcycleTokenPrefix: settings.motorcycleTokenPrefix || 'M',
          tokenResetDaily: settings.tokenResetDaily !== false,
          updatedByUid: firebaseUser.uid,
          updatedAt: serverTimestamp(),
        });
        setCloudError(null);
      } catch (err) {
        setCloudError(err instanceof Error ? err.message : 'Cloud settings sync failed.');
        handleFirestoreError(err, OperationType.WRITE, path);
      } finally {
        setCloudSyncing(false);
      }
    },
    [firebaseUser, cloudRole]
  );

  const createCloudEntry = useCallback(
    async (params: {
      clientEntryId: string;
      vehicleRegistration: string;
      vehicleType: VehicleType;
      staffId: number;
      staffName: string;
      deviceId: string;
      settings: ParkingSettings;
    }): Promise<ParkingEntry | null> => {
      if (!firebaseUser || (cloudRole !== 'admin' && cloudRole !== 'operator')) {
        return null;
      }

      const now = new Date();
      const nowIso = now.toISOString();
      const pktDate = getPktDateStr(now);
      const compactDate = getPktCompactDate(now);
      const resetDaily = params.settings.tokenResetDaily !== false;
      const counterScope = resetDaily ? pktDate : 'ALL';
      const counterId = `${params.vehicleType}_${counterScope}`;
      const counterRef = doc(db, 'token_counters', counterId);
      const entryRef = doc(db, 'parking_entries', params.clientEntryId);
      const startNum =
        params.vehicleType === 'car'
          ? Math.max(1, Number(params.settings.carTokenStart || 1))
          : Math.max(1, Number(params.settings.motorcycleTokenStart || 1));
      const prefix =
        params.vehicleType === 'car'
          ? (params.settings.carTokenPrefix || 'C').trim().toUpperCase()
          : (params.settings.motorcycleTokenPrefix || 'M').trim().toUpperCase();
      const plate = normalizePlate(params.vehicleRegistration);
      const amount =
        params.vehicleType === 'car'
          ? Number(params.settings.carRate)
          : Number(params.settings.motorcycleRate);

      setCloudSyncing(true);
      try {
        const created = await runTransaction(db, async (tx) => {
          const existingSnap = await tx.get(entryRef);
          if (existingSnap.exists()) {
            const d = existingSnap.data();
            return {
              clientEntryId: String(d.clientEntryId),
              ticketNumber: String(d.ticketNumber),
              dailyTokenNumber: Number(d.dailyTokenNumber),
              tokenDate: String(d.tokenDate),
              vehicleRegistration: String(d.vehicleRegistration),
              vehicleType: (d.vehicleType === 'motorcycle' ? 'motorcycle' : 'car') as VehicleType,
              parkingAmount: Number(d.parkingAmount),
              entryDatetime: String(d.entryDatetime),
              entryPktDate: String(d.entryPktDate),
              staffId: Number(d.staffId),
              staffName: String(d.staffName),
              syncStatus: 'synced' as const,
              deviceId: String(d.deviceId),
              isDeleted: Boolean(d.isDeleted),
              editCount: Number(d.editCount || 0),
            };
          }

          const counterSnap = await tx.get(counterRef);
          const currentMax = counterSnap.exists()
            ? Number(counterSnap.data().lastAssignedNumber || 0)
            : 0;
          const nextToken = currentMax === 0 ? startNum : Math.max(currentMax + 1, startNum);
          const ticketNumber = `SYT-${prefix ? `${prefix}-` : ''}${compactDate}-${String(nextToken).padStart(4, '0')}`;

          if (counterSnap.exists()) {
            tx.update(counterRef, {
              lastAssignedNumber: nextToken,
              updatedByUid: firebaseUser.uid,
              updatedAt: serverTimestamp(),
            });
          } else {
            tx.set(counterRef, {
              counterId,
              vehicleType: params.vehicleType,
              tokenDate: counterScope,
              lastAssignedNumber: nextToken,
              updatedByUid: firebaseUser.uid,
              updatedAt: serverTimestamp(),
            });
          }

          tx.set(entryRef, {
            clientEntryId: params.clientEntryId,
            ticketNumber,
            dailyTokenNumber: nextToken,
            tokenDate: pktDate,
            vehicleRegistration: plate,
            vehicleType: params.vehicleType,
            parkingAmount: amount,
            entryDatetime: nowIso,
            entryPktDate: pktDate,
            staffId: Math.max(0, Math.round(params.staffId)),
            staffName: params.staffName || 'Operator',
            operatorUid: firebaseUser.uid,
            deviceId: params.deviceId,
            syncStatus: 'synced',
            isDeleted: false,
            editCount: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          return {
            clientEntryId: params.clientEntryId,
            ticketNumber,
            dailyTokenNumber: nextToken,
            tokenDate: pktDate,
            vehicleRegistration: plate,
            vehicleType: params.vehicleType,
            parkingAmount: amount,
            entryDatetime: nowIso,
            entryPktDate: pktDate,
            staffId: params.staffId,
            staffName: params.staffName,
            syncStatus: 'synced' as const,
            deviceId: params.deviceId,
            isDeleted: false,
            editCount: 0,
          };
        });
        setCloudError(null);
        return created;
      } catch (err) {
        setCloudError(err instanceof Error ? err.message : 'Cloud entry transaction failed.');
        handleFirestoreError(err, OperationType.WRITE, `parking_entries/${params.clientEntryId}`);
      } finally {
        setCloudSyncing(false);
      }
    },
    [firebaseUser, cloudRole]
  );

  const mirrorSyncedEntryToCloud = useCallback(
    async (entry: ParkingEntry) => {
      if (!firebaseUser || (cloudRole !== 'admin' && cloudRole !== 'operator')) return;

      const existingFlight = pendingMirrorsRef.current.get(entry.clientEntryId);
      if (existingFlight) {
        await existingFlight;
        return;
      }

      const promise = (async () => {
        const entryRef = doc(db, 'parking_entries', entry.clientEntryId);
        const resetDaily = cloudSettingsRef.current?.tokenResetDaily !== false;
        const counterScope = resetDaily ? entry.tokenDate || entry.entryPktDate || getPktDateStr() : 'ALL';
        const counterId = `${entry.vehicleType}_${counterScope}`;
        const counterRef = doc(db, 'token_counters', counterId);

        try {
          await runTransaction(db, async (tx) => {
            const entrySnap = await tx.get(entryRef);
            const counterSnap = await tx.get(counterRef);

            if (!entrySnap.exists()) {
              tx.set(entryRef, {
                clientEntryId: entry.clientEntryId,
                ticketNumber: entry.ticketNumber,
                dailyTokenNumber: entry.dailyTokenNumber,
                tokenDate: entry.tokenDate,
                vehicleRegistration: normalizePlate(entry.vehicleRegistration),
                vehicleType: entry.vehicleType,
                parkingAmount: Number(entry.parkingAmount),
                entryDatetime: entry.entryDatetime,
                entryPktDate: entry.entryPktDate,
                staffId: Math.max(0, Math.round(entry.staffId)),
                staffName: entry.staffName || 'Operator',
                operatorUid: firebaseUser.uid,
                deviceId: entry.deviceId || 'web-terminal',
                syncStatus: entry.syncStatus === 'reconciled' ? 'reconciled' : 'synced',
                isDeleted: Boolean(entry.isDeleted),
                editCount: Number(entry.editCount || 0),
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }

            if (counterSnap.exists()) {
              const currentNum = Number(counterSnap.data().lastAssignedNumber || 0);
              if (entry.dailyTokenNumber > currentNum) {
                tx.update(counterRef, {
                  lastAssignedNumber: entry.dailyTokenNumber,
                  updatedByUid: firebaseUser.uid,
                  updatedAt: serverTimestamp(),
                });
              }
            } else {
              tx.set(counterRef, {
                counterId,
                vehicleType: entry.vehicleType,
                tokenDate: counterScope,
                lastAssignedNumber: entry.dailyTokenNumber,
                updatedByUid: firebaseUser.uid,
                updatedAt: serverTimestamp(),
              });
            }
          });
        } catch (err) {
          setCloudError(err instanceof Error ? err.message : 'Cloud mirror failed.');
          handleFirestoreError(err, OperationType.WRITE, `parking_entries/${entry.clientEntryId}`);
        } finally {
          pendingMirrorsRef.current.delete(entry.clientEntryId);
        }
      })();

      pendingMirrorsRef.current.set(entry.clientEntryId, promise);
      await promise;
    },
    [firebaseUser, cloudRole]
  );

  const mirrorEntryUpdateToCloud = useCallback(
    async (entry: ParkingEntry) => {
      if (!firebaseUser || (cloudRole !== 'admin' && cloudRole !== 'operator')) return;
      const entryRef = doc(db, 'parking_entries', entry.clientEntryId);
      try {
        const snap = await getDoc(entryRef);
        if (!snap.exists()) {
          await setDoc(entryRef, {
            clientEntryId: entry.clientEntryId,
            ticketNumber: entry.ticketNumber,
            dailyTokenNumber: entry.dailyTokenNumber,
            tokenDate: entry.tokenDate,
            vehicleRegistration: normalizePlate(entry.vehicleRegistration),
            vehicleType: entry.vehicleType,
            parkingAmount: Number(entry.parkingAmount),
            entryDatetime: entry.entryDatetime,
            entryPktDate: entry.entryPktDate,
            staffId: Math.max(0, Math.round(entry.staffId)),
            staffName: entry.staffName || 'Operator',
            operatorUid: firebaseUser.uid,
            deviceId: entry.deviceId || 'web-terminal',
            syncStatus: entry.syncStatus === 'reconciled' ? 'reconciled' : 'synced',
            isDeleted: Boolean(entry.isDeleted),
            editCount: Number(entry.editCount || 0),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const existing = snap.data();
          const nextPlate = normalizePlate(entry.vehicleRegistration);
          const nextDeleted = Boolean(entry.isDeleted);
          const nextEditCount = Number(entry.editCount || 0);
          const sameBase =
            String(existing.vehicleRegistration || '') === nextPlate &&
            Boolean(existing.isDeleted) === nextDeleted &&
            Number(existing.editCount || 0) === nextEditCount;

          if (cloudRole === 'admin') {
            const sameAdmin =
              sameBase &&
              String(existing.vehicleType || '') === entry.vehicleType &&
              Number(existing.parkingAmount || 0) === Number(entry.parkingAmount);
            if (!sameAdmin) {
              await updateDoc(entryRef, {
                vehicleRegistration: nextPlate,
                vehicleType: entry.vehicleType,
                parkingAmount: Number(entry.parkingAmount),
                isDeleted: nextDeleted,
                editCount: nextEditCount,
                updatedAt: serverTimestamp(),
              });
            }
          } else if (!sameBase && !Boolean(existing.isDeleted)) {
            await updateDoc(entryRef, {
              vehicleRegistration: nextPlate,
              isDeleted: nextDeleted,
              editCount: nextEditCount,
              updatedAt: serverTimestamp(),
            });
          }
        }
      } catch (err) {
        setCloudError(err instanceof Error ? err.message : 'Cloud entry update sync failed.');
        handleFirestoreError(err, OperationType.UPDATE, `parking_entries/${entry.clientEntryId}`);
      }
    },
    [firebaseUser, cloudRole]
  );

  const backfillEntriesToCloud = useCallback(
    async (entries: ParkingEntry[]): Promise<number> => {
      if (!firebaseUser || cloudRole !== 'admin' || entries.length === 0) return 0;
      const existingIds = new Set<string>();
      let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
      for (let page = 0; page < 20; page++) {
        const q: Query<DocumentData> = cursor
          ? query(collection(db, 'parking_entries'), orderBy('createdAt', 'desc'), startAfter(cursor), limit(500))
          : query(collection(db, 'parking_entries'), orderBy('createdAt', 'desc'), limit(500));
        const snap: QuerySnapshot<DocumentData> = await getDocs(q);
        if (snap.empty) break;
        snap.forEach((d) => existingIds.add(d.id));
        if (snap.docs.length < 500) break;
        cursor = snap.docs[snap.docs.length - 1];
      }

      const missing = entries.filter((e) => !existingIds.has(e.clientEntryId));
      let uploadedEntries = 0;
      const modifiedAfterCreate: ParkingEntry[] = [];

      for (let i = 0; i < missing.length; i += 400) {
        const chunk = missing.slice(i, i + 400);
        const batch = writeBatch(db);
        for (const e of chunk) {
          const ref = doc(db, 'parking_entries', e.clientEntryId);
          batch.set(ref, {
            clientEntryId: e.clientEntryId,
            ticketNumber: e.ticketNumber,
            dailyTokenNumber: e.dailyTokenNumber,
            tokenDate: e.tokenDate,
            vehicleRegistration: normalizePlate(e.vehicleRegistration),
            vehicleType: e.vehicleType,
            parkingAmount: Number(e.parkingAmount),
            entryDatetime: e.entryDatetime,
            entryPktDate: e.entryPktDate,
            staffId: Math.max(0, Math.round(e.staffId)),
            staffName: e.staffName || 'Operator',
            operatorUid: firebaseUser.uid,
            deviceId: e.deviceId || 'web-terminal',
            syncStatus: e.syncStatus === 'reconciled' ? 'reconciled' : 'synced',
            isDeleted: false,
            editCount: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          if (e.isDeleted || Number(e.editCount || 0) > 0) {
            modifiedAfterCreate.push(e);
          }
          uploadedEntries++;
        }
        await batch.commit();
      }

      for (const e of modifiedAfterCreate) {
        await mirrorEntryUpdateToCloud(e);
      }

      return uploadedEntries;
    },
    [firebaseUser, cloudRole, mirrorEntryUpdateToCloud]
  );

  const syncRecordsToCloud = useCallback(
    async (params: { entries: ParkingEntry[]; settings: ParkingSettings; staff: StaffAccount[] }) => {
      if (!firebaseUser || cloudRole !== 'admin') {
        throw new Error('Admin Google Cloud authentication is required to run full cloud sync.');
      }
      setCloudSyncing(true);
      setCloudError(null);
      try {
        await saveCloudSettings(params.settings);
        const uploadedEntries = await backfillEntriesToCloud(params.entries);

        let uploadedStaff = 0;
        if (params.staff.length > 0) {
          const staffBatch = writeBatch(db);
          for (const s of params.staff.slice(0, 100)) {
            const key = `staff_${s.id}`;
            staffBatch.set(doc(db, 'staff_directory', key), {
              staffKey: key,
              staffId: s.id,
              username: s.username,
              fullName: s.fullName,
              department: s.department,
              isActive: Boolean(s.isActive),
              revoked: Boolean(s.revokedAt),
              updatedByUid: firebaseUser.uid,
              updatedAt: serverTimestamp(),
            });
            uploadedStaff++;
          }
          await staffBatch.commit();
        }

        return { uploadedEntries, updatedSettings: true, uploadedStaff };
      } catch (err) {
        setCloudError(err instanceof Error ? err.message : 'Cloud sync failed.');
        handleFirestoreError(err, OperationType.WRITE, 'parking_entries');
      } finally {
        setCloudSyncing(false);
      }
    },
    [firebaseUser, cloudRole, saveCloudSettings, backfillEntriesToCloud]
  );

  const authorizeOperator = useCallback(
    async (params: {
      uid: string;
      email: string;
      displayName: string;
      department: StaffDepartment;
      staffId: number;
    }) => {
      if (!firebaseUser || cloudRole !== 'admin') {
        throw new Error('Admin Google Cloud authentication required.');
      }
      const cleanUid = params.uid.trim();
      const path = `operators/${cleanUid}`;
      try {
        await setDoc(doc(db, 'operators', cleanUid), {
          uid: cleanUid,
          email: params.email.trim().toLowerCase(),
          displayName: params.displayName.trim(),
          role: 'staff',
          department: params.department,
          isActive: true,
          staffId: Math.max(0, Math.round(params.staffId)),
          createdByUid: firebaseUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [firebaseUser, cloudRole]
  );

  const toggleOperatorActive = useCallback(
    async (uid: string, isActive: boolean) => {
      if (!firebaseUser || cloudRole !== 'admin') return;
      const path = `operators/${uid}`;
      try {
        await updateDoc(doc(db, 'operators', uid), {
          isActive,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [firebaseUser, cloudRole]
  );

  const runDiagnostic = useCallback(async () => {
    return testFirestoreConnection();
  }, []);

  const cloudStatus: SyncHealthStatus = useMemo(() => {
    if (!browserOnline) return 'OFFLINE';
    if (cloudError) return 'SYNC ERROR';
    if (cloudSyncing) return 'SYNCHRONIZING';
    if (serverSseConnected || cloudRole === 'admin' || cloudRole === 'operator') return 'ONLINE';
    return 'ONLINE';
  }, [browserOnline, cloudError, cloudSyncing, serverSseConnected, cloudRole]);

  const value = useMemo<FirebaseSyncContextValue>(
    () => ({
      authReady,
      firebaseUser,
      cloudRole,
      operatorProfile,
      cloudStatus,
      cloudError,
      cloudEntries,
      cloudSettings,
      cloudOperators,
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
      saveCloudSettings,
      createCloudEntry,
      mirrorSyncedEntryToCloud,
      mirrorEntryUpdateToCloud,
      refreshHistoricalCloudEntries,
      backfillEntriesToCloud,
      syncRecordsToCloud,
      authorizeOperator,
      toggleOperatorActive,
      runDiagnostic,
    }),
    [
      authReady,
      firebaseUser,
      cloudRole,
      operatorProfile,
      cloudStatus,
      cloudError,
      cloudEntries,
      cloudSettings,
      cloudOperators,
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
      saveCloudSettings,
      createCloudEntry,
      mirrorSyncedEntryToCloud,
      mirrorEntryUpdateToCloud,
      refreshHistoricalCloudEntries,
      backfillEntriesToCloud,
      syncRecordsToCloud,
      authorizeOperator,
      toggleOperatorActive,
      runDiagnostic,
    ]
  );

  return <FirebaseSyncContext.Provider value={value}>{children}</FirebaseSyncContext.Provider>;
};

export function useFirebaseSync(): FirebaseSyncContextValue {
  const ctx = useContext(FirebaseSyncContext);
  if (!ctx) {
    throw new Error('useFirebaseSync must be used inside FirebaseProvider');
  }
  return ctx;
}

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthPortal } from './components/AuthPortal';
import { useOnlineStatus } from './hooks/usePWAInstall';
import {
  fetchCurrentUser,
  fetchOwnerRecords,
  fetchSettings,
  getAuthToken,
  reconcileCloudEntriesToServer,
  setAuthToken,
  setUnauthorizedHandler,
  syncPendingOfflineEntries,
} from './services/api';
import { FirebaseProvider, useFirebaseSync } from './services/firebaseSync';
import {
  cacheSettingsOffline,
  getCachedSettingsOffline,
  getOrCreateDeviceId,
  markCachedEntryDeletedOffline,
  purgeEntriesBeforeReset,
  upsertCachedEntryOffline,
} from './services/offlineStore';
import {
  reconnectRealtimeStreamNow,
  startRealtimeStream,
  stopRealtimeStream,
  subscribeRealtimeConnectionStatus,
  subscribeRealtimeEvents,
} from './services/realtime';
import type { AuthUser, ParkingSettings } from './types/parking';

const StaffPanel = lazy(() =>
  import('./components/StaffPanel').then((mod) => ({ default: mod.StaffPanel }))
);
const OwnerPanel = lazy(() =>
  import('./components/OwnerPanel').then((mod) => ({ default: mod.OwnerPanel }))
);

const DEFAULT_SETTINGS: ParkingSettings = {
  businessName: 'SHEIKH YASEEN TOWER',
  carRate: 100,
  motorcycleRate: 50,
  serviceStartTime: '07:00',
  serviceEndTime: '22:00',
  is24_7: true,
  currency: 'PKR',
  timezone: 'Asia/Karachi',
  printerPaperWidth: '80mm',
  printerMode: 'browser_auto',
  qzPrinterName: 'POS-80',
  receiptHeader: 'PARKING RECEIPT',
  receiptFooter: 'Thankyou For parking',
  receiptShowCharges: true,
  carTokenStart: 1,
  motorcycleTokenStart: 1,
  carTokenPrefix: 'C',
  motorcycleTokenPrefix: 'M',
  tokenResetDaily: true,
  updatedAt: new Date().toISOString(),
};

function AppShell({
  isOnline,
  onDataResetAt,
}: {
  isOnline: boolean;
  onDataResetAt: (resetAt: string | null) => void;
}) {
  const {
    cloudSettings,
    cloudEntries,
    cloudRole,
    mirrorSyncedEntryToCloud,
    mirrorEntryUpdateToCloud,
    backfillEntriesToCloud,
    saveCloudSettings,
  } = useFirebaseSync();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [restoringSession, setRestoringSession] = useState<boolean>(() => Boolean(getAuthToken()));
  const [settings, setSettings] = useState<ParkingSettings>(DEFAULT_SETTINGS);
  const reconciledCloudSigRef = useRef<Map<string, string>>(new Map());
  const backfilledSessionKeyRef = useRef<string | null>(null);
  const cloudSettingsRef = useRef(cloudSettings);
  cloudSettingsRef.current = cloudSettings;

  const mergedSettings = useMemo<ParkingSettings>(() => {
    if (!cloudSettings) return settings;
    const serverTs = settings.updatedAt ? Date.parse(settings.updatedAt) : 0;
    const cloudTs = cloudSettings.updatedAt ? Date.parse(cloudSettings.updatedAt) : 0;
    if (serverTs && cloudTs && serverTs > cloudTs) {
      return settings;
    }
    return {
      ...settings,
      ...cloudSettings,
    };
  }, [settings, cloudSettings]);

  const loadSettings = useCallback(async () => {
    const cachedPromise = getCachedSettingsOffline()
      .then((cached) => {
        if (cached) {
          setSettings((prev) => ({ ...prev, ...cached }));
        }
      })
      .catch(() => {});

    if (isOnline) {
      try {
        const res = await fetchSettings();
        setSettings((prev) => ({ ...prev, ...res.settings }));
        onDataResetAt(res.dataResetAt || null);
        if (res.dataResetAt) {
          void purgeEntriesBeforeReset(res.dataResetAt).catch(() => {});
        }
        void cacheSettingsOffline(res.settings).catch(() => {});
      } catch {
        // Keep cached settings if offline or server unreachable
      }
    }
    await cachedPromise;
  }, [isOnline, onDataResetAt]);

  useEffect(() => {
    void getOrCreateDeviceId().catch(() => {});
    void loadSettings();
  }, [loadSettings]);

  const handleLogout = useCallback(() => {
    stopRealtimeStream();
    setAuthToken(null);
    setUser(null);
    setIsOfflineSession(false);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(handleLogout);
    return () => setUnauthorizedHandler(null);
  }, [handleLogout]);

  // Restore saved session across refreshes on phone & desktop
  useEffect(() => {
    let active = true;
    const token = getAuthToken();
    if (!token || !isOnline) {
      setRestoringSession(false);
      return;
    }

    fetchCurrentUser()
      .then((res) => {
        if (!active) return;
        setUser(res.user);
        setIsOfflineSession(false);
      })
      .catch(() => {
        // 401 is cleared automatically by apiFetch; transient network errors keep token for retry
      })
      .finally(() => {
        if (active) setRestoringSession(false);
      });

    return () => {
      active = false;
    };
  }, [isOnline]);

  // Background sync for any pending offline entries whenever the device has internet
  useEffect(() => {
    if (!isOnline || user) return;
    void syncPendingOfflineEntries().catch(() => {});
  }, [isOnline, user]);

  // Live SSE stream for instant cross-device updates
  const hasLiveToken = Boolean(user && isOnline && !isOfflineSession && getAuthToken());
  useEffect(() => {
    if (!hasLiveToken) {
      stopRealtimeStream();
      return;
    }
    startRealtimeStream();

    const handleVisibleOrFocus = () => {
      if (document.visibilityState === 'visible') {
        reconnectRealtimeStreamNow();
        void loadSettings();
      }
    };

    window.addEventListener('focus', handleVisibleOrFocus);
    document.addEventListener('visibilitychange', handleVisibleOrFocus);

    return () => {
      window.removeEventListener('focus', handleVisibleOrFocus);
      document.removeEventListener('visibilitychange', handleVisibleOrFocus);
      stopRealtimeStream();
    };
  }, [hasLiveToken, loadSettings]);

  // Reconcile incoming Firestore cloudEntries (creates, edits, deletes) into centralized SQLite
  useEffect(() => {
    if (!user || !isOnline || isOfflineSession || !getAuthToken() || cloudEntries.length === 0) {
      return;
    }
    const buildSig = (e: (typeof cloudEntries)[number]) =>
      `${e.vehicleRegistration}|${e.vehicleType}|${e.parkingAmount}|${Boolean(e.isDeleted)}|${Number(e.editCount || 0)}`;
    const pendingToReconcile = cloudEntries.filter((e) => {
      const sig = buildSig(e);
      return reconciledCloudSigRef.current.get(e.clientEntryId) !== sig;
    });
    if (pendingToReconcile.length === 0) return;
    for (const e of pendingToReconcile) {
      reconciledCloudSigRef.current.set(e.clientEntryId, buildSig(e));
    }
    void reconcileCloudEntriesToServer(pendingToReconcile);
  }, [cloudEntries, user, isOnline, isOfflineSession]);

  // Ensure permanent SQLite history is automatically mirrored to Firestore when Admin Google Cloud is active
  useEffect(() => {
    if (user?.role !== 'owner' || cloudRole !== 'admin' || !isOnline || isOfflineSession || !getAuthToken()) {
      backfilledSessionKeyRef.current = null;
      return;
    }
    const key = `${user.id}:${cloudRole}`;
    if (backfilledSessionKeyRef.current === key) return;
    backfilledSessionKeyRef.current = key;

    fetchOwnerRecords({ includeDeleted: true, limit: 5000 })
      .then((res) => {
        if (res.records.length > 0) {
          return backfillEntriesToCloud(res.records);
        }
        return 0;
      })
      .catch(() => {
        backfilledSessionKeyRef.current = null;
      });
  }, [user?.id, user?.role, cloudRole, isOnline, isOfflineSession, backfillEntriesToCloud]);

  // Sync settings, live staff permissions, and mirror SSE entry changes to Firebase when connected
  useEffect(() => {
    return subscribeRealtimeEvents((evt) => {
      if (evt.type === 'data_cleared') {
        reconciledCloudSigRef.current.clear();
        if (evt.resetAt) {
          onDataResetAt(evt.resetAt);
          void purgeEntriesBeforeReset(evt.resetAt).catch(() => {});
        }
      } else if (evt.type === 'day_rollover') {
        void loadSettings();
      } else if (evt.type === 'settings_updated') {
        if (evt.settings) {
          setSettings((prev) => ({ ...prev, ...evt.settings }));
          void cacheSettingsOffline(evt.settings);
          if (cloudRole === 'admin') {
            const currentCloudTs = cloudSettingsRef.current?.updatedAt
              ? Date.parse(cloudSettingsRef.current.updatedAt)
              : 0;
            const nextTs = evt.settings.updatedAt ? Date.parse(evt.settings.updatedAt) : Date.now();
            if (!currentCloudTs || nextTs > currentCloudTs) {
              void saveCloudSettings(evt.settings).catch(() => {});
            }
          }
        } else {
          void loadSettings();
        }
      } else if (
        (evt.type === 'entry_created' || evt.type === 'entry_updated' || evt.type === 'entry_deleted') &&
        evt.entry
      ) {
        if (evt.type === 'entry_deleted') {
          void markCachedEntryDeletedOffline(evt.entry.clientEntryId).catch(() => {});
        } else if (evt.type === 'entry_updated') {
          void upsertCachedEntryOffline(evt.entry).catch(() => {});
        }
        if (cloudRole === 'admin' || cloudRole === 'operator') {
          const sig = `${evt.entry.vehicleRegistration}|${evt.entry.vehicleType}|${evt.entry.parkingAmount}|${Boolean(
            evt.entry.isDeleted
          )}|${Number(evt.entry.editCount || 0)}`;
          reconciledCloudSigRef.current.set(evt.entry.clientEntryId, sig);
          if (evt.type === 'entry_created') {
            void mirrorSyncedEntryToCloud(evt.entry).catch(() => {});
          } else {
            void mirrorEntryUpdateToCloud(evt.entry).catch(() => {});
          }
        }
      } else if (
        (evt.type === 'permissions_updated' || evt.type === 'staff_updated') &&
        user?.role === 'staff' &&
        !isOfflineSession &&
        (evt.staffId === undefined || evt.staffId === user.id)
      ) {
        void fetchCurrentUser()
          .then((res) => {
            setUser(res.user);
          })
          .catch(() => {
            // 401 handler automatically signs out deactivated or revoked accounts
          });
      }
    });
  }, [
    loadSettings,
    onDataResetAt,
    user?.id,
    user?.role,
    isOfflineSession,
    cloudRole,
    mirrorSyncedEntryToCloud,
    mirrorEntryUpdateToCloud,
    saveCloudSettings,
  ]);

  const handleAuthenticated = (authedUser: AuthUser, offlineSession: boolean) => {
    setUser(authedUser);
    setIsOfflineSession(offlineSession);
    void loadSettings();
  };

  const handleSessionUpgraded = useCallback((authedUser: AuthUser) => {
    setUser(authedUser);
    setIsOfflineSession(false);
  }, []);

  const handleSettingsUpdated = async (next: ParkingSettings) => {
    setSettings((prev) => ({ ...prev, ...next }));
    await cacheSettingsOffline(next);
  };

  if (restoringSession) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center text-sm font-semibold text-[#0B192C]">
        Connecting to Sheikh Yaseen Tower Parking...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthPortal
        settings={mergedSettings}
        isOnline={isOnline}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  if (user.role === 'owner') {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center text-sm font-semibold text-[#0B192C]">
            Loading Owner Administration Console...
          </div>
        }
      >
        <OwnerPanel
          user={user}
          settings={mergedSettings}
          onSettingsUpdated={handleSettingsUpdated}
          onUserUpdated={setUser}
          onLogout={handleLogout}
        />
      </Suspense>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center text-sm font-semibold text-[#0B192C]">
          Loading Staff Parking Panel...
        </div>
      }
    >
      <StaffPanel
        user={user}
        settings={mergedSettings}
        isOnline={isOnline}
        isOfflineSession={isOfflineSession}
        onSessionUpgraded={handleSessionUpgraded}
        onLogout={handleLogout}
      />
    </Suspense>
  );
}

export default function App() {
  const isOnline = useOnlineStatus();
  const [serverSseConnected, setServerSseConnected] = useState(false);
  const [dataResetAt, setDataResetAt] = useState<string | null>(null);

  useEffect(() => {
    return subscribeRealtimeConnectionStatus(setServerSseConnected);
  }, []);

  return (
    <FirebaseProvider
      browserOnline={isOnline}
      serverSseConnected={serverSseConnected}
      dataResetAt={dataResetAt}
    >
      <AppShell isOnline={isOnline} onDataResetAt={setDataResetAt} />
    </FirebaseProvider>
  );
}

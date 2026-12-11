import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { AuthPortal } from './components/AuthPortal';
import { StaffPanel } from './components/StaffPanel';
import { useOnlineStatus } from './hooks/usePWAInstall';

const OwnerPanel = lazy(() =>
  import('./components/OwnerPanel').then((mod) => ({ default: mod.OwnerPanel }))
);
import {
  fetchCurrentUser,
  fetchSettings,
  getAuthToken,
  setAuthToken,
  setUnauthorizedHandler,
  syncPendingOfflineEntries,
} from './services/api';
import { cacheSettingsOffline, getCachedSettingsOffline } from './services/offlineStore';
import {
  reconnectRealtimeStreamNow,
  startRealtimeStream,
  stopRealtimeStream,
  subscribeRealtimeEvents,
} from './services/realtime';
import type { AuthUser, ParkingSettings } from './types/parking';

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
  updatedAt: new Date().toISOString(),
};

export default function App() {
  const isOnline = useOnlineStatus();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [restoringSession, setRestoringSession] = useState<boolean>(() => Boolean(getAuthToken()));
  const [settings, setSettings] = useState<ParkingSettings>(DEFAULT_SETTINGS);

  const loadSettings = useCallback(async () => {
    const cached = await getCachedSettingsOffline();
    if (cached) {
      setSettings(cached);
    }
    if (isOnline) {
      try {
        const res = await fetchSettings();
        setSettings(res.settings);
        await cacheSettingsOffline(res.settings);
      } catch {
        // Keep cached settings if offline or server unreachable
      }
    }
  }, [isOnline]);

  useEffect(() => {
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

  // Sync settings & live staff permissions pushed from Owner on any other device
  useEffect(() => {
    return subscribeRealtimeEvents((evt) => {
      if (evt.type === 'settings_updated') {
        if (evt.settings) {
          setSettings(evt.settings);
          void cacheSettingsOffline(evt.settings);
        } else {
          void loadSettings();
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
  }, [loadSettings, user?.id, user?.role, isOfflineSession]);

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
    setSettings(next);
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
        settings={settings}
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
          settings={settings}
          onSettingsUpdated={handleSettingsUpdated}
          onUserUpdated={setUser}
          onLogout={handleLogout}
        />
      </Suspense>
    );
  }

  return (
    <StaffPanel
      user={user}
      settings={settings}
      isOnline={isOnline}
      isOfflineSession={isOfflineSession}
      onSessionUpgraded={handleSessionUpgraded}
      onLogout={handleLogout}
    />
  );
}

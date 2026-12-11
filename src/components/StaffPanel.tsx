import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bike,
  Car,
  Clock,
  Edit3,
  History,
  Lock,
  LogOut,
  PlusCircle,
  RefreshCw,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  AuthUser,
  EntryModificationRecord,
  ParkingEntry,
  ParkingSettings,
  StaffDepartment,
} from '../types/parking';
import {
  deleteStaffEntry,
  editStaffEntry,
  fetchStaffEntryHistory,
  fetchStaffSummary,
  getAuthToken,
  refreshDeviceSession,
  syncPendingOfflineEntries,
  undoStaffEntryEdit,
} from '../services/api';
import {
  clearSyncedOfflineCache,
  getOfflineTodaySummary,
  getPendingOfflineEntries,
  resetTokenWatermarkIfServerEmpty,
  saveCachedEntriesFromServer,
  syncTokenWatermarkOffline,
} from '../services/offlineStore';
import { subscribeRealtimeEvents } from '../services/realtime';
import { formatPkr, formatPktShortTime, formatServiceTimings } from '../utils/pktTime';
import { PktClock } from './PktClock';
import { PWAInstallButton } from './PWAInstallButton';
import { VehicleEntryScreen } from './VehicleEntryScreen';
import { EntryModHistoryModal } from './staff/EntryModHistoryModal';
import { StaffHistoryView } from './staff/StaffHistoryView';
import { StaffReportsView } from './staff/StaffReportsView';
import { StaffActivityView } from './staff/StaffActivityView';
import { StaffTeamView } from './staff/StaffTeamView';

interface StaffPanelProps {
  user: AuthUser;
  settings: ParkingSettings;
  isOnline: boolean;
  isOfflineSession: boolean;
  onSessionUpgraded: (user: AuthUser) => void;
  onLogout: () => void;
}

type StaffView = 'dashboard' | 'entry' | 'history' | 'reports' | 'activity' | 'team';

export const StaffPanel: React.FC<StaffPanelProps> = ({
  user,
  settings,
  isOnline,
  isOfflineSession,
  onSessionUpgraded,
  onLogout,
}) => {
  const dept: StaffDepartment = user.department === 'motorcycle' ? 'motorcycle' : 'car';
  const isCar = dept === 'car';
  const deptLabel = isCar ? 'Car' : 'Motorcycle';
  const perms = user.permissions;

  const canViewDashboard = perms.viewDashboard;
  const canAddEntry = perms.addEntry;
  const canViewHistory = perms.viewHistory;
  const canViewAnyReport =
    perms.viewDailyReports ||
    perms.viewWeeklyReports ||
    perms.viewMonthlyReports ||
    perms.viewAnnualReports;
  const canViewFinancial = perms.viewFinancialReports;
  const canViewActivity = perms.viewStaffActivityLogs;
  const canManageTeam = perms.manageOtherStaff;
  const canModifyEntries = perms.editEntry || perms.undoEditEntry || perms.deleteEntry;

  const allowedTabs = useMemo<Array<{ id: StaffView; label: string; icon: React.ReactNode }>>(() => {
    const tabs: Array<{ id: StaffView; label: string; icon: React.ReactNode }> = [];
    if (canViewDashboard) {
      tabs.push({ id: 'dashboard', label: 'Dashboard', icon: null });
    }
    if (canAddEntry) {
      tabs.push({
        id: 'entry',
        label: `${deptLabel} Entry`,
        icon: <PlusCircle className="w-3.5 h-3.5" />,
      });
    }
    if (canViewHistory) {
      tabs.push({
        id: 'history',
        label: 'History',
        icon: <History className="w-3.5 h-3.5" />,
      });
    }
    if (canViewAnyReport) {
      tabs.push({
        id: 'reports',
        label: 'Reports',
        icon: <BarChart3 className="w-3.5 h-3.5" />,
      });
    }
    if (canViewActivity) {
      tabs.push({
        id: 'activity',
        label: 'Activity Logs',
        icon: <Activity className="w-3.5 h-3.5" />,
      });
    }
    if (canManageTeam) {
      tabs.push({
        id: 'team',
        label: 'Staff Team',
        icon: <Users className="w-3.5 h-3.5" />,
      });
    }
    return tabs;
  }, [
    canViewDashboard,
    canAddEntry,
    canViewHistory,
    canViewAnyReport,
    canViewActivity,
    canManageTeam,
    deptLabel,
  ]);

  const [view, setView] = useState<StaffView>(() => allowedTabs[0]?.id || 'dashboard');
  const [deptCount, setDeptCount] = useState(0);
  const [deptRevenue, setDeptRevenue] = useState(0);
  const [lastAssignedToken, setLastAssignedToken] = useState(0);
  const [recentEntries, setRecentEntries] = useState<ParkingEntry[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Quick Entry Edit / History Modal on Dashboard
  const [activeEntry, setActiveEntry] = useState<ParkingEntry | null>(null);
  const [entryHistory, setEntryHistory] = useState<EntryModificationRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const syncingRef = useRef(false);
  const syncMsgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep active tab synced whenever Owner updates permissions live
  useEffect(() => {
    if (allowedTabs.length > 0 && !allowedTabs.some((t) => t.id === view)) {
      setView(allowedTabs[0].id);
    }
  }, [allowedTabs, view]);

  useEffect(() => {
    return () => {
      if (syncMsgTimerRef.current) {
        clearTimeout(syncMsgTimerRef.current);
      }
    };
  }, []);

  const refreshData = useCallback(async () => {
    const offlineSummary = await getOfflineTodaySummary(dept);
    setPendingCount(offlineSummary.pendingCount);

    if ((canViewDashboard || canAddEntry) && isOnline && (!isOfflineSession || Boolean(getAuthToken()))) {
      try {
        const res = await fetchStaffSummary();
        await saveCachedEntriesFromServer(res.recentEntries);

        const pending = await getPendingOfflineEntries();
        const todayPending = pending.filter(
          (p) => p.entryPktDate === res.pktDate && p.vehicleType === dept
        );
        if (res.lastAssignedToken === 0 && todayPending.length === 0) {
          await resetTokenWatermarkIfServerEmpty(res.pktDate);
        } else {
          await syncTokenWatermarkOffline(res.pktDate, res.lastAssignedToken);
        }

        const serverDeptCount = isCar ? res.carCount : res.motorcycleCount;
        const serverDeptRev = isCar ? res.carRevenue : res.motorcycleRevenue;
        const pendingRev = todayPending.reduce((s, e) => s + Number(e.parkingAmount || 0), 0);
        const pendingMaxToken = todayPending.reduce((m, e) => Math.max(m, e.dailyTokenNumber), 0);

        const merged = [...todayPending, ...res.recentEntries]
          .filter((e) => e.vehicleType === dept)
          .sort((a, b) => b.entryDatetime.localeCompare(a.entryDatetime))
          .slice(0, 25);

        setDeptCount(serverDeptCount + todayPending.length);
        setDeptRevenue((res.financialAllowed ? serverDeptRev : 0) + (canViewFinancial ? pendingRev : 0));
        setLastAssignedToken(Math.max(res.lastAssignedToken, pendingMaxToken));
        setRecentEntries(merged);
        return;
      } catch {
        // Fallback to department-scoped local IndexedDB summary
      }
    }

    const offCount = isCar ? offlineSummary.carCount : offlineSummary.motorcycleCount;
    const offRev = isCar ? offlineSummary.carRevenue : offlineSummary.motorcycleRevenue;
    setDeptCount(offCount);
    setDeptRevenue(canViewFinancial ? offRev : 0);
    setLastAssignedToken(offlineSummary.recentEntries[0]?.dailyTokenNumber || offCount);
    setRecentEntries(offlineSummary.recentEntries.filter((e) => e.vehicleType === dept));
  }, [dept, isCar, canViewDashboard, canAddEntry, canViewFinancial, isOnline, isOfflineSession]);

  const handleSync = useCallback(async () => {
    if (!isOnline || syncingRef.current) return;
    syncingRef.current = true;
    try {
      if (isOfflineSession || !getAuthToken()) {
        const refreshed = await refreshDeviceSession();
        if (refreshed) {
          onSessionUpgraded(refreshed.user);
        }
      }

      const pending = await getPendingOfflineEntries();
      if (pending.length === 0) {
        setPendingCount(0);
        await refreshData();
        return;
      }

      setSyncing(true);
      const result = await syncPendingOfflineEntries();
      setPendingCount(result.remainingCount);
      if (result.syncedCount > 0 || result.reconciledCount > 0) {
        const msg =
          result.reconciledCount > 0
            ? `Synced ${result.syncedCount + result.reconciledCount} offline entries (${result.reconciledCount} token numbers reconciled).`
            : `Synced ${result.syncedCount} offline entries to server.`;
        setSyncMessage(msg);
        if (syncMsgTimerRef.current) clearTimeout(syncMsgTimerRef.current);
        syncMsgTimerRef.current = setTimeout(() => setSyncMessage(null), 5000);
      }
      await refreshData();
    } catch {
      // Keep pending entries safe in IndexedDB for next sync attempt
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [isOnline, isOfflineSession, onSessionUpgraded, refreshData]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  useEffect(() => {
    if (isOnline) {
      void handleSync();
    }
  }, [isOnline, handleSync]);

  useEffect(() => {
    return subscribeRealtimeEvents((evt) => {
      if (evt.type === 'data_cleared') {
        void clearSyncedOfflineCache().then(() => refreshData());
      } else if (
        evt.type === 'entry_created' ||
        evt.type === 'entry_updated' ||
        evt.type === 'entry_deleted' ||
        evt.type === 'entries_synced' ||
        evt.type === 'permissions_updated'
      ) {
        void refreshData();
      }
    });
  }, [refreshData]);

  useEffect(() => {
    if (!isOnline) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void handleSync();
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshData();
      }
    }, 15000);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(interval);
    };
  }, [isOnline, handleSync, refreshData]);

  const handleEntryCreated = (entry: ParkingEntry) => {
    if (entry.vehicleType !== dept) return;
    setDeptCount((c) => c + 1);
    if (canViewFinancial) {
      setDeptRevenue((r) => r + Number(entry.parkingAmount || 0));
    }
    setLastAssignedToken((prev) => Math.max(prev, entry.dailyTokenNumber));
    setRecentEntries((prev) => [entry, ...prev].slice(0, 25));
    if (entry.syncStatus === 'pending_offline') {
      setPendingCount((p) => p + 1);
    }
  };

  const openManageEntry = async (entry: ParkingEntry) => {
    setActiveEntry(entry);
    setEntryHistory([]);
    if (!entry.id) return;
    setLoadingHistory(true);
    try {
      const res = await fetchStaffEntryHistory(entry.id);
      setEntryHistory(res.history);
    } catch {
      // ignore if offline
    } finally {
      setLoadingHistory(false);
    }
  };

  const deptRate = isCar ? settings.carRate : settings.motorcycleRate;

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      {/* Staff Top Navigation Bar */}
      <header className="bg-[#0B192C] text-white border-b border-[#C89B3C]/25 sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-6 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-5 min-w-0">
            <button
              type="button"
              onClick={() => allowedTabs[0] && setView(allowedTabs[0].id)}
              className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span className="font-display font-bold text-base sm:text-lg tracking-tight">
                SHEIKH YASEEN TOWER
              </span>
              <span className="hidden sm:inline-block text-[11px] font-mono uppercase tracking-wider px-2 py-0.5 rounded border border-[#C89B3C]/40 bg-[#C89B3C]/10 text-[#E8C56E]">
                {deptLabel} Panel
              </span>
            </button>

            <nav className="hidden lg:flex items-center gap-4 text-xs font-medium text-slate-300">
              {allowedTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setView(tab.id)}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
                    view === tab.id
                      ? 'text-[#E8C56E] border-b-2 border-[#E8C56E]'
                      : 'hover:text-white'
                  }`}
                >
                  {tab.icon}
                  {tab.label}
                </button>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {pendingCount > 0 && (
              <button
                type="button"
                onClick={() => void handleSync()}
                disabled={!isOnline || syncing}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#C89B3C] px-3 py-1.5 text-xs font-bold text-[#0B192C] hover:bg-[#D9AD4E] disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing...' : `Sync (${pendingCount})`}
              </button>
            )}

            <div
              className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md border whitespace-nowrap shrink-0 ${
                isOnline
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
              }`}
            >
              {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              <span>{isOnline ? 'Online' : 'Offline'}</span>
            </div>

            <PWAInstallButton variant="dark" />

            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>

        {/* Mobile / Tablet Navigation Bar */}
        {allowedTabs.length > 0 && (
          <div className="lg:hidden border-t border-white/10 px-6 py-2 flex items-center gap-3 overflow-x-auto text-xs font-medium text-slate-300">
            {allowedTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setView(tab.id)}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 px-2.5 py-1 rounded-md cursor-pointer ${
                  view === tab.id ? 'bg-[#C89B3C] text-[#0B192C] font-bold' : 'hover:text-white'
                }`}
              >
                {tab.icon}
                {tab.label}
              </button>
            ))}
          </div>
        )}
      </header>

      {syncMessage && (
        <div className="bg-emerald-700 text-white text-xs font-medium py-2 px-6 text-center">
          {syncMessage}
        </div>
      )}

      {allowedTabs.length === 0 ? (
        <main className="max-w-2xl w-full mx-auto px-6 py-16">
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-4">
            <div className="w-12 h-12 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center mx-auto">
              <Lock className="w-6 h-6 text-amber-700" />
            </div>
            <h1 className="text-xl font-bold text-[#0B192C]">No Active Permissions Enabled</h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Signed in as <strong>{user.fullName}</strong> ({deptLabel} Management Panel). All operational
              permissions default to OFF for new staff accounts. Contact the Owner / Admin to enable your required
              permissions — changes apply live.
            </p>
          </div>
        </main>
      ) : view === 'entry' && canAddEntry ? (
        <VehicleEntryScreen
          vehicleType={dept}
          user={user}
          settings={settings}
          isOnline={isOnline}
          todayTypeCount={deptCount}
          lastAssignedToken={lastAssignedToken}
          recentEntries={recentEntries}
          onBack={() =>
            canViewDashboard
              ? setView('dashboard')
              : allowedTabs[0] && setView(allowedTabs[0].id)
          }
          onEntryCreated={handleEntryCreated}
          onTriggerBackgroundSync={handleSync}
        />
      ) : view === 'history' && canViewHistory ? (
        <StaffHistoryView user={user} settings={settings} />
      ) : view === 'reports' && canViewAnyReport ? (
        <StaffReportsView user={user} />
      ) : view === 'activity' && canViewActivity ? (
        <StaffActivityView user={user} />
      ) : view === 'team' && canManageTeam ? (
        <StaffTeamView user={user} />
      ) : (
        <main className="max-w-6xl w-full mx-auto px-6 py-8 space-y-8">
          {/* Staff Welcome & Live PKT Clock Bar */}
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-[#B5892E]">
                {deptLabel} Management Console · {user.fullName}
              </div>
              <h1 className="text-3xl font-bold text-[#0B192C] mt-1">
                {deptLabel} Operations Dashboard
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-sm text-slate-600 bg-white border border-slate-200 rounded-xl px-4 py-3">
              <div className="flex items-center gap-2 font-mono tabular-nums font-semibold text-[#0B192C]">
                <Clock className="w-4 h-4 text-[#B5892E]" />
                <PktClock />
              </div>
              <span className="text-slate-300" aria-hidden="true">|</span>
              <span className="text-xs font-semibold text-slate-600">
                {formatServiceTimings(settings.serviceStartTime, settings.serviceEndTime, settings.is24_7)}
              </span>
            </div>
          </div>

          {/* Assigned Department Launch Card + Summary KPI Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {canAddEntry ? (
              <button
                type="button"
                onClick={() => setView('entry')}
                className="lg:col-span-6 group text-left bg-[#0B192C] hover:bg-[#11243E] text-white rounded-xl p-7 border border-[#C89B3C]/40 transition-colors cursor-pointer flex flex-col justify-between"
              >
                <div className="flex items-center justify-between">
                  <div className="w-12 h-12 rounded-xl bg-[#C89B3C]/15 border border-[#C89B3C]/40 flex items-center justify-center">
                    {isCar ? (
                      <Car className="w-6 h-6 text-[#E8C56E]" />
                    ) : (
                      <Bike className="w-6 h-6 text-[#E8C56E]" />
                    )}
                  </div>
                  {canViewFinancial && (
                    <span className="font-mono text-lg font-bold text-[#E8C56E] tabular-nums">
                      {formatPkr(deptRate)}
                    </span>
                  )}
                </div>
                <div className="mt-5">
                  <h2 className="text-2xl font-bold">{deptLabel} Parking Entry</h2>
                  <p className="text-sm text-slate-300 mt-1">
                    Open single-step {deptLabel.toLowerCase()} entry screen. Type registration number and press ENTER.
                  </p>
                </div>
                <div className="mt-5 text-xs font-semibold text-[#E8C56E] group-hover:translate-x-1 transition-transform">
                  Open {deptLabel} Entry Terminal &rarr;
                </div>
              </button>
            ) : (
              <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-7 flex flex-col justify-center">
                <div className="flex items-center gap-2 text-sm font-bold text-[#0B192C]">
                  <Lock className="w-4 h-4 text-amber-700" />
                  <span>{deptLabel} Entry Creation Locked</span>
                </div>
                <p className="text-xs text-slate-500 mt-2">
                  Your account has Dashboard view access without &ldquo;Add Parking Entry&rdquo; permission.
                  Contact the Owner to enable gate entry if needed.
                </p>
              </div>
            )}

            <div className={`lg:col-span-6 grid grid-cols-1 ${canViewFinancial ? 'sm:grid-cols-2' : ''} gap-5`}>
              <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
                <div className="text-xs font-semibold text-slate-500">Today&apos;s {deptLabel}s Entered</div>
                <div className="text-4xl font-extrabold text-[#0B192C] font-mono tabular-nums my-3">
                  {deptCount}
                </div>
                <div className="text-xs text-slate-500">
                  Latest Token: <strong className="font-mono text-[#0B192C]">#{lastAssignedToken}</strong>
                </div>
              </div>

              {canViewFinancial && (
                <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
                  <div className="text-xs font-semibold text-slate-500">Today&apos;s {deptLabel} Collection</div>
                  <div className="text-3xl font-extrabold text-[#B5892E] font-mono tabular-nums my-3">
                    {formatPkr(deptRevenue)}
                  </div>
                  <div className="text-xs text-slate-500">Rate: {formatPkr(deptRate)} per entry</div>
                </div>
              )}
            </div>
          </div>

          {/* Recent Department Entries Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-base font-bold text-[#0B192C]">Recent {deptLabel} Entries Today</h2>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                Latest Token: #{lastAssignedToken}
              </span>
            </div>
            {recentEntries.length === 0 ? (
              <div className="px-6 py-10 text-center text-sm text-slate-500">
                No {deptLabel.toLowerCase()}s entered today yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                    <tr>
                      <th className="text-left font-semibold px-5 py-3">Token No.</th>
                      <th className="text-left font-semibold px-5 py-3">Ticket No.</th>
                      <th className="text-left font-semibold px-5 py-3">Vehicle No.</th>
                      {canViewFinancial && <th className="text-right font-semibold px-5 py-3">Amount</th>}
                      <th className="text-left font-semibold px-5 py-3">Staff</th>
                      <th className="text-right font-semibold px-5 py-3">Entry Time</th>
                      <th className="text-right font-semibold px-5 py-3">Sync</th>
                      {(canModifyEntries || canViewHistory) && (
                        <th className="text-right font-semibold px-5 py-3">Action</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {recentEntries.map((entry) => (
                      <tr key={entry.clientEntryId} className="hover:bg-slate-50">
                        <td className="px-5 py-3 font-mono font-bold text-[#0B192C] tabular-nums">
                          #{entry.dailyTokenNumber}
                        </td>
                        <td className="px-5 py-3 font-mono text-xs text-slate-600">{entry.ticketNumber}</td>
                        <td className="px-5 py-3 font-mono font-bold text-[#0B192C]">
                          {entry.vehicleRegistration}
                        </td>
                        {canViewFinancial && (
                          <td className="px-5 py-3 text-right font-mono tabular-nums text-[#0B192C]">
                            {formatPkr(entry.parkingAmount)}
                          </td>
                        )}
                        <td className="px-5 py-3 text-slate-600">{entry.staffName}</td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums text-slate-500 text-xs">
                          {formatPktShortTime(entry.entryDatetime)}
                        </td>
                        <td className="px-5 py-3 text-right text-xs font-medium">
                          {entry.syncStatus === 'pending_offline' ? (
                            <span className="text-amber-700">Pending</span>
                          ) : entry.syncStatus === 'reconciled' ? (
                            <span className="text-blue-700">Reconciled</span>
                          ) : (
                            <span className="text-emerald-700">Synced</span>
                          )}
                        </td>
                        {(canModifyEntries || canViewHistory) && (
                          <td className="px-5 py-3 text-right">
                            {entry.id ? (
                              <button
                                type="button"
                                onClick={() => void openManageEntry(entry)}
                                className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                                {canModifyEntries ? 'Manage' : 'Trail'}
                              </button>
                            ) : (
                              <span className="text-xs text-slate-400">Offline</span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </main>
      )}

      {activeEntry && activeEntry.id && (
        <EntryModHistoryModal
          entry={activeEntry}
          isOwner={false}
          canEdit={perms.editEntry}
          canUndo={perms.undoEditEntry}
          canDelete={perms.deleteEntry}
          showFinancial={canViewFinancial}
          history={entryHistory}
          loadingHistory={loadingHistory}
          onClose={() => setActiveEntry(null)}
          onEdit={async (payload) => {
            await editStaffEntry(activeEntry.id!, {
              vehicleRegistration: payload.vehicleRegistration,
              reason: payload.reason,
            });
            await refreshData();
          }}
          onUndo={async (reason) => {
            await undoStaffEntryEdit(activeEntry.id!, reason);
            await refreshData();
          }}
          onDelete={async (reason) => {
            await deleteStaffEntry(activeEntry.id!, reason);
            await refreshData();
          }}
        />
      )}
    </div>
  );
};

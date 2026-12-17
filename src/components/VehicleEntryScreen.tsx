import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bike,
  Car,
  CheckCircle2,
  Cloud,
  Printer,
  RefreshCw,
  Usb,
  Wifi,
  WifiOff,
} from 'lucide-react';
import carGateIllustration from '../assets/images/car_inward_gate_1797077453881.jpg';
import motoGateIllustration from '../assets/images/motorcycle_inward_gate_1797077453725.jpg';
import type { AuthUser, ParkingEntry, ParkingSettings, VehicleType } from '../types/parking';
import { createOnlineEntry, getAuthToken } from '../services/api';
import { useFirebaseSync } from '../services/firebaseSync';
import {
  getOrCreateDeviceId,
  saveCachedEntriesFromServer,
  syncTokenWatermarkOffline,
} from '../services/offlineStore';
import {
  checkPrinterStatus,
  connectWebSerialPrinter,
  isPrintLocked,
  isWebSerialConnected,
  subscribeSerialStatus,
  triggerReceiptPrint,
} from '../services/printerService';
import { subscribeRealtimeEvents } from '../services/realtime';
import {
  formatPkr,
  formatPktDate,
  formatPktShortTime,
  getPktDateStr,
  normalizePlate,
} from '../utils/pktTime';
import { PktClock } from './PktClock';
import { ThermalReceipt } from './ThermalReceipt';

interface VehicleEntryScreenProps {
  vehicleType: VehicleType;
  user: AuthUser;
  settings: ParkingSettings;
  isOnline: boolean;
  todayTypeCount: number;
  lastAssignedToken: number;
  recentEntries: ParkingEntry[];
  onBack: () => void;
  onEntryCreated: (entry: ParkingEntry) => void;
  onTriggerBackgroundSync?: () => void;
  onSwitchVehicleType?: (next: VehicleType) => void;
}

export const VehicleEntryScreen: React.FC<VehicleEntryScreenProps> = ({
  vehicleType,
  user,
  settings,
  isOnline,
  todayTypeCount,
  lastAssignedToken,
  recentEntries,
  onBack,
  onEntryCreated,
  onSwitchVehicleType,
}) => {
  const {
    cloudStatus,
    cloudRole,
    carCounterValue,
    motorcycleCounterValue,
    mirrorSyncedEntryToCloud,
    createCloudEntry,
  } = useFirebaseSync();

  const [plateInput, setPlateInput] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [reprintingId, setReprintingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [printErrorMsg, setPrintErrorMsg] = useState('');
  const [cloudMirrorWarning, setCloudMirrorWarning] = useState('');
  const [lastFeedback, setLastFeedback] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<ParkingEntry | null>(
    () => recentEntries.find((e) => e.vehicleType === vehicleType) || null
  );
  const [currentPktDate, setCurrentPktDate] = useState<string>(() => formatPktDate(new Date()));
  const lastPktKeyRef = useRef<string>(getPktDateStr());

  const [serialConnected, setSerialConnected] = useState(() => isWebSerialConnected());
  const [printerStatus, setPrinterStatus] = useState<{ ready: boolean; statusText: string }>({
    ready: settings.printerMode === 'browser_auto' || settings.printerMode === 'preview_only',
    statusText:
      settings.printerMode === 'browser_auto'
        ? 'Chrome Kiosk Mode Ready (--kiosk-printing required)'
        : settings.printerMode === 'preview_only'
        ? 'Printing Disabled (Preview Only Mode)'
        : 'Checking direct printer connection...',
  });

  const inputRef = useRef<HTMLInputElement | null>(null);
  const isSubmittingRef = useRef(false);
  const lastSubmittedRef = useRef<{ plate: string; at: number } | null>(null);
  const cachedDeviceIdRef = useRef<string | null>(null);

  useEffect(() => {
    void getOrCreateDeviceId()
      .then((id) => {
        cachedDeviceIdRef.current = id;
      })
      .catch(() => {});
  }, []);

  const canAddEntry = user.role === 'owner' || user.permissions.addEntry;
  const canPrintReceipts = user.role === 'owner' || user.permissions.printReceipts;
  const canViewFinancial = user.role === 'owner' || user.permissions.viewFinancialReports;

  const isCar = vehicleType === 'car';
  const rate = isCar ? settings.carRate : settings.motorcycleRate;
  const tokenStart = isCar
    ? Math.max(1, Number(settings.carTokenStart || 1))
    : Math.max(1, Number(settings.motorcycleTokenStart || 1));
  const cloudCounter = isCar ? carCounterValue : motorcycleCounterValue;
  const effectiveLastToken = Math.max(lastAssignedToken, cloudCounter);
  const nextTokenNumber =
    effectiveLastToken === 0 ? tokenStart : Math.max(effectiveLastToken + 1, tokenStart);

  useEffect(() => {
    setLastReceipt(recentEntries.find((e) => e.vehicleType === vehicleType) || null);
  }, [vehicleType, recentEntries]);

  useEffect(() => {
    const syncDate = () => {
      const nextKey = getPktDateStr();
      if (nextKey !== lastPktKeyRef.current) {
        lastPktKeyRef.current = nextKey;
        lastSubmittedRef.current = null;
        setCurrentPktDate(formatPktDate(new Date()));
      }
    };
    const unsub = subscribeRealtimeEvents((evt) => {
      if (evt.type === 'day_rollover') {
        syncDate();
        setCurrentPktDate(formatPktDate(new Date()));
      }
    });
    const timer = setInterval(syncDate, 5000);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    setErrorMsg('');
    setPrintErrorMsg('');
    setLastFeedback(null);
  }, [vehicleType]);

  const refreshPrinterStatus = useCallback(async () => {
    const status = await checkPrinterStatus(settings);
    setPrinterStatus({ ready: status.ready, statusText: status.statusText });
  }, [settings]);

  // Keep cursor focused on vehicle registration input so gate staff is always ready for next vehicle
  useEffect(() => {
    if (canAddEntry) {
      inputRef.current?.focus();
    }
  }, [vehicleType, canAddEntry]);

  // Probe live printer connectivity and listen for USB WebSerial disconnects
  useEffect(() => {
    void refreshPrinterStatus();
    const unsubscribe = subscribeSerialStatus((connected) => {
      setSerialConnected(connected);
      if (settings.printerMode === 'web_serial' || settings.printerMode === 'local_bridge') {
        void refreshPrinterStatus();
      }
    });
    return unsubscribe;
  }, [refreshPrinterStatus, settings.printerMode]);

  const submitVehicleEntry = useCallback(async () => {
    if (!canAddEntry) {
      setErrorMsg('Permission denied: Adding parking entries is not enabled for your account.');
      return;
    }

    if (isSubmittingRef.current || isPrintLocked()) {
      return;
    }

    const cleanPlate = normalizePlate(plateInput);
    if (!cleanPlate || cleanPlate.length < 2) {
      setErrorMsg('Type the vehicle registration number and press ENTER.');
      inputRef.current?.focus();
      return;
    }
    if (!/^[A-Z0-9\-\s]{2,24}$/.test(cleanPlate)) {
      setErrorMsg('Use letters, numbers, spaces, or hyphens (2–24 characters).');
      inputRef.current?.focus();
      return;
    }

    // Immediate client-side anti-duplicate guard for rapid double ENTER
    const nowMs = Date.now();
    if (
      lastSubmittedRef.current &&
      lastSubmittedRef.current.plate === cleanPlate &&
      nowMs - lastSubmittedRef.current.at < 2500
    ) {
      setPlateInput('');
      setErrorMsg('');
      inputRef.current?.focus();
      return;
    }

    if (!isOnline) {
      setErrorMsg(
        'Cannot save entry: No internet connection. Connect to the internet to save to the centralized cloud database.'
      );
      inputRef.current?.focus();
      return;
    }

    isSubmittingRef.current = true;
    setIsProcessing(true);
    setErrorMsg('');
    setPrintErrorMsg('');
    setCloudMirrorWarning('');

    try {
      const deviceId = cachedDeviceIdRef.current || (await getOrCreateDeviceId());
      cachedDeviceIdRef.current = deviceId;
      const clientEntryId = crypto.randomUUID();
      let savedEntry: ParkingEntry | null = null;
      let duplicatePrevented = false;

      if (getAuthToken()) {
        try {
          const res = await createOnlineEntry({
            vehicleRegistration: cleanPlate,
            vehicleType,
            clientEntryId,
            deviceId,
          });
          savedEntry = res.entry;
          duplicatePrevented = res.duplicatePrevented;

          // Update local cache & mirror to Firebase Firestore if connected
          void saveCachedEntriesFromServer([savedEntry]).catch(() => {});
          void syncTokenWatermarkOffline(
            savedEntry.tokenDate,
            savedEntry.dailyTokenNumber,
            savedEntry.vehicleType
          ).catch(() => {});

          if (cloudRole === 'admin' || cloudRole === 'operator') {
            void mirrorSyncedEntryToCloud(savedEntry).catch((cloudErr) => {
              setCloudMirrorWarning(
                cloudErr instanceof Error
                  ? `Saved to main server, but Firebase cloud sync failed: ${cloudErr.message}`
                  : 'Saved to main server, but Firebase cloud sync failed. Check internet connection.'
              );
            });
          }
        } catch (err) {
          if (err instanceof TypeError) {
            // Backend network unreachable — try direct Firebase Firestore transaction if authorized
            if (cloudRole === 'admin' || cloudRole === 'operator') {
              try {
                savedEntry = await createCloudEntry({
                  clientEntryId,
                  vehicleRegistration: cleanPlate,
                  vehicleType,
                  staffId: user.id,
                  staffName: user.fullName,
                  deviceId,
                  settings,
                });
              } catch {
                savedEntry = null;
              }
            }
            if (!savedEntry) {
              throw new Error(
                'Cannot synchronize with centralized cloud database. Check internet connection and try again.'
              );
            }
          } else {
            throw err;
          }
        }
      } else if (cloudRole === 'admin' || cloudRole === 'operator') {
        savedEntry = await createCloudEntry({
          clientEntryId,
          vehicleRegistration: cleanPlate,
          vehicleType,
          staffId: user.id,
          staffName: user.fullName,
          deviceId,
          settings,
        });
        if (!savedEntry) {
          throw new Error(
            'Cannot save entry: Session expired or centralized database unavailable. Please sign in again.'
          );
        }
      } else {
        throw new Error(
          'Cannot save entry: Active server session required to synchronize with the centralized database.'
        );
      }

      if (!savedEntry) {
        throw new Error('Entry was not saved to the centralized database. Please try again.');
      }

      lastSubmittedRef.current = { plate: cleanPlate, at: Date.now() };
      setPlateInput('');
      setLastReceipt(savedEntry);

      // Focus vehicle input immediately so the gate terminal is ready for the next vehicle right away
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });

      if (duplicatePrevented) {
        setLastFeedback(
          `Duplicate prevented: Token #${savedEntry.dailyTokenNumber} already saved for ${savedEntry.vehicleRegistration}.`
        );
        return;
      }

      onEntryCreated(savedEntry);
      const summaryPrefix = `Saved: Token #${savedEntry.dailyTokenNumber} · ${savedEntry.vehicleRegistration}${
        canViewFinancial ? ` · ${formatPkr(savedEntry.parkingAmount)}` : ''
      }`;
      setLastFeedback(summaryPrefix);

      // Direct automatic silent thermal print — no receipt preview modal and no extra PRINT click
      if (canPrintReceipts && settings.printerMode !== 'preview_only') {
        try {
          const printResult = await triggerReceiptPrint(savedEntry, settings, false);
          if (printResult === 'already_printed') {
            setLastFeedback(`${summaryPrefix} · Already printed (duplicate prevented)`);
          } else if (printResult !== 'preview_only') {
            setLastFeedback(`${summaryPrefix} · Sent directly to 80mm printer`);
          }
          void refreshPrinterStatus();
        } catch (printErr) {
          void refreshPrinterStatus();
          setPrintErrorMsg(
            printErr instanceof Error
              ? `Entry #${savedEntry.dailyTokenNumber} saved to database, but direct printing failed: ${printErr.message}`
              : `Entry #${savedEntry.dailyTokenNumber} saved to database, but direct thermal printing failed.`
          );
        }
      }
    } catch (err) {
      // Never show a false success message and never clear the typed plate if save failed
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to save entry to centralized database. Check connection and try again.'
      );
      inputRef.current?.focus();
    } finally {
      isSubmittingRef.current = false;
      setIsProcessing(false);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [
    canAddEntry,
    plateInput,
    isOnline,
    vehicleType,
    cloudRole,
    mirrorSyncedEntryToCloud,
    createCloudEntry,
    user.id,
    user.fullName,
    settings,
    onEntryCreated,
    canViewFinancial,
    canPrintReceipts,
    refreshPrinterStatus,
  ]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat || e.nativeEvent.isComposing) return;
    void submitVehicleEntry();
  };

  const handleDirectReprint = useCallback(
    async (entry: ParkingEntry) => {
      if (!canPrintReceipts || reprintingId || isPrintLocked()) return;
      setReprintingId(entry.clientEntryId);
      setPrintErrorMsg('');
      try {
        await triggerReceiptPrint(entry, settings, true);
        setLastFeedback(
          `Reprinted directly: Token #${entry.dailyTokenNumber} · ${entry.vehicleRegistration}`
        );
        void refreshPrinterStatus();
      } catch (err) {
        void refreshPrinterStatus();
        setPrintErrorMsg(err instanceof Error ? err.message : 'Direct thermal print failed.');
      } finally {
        setReprintingId(null);
        requestAnimationFrame(() => {
          inputRef.current?.focus();
        });
      }
    },
    [canPrintReceipts, reprintingId, settings, refreshPrinterStatus]
  );

  const handleConnectUsbPrinter = async () => {
    try {
      await connectWebSerialPrinter(9600);
      setSerialConnected(true);
      setPrintErrorMsg('');
      await refreshPrinterStatus();
      inputRef.current?.focus();
    } catch (err) {
      setPrintErrorMsg(err instanceof Error ? err.message : 'Could not connect USB serial printer.');
    }
  };

  const typeRecent = recentEntries.filter((e) => e.vehicleType === vehicleType).slice(0, 8);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Top Action & Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-[#0B192C] hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            EXIT
          </button>

          {user.department === 'both' && onSwitchVehicleType && (
            <div className="inline-flex rounded-lg border border-slate-300 bg-white p-1">
              <button
                type="button"
                onClick={() => onSwitchVehicleType('car')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold cursor-pointer ${
                  isCar ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
                }`}
              >
                <Car className="w-3.5 h-3.5" />
                CAR INWARD
              </button>
              <button
                type="button"
                onClick={() => onSwitchVehicleType('motorcycle')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold cursor-pointer ${
                  !isCar ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
                }`}
              >
                <Bike className="w-3.5 h-3.5" />
                MOTORCYCLE INWARD
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Live Sync Health Badge */}
          <div
            className={`inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg border ${
              cloudStatus === 'ONLINE'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : cloudStatus === 'SYNCHRONIZING'
                ? 'border-sky-200 bg-sky-50 text-sky-800'
                : cloudStatus === 'SYNC ERROR'
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-amber-200 bg-amber-50 text-amber-800'
            }`}
          >
            {isOnline ? <Cloud className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            <span>{cloudStatus}</span>
          </div>

          {canPrintReceipts && (
            <>
              <div
                className={`text-xs font-semibold px-3 py-1.5 rounded-lg border ${
                  printerStatus.ready
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-red-200 bg-red-50 text-red-700'
                }`}
              >
                {printerStatus.statusText}
              </div>

              {(settings.printerMode === 'local_bridge' || settings.printerMode === 'qz_tray') && (
                <button
                  type="button"
                  onClick={() => void refreshPrinterStatus()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Check Printer
                </button>
              )}

              {(settings.printerMode === 'web_serial' || settings.printerMode === 'local_bridge') && (
                <button
                  type="button"
                  onClick={handleConnectUsbPrinter}
                  className="inline-flex items-center gap-2 rounded-lg border border-[#0B192C]/20 bg-white px-3.5 py-1.5 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <Usb className="w-4 h-4 text-[#B5892E]" />
                  {serialConnected ? 'USB Printer Connected' : 'Connect USB Printer'}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Offline / Connection Failure Alert Banner */}
      {!isOnline && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800 flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
          <span>
            Internet connection lost. New vehicle entries cannot be synchronized with the centralized cloud database until connection is restored.
          </span>
        </div>
      )}

      {cloudMirrorWarning && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900 flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
          <span>{cloudMirrorWarning}</span>
        </div>
      )}

      {/* Traditional Light/White IN GATE Main Workspace */}
      <div className="bg-white border-2 border-slate-300 rounded-2xl overflow-hidden shadow-sm">
        {/* IN GATE Classic Header Banner */}
        <div className="border-b-2 border-slate-200 bg-slate-50 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="px-4 py-1.5 rounded-lg bg-red-50 border-2 border-red-600">
              <span className="text-2xl sm:text-4xl font-black tracking-wider text-red-600 uppercase leading-none">
                IN GATE
              </span>
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-[#0B192C] tracking-tight uppercase">
                {isCar ? 'CAR INWARD' : 'MOTORCYCLE INWARD'}
              </h1>
              <div className="text-xs font-semibold text-slate-600 flex flex-wrap items-center gap-3 mt-0.5">
                <span>{settings.businessName || 'SHEIKH YASEEN TOWER'}</span>
                <span aria-hidden="true">·</span>
                <span>Today&apos;s {isCar ? 'Cars' : 'Motorcycles'}: {todayTypeCount}</span>
                {canViewFinancial && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#0B192C] font-bold">Fee: {formatPkr(rate)}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg px-3.5 py-2">
            {isOnline ? <Wifi className="w-3.5 h-3.5 text-emerald-600" /> : <WifiOff className="w-3.5 h-3.5 text-red-600" />}
            <PktClock showSuffix />
          </div>
        </div>

        {/* Two-Column Traditional Software Split: Entry Form Left + Illustration Right */}
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
          {/* Left Side: Token, Date/Time, Large Vehicle Input, Direct Save & Print + Exit Buttons */}
          <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-between space-y-6 border-b lg:border-b-0 lg:border-r border-slate-200">
            {canAddEntry ? (
              <div className="space-y-5">
                {/* Auto Token Number + Current Date & Time Readout */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="rounded-xl border-2 border-slate-200 bg-slate-50 px-4 py-3">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Automatic Token Number
                    </div>
                    <div className="text-3xl font-black font-mono text-[#0B192C] tabular-nums mt-1">
                      #{nextTokenNumber}
                    </div>
                  </div>
                  <div className="rounded-xl border-2 border-slate-200 bg-slate-50 px-4 py-3">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Current Date &amp; Time (PKT)
                    </div>
                    <div className="text-sm font-bold font-mono text-[#0B192C] tabular-nums mt-1.5">
                      {currentPktDate}
                    </div>
                    <div className="text-xs font-mono text-slate-600 tabular-nums mt-0.5">
                      <PktClock />
                    </div>
                  </div>
                </div>

                {/* Large Vehicle Registration Number Input */}
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <label
                      htmlFor="vehicle-registration-input"
                      className="text-sm font-extrabold uppercase tracking-wider text-[#0B192C]"
                    >
                      {isCar ? 'Vehicle Registration Number' : 'Motorcycle Registration Number'}
                    </label>
                    {isProcessing && (
                      <span className="text-xs font-bold text-red-600 uppercase">
                        Saving &amp; Printing...
                      </span>
                    )}
                  </div>
                  <input
                    ref={inputRef}
                    id="vehicle-registration-input"
                    type="text"
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    value={plateInput}
                    onChange={(e) => {
                      setPlateInput(e.target.value.toUpperCase());
                      if (errorMsg) setErrorMsg('');
                    }}
                    onKeyDown={handleKeyDown}
                    placeholder={isCar ? 'LEA-1234' : 'KHI-4521'}
                    className="w-full rounded-xl bg-white text-[#0B192C] px-5 py-5 text-4xl sm:text-5xl font-mono font-black tracking-wider uppercase placeholder:text-slate-300 border-2 border-[#0B192C] focus:outline-none focus:ring-4 focus:ring-red-600/20 focus:border-red-600"
                  />
                  <p className="text-xs text-slate-500 mt-2">
                    Enter vehicle number and press <strong className="font-mono text-[#0B192C]">ENTER</strong> once — saves automatically, prints 1 receipt directly to your 80mm printer, and readies next entry.
                  </p>
                </div>

                {/* Primary Action Buttons: SAVE & PRINT RECEIPT + EXIT */}
                <div className="flex flex-col sm:flex-row gap-3 pt-1">
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => void submitVehicleEntry()}
                    className="flex-1 inline-flex items-center justify-center gap-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white py-4 px-6 text-base font-black tracking-wide uppercase transition-colors cursor-pointer"
                  >
                    <Printer className="w-5 h-5" />
                    {isProcessing ? 'SAVING & PRINTING...' : 'SAVE & PRINT RECEIPT'}
                  </button>
                  <button
                    type="button"
                    onClick={onBack}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border-2 border-slate-300 bg-white hover:bg-slate-100 text-[#0B192C] py-4 px-7 text-base font-extrabold uppercase tracking-wide transition-colors cursor-pointer"
                  >
                    EXIT
                  </button>
                </div>

                {errorMsg && (
                  <div className="rounded-xl bg-red-50 border border-red-300 px-4 py-3 text-sm font-semibold text-red-700 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                    <span>{errorMsg}</span>
                  </div>
                )}

                {lastFeedback && !errorMsg && (
                  <div className="rounded-xl bg-emerald-50 border border-emerald-300 px-4 py-3 text-sm font-bold text-emerald-800 tabular-nums flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                    <span>{lastFeedback}</span>
                  </div>
                )}

                {printErrorMsg && (
                  <div className="rounded-xl bg-amber-50 border border-amber-300 px-4 py-3 text-xs font-semibold text-amber-900 flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                      <span>{printErrorMsg}</span>
                    </div>
                    {lastReceipt && canPrintReceipts && (
                      <button
                        type="button"
                        disabled={Boolean(reprintingId)}
                        onClick={() => void handleDirectReprint(lastReceipt)}
                        className="shrink-0 rounded-lg bg-[#0B192C] text-white px-3 py-1.5 text-xs font-bold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
                      >
                        {reprintingId === lastReceipt.clientEntryId ? 'Printing...' : 'Retry Print'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="bg-slate-50 rounded-xl p-8 border border-slate-200 text-center space-y-2 my-auto">
                <div className="text-base font-bold text-[#0B192C]">Add Entry Permission Locked</div>
                <p className="text-xs text-slate-500">
                  Your account does not currently have permission to record new {isCar ? 'car' : 'motorcycle'} entries.
                  Ask the Owner / Admin to enable &ldquo;Add Parking Entry&rdquo;.
                </p>
              </div>
            )}
          </div>

          {/* Right Side: Clean Gate Illustration */}
          <div className="lg:col-span-5 bg-slate-50 p-6 flex flex-col items-center justify-center">
            <div className="w-full max-w-md rounded-xl overflow-hidden border border-slate-200 bg-white">
              <img
                src={isCar ? carGateIllustration : motoGateIllustration}
                alt={isCar ? 'Car parking IN GATE illustration' : 'Motorcycle parking IN GATE illustration'}
                className="w-full h-56 sm:h-64 object-cover object-center"
              />
              <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs">
                <span className="font-bold text-[#0B192C] uppercase">
                  {isCar ? 'Car Entry Gate' : 'Motorcycle Entry Gate'}
                </span>
                {canViewFinancial && (
                  <span className="font-mono font-extrabold text-red-600 tabular-nums">
                    {formatPkr(rate)} / Entry
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Split: Live Synchronized Recent Entries + Last Issued Receipt Record */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#0B192C]">
              Live {isCar ? 'Car' : 'Motorcycle'} Entries Today
            </h2>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              Total Today: {todayTypeCount}
            </span>
          </div>
          {typeRecent.length === 0 ? (
            <div className="px-5 py-10 text-center text-sm text-slate-500">
              No {isCar ? 'car' : 'motorcycle'} entries recorded yet today.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                  <tr>
                    <th className="text-left font-semibold px-4 py-2.5">Token No</th>
                    <th className="text-left font-semibold px-4 py-2.5">Vehicle No</th>
                    {canViewFinancial && <th className="text-right font-semibold px-4 py-2.5">Charges</th>}
                    <th className="text-right font-semibold px-4 py-2.5">Time</th>
                    {canPrintReceipts && <th className="text-right font-semibold px-4 py-2.5">Direct Print</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {typeRecent.map((item) => (
                    <tr key={item.clientEntryId} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono font-bold text-[#0B192C] tabular-nums">
                        #{item.dailyTokenNumber}
                      </td>
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#0B192C]">
                        {item.vehicleRegistration}
                      </td>
                      {canViewFinancial && (
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                          {formatPkr(item.parkingAmount)}
                        </td>
                      )}
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-500 text-xs">
                        {formatPktShortTime(item.entryDatetime)}
                      </td>
                      {canPrintReceipts && (
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            disabled={Boolean(reprintingId)}
                            onClick={() => void handleDirectReprint(item)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-semibold text-[#0B192C] hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                          >
                            <Printer className="w-3 h-3" />
                            {reprintingId === item.clientEntryId ? 'Printing...' : 'Reprint'}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-100">
            <div>
              <h2 className="text-sm font-bold text-[#0B192C]">Last Issued Receipt ({settings.printerPaperWidth})</h2>
              <p className="text-xs text-slate-500">
                {canPrintReceipts ? 'Sent directly via ESC/POS silent thermal output' : 'Receipt printing disabled by Owner'}
              </p>
            </div>
            {lastReceipt && canPrintReceipts && (
              <button
                type="button"
                disabled={Boolean(reprintingId)}
                onClick={() => void handleDirectReprint(lastReceipt)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                {reprintingId === lastReceipt.clientEntryId ? 'Printing...' : 'Reprint'}
              </button>
            )}
          </div>

          {!canPrintReceipts && (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
              Receipt printing is disabled for your account. Entries still save safely with token numbers.
            </div>
          )}

          {lastReceipt ? (
            <div className="bg-slate-100 rounded-lg p-4 flex justify-center">
              <ThermalReceipt entry={lastReceipt} settings={settings} isPrintTarget={false} />
            </div>
          ) : (
            <div className="bg-slate-50 rounded-lg p-10 text-center text-sm text-slate-500 border border-dashed border-slate-200">
              Enter a vehicle number and press ENTER once to save and print directly.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

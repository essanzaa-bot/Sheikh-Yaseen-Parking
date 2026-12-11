import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Bike, Car, Printer, RefreshCw, Usb } from 'lucide-react';
import type { AuthUser, ParkingEntry, ParkingSettings, VehicleType } from '../types/parking';
import { createOnlineEntry, getAuthToken } from '../services/api';
import {
  createOfflineEntry,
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
import { formatPkr, formatPktShortTime, normalizePlate } from '../utils/pktTime';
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
  onTriggerBackgroundSync,
}) => {
  const [plateInput, setPlateInput] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isReprinting, setIsReprinting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [printErrorMsg, setPrintErrorMsg] = useState('');
  const [lastFeedback, setLastFeedback] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<ParkingEntry | null>(
    () => recentEntries.find((e) => e.vehicleType === vehicleType) || null
  );
  const [serialConnected, setSerialConnected] = useState(() => isWebSerialConnected());
  const [printerStatus, setPrinterStatus] = useState<{ ready: boolean; statusText: string }>({
    ready: settings.printerMode === 'browser_auto' || settings.printerMode === 'preview_only',
    statusText:
      settings.printerMode === 'browser_auto'
        ? 'Browser Print Ready'
        : settings.printerMode === 'preview_only'
        ? 'Preview Only Mode'
        : 'Checking printer connection...',
  });

  const inputRef = useRef<HTMLInputElement | null>(null);
  const isSubmittingRef = useRef(false);
  const lastSubmittedRef = useRef<{ plate: string; at: number } | null>(null);

  const canAddEntry = user.role === 'owner' || user.permissions.addEntry;
  const canPrintReceipts = user.role === 'owner' || user.permissions.printReceipts;
  const canViewFinancial = user.role === 'owner' || user.permissions.viewFinancialReports;

  const isCar = vehicleType === 'car';
  const rate = isCar ? settings.carRate : settings.motorcycleRate;

  const refreshPrinterStatus = useCallback(async () => {
    const status = await checkPrinterStatus(settings);
    setPrinterStatus({ ready: status.ready, statusText: status.statusText });
  }, [settings]);

  // Keep cursor focused on the registration input at all times for rapid traffic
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
      if (settings.printerMode === 'web_serial') {
        setPrinterStatus({
          ready: connected,
          statusText: connected ? 'USB Thermal Printer Connected' : 'USB Thermal Printer Disconnected',
        });
      }
    });
    return unsubscribe;
  }, [refreshPrinterStatus, settings.printerMode]);

  const handleKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();

    if (!canAddEntry) {
      setErrorMsg('Permission denied: Adding parking entries is not enabled for your account.');
      return;
    }

    // Block held-down Enter key repeats, IME composition commits, and concurrent submissions/prints
    if (e.repeat || e.nativeEvent.isComposing || isSubmittingRef.current || isPrintLocked()) {
      return;
    }

    const cleanPlate = normalizePlate(plateInput);
    if (!cleanPlate || cleanPlate.length < 2) {
      setErrorMsg('Type the vehicle registration number and press ENTER.');
      return;
    }
    if (!/^[A-Z0-9\-\s]{2,24}$/.test(cleanPlate)) {
      setErrorMsg('Use letters, numbers, spaces, or hyphens (2–24 characters).');
      return;
    }

    // Immediate client-side anti-duplicate guard for rapid repeat ENTER presses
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

    isSubmittingRef.current = true;
    setIsProcessing(true);
    setErrorMsg('');
    setPrintErrorMsg('');

    // Clear input immediately and return focus so staff stays ready
    setPlateInput('');
    inputRef.current?.focus();

    try {
      const deviceId = await getOrCreateDeviceId();
      const clientEntryId = crypto.randomUUID();
      let savedEntry: ParkingEntry;
      let duplicatePrevented = false;

      if (isOnline && getAuthToken()) {
        try {
          const res = await createOnlineEntry({
            vehicleRegistration: cleanPlate,
            vehicleType,
            clientEntryId,
            deviceId,
          });
          savedEntry = res.entry;
          duplicatePrevented = res.duplicatePrevented;
          // Persist cache in background so receipt printing executes immediately
          void saveCachedEntriesFromServer([savedEntry]).catch(() => {});
          void syncTokenWatermarkOffline(savedEntry.tokenDate, savedEntry.dailyTokenNumber).catch(() => {});
        } catch (err) {
          // If network drops or server unreachable mid-shift, record offline and queue sync
          if (err instanceof TypeError) {
            const offRes = await createOfflineEntry({
              vehicleRegistration: cleanPlate,
              vehicleType,
              staffId: user.id,
              staffName: user.fullName,
              deviceId,
              settings,
            });
            savedEntry = offRes.entry;
            duplicatePrevented = offRes.duplicatePrevented;
          } else {
            throw err;
          }
        }
      } else {
        const offRes = await createOfflineEntry({
          vehicleRegistration: cleanPlate,
          vehicleType,
          staffId: user.id,
          staffName: user.fullName,
          deviceId,
          settings,
        });
        savedEntry = offRes.entry;
        duplicatePrevented = offRes.duplicatePrevented;
        if (isOnline) {
          void onTriggerBackgroundSync?.();
        }
      }

      lastSubmittedRef.current = { plate: cleanPlate, at: Date.now() };
      setLastReceipt(savedEntry);

      // If entry was a duplicate guard return, never issue a second print job
      if (duplicatePrevented) {
        setLastFeedback(
          `Duplicate prevented: Token #${savedEntry.dailyTokenNumber} already issued for ${savedEntry.vehicleRegistration}.`
        );
        return;
      }

      onEntryCreated(savedEntry);

      if (!canPrintReceipts) {
        setLastFeedback(
          `Token #${savedEntry.dailyTokenNumber} · ${savedEntry.vehicleRegistration} saved (receipt printing disabled by Owner)`
        );
        return;
      }

      // Single automatic receipt print execution (no automatic retry on failure)
      try {
        const printResult = await triggerReceiptPrint(savedEntry, settings, false);
        const printNote =
          printResult === 'preview_only'
            ? 'Receipt ready (Preview mode)'
            : printResult === 'local_bridge'
            ? 'Printed via Local Thermal Print Bridge'
            : printResult === 'qz_tray'
            ? 'Printed via QZ Tray'
            : printResult === 'web_serial'
            ? 'Printed via USB thermal printer'
            : printResult === 'already_printed'
            ? 'Already printed'
            : 'Printed 1 receipt';

        setLastFeedback(
          `Token #${savedEntry.dailyTokenNumber} · ${savedEntry.vehicleRegistration}${
            canViewFinancial ? ` · ${formatPkr(savedEntry.parkingAmount)}` : ''
          } · ${printNote}`
        );
        void refreshPrinterStatus();
      } catch (printErr) {
        void refreshPrinterStatus();
        // Clear error message on print failure; do NOT auto-retry without staff confirmation
        setPrintErrorMsg(
          printErr instanceof Error
            ? `Entry saved (Token #${savedEntry.dailyTokenNumber}), but printing failed: ${printErr.message}`
            : `Entry saved (Token #${savedEntry.dailyTokenNumber}), but printing failed. Click Reprint to try again.`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save entry.');
    } finally {
      isSubmittingRef.current = false;
      setIsProcessing(false);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  };

  const handleManualReprint = async () => {
    if (!lastReceipt || isReprinting || isPrintLocked() || !canPrintReceipts) return;
    setIsReprinting(true);
    setPrintErrorMsg('');
    try {
      await triggerReceiptPrint(lastReceipt, settings, true);
      void refreshPrinterStatus();
    } catch (err) {
      void refreshPrinterStatus();
      setPrintErrorMsg(err instanceof Error ? err.message : 'Reprint failed.');
    } finally {
      setIsReprinting(false);
      inputRef.current?.focus();
    }
  };

  const handleConnectUsbPrinter = async () => {
    try {
      await connectWebSerialPrinter(9600);
      setSerialConnected(true);
      setPrintErrorMsg('');
      await refreshPrinterStatus();
      inputRef.current?.focus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not connect USB serial printer.');
    }
  };

  const typeRecent = recentEntries.filter((e) => e.vehicleType === vehicleType).slice(0, 6);

  return (
    <div className="max-w-6xl mx-auto px-6 py-8">
      {/* Top Sub-Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-[#0B192C] hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Staff Dashboard
          </button>
          <div>
            <div className="flex items-center gap-2">
              {isCar ? (
                <Car className="w-5 h-5 text-[#B5892E]" />
              ) : (
                <Bike className="w-5 h-5 text-[#B5892E]" />
              )}
              <h1 className="text-2xl font-bold text-[#0B192C]">
                {isCar ? 'Car Parking Entry' : 'Motorcycle Parking Entry'}
              </h1>
            </div>
            <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
              {canViewFinancial && (
                <>
                  <span>Entry Rate: {formatPkr(rate)}</span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>Today&apos;s {isCar ? 'Cars' : 'Motorcycles'}: {todayTypeCount}</span>
              <span aria-hidden="true">·</span>
              <span>Next Token: #{lastAssignedToken + 1}</span>
            </div>
          </div>
        </div>

        {canPrintReceipts && (
          <div className="flex flex-wrap items-center gap-2.5">
            <div
              className={`text-xs font-medium px-3 py-1.5 rounded-lg border ${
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

            {settings.printerMode === 'web_serial' && (
              <button
                type="button"
                onClick={handleConnectUsbPrinter}
                className="inline-flex items-center gap-2 rounded-lg border border-[#0B192C]/20 bg-white px-3.5 py-2 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Usb className="w-4 h-4 text-[#B5892E]" />
                {serialConnected ? 'USB Thermal Printer Connected' : 'Connect USB Thermal Printer'}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Primary Single-Input ENTER Entry Console */}
        <div className="lg:col-span-7 space-y-6">
          {canAddEntry ? (
            <div className="bg-[#0B192C] rounded-xl p-8 border border-[#C89B3C]/30 text-white">
              <div className="flex items-center justify-between gap-3 mb-3">
                <label
                  htmlFor="vehicle-registration-input"
                  className="block text-sm font-bold tracking-widest uppercase text-[#E8C56E]"
                >
                  VEHICLE REGISTRATION NUMBER
                </label>
                {isProcessing && (
                  <span className="text-xs font-mono text-[#E8C56E]">Processing{canPrintReceipts ? ' & Printing' : ''}...</span>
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
                placeholder={isCar ? 'ABC-123' : 'KHI-4521'}
                className="w-full rounded-xl bg-white text-[#0B192C] px-6 py-6 text-4xl sm:text-5xl font-mono font-extrabold tracking-wider uppercase placeholder:text-slate-300 border-2 border-[#C89B3C] focus:outline-none focus:ring-4 focus:ring-[#C89B3C]/30"
              />

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-300">
                <span>
                  Type registration number and press <strong className="text-white font-mono">ENTER</strong> once to save
                  {canPrintReceipts ? ' & print 1 receipt.' : ' entry.'}
                </span>
                {canViewFinancial && (
                  <span className="font-mono font-semibold text-[#E8C56E] tabular-nums">
                    Fee: {formatPkr(rate)}
                  </span>
                )}
              </div>

              {errorMsg && (
                <div className="mt-4 rounded-lg bg-red-500/15 border border-red-400/40 px-4 py-2.5 text-sm text-red-200">
                  {errorMsg}
                </div>
              )}

              {printErrorMsg && (
                <div className="mt-4 rounded-lg bg-red-500/20 border border-red-400/50 px-4 py-3 text-sm text-red-100 flex items-center justify-between gap-3">
                  <span>{printErrorMsg}</span>
                  {canPrintReceipts && (
                    <button
                      type="button"
                      disabled={isProcessing || isReprinting}
                      onClick={() => void handleManualReprint()}
                      className="shrink-0 rounded-md bg-white text-[#0B192C] px-3 py-1.5 text-xs font-bold hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                    >
                      {isReprinting ? 'Printing...' : 'Reprint'}
                    </button>
                  )}
                </div>
              )}

              {lastFeedback && !errorMsg && !printErrorMsg && (
                <div className="mt-4 rounded-lg bg-emerald-500/15 border border-emerald-400/35 px-4 py-2.5 text-sm font-medium text-emerald-200 tabular-nums">
                  {lastFeedback}
                </div>
              )}
            </div>
          ) : (
            <div className="bg-white rounded-xl p-8 border border-slate-200 text-center space-y-2">
              <div className="text-sm font-bold text-[#0B192C]">Add Entry Permission Locked</div>
              <p className="text-xs text-slate-500">
                Your account does not currently have permission to record new {isCar ? 'car' : 'motorcycle'} entries.
                Ask the Owner / Admin to enable &ldquo;Add Parking Entry&rdquo;.
              </p>
            </div>
          )}

          {/* Recent Entries for this Vehicle Category */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#0B192C]">
                Recent {isCar ? 'Car' : 'Motorcycle'} Entries Today
              </h2>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                Total Today: {todayTypeCount}
              </span>
            </div>
            {typeRecent.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-slate-500">
                No {isCar ? 'car' : 'motorcycle'} entries recorded yet today.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                    <tr>
                      <th className="text-left font-semibold px-4 py-2.5">Token</th>
                      <th className="text-left font-semibold px-4 py-2.5">Vehicle No.</th>
                      {canViewFinancial && <th className="text-right font-semibold px-4 py-2.5">Amount</th>}
                      <th className="text-right font-semibold px-4 py-2.5">Time</th>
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
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Thermal Receipt Live Preview & Print Target */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between gap-3 mb-5 pb-3 border-b border-slate-100">
            <div>
              <h2 className="text-sm font-bold text-[#0B192C]">Thermal Receipt ({settings.printerPaperWidth})</h2>
              <p className="text-xs text-slate-500">
                {canPrintReceipts ? 'Black & white auto-print layout' : 'Receipt printing disabled by Owner'}
              </p>
            </div>
            {lastReceipt && canPrintReceipts && (
              <button
                type="button"
                disabled={isProcessing || isReprinting}
                onClick={() => void handleManualReprint()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                {isReprinting ? 'Printing...' : 'Reprint'}
              </button>
            )}
          </div>

          {!canPrintReceipts && (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
              Receipt printing is disabled for your account. Entries still save safely with token numbers.
            </div>
          )}

          {lastReceipt ? (
            <div className="bg-slate-100 rounded-lg p-5 flex justify-center">
              <ThermalReceipt entry={lastReceipt} settings={settings} isPrintTarget={canPrintReceipts} />
            </div>
          ) : (
            <div className="bg-slate-50 rounded-lg p-10 text-center text-sm text-slate-500 border border-dashed border-slate-200">
              Enter a registration number and press ENTER to generate{canPrintReceipts ? ' and print' : ''} the first receipt.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

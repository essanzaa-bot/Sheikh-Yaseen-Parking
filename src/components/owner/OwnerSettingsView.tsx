import React, { useEffect, useState } from 'react';
import { Building2, Clock, Hash, Printer, Tag } from 'lucide-react';
import type { ParkingEntry, ParkingSettings, PrinterMode, PrinterPaperWidth } from '../../types/parking';
import {
  updateGeneralSettings,
  updatePrinterSettings,
  updateRates,
  updateWorkingHours,
} from '../../services/api';
import { useFirebaseSync } from '../../services/firebaseSync';
import { checkPrinterStatus, isPrintLocked, triggerReceiptPrint } from '../../services/printerService';
import { formatPkr, formatReceiptTimings, getPktDateStr } from '../../utils/pktTime';
import { ThermalReceipt } from '../ThermalReceipt';

interface OwnerSettingsViewProps {
  settings: ParkingSettings;
  onSettingsUpdated: (settings: ParkingSettings) => void;
}

export const OwnerSettingsView: React.FC<OwnerSettingsViewProps> = ({ settings, onSettingsUpdated }) => {
  const { cloudRole, saveCloudSettings } = useFirebaseSync();

  // Business Name & Receipt Customization
  const [businessName, setBusinessName] = useState(settings.businessName || 'SHEIKH YASEEN TOWER');
  const [receiptHeader, setReceiptHeader] = useState(settings.receiptHeader || 'PARKING RECEIPT');
  const [receiptFooter, setReceiptFooter] = useState(
    settings.receiptFooter || 'Thankyou For parking'
  );
  const [receiptShowCharges, setReceiptShowCharges] = useState(settings.receiptShowCharges !== false);

  // Separate Car & Motorcycle Token Sequences
  const [carTokenStart, setCarTokenStart] = useState(String(settings.carTokenStart || 1));
  const [motorcycleTokenStart, setMotorcycleTokenStart] = useState(String(settings.motorcycleTokenStart || 1));
  const [carTokenPrefix, setCarTokenPrefix] = useState(settings.carTokenPrefix || 'C');
  const [motorcycleTokenPrefix, setMotorcycleTokenPrefix] = useState(settings.motorcycleTokenPrefix || 'M');
  const [tokenResetDaily, setTokenResetDaily] = useState(settings.tokenResetDaily !== false);
  const [generalMsg, setGeneralMsg] = useState('');
  const [generalErr, setGeneralErr] = useState('');
  const [generalSaving, setGeneralSaving] = useState(false);

  // Rates State
  const [carRate, setCarRate] = useState(String(settings.carRate));
  const [motorcycleRate, setMotorcycleRate] = useState(String(settings.motorcycleRate));
  const [ratesMsg, setRatesMsg] = useState('');
  const [ratesSaving, setRatesSaving] = useState(false);

  // Hours & 24/7 State
  const [startTime, setStartTime] = useState(settings.serviceStartTime);
  const [endTime, setEndTime] = useState(settings.serviceEndTime);
  const [is24_7, setIs24_7] = useState(settings.is24_7);
  const [hoursMsg, setHoursMsg] = useState('');
  const [hoursSaving, setHoursSaving] = useState(false);

  // Printer State
  const [paperWidth, setPaperWidth] = useState<PrinterPaperWidth>(settings.printerPaperWidth);
  const [printerMode, setPrinterMode] = useState<PrinterMode>(settings.printerMode);
  const [qzPrinterName, setQzPrinterName] = useState(settings.qzPrinterName);
  const [printerMsg, setPrinterMsg] = useState('');
  const [printerErr, setPrinterErr] = useState('');
  const [printerSaving, setPrinterSaving] = useState(false);
  const [testPrinting, setTestPrinting] = useState(false);

  useEffect(() => {
    setBusinessName(settings.businessName || 'SHEIKH YASEEN TOWER');
    setReceiptHeader(settings.receiptHeader || 'PARKING RECEIPT');
    setReceiptFooter(settings.receiptFooter || 'Thankyou For parking');
    setReceiptShowCharges(settings.receiptShowCharges !== false);
    setCarTokenStart(String(settings.carTokenStart || 1));
    setMotorcycleTokenStart(String(settings.motorcycleTokenStart || 1));
    setCarTokenPrefix(settings.carTokenPrefix || 'C');
    setMotorcycleTokenPrefix(settings.motorcycleTokenPrefix || 'M');
    setTokenResetDaily(settings.tokenResetDaily !== false);
    setCarRate(String(settings.carRate));
    setMotorcycleRate(String(settings.motorcycleRate));
    setStartTime(settings.serviceStartTime);
    setEndTime(settings.serviceEndTime);
    setIs24_7(settings.is24_7);
    setPaperWidth(settings.printerPaperWidth);
    setPrinterMode(settings.printerMode);
    setQzPrinterName(settings.qzPrinterName);
  }, [settings]);

  const syncSettingsToCloudIfAdmin = (updated: ParkingSettings) => {
    if (cloudRole === 'admin') {
      void saveCloudSettings(updated).catch(() => {});
    }
  };

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    setGeneralSaving(true);
    setGeneralMsg('');
    setGeneralErr('');
    try {
      const res = await updateGeneralSettings({
        businessName: businessName.trim(),
        receiptHeader: receiptHeader.trim(),
        receiptFooter: receiptFooter.trim(),
        receiptShowCharges,
        carTokenStart: Math.max(1, Math.round(Number(carTokenStart) || 1)),
        motorcycleTokenStart: Math.max(1, Math.round(Number(motorcycleTokenStart) || 1)),
        carTokenPrefix: carTokenPrefix.trim().toUpperCase(),
        motorcycleTokenPrefix: motorcycleTokenPrefix.trim().toUpperCase(),
        tokenResetDaily,
      });
      onSettingsUpdated(res.settings);
      syncSettingsToCloudIfAdmin(res.settings);
      setGeneralMsg('Receipt customization and token sequence rules saved.');
    } catch (err) {
      setGeneralErr(err instanceof Error ? err.message : 'Failed to save receipt and token settings.');
    } finally {
      setGeneralSaving(false);
    }
  };

  const handleSaveRates = async (e: React.FormEvent) => {
    e.preventDefault();
    setRatesSaving(true);
    setRatesMsg('');
    try {
      const res = await updateRates(Number(carRate), Number(motorcycleRate));
      onSettingsUpdated(res.settings);
      syncSettingsToCloudIfAdmin(res.settings);
      setRatesMsg('Parking rates updated. Applied to all future entries (historical records preserved).');
    } catch (err) {
      setRatesMsg(err instanceof Error ? err.message : 'Failed to update rates.');
    } finally {
      setRatesSaving(false);
    }
  };

  const handleSaveHours = async (e: React.FormEvent) => {
    e.preventDefault();
    setHoursSaving(true);
    setHoursMsg('');
    try {
      const res = await updateWorkingHours(startTime, endTime, is24_7);
      onSettingsUpdated(res.settings);
      syncSettingsToCloudIfAdmin(res.settings);
      setHoursMsg('Service hours updated and reflected on all thermal receipts.');
    } catch (err) {
      setHoursMsg(err instanceof Error ? err.message : 'Failed to update service timings.');
    } finally {
      setHoursSaving(false);
    }
  };

  const handleSavePrinter = async (e: React.FormEvent) => {
    e.preventDefault();
    setPrinterSaving(true);
    setPrinterMsg('');
    setPrinterErr('');
    try {
      const res = await updatePrinterSettings(paperWidth, printerMode, qzPrinterName);
      onSettingsUpdated(res.settings);
      syncSettingsToCloudIfAdmin(res.settings);
      setPrinterMsg('Printer settings saved.');
    } catch (err) {
      setPrinterErr(err instanceof Error ? err.message : 'Failed to save printer settings.');
    } finally {
      setPrinterSaving(false);
    }
  };

  const previewSettings: ParkingSettings = {
    ...settings,
    businessName: businessName || 'SHEIKH YASEEN TOWER',
    receiptHeader: receiptHeader || 'PARKING RECEIPT',
    receiptFooter: receiptFooter || 'Thankyou For parking',
    receiptShowCharges,
    carTokenStart: Math.max(1, Math.round(Number(carTokenStart) || 1)),
    motorcycleTokenStart: Math.max(1, Math.round(Number(motorcycleTokenStart) || 1)),
    carTokenPrefix: carTokenPrefix || 'C',
    motorcycleTokenPrefix: motorcycleTokenPrefix || 'M',
    tokenResetDaily,
    carRate: Number(carRate) || 0,
    motorcycleRate: Number(motorcycleRate) || 0,
    serviceStartTime: startTime,
    serviceEndTime: endTime,
    is24_7,
    printerPaperWidth: paperWidth,
    printerMode,
    qzPrinterName,
  };

  const sampleReceiptEntry: ParkingEntry = {
    clientEntryId: 'sample-preview',
    ticketNumber: `SYT-${(carTokenPrefix || 'C').toUpperCase()}-TEST-0${String(
      Math.max(1, Number(carTokenStart) || 1)
    ).padStart(3, '0')}`,
    dailyTokenNumber: Math.max(1, Math.round(Number(carTokenStart) || 1)),
    tokenDate: getPktDateStr(),
    vehicleRegistration: 'ABC-123',
    vehicleType: 'car',
    parkingAmount: Number(carRate) || 100,
    entryDatetime: new Date().toISOString(),
    entryPktDate: getPktDateStr(),
    staffId: 1,
    staffName: 'Owner',
    syncStatus: 'synced',
    deviceId: 'OWNER-TEST',
  };

  const handleTestPrint = async () => {
    if (testPrinting || isPrintLocked()) return;
    setTestPrinting(true);
    setPrinterMsg('');
    setPrinterErr('');
    try {
      const result = await triggerReceiptPrint(sampleReceiptEntry, previewSettings, true);
      setPrinterMsg(`Sample receipt dispatched (${result}).`);
    } catch (err) {
      setPrinterErr(err instanceof Error ? err.message : 'Test print failed.');
    } finally {
      setTestPrinting(false);
    }
  };

  const handleCheckPrinter = async () => {
    setPrinterMsg('');
    setPrinterErr('');
    const res = await checkPrinterStatus(previewSettings);
    if (res.ready) {
      setPrinterMsg(res.statusText);
    } else {
      setPrinterErr(res.statusText);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#0B192C]">
          Rates, Business Name, Token Sequences &amp; Printer Settings
        </h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Configure rates, receipt customization, separate Car/Motorcycle token numbering, working hours, and 80mm / 58mm thermal printing
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-6">
          {/* Business Name, Receipt Customization & Token Sequence Settings */}
          <form onSubmit={handleSaveGeneral} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <Building2 className="w-4 h-4 text-[#B5892E]" />
              <h2 className="text-base font-bold text-[#0B192C]">
                Business Info, Receipt Layout &amp; Token Numbering
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">Business Name</label>
                <input
                  type="text"
                  required
                  value={businessName}
                  onChange={(e) => setBusinessName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-semibold focus:outline-none focus:border-[#0B192C]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Receipt Title</label>
                <input
                  type="text"
                  required
                  value={receiptHeader}
                  onChange={(e) => setReceiptHeader(e.target.value)}
                  placeholder="PARKING RECEIPT"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Receipt Footer Message</label>
                <input
                  type="text"
                  required
                  value={receiptFooter}
                  onChange={(e) => setReceiptFooter(e.target.value)}
                  placeholder="Thankyou For parking"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <div>
                <div className="text-xs font-bold text-[#0B192C]">Show Parking Charges on Receipt</div>
                <div className="text-[11px] text-slate-500">
                  Toggle visibility of the Parking Charges line on 80mm / 58mm thermal receipts
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReceiptShowCharges((v) => !v)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  receiptShowCharges
                    ? 'bg-[#0B192C] text-[#E8C56E]'
                    : 'bg-white border border-slate-300 text-slate-700'
                }`}
              >
                {receiptShowCharges ? 'Shown' : 'Hidden'}
              </button>
            </div>

            <div className="pt-2 border-t border-slate-100 space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-600">
                <Hash className="w-3.5 h-3.5 text-[#B5892E]" />
                Separate Car &amp; Motorcycle Token Counters
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Car Start Token</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={carTokenStart}
                    onChange={(e) => setCarTokenStart(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Car Prefix</label>
                  <input
                    type="text"
                    maxLength={4}
                    value={carTokenPrefix}
                    onChange={(e) => setCarTokenPrefix(e.target.value.toUpperCase())}
                    placeholder="C"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Moto Start Token</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={motorcycleTokenStart}
                    onChange={(e) => setMotorcycleTokenStart(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Moto Prefix</label>
                  <input
                    type="text"
                    maxLength={4}
                    value={motorcycleTokenPrefix}
                    onChange={(e) => setMotorcycleTokenPrefix(e.target.value.toUpperCase())}
                    placeholder="M"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                <div>
                  <div className="text-xs font-bold text-[#0B192C]">Daily Token Reset (00:00 PKT)</div>
                  <div className="text-[11px] text-slate-500">
                    Reset Car &amp; Motorcycle token numbers each day, or keep continuous across days
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTokenResetDaily((v) => !v)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    tokenResetDaily
                      ? 'bg-[#0B192C] text-[#E8C56E]'
                      : 'bg-white border border-slate-300 text-slate-700'
                  }`}
                >
                  {tokenResetDaily ? 'Daily Reset' : 'Continuous'}
                </button>
              </div>
            </div>

            {generalMsg && <div className="text-xs font-semibold text-emerald-700">{generalMsg}</div>}
            {generalErr && <div className="text-xs font-semibold text-red-600">{generalErr}</div>}

            <button
              type="submit"
              disabled={generalSaving}
              className="rounded-lg bg-[#0B192C] text-white px-5 py-2.5 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
            >
              {generalSaving ? 'Saving...' : 'Save Receipt & Token Settings'}
            </button>
          </form>

          {/* Parking Rate Management */}
          <form onSubmit={handleSaveRates} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <Tag className="w-4 h-4 text-[#B5892E]" />
              <h2 className="text-base font-bold text-[#0B192C]">Parking Rate Management (PKR)</h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Car Parking Rate (PKR)
                </label>
                <input
                  type="number"
                  min={0}
                  required
                  value={carRate}
                  onChange={(e) => setCarRate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-base font-mono font-bold tabular-nums focus:outline-none focus:border-[#0B192C]"
                />
                <div className="text-[11px] text-slate-500 mt-1">Display: {formatPkr(Number(carRate) || 0)}</div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Motorcycle Parking Rate (PKR)
                </label>
                <input
                  type="number"
                  min={0}
                  required
                  value={motorcycleRate}
                  onChange={(e) => setMotorcycleRate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-base font-mono font-bold tabular-nums focus:outline-none focus:border-[#0B192C]"
                />
                <div className="text-[11px] text-slate-500 mt-1">
                  Display: {formatPkr(Number(motorcycleRate) || 0)}
                </div>
              </div>
            </div>

            <div className="text-xs text-slate-500">
              Changing rates applies to future vehicle entries only. Previously saved entries always retain their recorded fee.
            </div>

            {ratesMsg && <div className="text-xs font-semibold text-emerald-700">{ratesMsg}</div>}

            <button
              type="submit"
              disabled={ratesSaving}
              className="rounded-lg bg-[#0B192C] text-white px-5 py-2.5 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
            >
              {ratesSaving ? 'Saving...' : 'Save Parking Rates'}
            </button>
          </form>

          {/* Working Hours & 24/7 Service */}
          <form onSubmit={handleSaveHours} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <Clock className="w-4 h-4 text-[#B5892E]" />
              <h2 className="text-base font-bold text-[#0B192C]">Staff Working Hours &amp; 24/7 Service</h2>
            </div>

            <div className="flex items-center justify-between gap-4 p-4 rounded-lg bg-slate-50 border border-slate-200">
              <div>
                <div className="text-sm font-bold text-[#0B192C]">24/7 Continuous Service</div>
                <div className="text-xs text-slate-500">
                  When enabled, portals display OPEN 24 HOURS / 7 DAYS and receipts print 24/7 Service
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIs24_7((v) => !v)}
                className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  is24_7
                    ? 'bg-[#0B192C] text-[#E8C56E]'
                    : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {is24_7 ? '24/7 Enabled' : 'Enable 24/7 Service'}
              </button>
            </div>

            {!is24_7 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Service Start Time</label>
                  <input
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Service End Time</label>
                  <input
                    type="time"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
              </div>
            )}

            <div className="text-xs text-slate-600">
              Receipt Display:{' '}
              <strong className="font-mono text-[#0B192C]">
                {formatReceiptTimings(startTime, endTime, is24_7)}
              </strong>
            </div>

            {hoursMsg && <div className="text-xs font-semibold text-emerald-700">{hoursMsg}</div>}

            <button
              type="submit"
              disabled={hoursSaving}
              className="rounded-lg bg-[#0B192C] text-white px-5 py-2.5 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
            >
              {hoursSaving ? 'Saving...' : 'Save Working Hours'}
            </button>
          </form>

          {/* Thermal Printer Configuration */}
          <form onSubmit={handleSavePrinter} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <Printer className="w-4 h-4 text-[#B5892E]" />
              <h2 className="text-base font-bold text-[#0B192C]">Thermal Printer Settings</h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Thermal Paper Width</label>
                <select
                  value={paperWidth}
                  onChange={(e) => setPaperWidth(e.target.value as PrinterPaperWidth)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
                >
                  <option value="80mm">80mm Standard Thermal</option>
                  <option value="58mm">58mm Compact Thermal</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Printing Mode</label>
                <select
                  value={printerMode}
                  onChange={(e) => setPrinterMode(e.target.value as PrinterMode)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
                >
                  <option value="browser_auto">Direct Browser Print (Shows Printer Dialog / Kiosk)</option>
                  <option value="local_bridge">Local Thermal Print Bridge (127.0.0.1:9191)</option>
                  <option value="web_serial">Direct USB / Serial Thermal (WebSerial ESC/POS)</option>
                  <option value="qz_tray">QZ Tray Service (Raw ESC/POS)</option>
                  <option value="preview_only">Disabled (Save Records Only)</option>
                </select>
              </div>
            </div>

            {(printerMode === 'qz_tray' || printerMode === 'local_bridge') && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {printerMode === 'local_bridge'
                    ? 'Installed Windows / Bridge Printer Name'
                    : 'QZ Tray Installed Printer Name'}
                </label>
                <input
                  type="text"
                  value={qzPrinterName}
                  onChange={(e) => setQzPrinterName(e.target.value)}
                  placeholder="POS-80"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
                />
              </div>
            )}

            {printerMode === 'local_bridge' && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[11px] text-slate-600 leading-relaxed">
                <strong className="text-[#0B192C]">Direct Automatic ESC/POS Printing (No Print Dialog / No PDF):</strong>{' '}
                Run <code className="font-mono bg-white px-1 py-0.5 rounded border border-slate-200">print-bridge/start-print-bridge.bat</code>{' '}
                on the gate PC (port 9191) or connect your USB printer directly with <em>Connect USB Printer</em>. Every <strong>ENTER</strong> saves once and prints 1 receipt automatically.
              </div>
            )}

            {printerMode === 'browser_auto' && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[11px] text-slate-600 leading-relaxed">
                <strong className="text-[#0B192C]">Direct Browser Print:</strong>{' '}
                Opens your Edge/Chrome system Print dialog straight to your 80mm thermal printer (no PDF download). To skip the dialog and print silently, launch Chrome/Edge with{' '}
                <code className="font-mono bg-white px-1 py-0.5 rounded border border-slate-200">--kiosk-printing</code>.
              </div>
            )}

            {printerMsg && <div className="text-xs font-semibold text-emerald-700">{printerMsg}</div>}
            {printerErr && <div className="text-xs font-semibold text-red-600">{printerErr}</div>}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={printerSaving}
                className="rounded-lg bg-[#0B192C] text-white px-5 py-2.5 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
              >
                {printerSaving ? 'Saving...' : 'Save Printer Settings'}
              </button>
              <button
                type="button"
                onClick={handleCheckPrinter}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-4 py-2.5 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                Check Printer Connection
              </button>
              <button
                type="button"
                disabled={testPrinting}
                onClick={handleTestPrint}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-4 py-2.5 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                {testPrinting ? 'Printing...' : 'Test Direct Print'}
              </button>
            </div>
          </form>
        </div>

        {/* Live Receipt Preview */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 lg:sticky lg:top-20">
          <div className="border-b border-slate-100 pb-3 mb-5">
            <h2 className="text-base font-bold text-[#0B192C]">Live Receipt Preview ({paperWidth})</h2>
            <p className="text-xs text-slate-500">Reflects business name, custom header/footer, timings, and rates</p>
          </div>
          <div className="bg-slate-100 rounded-lg p-6 flex justify-center">
            <ThermalReceipt entry={sampleReceiptEntry} settings={previewSettings} isPrintTarget={true} />
          </div>
        </div>
      </div>
    </div>
  );
};

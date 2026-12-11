import React, { useEffect, useState } from 'react';
import { Clock, Printer, Tag } from 'lucide-react';
import type { ParkingEntry, ParkingSettings, PrinterMode, PrinterPaperWidth } from '../../types/parking';
import { updatePrinterSettings, updateRates, updateWorkingHours } from '../../services/api';
import { checkPrinterStatus, isPrintLocked, triggerReceiptPrint } from '../../services/printerService';
import { formatPkr, formatReceiptTimings, getPktDateStr } from '../../utils/pktTime';
import { ThermalReceipt } from '../ThermalReceipt';

interface OwnerSettingsViewProps {
  settings: ParkingSettings;
  onSettingsUpdated: (settings: ParkingSettings) => void;
}

export const OwnerSettingsView: React.FC<OwnerSettingsViewProps> = ({ settings, onSettingsUpdated }) => {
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
    setCarRate(String(settings.carRate));
    setMotorcycleRate(String(settings.motorcycleRate));
    setStartTime(settings.serviceStartTime);
    setEndTime(settings.serviceEndTime);
    setIs24_7(settings.is24_7);
    setPaperWidth(settings.printerPaperWidth);
    setPrinterMode(settings.printerMode);
    setQzPrinterName(settings.qzPrinterName);
  }, [settings]);

  const handleSaveRates = async (e: React.FormEvent) => {
    e.preventDefault();
    setRatesSaving(true);
    setRatesMsg('');
    try {
      const res = await updateRates(Number(carRate), Number(motorcycleRate));
      onSettingsUpdated(res.settings);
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
      setPrinterMsg('Printer settings saved.');
    } catch (err) {
      setPrinterErr(err instanceof Error ? err.message : 'Failed to save printer settings.');
    } finally {
      setPrinterSaving(false);
    }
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

  const previewSettings: ParkingSettings = {
    ...settings,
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
    ticketNumber: 'SYT-TEST-0177',
    dailyTokenNumber: 177,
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

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#0B192C]">Parking Rates, Hours &amp; Printer Settings</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Configure PKR entry rates, working hours, 24/7 operation, and 80mm / 58mm thermal printing
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-6">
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
                <label className="block text-xs font-medium text-slate-600 mb-1">Automatic Printing Mode</label>
                <select
                  value={printerMode}
                  onChange={(e) => setPrinterMode(e.target.value as PrinterMode)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
                >
                  <option value="browser_auto">Browser Auto / Kiosk Silent Print</option>
                  <option value="local_bridge">Local Thermal Print Bridge (127.0.0.1:9191)</option>
                  <option value="qz_tray">QZ Tray Bridge (Raw ESC/POS)</option>
                  <option value="web_serial">WebSerial Direct USB/Serial (ESC/POS)</option>
                  <option value="preview_only">Preview Only (No Print Dialog)</option>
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
                {testPrinting ? 'Printing...' : 'Test Print Sample Receipt'}
              </button>
            </div>
          </form>
        </div>

        {/* Live Receipt Preview */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <div className="border-b border-slate-100 pb-3 mb-5">
            <h2 className="text-base font-bold text-[#0B192C]">Live Receipt Preview ({paperWidth})</h2>
            <p className="text-xs text-slate-500">Reflects current timings and rate settings</p>
          </div>
          <div className="bg-slate-100 rounded-lg p-6 flex justify-center">
            <ThermalReceipt entry={sampleReceiptEntry} settings={previewSettings} isPrintTarget={true} />
          </div>
        </div>
      </div>
    </div>
  );
};

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  Printer,
  RotateCcw,
  Search,
} from 'lucide-react';
import type {
  EntryModificationRecord,
  HistoryDatePreset,
  HistoryPeriodSummary,
  HistorySortOption,
  ParkingEntry,
  ParkingSettings,
  StaffAccount,
} from '../../types/parking';
import {
  deleteOwnerEntry,
  editOwnerEntry,
  fetchOwnerEntryHistory,
  fetchOwnerRecords,
  fetchStaffAccounts,
  restoreOwnerEntry,
  undoOwnerEntryEdit,
} from '../../services/api';
import { useFirebaseSync } from '../../services/firebaseSync';
import { isPrintLocked, triggerReceiptPrint } from '../../services/printerService';
import { isRealtimeConnected, subscribeRealtimeEvents } from '../../services/realtime';
import { formatPkr, formatPktDate, formatPktShortTime, getPktDateStr } from '../../utils/pktTime';
import { EntryDetailsModal } from '../EntryDetailsModal';
import { EntryModHistoryModal } from '../staff/EntryModHistoryModal';

interface OwnerRecordsViewProps {
  settings: ParkingSettings;
}

const DATE_PRESETS: Array<{ id: HistoryDatePreset; label: string }> = [
  { id: 'all', label: 'All Records' },
  { id: 'today', label: "Today's Records" },
  { id: 'yesterday', label: "Yesterday's Records" },
  { id: 'last7days', label: 'Last 7 Days' },
  { id: 'last30days', label: 'Last 30 Days' },
  { id: 'lastWeek', label: 'Last Week' },
  { id: 'lastMonth', label: 'Last Month' },
  { id: 'lastYear', label: 'Last Year' },
  { id: 'thisMonth', label: 'This Month' },
  { id: 'thisYear', label: 'This Year' },
  { id: 'custom', label: 'Custom Date Search' },
];

export const OwnerRecordsView: React.FC<OwnerRecordsViewProps> = ({ settings }) => {
  const { cloudEntries, cloudRole, refreshHistoricalCloudEntries, mirrorEntryUpdateToCloud } = useFirebaseSync();
  const [search, setSearch] = useState('');
  const [vehicleType, setVehicleType] = useState<'all' | 'car' | 'motorcycle'>('all');
  const [staffId, setStaffId] = useState<string>('all');
  const [datePreset, setDatePreset] = useState<HistoryDatePreset>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [exactDate, setExactDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [sort, setSort] = useState<HistorySortOption>('date_desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [includeDeleted, setIncludeDeleted] = useState(false);

  const [records, setRecords] = useState<ParkingEntry[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [carCount, setCarCount] = useState(0);
  const [motorcycleCount, setMotorcycleCount] = useState(0);
  const [totalAmount, setTotalAmount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [periodSummaries, setPeriodSummaries] = useState<HistoryPeriodSummary | null>(null);

  const [staffList, setStaffList] = useState<StaffAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [printNotice, setPrintNotice] = useState('');
  const [manageEntry, setManageEntry] = useState<ParkingEntry | null>(null);
  const [detailsEntry, setDetailsEntry] = useState<ParkingEntry | null>(null);
  const [entryHistory, setEntryHistory] = useState<EntryModificationRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const requestSeqRef = useRef(0);

  const cloudEntriesSig = useMemo(
    () =>
      cloudEntries
        .map(
          (e) =>
            `${e.clientEntryId}:${e.vehicleRegistration}:${e.vehicleType}:${e.parkingAmount}:${Boolean(
              e.isDeleted
            )}:${Number(e.editCount || 0)}`
        )
        .join('|'),
    [cloudEntries]
  );
  const prevCloudSigRef = useRef(cloudEntriesSig);

  const loadStaffDropdown = useCallback(() => {
    fetchStaffAccounts()
      .then((res) => setStaffList(res.staff))
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadStaffDropdown();
  }, [loadStaffDropdown]);

  const loadRecords = useCallback(
    async (silent = false) => {
      const seq = ++requestSeqRef.current;
      if (!silent) {
        setLoading(true);
      }
      setError('');
      try {
        const res = await fetchOwnerRecords({
          search: search.trim(),
          vehicleType,
          staffId,
          datePreset,
          startDate: datePreset === 'custom' ? startDate : '',
          endDate: datePreset === 'custom' ? endDate : '',
          exactDate,
          startTime,
          endTime,
          includeDeleted,
          sort,
          limit: pageSize,
          offset: (page - 1) * pageSize,
        });
        if (seq !== requestSeqRef.current) return;
        setRecords(res.records);
        setTotalCount(res.totalCount);
        setCarCount(res.carCount);
        setMotorcycleCount(res.motorcycleCount);
        setTotalAmount(res.totalAmount);
        setTotalPages(res.totalPages);
        setPeriodSummaries(res.periodSummaries);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Failed to load parking records.');
        }
      } finally {
        if (seq === requestSeqRef.current && !silent) {
          setLoading(false);
        }
      }
    },
    [
      search,
      vehicleType,
      staffId,
      datePreset,
      startDate,
      endDate,
      exactDate,
      startTime,
      endTime,
      includeDeleted,
      sort,
      page,
      pageSize,
    ]
  );

  useEffect(() => {
    const t = setTimeout(() => void loadRecords(false), 180);
    return () => clearTimeout(t);
  }, [loadRecords]);

  useEffect(() => {
    return subscribeRealtimeEvents((evt) => {
      if (
        evt.type === 'entry_created' ||
        evt.type === 'entry_updated' ||
        evt.type === 'entry_deleted' ||
        evt.type === 'entries_synced' ||
        evt.type === 'drive_sync_updated' ||
        evt.type === 'data_cleared' ||
        evt.type === 'day_rollover'
      ) {
        void loadRecords(true);
      } else if (evt.type === 'staff_updated') {
        loadStaffDropdown();
        void loadRecords(true);
      }
    });
  }, [loadRecords, loadStaffDropdown]);

  useEffect(() => {
    if (cloudRole === 'admin') {
      void refreshHistoricalCloudEntries().catch(() => {});
    }
  }, [cloudRole, refreshHistoricalCloudEntries]);

  useEffect(() => {
    if (prevCloudSigRef.current === cloudEntriesSig) return;
    prevCloudSigRef.current = cloudEntriesSig;
    void loadRecords(true);
  }, [cloudEntriesSig, loadRecords]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadRecords(true);
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible' && !isRealtimeConnected()) {
        void loadRecords(true);
      }
    }, 4000);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(interval);
    };
  }, [loadRecords]);

  const handleSelectPreset = (preset: HistoryDatePreset) => {
    setDatePreset(preset);
    setExactDate('');
    if (preset !== 'custom') {
      setStartDate('');
      setEndDate('');
    }
    setPage(1);
  };

  const handleClearFilters = () => {
    setSearch('');
    setVehicleType('all');
    setStaffId('all');
    setDatePreset('all');
    setStartDate('');
    setEndDate('');
    setExactDate('');
    setStartTime('');
    setEndTime('');
    setSort('date_desc');
    setIncludeDeleted(false);
    setPage(1);
  };

  const fetchExportRecords = async () => {
    const res = await fetchOwnerRecords({
      search: search.trim(),
      vehicleType,
      staffId,
      datePreset,
      startDate: datePreset === 'custom' ? startDate : '',
      endDate: datePreset === 'custom' ? endDate : '',
      exactDate,
      startTime,
      endTime,
      includeDeleted,
      sort,
      limit: 10000,
      offset: 0,
    });
    return res.records;
  };

  const escapeCsvField = (val: string | number) => {
    const str = String(val);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const handleExportCsv = async () => {
    setError('');
    try {
      const exportRecords = await fetchExportRecords();
      const headers = [
        'No.',
        'Ticket Number',
        'Daily Token Number',
        'Vehicle Registration',
        'Vehicle Type',
        'Amount (PKR)',
        'Date',
        'Entry Time',
        'Staff Member',
        'Sync Status',
        'Device ID',
      ];
      const lines = [
        headers.map(escapeCsvField).join(','),
        ...exportRecords.map((r, idx) =>
          [
            idx + 1,
            r.ticketNumber,
            r.dailyTokenNumber,
            r.vehicleRegistration,
            r.vehicleType === 'car' ? 'Car' : 'Motorcycle',
            r.parkingAmount,
            formatPktDate(r.entryDatetime),
            formatPktShortTime(r.entryDatetime),
            r.staffName,
            r.syncStatus,
            r.deviceId,
          ]
            .map(escapeCsvField)
            .join(',')
        ),
      ];
      const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sheikh-yaseen-tower-records-${getPktDateStr()}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV export failed.');
    }
  };

  const handleExportExcel = async () => {
    setError('');
    try {
      const exportRecords = await fetchExportRecords();
      type ExportRow = {
        rowNum: number;
        ticketNumber: string;
        dailyTokenNumber: number;
        vehicleRegistration: string;
        vehicleType: string;
        parkingAmount: number;
        date: string;
        entryTime: string;
        staffName: string;
        syncStatus: string;
        deviceId: string;
      };
      const objects: ExportRow[] = exportRecords.map((r, idx) => ({
        rowNum: idx + 1,
        ticketNumber: r.ticketNumber,
        dailyTokenNumber: r.dailyTokenNumber,
        vehicleRegistration: r.vehicleRegistration,
        vehicleType: r.vehicleType === 'car' ? 'Car' : 'Motorcycle',
        parkingAmount: r.parkingAmount,
        date: formatPktDate(r.entryDatetime),
        entryTime: formatPktShortTime(r.entryDatetime),
        staffName: r.staffName,
        syncStatus: r.syncStatus,
        deviceId: r.deviceId,
      }));

      const columns = [
        { column: 'No.', type: Number, value: (row: ExportRow) => row.rowNum, width: 8 },
        { column: 'Ticket Number', type: String, value: (row: ExportRow) => row.ticketNumber, width: 22 },
        { column: 'Daily Token Number', type: Number, value: (row: ExportRow) => row.dailyTokenNumber, width: 18 },
        { column: 'Vehicle Registration', type: String, value: (row: ExportRow) => row.vehicleRegistration, width: 20 },
        { column: 'Vehicle Type', type: String, value: (row: ExportRow) => row.vehicleType, width: 14 },
        { column: 'Amount (PKR)', type: Number, value: (row: ExportRow) => row.parkingAmount, width: 14 },
        { column: 'Date', type: String, value: (row: ExportRow) => row.date, width: 14 },
        { column: 'Entry Time', type: String, value: (row: ExportRow) => row.entryTime, width: 14 },
        { column: 'Staff Member', type: String, value: (row: ExportRow) => row.staffName, width: 18 },
        { column: 'Sync Status', type: String, value: (row: ExportRow) => row.syncStatus, width: 14 },
        { column: 'Device ID', type: String, value: (row: ExportRow) => row.deviceId, width: 18 },
      ];

      const { default: writeXlsxFile } = await import('write-excel-file/browser');
      await writeXlsxFile(objects, {
        columns,
        sheet: 'Parking Entries',
      }).toFile(`sheikh-yaseen-tower-records-${getPktDateStr()}.xlsx`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Excel export failed.');
    }
  };

  const openManageModal = async (entry: ParkingEntry) => {
    setManageEntry(entry);
    setEntryHistory([]);
    if (!entry.id) return;
    setLoadingHistory(true);
    try {
      const res = await fetchOwnerEntryHistory(entry.id);
      setEntryHistory(res.history);
    } catch {
      // ignore
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleDirectPrint = async (entry: ParkingEntry) => {
    if (printingId || isPrintLocked()) return;
    setPrintingId(entry.clientEntryId);
    setError('');
    setPrintNotice('');
    try {
      await triggerReceiptPrint(entry, settings, true);
      setPrintNotice(`Printed receipt directly for ${entry.vehicleRegistration} (Token #${entry.dailyTokenNumber}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Direct thermal print failed.');
    } finally {
      setPrintingId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0B192C]">Parking Records &amp; History</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Permanent multi-device parking history · All cars, motorcycles, dates, and financial summaries preserved
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0B192C] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#132948] cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#E8C56E]" />
            Export Excel
          </button>
        </div>
      </div>

      {/* Period Summary Cards (Daily / Weekly / Monthly / Yearly) */}
      {periodSummaries && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Daily Summary (Today)</div>
            <div className="text-xl font-bold font-mono text-[#0B192C] mt-1 tabular-nums">
              {periodSummaries.daily.count} <span className="text-xs font-normal text-slate-500">vehicles</span>
            </div>
            <div className="text-[11px] text-slate-600 mt-1">
              Cars: <strong>{periodSummaries.daily.carCount}</strong> · Bikes: <strong>{periodSummaries.daily.motorcycleCount}</strong> ·{' '}
              <span className="font-mono font-semibold text-[#0B192C]">{formatPkr(periodSummaries.daily.amount)}</span>
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Weekly Summary (7d)</div>
            <div className="text-xl font-bold font-mono text-[#0B192C] mt-1 tabular-nums">
              {periodSummaries.weekly.count} <span className="text-xs font-normal text-slate-500">vehicles</span>
            </div>
            <div className="text-[11px] text-slate-600 mt-1">
              Cars: <strong>{periodSummaries.weekly.carCount}</strong> · Bikes: <strong>{periodSummaries.weekly.motorcycleCount}</strong> ·{' '}
              <span className="font-mono font-semibold text-[#0B192C]">{formatPkr(periodSummaries.weekly.amount)}</span>
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Monthly Summary</div>
            <div className="text-xl font-bold font-mono text-[#0B192C] mt-1 tabular-nums">
              {periodSummaries.monthly.count} <span className="text-xs font-normal text-slate-500">vehicles</span>
            </div>
            <div className="text-[11px] text-slate-600 mt-1">
              Cars: <strong>{periodSummaries.monthly.carCount}</strong> · Bikes: <strong>{periodSummaries.monthly.motorcycleCount}</strong> ·{' '}
              <span className="font-mono font-semibold text-[#0B192C]">{formatPkr(periodSummaries.monthly.amount)}</span>
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Yearly Summary</div>
            <div className="text-xl font-bold font-mono text-[#0B192C] mt-1 tabular-nums">
              {periodSummaries.yearly.count} <span className="text-xs font-normal text-slate-500">vehicles</span>
            </div>
            <div className="text-[11px] text-slate-600 mt-1">
              Cars: <strong>{periodSummaries.yearly.carCount}</strong> · Bikes: <strong>{periodSummaries.yearly.motorcycleCount}</strong> ·{' '}
              <span className="font-mono font-semibold text-[#0B192C]">{formatPkr(periodSummaries.yearly.amount)}</span>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
      {printNotice && !error && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
          {printNotice}
        </div>
      )}

      {/* Quick Date Preset Buttons */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-slate-600">Date Filter Presets (PKT)</div>
          <button
            type="button"
            onClick={handleClearFilters}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            Clear Filters
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {DATE_PRESETS.map((p) => {
            const active = datePreset === p.id && !exactDate;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelectPreset(p.id)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-semibold border transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#0B192C] text-white border-[#0B192C]'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Search, Type, Staff, Sort & Time/Date Inputs */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 pt-1">
          <div className="lg:col-span-2">
            <label className="block text-xs font-medium text-slate-500 mb-1">
              Search Vehicle No., Token (#5), Ticket, or Date
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="e.g. ABC-123, #5, SYT-..., or 2026-12-17"
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Vehicle Type</label>
            <select
              value={vehicleType}
              onChange={(e) => {
                setVehicleType(e.target.value as 'all' | 'car' | 'motorcycle');
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
            >
              <option value="all">All Vehicles</option>
              <option value="car">Cars Only</option>
              <option value="motorcycle">Motorcycles Only</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Staff Member</label>
            <select
              value={staffId}
              onChange={(e) => {
                setStaffId(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
            >
              <option value="all">All Staff</option>
              {staffList.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.fullName}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Sort Order</label>
            <select
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as HistorySortOption);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
            >
              <option value="date_desc">Date: Newest First</option>
              <option value="date_asc">Date: Oldest First</option>
              <option value="token_desc">Token: High to Low</option>
              <option value="token_asc">Token: Low to High</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Exact Date (Optional)</label>
            <input
              type="date"
              value={exactDate}
              onChange={(e) => {
                setExactDate(e.target.value);
                if (e.target.value) {
                  setDatePreset('custom');
                }
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
            />
          </div>
        </div>

        {/* Custom Date & Optional Time Range Search */}
        {(datePreset === 'custom' || startTime || endTime || startDate || endDate) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Start Date (PKT)</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setDatePreset('custom');
                  setExactDate('');
                  setStartDate(e.target.value);
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">End Date (PKT)</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => {
                  setDatePreset('custom');
                  setExactDate('');
                  setEndDate(e.target.value);
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Start Time (Optional PKT)</label>
              <input
                type="time"
                value={startTime}
                onChange={(e) => {
                  setStartTime(e.target.value);
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">End Time (Optional PKT)</label>
              <input
                type="time"
                value={endTime}
                onChange={(e) => {
                  setEndTime(e.target.value);
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
              />
            </div>
          </div>
        )}
      </div>

      {/* Totals Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-1 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-4">
          <span>
            Matching Records: <strong className="text-[#0B192C] font-mono tabular-nums">{totalCount}</strong>
          </span>
          <span>
            Cars: <strong className="text-[#0B192C] font-mono tabular-nums">{carCount}</strong>
          </span>
          <span>
            Motorcycles: <strong className="text-[#0B192C] font-mono tabular-nums">{motorcycleCount}</strong>
          </span>
          <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={includeDeleted}
              onChange={(e) => {
                setIncludeDeleted(e.target.checked);
                setPage(1);
              }}
              className="rounded border-slate-300"
            />
            <span>Show Soft-Deleted Entries</span>
          </label>
        </div>
        <div>
          Filtered Total Amount:{' '}
          <strong className="text-[#0B192C] font-mono tabular-nums text-sm">{formatPkr(totalAmount)}</strong>
        </div>
      </div>

      {/* Records Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
              <tr>
                <th className="text-left font-semibold px-3 py-3">No.</th>
                <th className="text-left font-semibold px-3 py-3">Vehicle Number</th>
                <th className="text-left font-semibold px-3 py-3">Type</th>
                <th className="text-left font-semibold px-3 py-3">Token Number</th>
                <th className="text-left font-semibold px-3 py-3">Date</th>
                <th className="text-left font-semibold px-3 py-3">Entry Time</th>
                <th className="text-left font-semibold px-3 py-3">Ticket No.</th>
                <th className="text-right font-semibold px-3 py-3">Amount</th>
                <th className="text-left font-semibold px-3 py-3">Staff</th>
                <th className="text-right font-semibold px-3 py-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && records.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-400">
                    Loading parking records...
                  </td>
                </tr>
              ) : records.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-500">
                    No parking records match the selected filters.
                  </td>
                </tr>
              ) : (
                records.map((entry, idx) => (
                  <tr key={entry.clientEntryId} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-500 tabular-nums">
                      {(page - 1) * pageSize + idx + 1}
                    </td>
                    <td className="px-3 py-2.5 font-mono font-bold text-[#0B192C]">
                      <span className={entry.isDeleted ? 'line-through text-slate-400' : ''}>
                        {entry.vehicleRegistration}
                      </span>
                      {entry.isDeleted && (
                        <span className="ml-2 text-[11px] font-semibold text-red-700">(Deleted)</span>
                      )}
                      {!entry.isDeleted && (entry.editCount || 0) > 0 && (
                        <span className="ml-2 text-[11px] font-medium text-[#B5892E]">
                          (Edited {entry.editCount}x)
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 capitalize text-slate-700">{entry.vehicleType}</td>
                    <td className="px-3 py-2.5 font-mono font-bold text-[#0B192C] tabular-nums">
                      #{entry.dailyTokenNumber}
                      {entry.offlineTokenRef ? (
                        <span className="ml-1 text-[11px] font-normal text-slate-400">
                          (off #{entry.offlineTokenRef})
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600 tabular-nums">
                      {formatPktDate(entry.entryDatetime)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600 tabular-nums">
                      {formatPktShortTime(entry.entryDatetime)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600">{entry.ticketNumber}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-[#0B192C]">
                      {formatPkr(entry.parkingAmount)}
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">{entry.staffName}</td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setDetailsEntry(entry)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          Details
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(printingId)}
                          onClick={() => void handleDirectPrint(entry)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                        >
                          <Printer className="w-3 h-3" />
                          {printingId === entry.clientEntryId ? 'Printing...' : 'Print'}
                        </button>
                        {entry.id && (
                          <button
                            type="button"
                            onClick={() => void openManageModal(entry)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            Manage
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div className="px-4 py-3 border-t border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <span>Rows per page:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono"
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
              <option value={250}>250</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span className="font-mono">
              Page {page} of {totalPages} ({totalCount} total)
            </span>
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-semibold text-[#0B192C] hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-semibold text-[#0B192C] hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Individual Record Details Modal */}
      {detailsEntry && (
        <EntryDetailsModal
          entry={detailsEntry}
          showFinancial={true}
          showDriveStatus={true}
          canPrint={true}
          onPrint={() => void handleDirectPrint(detailsEntry)}
          onClose={() => setDetailsEntry(null)}
        />
      )}

      {/* Edit / Undo / Delete / Restore / History Modal */}
      {manageEntry && manageEntry.id && (
        <EntryModHistoryModal
          entry={manageEntry}
          isOwner={true}
          canEdit={true}
          canUndo={true}
          canDelete={true}
          canRestore={true}
          showFinancial={true}
          history={entryHistory}
          loadingHistory={loadingHistory}
          onClose={() => setManageEntry(null)}
          onEdit={async (payload) => {
            const res = await editOwnerEntry(manageEntry.id!, payload);
            if (res.entry) {
              void mirrorEntryUpdateToCloud(res.entry).catch(() => {});
            }
            await loadRecords(true);
          }}
          onUndo={async (reason) => {
            const res = await undoOwnerEntryEdit(manageEntry.id!, reason);
            if (res.entry) {
              void mirrorEntryUpdateToCloud(res.entry).catch(() => {});
            }
            await loadRecords(true);
          }}
          onDelete={async (reason) => {
            const res = await deleteOwnerEntry(manageEntry.id!, reason);
            if (res.entry) {
              void mirrorEntryUpdateToCloud(res.entry).catch(() => {});
            }
            await loadRecords(true);
          }}
          onRestore={async () => {
            const res = await restoreOwnerEntry(manageEntry.id!);
            if (res.entry) {
              void mirrorEntryUpdateToCloud(res.entry).catch(() => {});
            }
            await loadRecords(true);
          }}
        />
      )}
    </div>
  );
};

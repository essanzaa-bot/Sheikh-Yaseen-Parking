import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  History,
  Printer,
  RotateCcw,
  Search,
} from 'lucide-react';
import type {
  AuthUser,
  EntryModificationRecord,
  HistoryDatePreset,
  HistoryPeriodSummary,
  HistorySortOption,
  ParkingEntry,
  ParkingSettings,
  VehicleType,
} from '../../types/parking';
import {
  deleteStaffEntry,
  editStaffEntry,
  fetchStaffEntries,
  fetchStaffEntryHistory,
  fetchStaffExportRecords,
  undoStaffEntryEdit,
} from '../../services/api';
import { useFirebaseSync } from '../../services/firebaseSync';
import { isPrintLocked, triggerReceiptPrint } from '../../services/printerService';
import { isRealtimeConnected, subscribeRealtimeEvents } from '../../services/realtime';
import { formatPkr, formatPktDate, formatPktShortTime, getPktDateStr } from '../../utils/pktTime';
import { EntryDetailsModal } from '../EntryDetailsModal';
import { EntryModHistoryModal } from './EntryModHistoryModal';

interface StaffHistoryViewProps {
  user: AuthUser;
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

export const StaffHistoryView: React.FC<StaffHistoryViewProps> = ({ user, settings }) => {
  const { cloudEntries, cloudRole, refreshHistoricalCloudEntries, mirrorEntryUpdateToCloud } = useFirebaseSync();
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

  const [search, setSearch] = useState('');
  const [datePreset, setDatePreset] = useState<HistoryDatePreset>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [exactDate, setExactDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [sort, setSort] = useState<HistorySortOption>('date_desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const [records, setRecords] = useState<ParkingEntry[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [carCount, setCarCount] = useState(0);
  const [motorcycleCount, setMotorcycleCount] = useState(0);
  const [totalAmount, setTotalAmount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [periodSummaries, setPeriodSummaries] = useState<HistoryPeriodSummary | null>(null);
  const [financialAllowed, setFinancialAllowed] = useState(user.permissions.viewFinancialReports);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Direct Reprint state
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [printNotice, setPrintNotice] = useState('');

  // Details / Edit / Undo / Delete / History Modals
  const [detailsEntry, setDetailsEntry] = useState<ParkingEntry | null>(null);
  const [activeEntry, setActiveEntry] = useState<ParkingEntry | null>(null);
  const [entryHistory, setEntryHistory] = useState<EntryModificationRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const isBoth = user.department === 'both';
  const [vehicleFilter, setVehicleFilter] = useState<'all' | VehicleType>('all');
  const requestSeqRef = useRef(0);
  const deptLabel = isBoth
    ? vehicleFilter === 'car'
      ? 'Car'
      : vehicleFilter === 'motorcycle'
      ? 'Motorcycle'
      : 'All Vehicles'
    : user.department === 'motorcycle'
    ? 'Motorcycle'
    : 'Car';

  const canEdit = user.permissions.editEntry;
  const canUndo = user.permissions.undoEditEntry;
  const canDelete = user.permissions.deleteEntry;
  const canPrint = user.permissions.printReceipts;
  const canExport = user.permissions.exportReports;

  const loadRecords = useCallback(
    async (silent = false) => {
      const seq = ++requestSeqRef.current;
      if (!silent) setLoading(true);
      setError('');
      try {
        const res = await fetchStaffEntries({
          search: search.trim(),
          datePreset,
          startDate: datePreset === 'custom' ? startDate : '',
          endDate: datePreset === 'custom' ? endDate : '',
          exactDate,
          startTime,
          endTime,
          sort,
          vehicleType: isBoth ? vehicleFilter : undefined,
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
        setFinancialAllowed(res.financialAllowed);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Failed to load department history.');
        }
      } finally {
        if (seq === requestSeqRef.current && !silent) setLoading(false);
      }
    },
    [
      search,
      datePreset,
      startDate,
      endDate,
      exactDate,
      startTime,
      endTime,
      sort,
      isBoth,
      vehicleFilter,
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
        evt.type === 'data_cleared' ||
        evt.type === 'day_rollover' ||
        evt.type === 'permissions_updated'
      ) {
        void loadRecords(true);
      }
    });
  }, [loadRecords]);

  useEffect(() => {
    if (cloudRole === 'admin' || cloudRole === 'operator') {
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
    }, 5000);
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
    setVehicleFilter('all');
    setDatePreset('all');
    setStartDate('');
    setEndDate('');
    setExactDate('');
    setStartTime('');
    setEndTime('');
    setSort('date_desc');
    setPage(1);
  };

  const openManageModal = async (entry: ParkingEntry) => {
    setActiveEntry(entry);
    setEntryHistory([]);
    if (!entry.id) return;
    setLoadingHistory(true);
    try {
      const res = await fetchStaffEntryHistory(entry.id);
      setEntryHistory(res.history);
    } catch {
      // keep empty list if history unavailable
    } finally {
      setLoadingHistory(false);
    }
  };

  const escapeCsvField = (val: string | number) => {
    const str = String(val);
    if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
    return str;
  };

  const handleExportCsv = async () => {
    setError('');
    try {
      const res = await fetchStaffExportRecords({
        search: search.trim(),
        startDate: datePreset === 'custom' ? startDate : undefined,
        endDate: datePreset === 'custom' ? endDate : undefined,
        vehicleType: isBoth && vehicleFilter !== 'all' ? vehicleFilter : undefined,
      });
      const includeFinance = res.financialAllowed;
      const headers = [
        'No.',
        'Ticket Number',
        'Daily Token Number',
        'Vehicle Registration',
        'Department',
        ...(includeFinance ? ['Amount (PKR)'] : []),
        'Date',
        'Entry Time',
        'Staff Member',
      ];
      const lines = [
        headers.map(escapeCsvField).join(','),
        ...res.records.map((r, idx) =>
          [
            idx + 1,
            r.ticketNumber,
            r.dailyTokenNumber,
            r.vehicleRegistration,
            r.vehicleType === 'car' ? 'Car' : 'Motorcycle',
            ...(includeFinance ? [r.parkingAmount] : []),
            formatPktDate(r.entryDatetime),
            formatPktShortTime(r.entryDatetime),
            r.staffName,
          ]
            .map(escapeCsvField)
            .join(',')
        ),
      ];
      const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sheikh-yaseen-${user.department || 'dept'}-history-${getPktDateStr()}.csv`;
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
      const res = await fetchStaffExportRecords({
        search: search.trim(),
        startDate: datePreset === 'custom' ? startDate : undefined,
        endDate: datePreset === 'custom' ? endDate : undefined,
        vehicleType: isBoth && vehicleFilter !== 'all' ? vehicleFilter : undefined,
      });
      const includeFinance = res.financialAllowed;
      type Row = {
        rowNum: number;
        ticketNumber: string;
        dailyTokenNumber: number;
        vehicleRegistration: string;
        department: string;
        parkingAmount: number;
        date: string;
        entryTime: string;
        staffName: string;
      };
      const rows: Row[] = res.records.map((r, idx) => ({
        rowNum: idx + 1,
        ticketNumber: r.ticketNumber,
        dailyTokenNumber: r.dailyTokenNumber,
        vehicleRegistration: r.vehicleRegistration,
        department: r.vehicleType === 'car' ? 'Car' : 'Motorcycle',
        parkingAmount: r.parkingAmount,
        date: formatPktDate(r.entryDatetime),
        entryTime: formatPktShortTime(r.entryDatetime),
        staffName: r.staffName,
      }));
      const columns = [
        { column: 'No.', type: Number, value: (row: Row) => row.rowNum, width: 8 },
        { column: 'Ticket Number', type: String, value: (row: Row) => row.ticketNumber, width: 22 },
        { column: 'Daily Token Number', type: Number, value: (row: Row) => row.dailyTokenNumber, width: 18 },
        { column: 'Vehicle Registration', type: String, value: (row: Row) => row.vehicleRegistration, width: 20 },
        { column: 'Department', type: String, value: (row: Row) => row.department, width: 14 },
        ...(includeFinance
          ? [{ column: 'Amount (PKR)', type: Number, value: (row: Row) => row.parkingAmount, width: 14 }]
          : []),
        { column: 'Date', type: String, value: (row: Row) => row.date, width: 14 },
        { column: 'Entry Time', type: String, value: (row: Row) => row.entryTime, width: 14 },
        { column: 'Staff Member', type: String, value: (row: Row) => row.staffName, width: 18 },
      ];
      const { default: writeXlsxFile } = await import('write-excel-file/browser');
      await writeXlsxFile(rows, {
        columns,
        sheet: `${deptLabel} Parking History`,
      }).toFile(`sheikh-yaseen-${user.department || 'dept'}-history-${getPktDateStr()}.xlsx`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Excel export failed.');
    }
  };

  const handleDirectPrint = async (entry: ParkingEntry) => {
    if (printingId || isPrintLocked() || !canPrint) return;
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
    <main className="max-w-6xl w-full mx-auto px-6 py-8 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-[#B5892E]">
            {deptLabel} Management Department
          </div>
          <h1 className="text-2xl font-bold text-[#0B192C] mt-0.5">{deptLabel} Parking History</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Search, inspect, and manage {deptLabel.toLowerCase()} parking entries permitted for your account
          </p>
        </div>

        {canExport && (
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => void handleExportExcel()}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0B192C] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#132948] cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#E8C56E]" />
              Export Excel
            </button>
          </div>
        )}
      </div>

      {/* Period Summary Cards (Department-Scoped & Financial-Gated) */}
      {periodSummaries && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Today</div>
            <div className="text-xl font-bold font-mono text-[#0B192C] mt-1 tabular-nums">
              {periodSummaries.daily.count} <span className="text-xs font-normal text-slate-500">entries</span>
            </div>
            {financialAllowed && (
              <div className="text-[11px] font-mono font-semibold text-[#0B192C] mt-1">
                {formatPkr(periodSummaries.daily.amount)}
              </div>
            )}
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Weekly (7d)</div>
            <div className="text-xl font-bold font-mono text-[#0B192C] mt-1 tabular-nums">
              {periodSummaries.weekly.count} <span className="text-xs font-normal text-slate-500">entries</span>
            </div>
            {financialAllowed && (
              <div className="text-[11px] font-mono font-semibold text-[#0B192C] mt-1">
                {formatPkr(periodSummaries.weekly.amount)}
              </div>
            )}
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">This Month</div>
            <div className="text-xl font-bold font-mono text-[#0B192C] mt-1 tabular-nums">
              {periodSummaries.monthly.count} <span className="text-xs font-normal text-slate-500">entries</span>
            </div>
            {financialAllowed && (
              <div className="text-[11px] font-mono font-semibold text-[#0B192C] mt-1">
                {formatPkr(periodSummaries.monthly.amount)}
              </div>
            )}
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">This Year</div>
            <div className="text-xl font-bold font-mono text-[#0B192C] mt-1 tabular-nums">
              {periodSummaries.yearly.count} <span className="text-xs font-normal text-slate-500">entries</span>
            </div>
            {financialAllowed && (
              <div className="text-[11px] font-mono font-semibold text-[#0B192C] mt-1">
                {formatPkr(periodSummaries.yearly.amount)}
              </div>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
      {printNotice && !error && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 font-medium">
          {printNotice}
        </div>
      )}

      {/* Search, Presets & Date/Time Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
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

        <div className={`grid grid-cols-1 sm:grid-cols-2 ${isBoth ? 'lg:grid-cols-5' : 'lg:grid-cols-4'} gap-3 pt-1`}>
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
                placeholder="e.g. ABC-123, #5, SYT-..."
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
              />
            </div>
          </div>

          {isBoth && (
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Vehicle Type</label>
              <select
                value={vehicleFilter}
                onChange={(e) => {
                  setVehicleFilter(e.target.value as 'all' | VehicleType);
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold bg-white focus:outline-none focus:border-[#0B192C]"
              >
                <option value="all">All Vehicles</option>
                <option value="car">Car</option>
                <option value="motorcycle">Motorcycle</option>
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Sort Order</label>
            <select
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as HistorySortOption);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold bg-white focus:outline-none focus:border-[#0B192C]"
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
                if (e.target.value) setDatePreset('custom');
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
            />
          </div>
        </div>

        {(datePreset === 'custom' || startTime || endTime || startDate || endDate) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">From Date (PKT)</label>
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
              <label className="block text-xs font-medium text-slate-500 mb-1">To Date (PKT)</label>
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

      {/* Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-1 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-4">
          <span>
            Matching Records: <strong className="text-[#0B192C] font-mono tabular-nums">{totalCount}</strong>
          </span>
          {(isBoth || user.department === 'car') && (
            <span>
              Cars: <strong className="text-[#0B192C] font-mono tabular-nums">{carCount}</strong>
            </span>
          )}
          {(isBoth || user.department === 'motorcycle') && (
            <span>
              Motorcycles: <strong className="text-[#0B192C] font-mono tabular-nums">{motorcycleCount}</strong>
            </span>
          )}
        </div>
        {financialAllowed && (
          <div>
            Filtered Department Total:{' '}
            <strong className="text-[#0B192C] font-mono tabular-nums text-sm">{formatPkr(totalAmount)}</strong>
          </div>
        )}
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
                {financialAllowed && <th className="text-right font-semibold px-3 py-3">Amount</th>}
                <th className="text-left font-semibold px-3 py-3">Staff</th>
                <th className="text-right font-semibold px-3 py-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && records.length === 0 ? (
                <tr>
                  <td colSpan={financialAllowed ? 10 : 9} className="px-4 py-10 text-center text-slate-400">
                    Loading {deptLabel.toLowerCase()} records...
                  </td>
                </tr>
              ) : records.length === 0 ? (
                <tr>
                  <td colSpan={financialAllowed ? 10 : 9} className="px-4 py-10 text-center text-slate-500">
                    No {deptLabel.toLowerCase()} entries match your filters.
                  </td>
                </tr>
              ) : (
                records.map((entry, idx) => (
                  <tr key={entry.clientEntryId} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-500 tabular-nums">
                      {(page - 1) * pageSize + idx + 1}
                    </td>
                    <td className="px-3 py-2.5 font-mono font-bold text-[#0B192C]">
                      <span>{entry.vehicleRegistration}</span>
                      {(entry.editCount || 0) > 0 && (
                        <span className="ml-2 text-[11px] font-medium text-[#B5892E]">
                          (Edited {entry.editCount}x)
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-xs font-semibold text-slate-700 capitalize">
                      {entry.vehicleType}
                    </td>
                    <td className="px-3 py-2.5 font-mono font-bold text-[#0B192C] tabular-nums">
                      #{entry.dailyTokenNumber}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600 tabular-nums">
                      {formatPktDate(entry.entryDatetime)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600 tabular-nums">
                      {formatPktShortTime(entry.entryDatetime)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600">{entry.ticketNumber}</td>
                    {financialAllowed && (
                      <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-[#0B192C]">
                        {formatPkr(entry.parkingAmount)}
                      </td>
                    )}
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
                        {canPrint && (
                          <button
                            type="button"
                            disabled={Boolean(printingId)}
                            onClick={() => void handleDirectPrint(entry)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                          >
                            <Printer className="w-3 h-3" />
                            {printingId === entry.clientEntryId ? 'Printing...' : 'Print'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void openManageModal(entry)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                        >
                          {canEdit || canUndo || canDelete ? (
                            <>
                              <Edit3 className="w-3 h-3" />
                              Manage
                            </>
                          ) : (
                            <>
                              <History className="w-3 h-3" />
                              Trail
                            </>
                          )}
                        </button>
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

      {/* Record Details Modal */}
      {detailsEntry && (
        <EntryDetailsModal
          entry={detailsEntry}
          showFinancial={financialAllowed}
          showDriveStatus={false}
          canPrint={canPrint}
          onPrint={() => void handleDirectPrint(detailsEntry)}
          onClose={() => setDetailsEntry(null)}
        />
      )}

      {/* Edit / Undo / Delete / History Modal */}
      {activeEntry && activeEntry.id && (
        <EntryModHistoryModal
          entry={activeEntry}
          isOwner={false}
          canEdit={canEdit}
          canUndo={canUndo}
          canDelete={canDelete}
          showFinancial={financialAllowed}
          history={entryHistory}
          loadingHistory={loadingHistory}
          onClose={() => setActiveEntry(null)}
          onEdit={async (payload) => {
            const res = await editStaffEntry(activeEntry.id!, {
              vehicleRegistration: payload.vehicleRegistration,
              reason: payload.reason,
            });
            if (res.entry) {
              void mirrorEntryUpdateToCloud(res.entry).catch(() => {});
            }
            await loadRecords(true);
          }}
          onUndo={async (reason) => {
            const res = await undoStaffEntryEdit(activeEntry.id!, reason);
            if (res.entry) {
              void mirrorEntryUpdateToCloud(res.entry).catch(() => {});
            }
            await loadRecords(true);
          }}
          onDelete={async (reason) => {
            const res = await deleteStaffEntry(activeEntry.id!, reason);
            if (res.entry) {
              void mirrorEntryUpdateToCloud(res.entry).catch(() => {});
            }
            await loadRecords(true);
          }}
        />
      )}
    </main>
  );
};

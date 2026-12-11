import React, { useCallback, useEffect, useRef, useState } from 'react';
import writeXlsxFile from 'write-excel-file/browser';
import { Download, Edit3, FileSpreadsheet, Printer, Search, X } from 'lucide-react';
import type { EntryModificationRecord, ParkingEntry, ParkingSettings, StaffAccount } from '../../types/parking';
import {
  deleteOwnerEntry,
  editOwnerEntry,
  fetchOwnerEntryHistory,
  fetchOwnerRecords,
  fetchStaffAccounts,
  restoreOwnerEntry,
  undoOwnerEntryEdit,
} from '../../services/api';
import { isPrintLocked, triggerReceiptPrint } from '../../services/printerService';
import { subscribeRealtimeEvents } from '../../services/realtime';
import { formatPkr, formatPktDate, formatPktShortTime, getPktDateStr } from '../../utils/pktTime';
import { ThermalReceipt } from '../ThermalReceipt';
import { EntryModHistoryModal } from '../staff/EntryModHistoryModal';

interface OwnerRecordsViewProps {
  settings: ParkingSettings;
}

export const OwnerRecordsView: React.FC<OwnerRecordsViewProps> = ({ settings }) => {
  const [search, setSearch] = useState('');
  const [vehicleType, setVehicleType] = useState<'all' | 'car' | 'motorcycle'>('all');
  const [staffId, setStaffId] = useState<string>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [records, setRecords] = useState<ParkingEntry[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalAmount, setTotalAmount] = useState(0);
  const [staffList, setStaffList] = useState<StaffAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [previewEntry, setPreviewEntry] = useState<ParkingEntry | null>(null);
  const [printError, setPrintError] = useState('');
  const [reprinting, setReprinting] = useState(false);
  const [manageEntry, setManageEntry] = useState<ParkingEntry | null>(null);
  const [entryHistory, setEntryHistory] = useState<EntryModificationRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const requestSeqRef = useRef(0);

  const loadStaffDropdown = useCallback(() => {
    fetchStaffAccounts()
      .then((res) => setStaffList(res.staff))
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadStaffDropdown();
  }, [loadStaffDropdown]);

  const loadRecords = useCallback(async (silent = false) => {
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
        startDate,
        endDate,
        includeDeleted,
        limit: 500,
      });
      if (seq !== requestSeqRef.current) return;
      setRecords(res.records);
      setTotalCount(res.totalCount);
      setTotalAmount(res.totalAmount);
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
  }, [search, vehicleType, staffId, startDate, endDate, includeDeleted]);

  useEffect(() => {
    const t = setTimeout(() => void loadRecords(false), 200);
    return () => clearTimeout(t);
  }, [loadRecords]);

  useEffect(() => {
    return subscribeRealtimeEvents((evt) => {
      if (
        evt.type === 'entry_created' ||
        evt.type === 'entry_updated' ||
        evt.type === 'entry_deleted' ||
        evt.type === 'entries_synced' ||
        evt.type === 'data_cleared'
      ) {
        void loadRecords(true);
      } else if (evt.type === 'staff_updated') {
        loadStaffDropdown();
        void loadRecords(true);
      }
    });
  }, [loadRecords, loadStaffDropdown]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadRecords(true);
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadRecords(true);
      }
    }, 15000);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(interval);
    };
  }, [loadRecords]);

  const fetchExportRecords = async () => {
    const res = await fetchOwnerRecords({
      search: search.trim(),
      vehicleType,
      staffId,
      startDate,
      endDate,
      limit: 2000,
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
      ...exportRecords.map((r) =>
        [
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
    const objects: ExportRow[] = exportRecords.map((r) => ({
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

  const handlePrintPreview = async () => {
    if (!previewEntry || reprinting || isPrintLocked()) return;
    setReprinting(true);
    setPrintError('');
    try {
      await triggerReceiptPrint(previewEntry, settings, true);
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : 'Print failed.');
    } finally {
      setReprinting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0B192C]">Parking Records</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Searchable entry-only vehicle history · All historical amounts preserved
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

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="lg:col-span-2">
          <label className="block text-xs font-medium text-slate-500 mb-1">
            Search Plate, Ticket, or Token
          </label>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="e.g. ABC-123 or SYT-2026..."
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-500 mb-1">Vehicle Type</label>
          <select
            value={vehicleType}
            onChange={(e) => setVehicleType(e.target.value as 'all' | 'car' | 'motorcycle')}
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
            onChange={(e) => setStaffId(e.target.value)}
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

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">From</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">To</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
            />
          </div>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-1 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-4">
          <span>
            Showing <strong className="text-[#0B192C] font-mono tabular-nums">{records.length}</strong> of{' '}
            <strong className="text-[#0B192C] font-mono tabular-nums">{totalCount}</strong> matching entry records
          </span>
          <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={includeDeleted}
              onChange={(e) => setIncludeDeleted(e.target.checked)}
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
                <th className="text-left font-semibold px-4 py-3">Ticket No.</th>
                <th className="text-left font-semibold px-4 py-3">Token No.</th>
                <th className="text-left font-semibold px-4 py-3">Vehicle Reg.</th>
                <th className="text-left font-semibold px-4 py-3">Type</th>
                <th className="text-right font-semibold px-4 py-3">Amount</th>
                <th className="text-left font-semibold px-4 py-3">Date</th>
                <th className="text-left font-semibold px-4 py-3">Entry Time</th>
                <th className="text-left font-semibold px-4 py-3">Staff</th>
                <th className="text-right font-semibold px-4 py-3">Receipt</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && records.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-400">
                    Loading parking records...
                  </td>
                </tr>
              ) : records.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                    No parking records match the selected filters.
                  </td>
                </tr>
              ) : (
                records.map((entry) => (
                  <tr key={entry.clientEntryId} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{entry.ticketNumber}</td>
                    <td className="px-4 py-2.5 font-mono font-bold text-[#0B192C] tabular-nums">
                      #{entry.dailyTokenNumber}
                      {entry.offlineTokenRef ? (
                        <span className="ml-1 text-[11px] font-normal text-slate-400">
                          (off #{entry.offlineTokenRef})
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-bold text-[#0B192C]">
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
                    <td className="px-4 py-2.5 capitalize text-slate-700">{entry.vehicleType}</td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-[#0B192C]">
                      {formatPkr(entry.parkingAmount)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600 tabular-nums">
                      {formatPktDate(entry.entryDatetime)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600 tabular-nums">
                      {formatPktShortTime(entry.entryDatetime)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{entry.staffName}</td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setPrintError('');
                            setPreviewEntry(entry);
                          }}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                        >
                          <Printer className="w-3 h-3" />
                          View
                        </button>
                        {entry.id && (
                          <button
                            type="button"
                            onClick={() => void openManageModal(entry)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 cursor-pointer"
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
      </div>

      {/* Receipt Reprint Modal */}
      {previewEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-sm w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-[#0B192C]">Entry Receipt Preview</h3>
              <button
                type="button"
                onClick={() => setPreviewEntry(null)}
                className="p-1 rounded hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-slate-100 p-4 rounded-lg">
              <ThermalReceipt entry={previewEntry} settings={settings} isPrintTarget={true} />
            </div>
            {printError && (
              <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {printError}
              </div>
            )}
            <div className="mt-4 flex gap-3">
              <button
                type="button"
                disabled={reprinting}
                onClick={handlePrintPreview}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-[#0B192C] text-white py-2 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                {reprinting ? 'Printing...' : 'Print Receipt'}
              </button>
              <button
                type="button"
                onClick={() => setPreviewEntry(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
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
            await editOwnerEntry(manageEntry.id!, payload);
            await loadRecords(true);
          }}
          onUndo={async (reason) => {
            await undoOwnerEntryEdit(manageEntry.id!, reason);
            await loadRecords(true);
          }}
          onDelete={async (reason) => {
            await deleteOwnerEntry(manageEntry.id!, reason);
            await loadRecords(true);
          }}
          onRestore={async () => {
            await restoreOwnerEntry(manageEntry.id!);
            await loadRecords(true);
          }}
        />
      )}
    </div>
  );
};

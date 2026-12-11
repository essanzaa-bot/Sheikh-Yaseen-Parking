import React, { useCallback, useEffect, useRef, useState } from 'react';
import writeXlsxFile from 'write-excel-file/browser';
import { Download, Edit3, FileSpreadsheet, History, Printer, Search, X } from 'lucide-react';
import type { AuthUser, EntryModificationRecord, ParkingEntry, ParkingSettings } from '../../types/parking';
import {
  deleteStaffEntry,
  editStaffEntry,
  fetchStaffEntries,
  fetchStaffEntryHistory,
  fetchStaffExportRecords,
  undoStaffEntryEdit,
} from '../../services/api';
import { isPrintLocked, triggerReceiptPrint } from '../../services/printerService';
import { subscribeRealtimeEvents } from '../../services/realtime';
import { formatPkr, formatPktDate, formatPktShortTime, getPktDateStr } from '../../utils/pktTime';
import { ThermalReceipt } from '../ThermalReceipt';
import { EntryModHistoryModal } from './EntryModHistoryModal';

interface StaffHistoryViewProps {
  user: AuthUser;
  settings: ParkingSettings;
}

export const StaffHistoryView: React.FC<StaffHistoryViewProps> = ({ user, settings }) => {
  const [search, setSearch] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [records, setRecords] = useState<ParkingEntry[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalAmount, setTotalAmount] = useState(0);
  const [financialAllowed, setFinancialAllowed] = useState(user.permissions.viewFinancialReports);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Receipt Preview Modal
  const [previewEntry, setPreviewEntry] = useState<ParkingEntry | null>(null);
  const [printError, setPrintError] = useState('');
  const [reprinting, setReprinting] = useState(false);

  // Edit / Undo / Delete / History Modal
  const [activeEntry, setActiveEntry] = useState<ParkingEntry | null>(null);
  const [entryHistory, setEntryHistory] = useState<EntryModificationRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const requestSeqRef = useRef(0);
  const deptLabel = user.department === 'motorcycle' ? 'Motorcycle' : 'Car';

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
          startDate,
          endDate,
          limit: 500,
        });
        if (seq !== requestSeqRef.current) return;
        setRecords(res.records);
        setTotalCount(res.totalCount);
        setTotalAmount(res.totalAmount);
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
    [search, startDate, endDate]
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
        evt.type === 'permissions_updated'
      ) {
        void loadRecords(true);
      }
    });
  }, [loadRecords]);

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
      const res = await fetchStaffExportRecords({ search: search.trim(), startDate, endDate });
      const includeFinance = res.financialAllowed;
      const headers = [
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
        ...res.records.map((r) =>
          [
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
      const res = await fetchStaffExportRecords({ search: search.trim(), startDate, endDate });
      const includeFinance = res.financialAllowed;
      type Row = {
        ticketNumber: string;
        dailyTokenNumber: number;
        vehicleRegistration: string;
        department: string;
        parkingAmount: number;
        date: string;
        entryTime: string;
        staffName: string;
      };
      const rows: Row[] = res.records.map((r) => ({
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
      await writeXlsxFile(rows, {
        columns,
        sheet: `${deptLabel} Parking History`,
      }).toFile(`sheikh-yaseen-${user.department || 'dept'}-history-${getPktDateStr()}.xlsx`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Excel export failed.');
    }
  };

  const handlePrintPreview = async () => {
    if (!previewEntry || reprinting || isPrintLocked() || !canPrint) return;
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
    <main className="max-w-6xl w-full mx-auto px-6 py-8 space-y-6">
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

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}

      {/* Search & Date Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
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
              placeholder="e.g. ABC-123 or SYT-..."
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
            />
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-500 mb-1">From Date (PKT)</label>
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-500 mb-1">To Date (PKT)</label>
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
          />
        </div>
      </div>

      {/* Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-1 text-xs text-slate-600">
        <div>
          Showing <strong className="text-[#0B192C] font-mono tabular-nums">{records.length}</strong> of{' '}
          <strong className="text-[#0B192C] font-mono tabular-nums">{totalCount}</strong> {deptLabel.toLowerCase()} entries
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
                <th className="text-left font-semibold px-4 py-3">Ticket No.</th>
                <th className="text-left font-semibold px-4 py-3">Token</th>
                <th className="text-left font-semibold px-4 py-3">Vehicle No.</th>
                {financialAllowed && <th className="text-right font-semibold px-4 py-3">Amount</th>}
                <th className="text-left font-semibold px-4 py-3">Date &amp; Time</th>
                <th className="text-left font-semibold px-4 py-3">Staff</th>
                <th className="text-right font-semibold px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && records.length === 0 ? (
                <tr>
                  <td colSpan={financialAllowed ? 7 : 6} className="px-4 py-10 text-center text-slate-400">
                    Loading {deptLabel.toLowerCase()} records...
                  </td>
                </tr>
              ) : records.length === 0 ? (
                <tr>
                  <td colSpan={financialAllowed ? 7 : 6} className="px-4 py-10 text-center text-slate-500">
                    No {deptLabel.toLowerCase()} entries match your filters.
                  </td>
                </tr>
              ) : (
                records.map((entry) => (
                  <tr key={entry.clientEntryId} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{entry.ticketNumber}</td>
                    <td className="px-4 py-2.5 font-mono font-bold text-[#0B192C] tabular-nums">
                      #{entry.dailyTokenNumber}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-bold text-[#0B192C]">
                      <span>{entry.vehicleRegistration}</span>
                      {(entry.editCount || 0) > 0 && (
                        <span className="ml-2 text-[11px] font-medium text-[#B5892E]">
                          (Edited {entry.editCount}x)
                        </span>
                      )}
                    </td>
                    {financialAllowed && (
                      <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-[#0B192C]">
                        {formatPkr(entry.parkingAmount)}
                      </td>
                    )}
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600 tabular-nums">
                      {formatPktDate(entry.entryDatetime)} {formatPktShortTime(entry.entryDatetime)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{entry.staffName}</td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {canPrint && (
                          <button
                            type="button"
                            onClick={() => {
                              setPrintError('');
                              setPreviewEntry(entry);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                          >
                            <Printer className="w-3 h-3" />
                            Receipt
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void openManageModal(entry)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 cursor-pointer"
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
      </div>

      {/* Receipt Reprint Modal */}
      {previewEntry && canPrint && (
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
                onClick={() => void handlePrintPreview()}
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
            await editStaffEntry(activeEntry.id!, {
              vehicleRegistration: payload.vehicleRegistration,
              reason: payload.reason,
            });
            await loadRecords(true);
          }}
          onUndo={async (reason) => {
            await undoStaffEntryEdit(activeEntry.id!, reason);
            await loadRecords(true);
          }}
          onDelete={async (reason) => {
            await deleteStaffEntry(activeEntry.id!, reason);
            await loadRecords(true);
          }}
        />
      )}
    </main>
  );
};

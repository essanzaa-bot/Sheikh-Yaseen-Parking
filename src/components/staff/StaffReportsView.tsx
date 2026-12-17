import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, FileSpreadsheet, Printer } from 'lucide-react';
import type { AuthUser, VehicleType } from '../../types/parking';
import { fetchStaffExportRecords, fetchStaffReports } from '../../services/api';
import { useFirebaseSync } from '../../services/firebaseSync';
import { escapeReportHtml, printA4ReportHtml } from '../../services/printerService';
import { isRealtimeConnected, subscribeRealtimeEvents } from '../../services/realtime';
import { formatPkr, formatPktDate, formatPktShortTime, getPktDateStr } from '../../utils/pktTime';

type ReportRange = 'daily' | 'weekly' | 'monthly' | 'annual';

interface StaffReportsViewProps {
  user: AuthUser;
}

export const StaffReportsView: React.FC<StaffReportsViewProps> = ({ user }) => {
  const { cloudEntries } = useFirebaseSync();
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
  const allowedRanges = useMemo<Array<{ id: ReportRange; label: string }>>(() => {
    const list: Array<{ id: ReportRange; label: string }> = [];
    if (user.permissions.viewDailyReports) list.push({ id: 'daily', label: 'Daily Report' });
    if (user.permissions.viewWeeklyReports) list.push({ id: 'weekly', label: 'Weekly Report' });
    if (user.permissions.viewMonthlyReports) list.push({ id: 'monthly', label: 'Monthly Report' });
    if (user.permissions.viewAnnualReports) list.push({ id: 'annual', label: 'Annual Report' });
    return list;
  }, [
    user.permissions.viewDailyReports,
    user.permissions.viewWeeklyReports,
    user.permissions.viewMonthlyReports,
    user.permissions.viewAnnualReports,
  ]);

  const isBoth = user.department === 'both';
  const [vehicleFilter, setVehicleFilter] = useState<'all' | VehicleType>('all');
  const [range, setRange] = useState<ReportRange>(allowedRanges[0]?.id || 'daily');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [report, setReport] = useState<Awaited<ReturnType<typeof fetchStaffReports>> | null>(null);

  useEffect(() => {
    if (allowedRanges.length > 0 && !allowedRanges.some((r) => r.id === range)) {
      setRange(allowedRanges[0].id);
    }
  }, [allowedRanges, range]);

  const loadReport = useCallback(
    async (silent = false) => {
      if (allowedRanges.length === 0) return;
      if (!silent) setLoading(true);
      setError('');
      try {
        const res = await fetchStaffReports(range, isBoth ? vehicleFilter : undefined);
        setReport(res);
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Failed to load department reports.');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [allowedRanges.length, range, isBoth, vehicleFilter]
  );

  useEffect(() => {
    void loadReport(false);
  }, [loadReport]);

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
        void loadReport(true);
      }
    });
  }, [loadReport]);

  useEffect(() => {
    if (prevCloudSigRef.current === cloudEntriesSig) return;
    prevCloudSigRef.current = cloudEntriesSig;
    void loadReport(true);
  }, [cloudEntriesSig, loadReport]);

  useEffect(() => {
    let knownPktDate = getPktDateStr();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadReport(true);
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    const interval = setInterval(() => {
      const nextPktDate = getPktDateStr();
      if (nextPktDate !== knownPktDate) {
        knownPktDate = nextPktDate;
        void loadReport(true);
        return;
      }
      if (document.visibilityState === 'visible' && !isRealtimeConnected()) {
        void loadReport(true);
      }
    }, 5000);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(interval);
    };
  }, [loadReport]);

  const deptLabel =
    user.department === 'both'
      ? vehicleFilter === 'car'
        ? 'Car'
        : vehicleFilter === 'motorcycle'
        ? 'Motorcycle'
        : 'All Vehicles'
      : user.department === 'motorcycle'
      ? 'Motorcycle'
      : 'Car';
  const showFinancial = Boolean(report?.financialAllowed && user.permissions.viewFinancialReports);
  const canExport = user.permissions.exportReports;

  const handlePrintReport = async () => {
    if (!report) return;
    const rowsHtml = report.series
      .map(
        (r) =>
          `<tr><td>${escapeReportHtml(r.label)}</td><td class="num">${r.totalVehicles}</td>${
            showFinancial ? `<td class="num">${escapeReportHtml(formatPkr(r.totalIncome))}</td>` : ''
          }</tr>`
      )
      .join('');
    await printA4ReportHtml(
      `Sheikh Yaseen Tower - ${deptLabel} Report`,
      `<div class="hdr"><h1>Sheikh Yaseen Tower - ${escapeReportHtml(deptLabel)} Parking Report</h1><p>Period: ${escapeReportHtml(
        report.startDate
      )} to ${escapeReportHtml(report.endDate)} · Staff: ${escapeReportHtml(user.fullName)}</p></div>
      <div class="kpis"><div class="kpi"><div class="kpi-label">Total Vehicles</div><div class="kpi-val">${
        report.totals.totalVehicles
      }</div></div>${
        showFinancial
          ? `<div class="kpi"><div class="kpi-label">Total Collection</div><div class="kpi-val">${escapeReportHtml(
              formatPkr(report.totals.totalIncome)
            )}</div></div>`
          : ''
      }</div>
      <table><thead><tr><th>Date / Period</th><th class="num">Vehicles</th>${
        showFinancial ? '<th class="num">Income (PKR)</th>' : ''
      }</tr></thead><tbody>${rowsHtml || '<tr><td colspan="3">No records found.</td></tr>'}</tbody></table>`
    );
  };

  const handleExport = async (kind: 'csv' | 'xlsx') => {
    if (!report || !canExport) return;
    setError('');
    try {
      const res = await fetchStaffExportRecords({
        startDate: report.startDate,
        endDate: report.endDate,
        vehicleType: isBoth && vehicleFilter !== 'all' ? vehicleFilter : undefined,
      });
      const includeFinance = res.financialAllowed;
      if (kind === 'csv') {
        const esc = (v: string | number) => {
          const s = String(v);
          return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const headers = [
          'Ticket Number',
          'Token',
          'Vehicle Registration',
          'Department',
          ...(includeFinance ? ['Amount (PKR)'] : []),
          'Date',
          'Time',
          'Staff Member',
        ];
        const lines = [
          headers.map(esc).join(','),
          ...res.records.map((r) =>
            [
              r.ticketNumber,
              r.dailyTokenNumber,
              r.vehicleRegistration,
              deptLabel,
              ...(includeFinance ? [r.parkingAmount] : []),
              formatPktDate(r.entryDatetime),
              formatPktShortTime(r.entryDatetime),
              r.staffName,
            ]
              .map(esc)
              .join(',')
          ),
        ];
        const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `sheikh-yaseen-${user.department || 'dept'}-${range}-${getPktDateStr()}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } else {
        type Row = {
          ticketNumber: string;
          dailyTokenNumber: number;
          vehicleRegistration: string;
          department: string;
          parkingAmount: number;
          date: string;
          time: string;
          staffName: string;
        };
        const rows: Row[] = res.records.map((r) => ({
          ticketNumber: r.ticketNumber,
          dailyTokenNumber: r.dailyTokenNumber,
          vehicleRegistration: r.vehicleRegistration,
          department: deptLabel,
          parkingAmount: r.parkingAmount,
          date: formatPktDate(r.entryDatetime),
          time: formatPktShortTime(r.entryDatetime),
          staffName: r.staffName,
        }));
        const columns = [
          { column: 'Ticket Number', type: String, value: (row: Row) => row.ticketNumber, width: 22 },
          { column: 'Token', type: Number, value: (row: Row) => row.dailyTokenNumber, width: 12 },
          { column: 'Vehicle Reg.', type: String, value: (row: Row) => row.vehicleRegistration, width: 20 },
          { column: 'Department', type: String, value: (row: Row) => row.department, width: 14 },
          ...(includeFinance
            ? [{ column: 'Amount (PKR)', type: Number, value: (row: Row) => row.parkingAmount, width: 14 }]
            : []),
          { column: 'Date', type: String, value: (row: Row) => row.date, width: 14 },
          { column: 'Time', type: String, value: (row: Row) => row.time, width: 12 },
          { column: 'Staff Member', type: String, value: (row: Row) => row.staffName, width: 18 },
        ];
        const { default: writeXlsxFile } = await import('write-excel-file/browser');
        await writeXlsxFile(rows, {
          columns,
          sheet: `${deptLabel} ${range}`,
        }).toFile(`sheikh-yaseen-${user.department || 'dept'}-${range}-${getPktDateStr()}.xlsx`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  if (allowedRanges.length === 0) {
    return (
      <main className="max-w-6xl w-full mx-auto px-6 py-8">
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
          <h2 className="text-lg font-bold text-[#0B192C]">Reports Locked</h2>
          <p className="text-xs text-slate-500">
            No Daily, Weekly, Monthly, or Annual report permissions are enabled for your account.
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="max-w-6xl w-full mx-auto px-6 py-8 space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-[#B5892E]">
            {deptLabel} Management Department
          </div>
          <h1 className="text-2xl font-bold text-[#0B192C] mt-0.5">{deptLabel} Parking Reports</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {report
              ? `Period: ${report.startDate} to ${report.endDate} (Asia/Karachi)`
              : `Viewing ${deptLabel.toLowerCase()} department traffic metrics`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isBoth && (
            <select
              value={vehicleFilter}
              onChange={(e) => setVehicleFilter(e.target.value as 'all' | VehicleType)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B192C]"
            >
              <option value="all">All Vehicles</option>
              <option value="car">Car Only</option>
              <option value="motorcycle">Motorcycle Only</option>
            </select>
          )}

          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {allowedRanges.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setRange(tab.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  range === tab.id ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={!report}
            onClick={() => void handlePrintReport()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Report
          </button>

          {canExport && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExport('csv')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                CSV
              </button>
              <button
                type="button"
                onClick={() => void handleExport('xlsx')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B192C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#132948] cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-[#E8C56E]" />
                Excel
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}

      {/* KPI Cards */}
      <div className={`grid grid-cols-1 ${showFinancial ? 'sm:grid-cols-2' : ''} gap-4`}>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-semibold text-slate-500">
            Total {deptLabel}s ({allowedRanges.find((r) => r.id === range)?.label})
          </div>
          <div className="text-3xl font-extrabold font-mono text-[#0B192C] tabular-nums mt-2">
            {loading && !report ? '—' : (report?.totals.totalVehicles || 0).toLocaleString('en-PK')}
          </div>
          <div className="text-xs text-slate-500 mt-1">Department vehicle entries in range</div>
        </div>

        {showFinancial && (
          <div className="bg-[#0B192C] text-white border border-[#C89B3C]/40 rounded-xl p-5">
            <div className="text-xs font-semibold text-[#E8C56E]">{deptLabel} Financial Collection</div>
            <div className="text-3xl font-extrabold font-mono tabular-nums mt-2">
              {loading && !report ? '—' : formatPkr(report?.totals.totalIncome || 0)}
            </div>
            <div className="text-xs text-slate-300 mt-1">Verified {deptLabel.toLowerCase()} revenue</div>
          </div>
        )}
      </div>

      {/* Department Trend Chart */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="mb-4">
          <h2 className="text-base font-bold text-[#0B192C]">
            {deptLabel} {showFinancial ? 'Collection & Traffic' : 'Entry Volume'} Trend
          </h2>
          <p className="text-xs text-slate-500">
            {showFinancial
              ? `Daily ${deptLabel.toLowerCase()} entries and PKR income`
              : `Daily ${deptLabel.toLowerCase()} vehicle count (financial values restricted by Owner)`}
          </p>
        </div>
        <div className="h-72 w-full">
          {report && report.series.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={report.series} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip
                  formatter={(val: unknown, name: unknown) =>
                    String(name).includes('PKR') ? formatPkr(Number(val)) : String(val)
                  }
                  contentStyle={{ borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 12 }}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="totalVehicles" name={`${deptLabel} Entries`} fill="#0B192C" radius={[4, 4, 0, 0]} />
                {showFinancial && (
                  <Bar dataKey="totalIncome" name="Income (PKR)" fill="#C89B3C" radius={[4, 4, 0, 0]} />
                )}
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full flex items-center justify-center text-sm text-slate-400">
              No {deptLabel.toLowerCase()} transactions recorded for this period.
            </div>
          )}
        </div>
      </div>

      {/* Breakdown Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100">
          <h2 className="text-base font-bold text-[#0B192C]">Period Summary Breakdown</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
              <tr>
                <th className="text-left font-semibold px-5 py-3">Date / Month</th>
                <th className="text-right font-semibold px-5 py-3">{deptLabel} Vehicles</th>
                {showFinancial && <th className="text-right font-semibold px-5 py-3">Collection (PKR)</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report && report.series.length > 0 ? (
                report.series.map((row) => (
                  <tr key={row.dateKey} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-mono font-semibold text-[#0B192C]">{row.label}</td>
                    <td className="px-5 py-3 text-right font-mono font-bold tabular-nums">{row.totalVehicles}</td>
                    {showFinancial && (
                      <td className="px-5 py-3 text-right font-mono font-bold text-[#0B192C] tabular-nums">
                        {formatPkr(row.totalIncome)}
                      </td>
                    )}
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={showFinancial ? 3 : 2} className="px-5 py-8 text-center text-slate-500">
                    No records for this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
};

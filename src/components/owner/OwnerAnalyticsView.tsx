import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Calendar, Download, FileSpreadsheet, Printer, TrendingDown, TrendingUp } from 'lucide-react';
import type { AnalyticsResponse } from '../../types/parking';
import { fetchOwnerAnalytics, fetchOwnerRecords } from '../../services/api';
import { useFirebaseSync } from '../../services/firebaseSync';
import { escapeReportHtml, printA4ReportHtml } from '../../services/printerService';
import { isRealtimeConnected, subscribeRealtimeEvents } from '../../services/realtime';
import { formatPkr, formatPktDate, formatPktShortTime, getPktDateStr } from '../../utils/pktTime';

const PERIODS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7days', label: 'Last 7 Days' },
  { id: 'lastMonth', label: 'Last Month' },
  { id: 'last3months', label: 'Last 3 Months' },
  { id: 'last6months', label: 'Last 6 Months' },
  { id: 'lastYear', label: '1 Year' },
  { id: 'last2years', label: '2 Years' },
  { id: 'last3years', label: '3 Years' },
  { id: 'custom', label: 'Custom' },
] as const;

function calcDeltaPct(current: number, previous: number): { label: string; positive: boolean; neutral: boolean } {
  if (previous === 0 && current === 0) return { label: '0%', positive: true, neutral: true };
  if (previous === 0) return { label: '+100%', positive: true, neutral: false };
  const pct = Math.round(((current - previous) / previous) * 100);
  return {
    label: `${pct >= 0 ? '+' : ''}${pct}%`,
    positive: pct >= 0,
    neutral: pct === 0,
  };
}

export const OwnerAnalyticsView: React.FC = () => {
  const { cloudEntries } = useFirebaseSync();
  const [period, setPeriod] = useState<string>('today');
  const [customStart, setCustomStart] = useState(() => getPktDateStr());
  const [customEnd, setCustomEnd] = useState(() => getPktDateStr());
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [reportTab, setReportTab] = useState<'combined' | 'car' | 'motorcycle' | 'staff'>('combined');
  const [seriesView, setSeriesView] = useState<'daily' | 'monthly'>('daily');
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

  const loadAnalytics = useCallback(
    async (silent = false) => {
      const seq = ++requestSeqRef.current;
      if (!silent) {
        setLoading(true);
      }
      setError('');
      try {
        const res = await fetchOwnerAnalytics(
          period,
          period === 'custom' ? customStart : undefined,
          period === 'custom' ? customEnd : undefined
        );
        if (seq !== requestSeqRef.current) return;
        setData(res);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Failed to load analytics.');
        }
      } finally {
        if (seq === requestSeqRef.current && !silent) {
          setLoading(false);
        }
      }
    },
    [period, customStart, customEnd]
  );

  useEffect(() => {
    void loadAnalytics(false);
  }, [loadAnalytics]);

  useEffect(() => {
    return subscribeRealtimeEvents((evt) => {
      if (
        evt.type === 'entry_created' ||
        evt.type === 'entry_updated' ||
        evt.type === 'entry_deleted' ||
        evt.type === 'entries_synced' ||
        evt.type === 'data_cleared' ||
        evt.type === 'day_rollover'
      ) {
        void loadAnalytics(true);
      }
    });
  }, [loadAnalytics]);

  useEffect(() => {
    if (prevCloudSigRef.current === cloudEntriesSig) return;
    prevCloudSigRef.current = cloudEntriesSig;
    void loadAnalytics(true);
  }, [cloudEntriesSig, loadAnalytics]);

  useEffect(() => {
    let knownPktDate = getPktDateStr();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadAnalytics(true);
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    const interval = setInterval(() => {
      const nextPktDate = getPktDateStr();
      if (nextPktDate !== knownPktDate) {
        knownPktDate = nextPktDate;
        void loadAnalytics(true);
        return;
      }
      if (document.visibilityState === 'visible' && !isRealtimeConnected()) {
        void loadAnalytics(true);
      }
    }, 5000);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(interval);
    };
  }, [loadAnalytics]);

  const totals = data?.totals;
  const prev = data?.previousTotals;
  const live = data?.liveSummary;

  const totalIncDelta = totals && prev ? calcDeltaPct(totals.totalIncome, prev.totalIncome) : null;
  const totalVehDelta = totals && prev ? calcDeltaPct(totals.totalVehicles, prev.totalVehicles) : null;
  const carIncDelta = totals && prev ? calcDeltaPct(totals.carIncome, prev.carIncome) : null;
  const motoIncDelta = totals && prev ? calcDeltaPct(totals.motorcycleIncome, prev.motorcycleIncome) : null;

  const activeSeries = seriesView === 'monthly' ? data?.monthlySeries || [] : data?.dailySeries || [];

  const handlePrintReport = async () => {
    if (!data) return;
    const titleLabel =
      reportTab === 'car'
        ? 'Car Parking Report'
        : reportTab === 'motorcycle'
        ? 'Motorcycle Parking Report'
        : reportTab === 'staff'
        ? 'Staff Collection Report'
        : 'Combined Financial & Traffic Report';

    let tableHtml = '';
    if (reportTab === 'staff') {
      const rows = data.staffBreakdown
        .map(
          (r) =>
            `<tr><td>${escapeReportHtml(r.staffName)}</td><td class="num">${r.carCount}</td><td class="num">${
              r.motorcycleCount
            }</td><td class="num">${r.totalVehicles}</td><td class="num">${escapeReportHtml(
              formatPkr(r.totalIncome)
            )}</td></tr>`
        )
        .join('');
      tableHtml = `<table><thead><tr><th>Staff Member</th><th class="num">Cars</th><th class="num">Motorcycles</th><th class="num">Total Vehicles</th><th class="num">Collected</th></tr></thead><tbody>${
        rows || '<tr><td colspan="5">No records found.</td></tr>'
      }</tbody></table>`;
    } else if (reportTab === 'car') {
      const rows = activeSeries
        .map(
          (r) =>
            `<tr><td>${escapeReportHtml(r.label)}</td><td class="num">${r.carCount}</td><td class="num">${escapeReportHtml(
              formatPkr(r.carIncome)
            )}</td></tr>`
        )
        .join('');
      tableHtml = `<table><thead><tr><th>${
        seriesView === 'monthly' ? 'Month' : 'Date (PKT)'
      }</th><th class="num">Total Cars</th><th class="num">Car Income</th></tr></thead><tbody>${
        rows || '<tr><td colspan="3">No car records found.</td></tr>'
      }</tbody></table>`;
    } else if (reportTab === 'motorcycle') {
      const rows = activeSeries
        .map(
          (r) =>
            `<tr><td>${escapeReportHtml(r.label)}</td><td class="num">${
              r.motorcycleCount
            }</td><td class="num">${escapeReportHtml(formatPkr(r.motorcycleIncome))}</td></tr>`
        )
        .join('');
      tableHtml = `<table><thead><tr><th>${
        seriesView === 'monthly' ? 'Month' : 'Date (PKT)'
      }</th><th class="num">Total Motorcycles</th><th class="num">Motorcycle Income</th></tr></thead><tbody>${
        rows || '<tr><td colspan="3">No motorcycle records found.</td></tr>'
      }</tbody></table>`;
    } else {
      const rows = activeSeries
        .map(
          (r) =>
            `<tr><td>${escapeReportHtml(r.label)}</td><td class="num">${r.carCount}</td><td class="num">${escapeReportHtml(
              formatPkr(r.carIncome)
            )}</td><td class="num">${r.motorcycleCount}</td><td class="num">${escapeReportHtml(
              formatPkr(r.motorcycleIncome)
            )}</td><td class="num">${r.totalVehicles}</td><td class="num">${escapeReportHtml(
              formatPkr(r.totalIncome)
            )}</td></tr>`
        )
        .join('');
      tableHtml = `<table><thead><tr><th>${
        seriesView === 'monthly' ? 'Month' : 'Date (PKT)'
      }</th><th class="num">Cars</th><th class="num">Car Income</th><th class="num">Motorcycles</th><th class="num">Moto Income</th><th class="num">Total Vehicles</th><th class="num">Combined Income</th></tr></thead><tbody>${
        rows || '<tr><td colspan="7">No records found.</td></tr>'
      }</tbody></table>`;
    }

    await printA4ReportHtml(
      `Sheikh Yaseen Tower - ${titleLabel}`,
      `<div class="hdr"><h1>Sheikh Yaseen Tower - ${escapeReportHtml(titleLabel)}</h1><p>Range: ${escapeReportHtml(
        data.startDate
      )} to ${escapeReportHtml(data.endDate)} (Asia/Karachi)</p></div>
      <div class="kpis">
        <div class="kpi"><div class="kpi-label">Cars (Period)</div><div class="kpi-val">${data.totals.carCount}</div></div>
        <div class="kpi"><div class="kpi-label">Motorcycles (Period)</div><div class="kpi-val">${data.totals.motorcycleCount}</div></div>
        <div class="kpi"><div class="kpi-label">Total Vehicles</div><div class="kpi-val">${data.totals.totalVehicles}</div></div>
        <div class="kpi"><div class="kpi-label">Total Income</div><div class="kpi-val">${escapeReportHtml(
          formatPkr(data.totals.totalIncome)
        )}</div></div>
      </div>
      ${tableHtml}
      <div class="foot">Generated on ${escapeReportHtml(formatPktDate(new Date()))} ${escapeReportHtml(
        formatPktShortTime(new Date())
      )}</div>`
    );
  };

  const handleExport = async (kind: 'csv' | 'xlsx') => {
    if (!data || exporting) return;
    setExporting(true);
    setError('');
    try {
      const vtFilter =
        reportTab === 'car' ? 'car' : reportTab === 'motorcycle' ? 'motorcycle' : undefined;
      const res = await fetchOwnerRecords({
        startDate: data.startDate,
        endDate: data.endDate,
        vehicleType: vtFilter,
        limit: 5000,
      });

      const fileTag = `${reportTab}-${period}-${getPktDateStr()}`;
      if (kind === 'csv') {
        const esc = (v: string | number) => {
          const s = String(v);
          return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const headers = [
          'Ticket Number',
          'Token No',
          'Vehicle Registration',
          'Vehicle Type',
          'Amount (PKR)',
          'Date',
          'Entry Time',
          'Staff Member',
        ];
        const lines = [
          headers.map(esc).join(','),
          ...res.records.map((r) =>
            [
              r.ticketNumber,
              r.dailyTokenNumber,
              r.vehicleRegistration,
              r.vehicleType === 'car' ? 'Car' : 'Motorcycle',
              r.parkingAmount,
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
        a.download = `sheikh-yaseen-${fileTag}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } else {
        type Row = {
          ticketNumber: string;
          dailyTokenNumber: number;
          vehicleRegistration: string;
          vehicleType: string;
          parkingAmount: number;
          date: string;
          entryTime: string;
          staffName: string;
        };
        const rows: Row[] = res.records.map((r) => ({
          ticketNumber: r.ticketNumber,
          dailyTokenNumber: r.dailyTokenNumber,
          vehicleRegistration: r.vehicleRegistration,
          vehicleType: r.vehicleType === 'car' ? 'Car' : 'Motorcycle',
          parkingAmount: r.parkingAmount,
          date: formatPktDate(r.entryDatetime),
          entryTime: formatPktShortTime(r.entryDatetime),
          staffName: r.staffName,
        }));
        const columns = [
          { column: 'Ticket Number', type: String, value: (row: Row) => row.ticketNumber, width: 22 },
          { column: 'Token No', type: Number, value: (row: Row) => row.dailyTokenNumber, width: 12 },
          { column: 'Vehicle Reg.', type: String, value: (row: Row) => row.vehicleRegistration, width: 20 },
          { column: 'Vehicle Type', type: String, value: (row: Row) => row.vehicleType, width: 14 },
          { column: 'Amount (PKR)', type: Number, value: (row: Row) => row.parkingAmount, width: 14 },
          { column: 'Date', type: String, value: (row: Row) => row.date, width: 14 },
          { column: 'Entry Time', type: String, value: (row: Row) => row.entryTime, width: 14 },
          { column: 'Staff Member', type: String, value: (row: Row) => row.staffName, width: 18 },
        ];
        const { default: writeXlsxFile } = await import('write-excel-file/browser');
        await writeXlsxFile(rows, {
          columns,
          sheet: `Sheikh Yaseen ${reportTab}`,
        }).toFile(`sheikh-yaseen-${fileTag}.xlsx`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Report export failed.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Period Filter Bar */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-[#0B192C]">Owner Analytics &amp; Income Reports</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              {data
                ? `Live business totals & period breakdown from ${data.startDate} to ${data.endDate} (Asia/Karachi)`
                : 'Real-time revenue and vehicle counts from saved parking entries'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!data}
              onClick={() => void handlePrintReport()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Report
            </button>
            <button
              type="button"
              disabled={!data || exporting}
              onClick={() => void handleExport('csv')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
            <button
              type="button"
              disabled={!data || exporting}
              onClick={() => void handleExport('xlsx')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B192C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#E8C56E]" />
              Excel
            </button>
          </div>
        </div>

        {/* All 10 Period Buttons */}
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {PERIODS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPeriod(p.id)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                period === p.id
                  ? 'bg-[#0B192C] text-white'
                  : 'text-slate-600 hover:text-[#0B192C]'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Custom Date Range Picker */}
      {period === 'custom' && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Start Date (PKT)</label>
            <div className="relative">
              <Calendar className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="rounded-lg border border-slate-300 pl-9 pr-3 py-1.5 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">End Date (PKT)</label>
            <div className="relative">
              <Calendar className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="rounded-lg border border-slate-300 pl-9 pr-3 py-1.5 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
              />
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadAnalytics(false)}
            className="rounded-lg bg-[#0B192C] text-white px-4 py-2 text-xs font-semibold hover:bg-[#132948] cursor-pointer"
          >
            Apply Range
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* 8 Live Business KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {[
          {
            title: 'Total Cars Today',
            value: live ? live.todayCars.toLocaleString('en-PK') : '0',
            sub: totals ? `Selected period: ${totals.carCount.toLocaleString('en-PK')} cars` : 'Today PKT',
            highlight: false,
            delta: null,
          },
          {
            title: 'Total Motorcycles Today',
            value: live ? live.todayMotorcycles.toLocaleString('en-PK') : '0',
            sub: totals
              ? `Selected period: ${totals.motorcycleCount.toLocaleString('en-PK')} bikes`
              : 'Today PKT',
            highlight: false,
            delta: null,
          },
          {
            title: 'Total Vehicles Today',
            value: live ? live.todayVehicles.toLocaleString('en-PK') : '0',
            sub: totals ? `Period vehicles: ${totals.totalVehicles.toLocaleString('en-PK')}` : 'Cars + Motorcycles',
            highlight: false,
            delta: totalVehDelta,
          },
          {
            title: 'Total Income Today',
            value: live ? formatPkr(live.todayIncome) : 'Rs. 0',
            sub: live
              ? `Cars ${formatPkr(live.todayCarIncome)} · Bikes ${formatPkr(live.todayMotorcycleIncome)}`
              : 'Today collection',
            highlight: true,
            delta: totalIncDelta,
          },
          {
            title: 'Total Car Income',
            value: totals ? formatPkr(totals.carIncome) : 'Rs. 0',
            sub: live ? `All-time Car: ${formatPkr(live.overallCarIncome)}` : 'Selected period',
            highlight: false,
            delta: carIncDelta,
          },
          {
            title: 'Total Motorcycle Income',
            value: totals ? formatPkr(totals.motorcycleIncome) : 'Rs. 0',
            sub: live ? `All-time Bike: ${formatPkr(live.overallMotorcycleIncome)}` : 'Selected period',
            highlight: false,
            delta: motoIncDelta,
          },
          {
            title: 'Total Monthly Income',
            value: live ? formatPkr(live.monthIncome) : 'Rs. 0',
            sub: 'Current calendar month (PKT)',
            highlight: false,
            delta: null,
          },
          {
            title: 'Overall Income',
            value: live ? formatPkr(live.overallIncome) : 'Rs. 0',
            sub: totals ? `Selected period: ${formatPkr(totals.totalIncome)}` : 'Cumulative total',
            highlight: true,
            delta: null,
          },
        ].map((card) => (
          <div
            key={card.title}
            className={`rounded-xl p-5 border ${
              card.highlight
                ? 'bg-[#0B192C] text-white border-[#C89B3C]/40'
                : 'bg-white text-[#0B192C] border-slate-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className={`text-xs font-semibold ${card.highlight ? 'text-[#E8C56E]' : 'text-slate-500'}`}>
                {card.title}
              </span>
              {card.delta && !card.delta.neutral && (
                <span
                  className={`inline-flex items-center gap-1 text-xs font-mono font-semibold ${
                    card.delta.positive
                      ? card.highlight
                        ? 'text-emerald-300'
                        : 'text-emerald-700'
                      : card.highlight
                      ? 'text-amber-300'
                      : 'text-red-700'
                  }`}
                >
                  {card.delta.positive ? (
                    <TrendingUp className="w-3.5 h-3.5" />
                  ) : (
                    <TrendingDown className="w-3.5 h-3.5" />
                  )}
                  {card.delta.label}
                </span>
              )}
            </div>
            <div className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums mt-2">
              {loading && !data ? '—' : card.value}
            </div>
            <div className={`text-xs mt-1.5 font-mono tabular-nums ${card.highlight ? 'text-slate-300' : 'text-slate-500'}`}>
              {card.sub}
            </div>
          </div>
        ))}
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="mb-4">
            <h2 className="text-base font-bold text-[#0B192C]">Income Breakdown (Cars vs Motorcycles)</h2>
            <p className="text-xs text-slate-500">PKR collected per day from entry transactions</p>
          </div>
          <div className="h-72 w-full">
            {data && data.dailySeries.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.dailySeries} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                  <Tooltip
                    formatter={(val: unknown) => formatPkr(Number(val))}
                    contentStyle={{ borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 12 }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="carIncome" name="Car Income (PKR)" fill="#0B192C" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="motorcycleIncome" name="Motorcycle Income (PKR)" fill="#C89B3C" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-sm text-slate-400">
                No entries recorded in the selected date range.
              </div>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="mb-4">
            <h2 className="text-base font-bold text-[#0B192C]">Vehicle Entry Volume Trend</h2>
            <p className="text-xs text-slate-500">Car and motorcycle entries over selected dates</p>
          </div>
          <div className="h-72 w-full">
            {data && data.dailySeries.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data.dailySeries} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                  <Tooltip contentStyle={{ borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 12 }} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line type="monotone" dataKey="carCount" name="Cars" stroke="#0B192C" strokeWidth={2.5} dot={{ r: 3 }} />
                  <Line
                    type="monotone"
                    dataKey="motorcycleCount"
                    name="Motorcycles"
                    stroke="#C89B3C"
                    strokeWidth={2.5}
                    dot={{ r: 3 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="totalVehicles"
                    name="Total Vehicles"
                    stroke="#16A34A"
                    strokeWidth={2}
                    strokeDasharray="4 4"
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-sm text-slate-400">
                No entries recorded in the selected date range.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Report Tables: Combined Financial, Car Report, Motorcycle Report, Staff Collection */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-bold text-[#0B192C]">Detailed Reports</h2>
            {reportTab !== 'staff' && (
              <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setSeriesView('daily')}
                  className={`px-2.5 py-1 rounded font-semibold cursor-pointer ${
                    seriesView === 'daily' ? 'bg-white text-[#0B192C] shadow-sm' : 'text-slate-500'
                  }`}
                >
                  Daily
                </button>
                <button
                  type="button"
                  onClick={() => setSeriesView('monthly')}
                  className={`px-2.5 py-1 rounded font-semibold cursor-pointer ${
                    seriesView === 'monthly' ? 'bg-white text-[#0B192C] shadow-sm' : 'text-slate-500'
                  }`}
                >
                  Monthly
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                { id: 'combined', label: 'Combined Financial' },
                { id: 'car', label: 'Car Report' },
                { id: 'motorcycle', label: 'Motorcycle Report' },
                { id: 'staff', label: 'Staff Collection' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setReportTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  reportTab === tab.id ? 'bg-white text-[#0B192C] shadow-sm' : 'text-slate-600 hover:text-[#0B192C]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {reportTab === 'staff' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                <tr>
                  <th className="text-left font-semibold px-5 py-3">Staff Member</th>
                  <th className="text-right font-semibold px-5 py-3">Cars</th>
                  <th className="text-right font-semibold px-5 py-3">Motorcycles</th>
                  <th className="text-right font-semibold px-5 py-3">Total Vehicles</th>
                  <th className="text-right font-semibold px-5 py-3">Total Collected</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data && data.staffBreakdown.length > 0 ? (
                  data.staffBreakdown.map((row) => (
                    <tr key={row.staffId} className="hover:bg-slate-50">
                      <td className="px-5 py-3 font-semibold text-[#0B192C]">{row.staffName}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{row.carCount}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{row.motorcycleCount}</td>
                      <td className="px-5 py-3 text-right font-mono font-bold tabular-nums">{row.totalVehicles}</td>
                      <td className="px-5 py-3 text-right font-mono font-bold text-[#0B192C] tabular-nums">
                        {formatPkr(row.totalIncome)}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                      No staff collection data for this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : reportTab === 'car' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                <tr>
                  <th className="text-left font-semibold px-5 py-3">
                    {seriesView === 'monthly' ? 'Month' : 'Date (PKT)'}
                  </th>
                  <th className="text-right font-semibold px-5 py-3">Total Cars</th>
                  <th className="text-right font-semibold px-5 py-3">Car Income</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeSeries.length > 0 ? (
                  activeSeries.map((row) => (
                    <tr key={row.dateKey} className="hover:bg-slate-50">
                      <td className="px-5 py-3 font-mono font-semibold text-[#0B192C]">{row.label}</td>
                      <td className="px-5 py-3 text-right font-mono font-bold tabular-nums">{row.carCount}</td>
                      <td className="px-5 py-3 text-right font-mono font-bold text-[#0B192C] tabular-nums">
                        {formatPkr(row.carIncome)}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={3} className="px-5 py-8 text-center text-slate-500">
                      No car transactions recorded for this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : reportTab === 'motorcycle' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                <tr>
                  <th className="text-left font-semibold px-5 py-3">
                    {seriesView === 'monthly' ? 'Month' : 'Date (PKT)'}
                  </th>
                  <th className="text-right font-semibold px-5 py-3">Total Motorcycles</th>
                  <th className="text-right font-semibold px-5 py-3">Motorcycle Income</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeSeries.length > 0 ? (
                  activeSeries.map((row) => (
                    <tr key={row.dateKey} className="hover:bg-slate-50">
                      <td className="px-5 py-3 font-mono font-semibold text-[#0B192C]">{row.label}</td>
                      <td className="px-5 py-3 text-right font-mono font-bold tabular-nums">{row.motorcycleCount}</td>
                      <td className="px-5 py-3 text-right font-mono font-bold text-[#0B192C] tabular-nums">
                        {formatPkr(row.motorcycleIncome)}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={3} className="px-5 py-8 text-center text-slate-500">
                      No motorcycle transactions recorded for this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                <tr>
                  <th className="text-left font-semibold px-5 py-3">
                    {seriesView === 'monthly' ? 'Month' : 'Date (PKT)'}
                  </th>
                  <th className="text-right font-semibold px-5 py-3">Cars</th>
                  <th className="text-right font-semibold px-5 py-3">Car Income</th>
                  <th className="text-right font-semibold px-5 py-3">Motorcycles</th>
                  <th className="text-right font-semibold px-5 py-3">Moto Income</th>
                  <th className="text-right font-semibold px-5 py-3">Total Vehicles</th>
                  <th className="text-right font-semibold px-5 py-3">Combined Income</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeSeries.length > 0 ? (
                  activeSeries.map((row) => (
                    <tr key={row.dateKey} className="hover:bg-slate-50">
                      <td className="px-5 py-3 font-mono font-semibold text-[#0B192C]">{row.label}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{row.carCount}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{formatPkr(row.carIncome)}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{row.motorcycleCount}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{formatPkr(row.motorcycleIncome)}</td>
                      <td className="px-5 py-3 text-right font-mono font-bold tabular-nums">{row.totalVehicles}</td>
                      <td className="px-5 py-3 text-right font-mono font-bold text-[#0B192C] tabular-nums">
                        {formatPkr(row.totalIncome)}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={7} className="px-5 py-8 text-center text-slate-500">
                      No transactions recorded for this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

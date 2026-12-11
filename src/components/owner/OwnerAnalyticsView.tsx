import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import { Calendar, TrendingDown, TrendingUp } from 'lucide-react';
import type { AnalyticsResponse } from '../../types/parking';
import { fetchOwnerAnalytics } from '../../services/api';
import { subscribeRealtimeEvents } from '../../services/realtime';
import { formatPkr, getPktDateStr } from '../../utils/pktTime';

const PERIODS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7days', label: 'Last 7 days' },
  { id: 'lastMonth', label: 'Last month' },
  { id: 'last3months', label: 'Last 3 months' },
  { id: 'last6months', label: 'Last 6 months' },
  { id: 'lastYear', label: 'Last year' },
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
  const [period, setPeriod] = useState<string>('today');
  const [customStart, setCustomStart] = useState(() => getPktDateStr());
  const [customEnd, setCustomEnd] = useState(() => getPktDateStr());
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reportTab, setReportTab] = useState<'daily' | 'monthly' | 'staff'>('daily');
  const requestSeqRef = useRef(0);

  const loadAnalytics = useCallback(async (silent = false) => {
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
  }, [period, customStart, customEnd]);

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
        evt.type === 'data_cleared'
      ) {
        void loadAnalytics(true);
      }
    });
  }, [loadAnalytics]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadAnalytics(true);
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadAnalytics(true);
      }
    }, 15000);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(interval);
    };
  }, [loadAnalytics]);

  const totals = data?.totals;
  const prev = data?.previousTotals;

  const carDelta = totals && prev ? calcDeltaPct(totals.carCount, prev.carCount) : null;
  const motoDelta = totals && prev ? calcDeltaPct(totals.motorcycleCount, prev.motorcycleCount) : null;
  const totalVehDelta = totals && prev ? calcDeltaPct(totals.totalVehicles, prev.totalVehicles) : null;
  const carIncDelta = totals && prev ? calcDeltaPct(totals.carIncome, prev.carIncome) : null;
  const motoIncDelta = totals && prev ? calcDeltaPct(totals.motorcycleIncome, prev.motorcycleIncome) : null;
  const totalIncDelta = totals && prev ? calcDeltaPct(totals.totalIncome, prev.totalIncome) : null;

  return (
    <div className="space-y-6">
      {/* Header & Period Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0B192C]">Owner Analytics &amp; Income Reports</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {data
              ? `Showing real entry transactions from ${data.startDate} to ${data.endDate} (Asia/Karachi)`
              : 'Real-time revenue and vehicle counts from saved parking entries'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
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

      {/* 6 KPI Statistic Cards (Vehicle Counts + Income) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {[
          {
            title: 'Total Combined Income',
            value: totals ? formatPkr(totals.totalIncome) : 'Rs. 0',
            prevVal: prev ? `Prev period: ${formatPkr(prev.totalIncome)}` : '',
            delta: totalIncDelta,
            highlight: true,
          },
          {
            title: 'Car Parking Income',
            value: totals ? formatPkr(totals.carIncome) : 'Rs. 0',
            prevVal: prev ? `Prev period: ${formatPkr(prev.carIncome)}` : '',
            delta: carIncDelta,
            highlight: false,
          },
          {
            title: 'Motorcycle Parking Income',
            value: totals ? formatPkr(totals.motorcycleIncome) : 'Rs. 0',
            prevVal: prev ? `Prev period: ${formatPkr(prev.motorcycleIncome)}` : '',
            delta: motoIncDelta,
            highlight: false,
          },
          {
            title: 'Total Vehicles Entered',
            value: totals ? totals.totalVehicles.toLocaleString('en-PK') : '0',
            prevVal: prev ? `Prev period: ${prev.totalVehicles.toLocaleString('en-PK')}` : '',
            delta: totalVehDelta,
            highlight: false,
          },
          {
            title: 'Total Cars Entered',
            value: totals ? totals.carCount.toLocaleString('en-PK') : '0',
            prevVal: prev ? `Prev period: ${prev.carCount.toLocaleString('en-PK')}` : '',
            delta: carDelta,
            highlight: false,
          },
          {
            title: 'Total Motorcycles Entered',
            value: totals ? totals.motorcycleCount.toLocaleString('en-PK') : '0',
            prevVal: prev ? `Prev period: ${prev.motorcycleCount.toLocaleString('en-PK')}` : '',
            delta: motoDelta,
            highlight: false,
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
              {card.prevVal}
            </div>
          </div>
        ))}
      </div>

      {/* Charts Grid: Bar Chart (Income by Category) + Line Chart (Daily Traffic & Income) */}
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

      {/* Daily, Monthly & Staff Breakdown Tables */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <h2 className="text-base font-bold text-[#0B192C]">Detailed Summary Tables</h2>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                { id: 'daily', label: 'Daily Report' },
                { id: 'monthly', label: 'Monthly Report' },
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
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                <tr>
                  <th className="text-left font-semibold px-5 py-3">
                    {reportTab === 'daily' ? 'Date (PKT)' : 'Month'}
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
                {(reportTab === 'daily' ? data?.dailySeries : data?.monthlySeries)?.length ? (
                  (reportTab === 'daily' ? data!.dailySeries : data!.monthlySeries).map((row) => (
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

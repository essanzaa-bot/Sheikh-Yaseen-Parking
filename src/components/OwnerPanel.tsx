import React, { useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Building2,
  ClipboardList,
  Cloud,
  LogOut,
  Menu,
  ShieldCheck,
  Sliders,
  Users,
  X,
} from 'lucide-react';
import type { AuthUser, ParkingSettings } from '../types/parking';
import { useFirebaseSync } from '../services/firebaseSync';
import { formatPkr, formatServiceTimings } from '../utils/pktTime';
import { OwnerAnalyticsView } from './owner/OwnerAnalyticsView';
import { OwnerRecordsView } from './owner/OwnerRecordsView';
import { OwnerSecurityView } from './owner/OwnerSecurityView';
import { OwnerSettingsView } from './owner/OwnerSettingsView';
import { OwnerStaffView } from './owner/OwnerStaffView';
import { SetupGuideView } from './owner/SetupGuideView';
import { PWAInstallButton } from './PWAInstallButton';

interface OwnerPanelProps {
  user: AuthUser;
  settings: ParkingSettings;
  onSettingsUpdated: (settings: ParkingSettings) => void;
  onUserUpdated: (user: AuthUser) => void;
  onLogout: () => void;
}

type OwnerTab = 'analytics' | 'records' | 'settings' | 'staff' | 'security' | 'guide';

const NAV_ITEMS: Array<{ id: OwnerTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'analytics', label: 'Analytics & Reports', icon: BarChart3 },
  { id: 'records', label: 'Parking Records', icon: ClipboardList },
  { id: 'settings', label: 'Rates, Hours & Printer', icon: Sliders },
  { id: 'staff', label: 'Staff Management', icon: Users },
  { id: 'security', label: 'Security & Backups', icon: ShieldCheck },
  { id: 'guide', label: 'Setup & Printer Guide', icon: BookOpen },
];

export const OwnerPanel: React.FC<OwnerPanelProps> = ({
  user,
  settings,
  onSettingsUpdated,
  onUserUpdated,
  onLogout,
}) => {
  const { cloudStatus } = useFirebaseSync();
  const [activeTab, setActiveTab] = useState<OwnerTab>('analytics');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab)!;

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col bg-[#0B192C] text-white border-r border-[#C89B3C]/20 shrink-0">
        <div className="px-6 py-5 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#C89B3C]/15 border border-[#C89B3C]/40 flex items-center justify-center shrink-0">
              <Building2 className="w-4 h-4 text-[#E8C56E]" />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-sm tracking-tight truncate">
                SHEIKH YASEEN TOWER
              </div>
              <div className="text-[11px] text-[#E8C56E]">Owner Administration</div>
            </div>
          </div>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#C89B3C]/15 text-[#E8C56E] border border-[#C89B3C]/30'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/10 text-xs text-slate-300 space-y-2">
          <div className="flex justify-between">
            <span className="text-slate-400">Car Rate</span>
            <span className="font-mono font-semibold text-white tabular-nums">{formatPkr(settings.carRate)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">Moto Rate</span>
            <span className="font-mono font-semibold text-white tabular-nums">
              {formatPkr(settings.motorcycleRate)}
            </span>
          </div>
          <div className="pt-1 text-[11px] text-[#E8C56E] truncate">
            {formatServiceTimings(settings.serviceStartTime, settings.serviceEndTime, settings.is24_7)}
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/60" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative w-64 bg-[#0B192C] text-white flex flex-col h-full z-10">
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
              <span className="font-display font-bold text-sm">SHEIKH YASEEN TOWER</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1 rounded hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium ${
                      active ? 'bg-[#C89B3C]/15 text-[#E8C56E]' : 'text-slate-300'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean 3-zone Top Header */}
        <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
          <div className="px-6 py-3.5 flex items-center justify-between gap-6">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-1.5 rounded-lg border border-slate-200 text-[#0B192C]"
                aria-label="Open menu"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="text-sm font-semibold text-slate-500 truncate">
                Owner Panel <span className="mx-1.5 text-slate-300">/</span>{' '}
                <span className="text-[#0B192C]">{currentNav.label}</span>
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div
                className={`inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-md border whitespace-nowrap shrink-0 ${
                  cloudStatus === 'ONLINE'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : cloudStatus === 'SYNCHRONIZING'
                    ? 'border-sky-200 bg-sky-50 text-sky-800'
                    : cloudStatus === 'SYNC ERROR'
                    ? 'border-red-200 bg-red-50 text-red-700'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
                }`}
              >
                <Cloud className="w-3.5 h-3.5" />
                <span>{cloudStatus}</span>
              </div>
              <span className="hidden sm:inline text-xs font-medium text-slate-600">
                Signed in as <strong className="text-[#0B192C]">{user.username}</strong>
              </span>
              <PWAInstallButton variant="light" />
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B192C] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#132948] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'analytics' && <OwnerAnalyticsView />}
          {activeTab === 'records' && <OwnerRecordsView settings={settings} />}
          {activeTab === 'settings' && (
            <OwnerSettingsView settings={settings} onSettingsUpdated={onSettingsUpdated} />
          )}
          {activeTab === 'staff' && <OwnerStaffView />}
          {activeTab === 'security' && (
            <OwnerSecurityView user={user} settings={settings} onUserUpdated={onUserUpdated} />
          )}
          {activeTab === 'guide' && <SetupGuideView />}
        </main>
      </div>
    </div>
  );
};

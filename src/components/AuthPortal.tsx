import React, { useEffect, useState } from 'react';
import {
  Bike,
  Building2,
  Car,
  KeyRound,
  Lock,
  ShieldCheck,
  User,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { AuthUser, ParkingSettings, StaffDepartment } from '../types/parking';
import { EMPTY_STAFF_PERMISSIONS } from '../types/parking';
import {
  fetchBootstrapStatus,
  loginOwner,
  loginStaff,
  setAuthToken,
  submitInitialBootstrap,
} from '../services/api';
import {
  getOrCreateDeviceId,
  saveOfflineStaffProfile,
  verifyOfflineStaffSecret,
} from '../services/offlineStore';
import { formatPkr, formatServiceTimings } from '../utils/pktTime';
import { PktClock } from './PktClock';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthPortalProps {
  settings: ParkingSettings;
  isOnline: boolean;
  onAuthenticated: (user: AuthUser, isOfflineSession: boolean) => void;
}

type PanelSelection = 'car' | 'motorcycle' | 'owner';

export const AuthPortal: React.FC<AuthPortalProps> = ({ settings, isOnline, onAuthenticated }) => {
  const [needsSetup, setNeedsSetup] = useState(false);
  const [checkingSetup, setCheckingSetup] = useState(true);
  const [mobilePanel, setMobilePanel] = useState<PanelSelection>('car');

  // Panel 1: Car Management Login State
  const [carMode, setCarMode] = useState<'password' | 'passcode'>('password');
  const [carUsername, setCarUsername] = useState('');
  const [carPassword, setCarPassword] = useState('');
  const [carPasscode, setCarPasscode] = useState('');
  const [carError, setCarError] = useState('');
  const [carLoading, setCarLoading] = useState(false);

  // Panel 2: Motorcycle Management Login State
  const [motoMode, setMotoMode] = useState<'password' | 'passcode'>('password');
  const [motoUsername, setMotoUsername] = useState('');
  const [motoPassword, setMotoPassword] = useState('');
  const [motoPasscode, setMotoPasscode] = useState('');
  const [motoError, setMotoError] = useState('');
  const [motoLoading, setMotoLoading] = useState(false);

  // Panel 3: Owner / Admin Login State
  const [ownerUsername, setOwnerUsername] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [ownerError, setOwnerError] = useState('');
  const [ownerLoading, setOwnerLoading] = useState(false);

  // First-Run Setup State
  const [setupOwnerUser, setSetupOwnerUser] = useState('owner');
  const [setupOwnerName, setSetupOwnerName] = useState('Sheikh Yaseen Tower Owner');
  const [setupOwnerPass, setSetupOwnerPass] = useState('');
  const [setupStaffUser, setSetupStaffUser] = useState('carstaff1');
  const [setupStaffName, setSetupStaffName] = useState('Car Gate Staff');
  const [setupStaffDept, setSetupStaffDept] = useState<StaffDepartment>('car');
  const [setupStaffPass, setSetupStaffPass] = useState('');
  const [setupStaffPin, setSetupStaffPin] = useState('');
  const [setupCarRate, setSetupCarRate] = useState('100');
  const [setupMotoRate, setSetupMotoRate] = useState('50');
  const [setupError, setSetupError] = useState('');
  const [setupLoading, setSetupLoading] = useState(false);

  useEffect(() => {
    let active = true;
    async function check() {
      if (!isOnline) {
        if (active) {
          setNeedsSetup(false);
          setCheckingSetup(false);
        }
        return;
      }
      try {
        const res = await fetchBootstrapStatus();
        if (active) setNeedsSetup(res.needsInitialSetup);
      } catch {
        if (active) setNeedsSetup(false);
      } finally {
        if (active) setCheckingSetup(false);
      }
    }
    void check();
    return () => {
      active = false;
    };
  }, [isOnline]);

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSetupError('');
    setSetupLoading(true);
    try {
      const res = await submitInitialBootstrap({
        ownerUsername: setupOwnerUser,
        ownerFullName: setupOwnerName,
        ownerPassword: setupOwnerPass,
        staffUsername: setupStaffUser,
        staffFullName: setupStaffName,
        staffPassword: setupStaffPass,
        staffPin: setupStaffPin || undefined,
        staffDepartment: setupStaffDept,
        carRate: Number(setupCarRate),
        motorcycleRate: Number(setupMotoRate),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user, false);
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : 'Failed to initialize system.');
    } finally {
      setSetupLoading(false);
    }
  };

  const handleDepartmentStaffLogin = async (
    e: React.FormEvent,
    department: StaffDepartment
  ) => {
    e.preventDefault();
    const isCar = department === 'car';
    const mode = isCar ? carMode : motoMode;
    const username = (isCar ? carUsername : motoUsername).trim();
    const password = isCar ? carPassword : motoPassword;
    const passcode = (isCar ? carPasscode : motoPasscode).trim();
    const setError = isCar ? setCarError : setMotoError;
    const setLoading = isCar ? setCarLoading : setMotoLoading;
    const deptTitle = isCar ? 'Car Management' : 'Motorcycle Management';

    setError('');
    if (mode === 'password') {
      if (!username || !password) {
        setError(`Enter your ${deptTitle} username and password.`);
        return;
      }
    } else if (!passcode) {
      setError('Enter your numeric gate passcode.');
      return;
    }

    setLoading(true);
    try {
      const deviceId = await getOrCreateDeviceId();
      const offlineSecret = mode === 'password' ? password : passcode;

      if (isOnline) {
        try {
          const res = await loginStaff({
            department,
            username,
            password: mode === 'password' ? password : undefined,
            passcode: mode === 'passcode' ? passcode : undefined,
            deviceId,
          });
          setAuthToken(res.token);
          await saveOfflineStaffProfile({
            staffId: res.user.id,
            username: res.user.username,
            fullName: res.user.fullName,
            department,
            permissions: res.user.permissions,
            secretForOffline: offlineSecret,
            deviceId,
            deviceSyncToken: res.deviceSyncToken,
          });
          onAuthenticated(res.user, false);
          return;
        } catch (err) {
          if (err instanceof TypeError) {
            const offlineRes = await verifyOfflineStaffSecret(
              offlineSecret,
              username || undefined,
              department
            );
            if (offlineRes.departmentMismatch) {
              const assigned =
                offlineRes.departmentMismatch === 'car'
                  ? 'Car Management'
                  : 'Motorcycle Management';
              setError(`Access denied: Account belongs to ${assigned}. Use the ${assigned} panel.`);
              return;
            }
            if (offlineRes.profile) {
              const prof = offlineRes.profile;
              onAuthenticated(
                {
                  id: prof.staffId,
                  username: prof.username,
                  fullName: prof.fullName,
                  role: 'staff',
                  department: prof.department,
                  isActive: true,
                  permissions: prof.permissions || { ...EMPTY_STAFF_PERMISSIONS },
                },
                true
              );
              return;
            }
          }
          throw err;
        }
      } else {
        const offlineRes = await verifyOfflineStaffSecret(
          offlineSecret,
          username || undefined,
          department
        );
        if (offlineRes.departmentMismatch) {
          const assigned =
            offlineRes.departmentMismatch === 'car'
              ? 'Car Management'
              : 'Motorcycle Management';
          setError(`Access denied: Account belongs to ${assigned}.`);
          return;
        }
        if (!offlineRes.profile) {
          setError(
            `Credentials not cached for offline ${deptTitle} on this workstation. Sign in once online.`
          );
          return;
        }
        const prof = offlineRes.profile;
        onAuthenticated(
          {
            id: prof.staffId,
            username: prof.username,
            fullName: prof.fullName,
            role: 'staff',
            department: prof.department,
            isActive: true,
            permissions: prof.permissions || { ...EMPTY_STAFF_PERMISSIONS },
          },
          true
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to sign into ${deptTitle}.`);
    } finally {
      setLoading(false);
    }
  };

  const handleOwnerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setOwnerError('');
    if (!isOnline) {
      setOwnerError('Admin / Owner sign in requires an active connection to the server.');
      return;
    }
    setOwnerLoading(true);
    try {
      const deviceId = await getOrCreateDeviceId();
      const res = await loginOwner(ownerUsername, ownerPassword, deviceId);
      setAuthToken(res.token);
      onAuthenticated(res.user, false);
    } catch (err) {
      setOwnerError(err instanceof Error ? err.message : 'Invalid owner credentials.');
    } finally {
      setOwnerLoading(false);
    }
  };

  const renderStaffDepartmentCard = (department: StaffDepartment) => {
    const isCar = department === 'car';
    const mode = isCar ? carMode : motoMode;
    const setMode = isCar ? setCarMode : setMotoMode;
    const username = isCar ? carUsername : motoUsername;
    const setUsername = isCar ? setCarUsername : setMotoUsername;
    const password = isCar ? carPassword : motoPassword;
    const setPassword = isCar ? setCarPassword : setMotoPassword;
    const passcode = isCar ? carPasscode : motoPasscode;
    const setPasscode = isCar ? setCarPasscode : setMotoPasscode;
    const error = isCar ? carError : motoError;
    const setError = isCar ? setCarError : setMotoError;
    const loading = isCar ? carLoading : motoLoading;

    const accentBorder = isCar ? 'border-t-4 border-t-[#0B192C]' : 'border-t-4 border-t-[#C89B3C]';
    const iconBox = isCar
      ? 'bg-[#0B192C] text-[#E8C56E]'
      : 'bg-[#C89B3C]/15 text-[#9A6F18] border border-[#C89B3C]/40';
    const submitBtn = isCar
      ? 'bg-[#0B192C] text-white hover:bg-[#132948]'
      : 'bg-[#B5892E] text-white hover:bg-[#9E7522]';
    const visibleOnMobile = mobilePanel === department ? 'flex' : 'hidden lg:flex';

    return (
      <section
        aria-label={isCar ? 'Car Management Login Panel' : 'Motorcycle Management Login Panel'}
        className={`${visibleOnMobile} flex-col bg-white border border-slate-200 ${accentBorder} rounded-xl p-6 justify-between`}
      >
        <div>
          <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
            <div className="flex items-center gap-3">
              <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${iconBox}`}>
                {isCar ? <Car className="w-5 h-5" /> : <Bike className="w-5 h-5" />}
              </div>
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  {isCar ? 'Panel 1 · Car Staff' : 'Panel 2 · Bike Staff'}
                </div>
                <h2 className="text-lg font-bold text-[#0B192C]">
                  {isCar ? 'Car Management' : 'Motorcycle Management'}
                </h2>
              </div>
            </div>
            <span className="text-xs font-mono font-bold text-[#0B192C] tabular-nums">
              {formatPkr(isCar ? settings.carRate : settings.motorcycleRate)}
            </span>
          </div>

          <p className="text-xs text-slate-500 mt-3 leading-relaxed">
            {isCar
              ? 'Dedicated portal for car parking staff. Restricted strictly to car entries and Owner-permitted tools.'
              : 'Dedicated portal for motorcycle staff. Restricted strictly to motorcycle entries and Owner-permitted tools.'}
          </p>

          {/* Sign-In Credential Mode Switcher */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg mt-4">
            <button
              type="button"
              onClick={() => {
                setMode('password');
                setError('');
              }}
              className={`py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                mode === 'password' ? 'bg-white text-[#0B192C]' : 'text-slate-600 hover:text-[#0B192C]'
              }`}
            >
              Username &amp; Password
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('passcode');
                setError('');
              }}
              className={`py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                mode === 'passcode' ? 'bg-white text-[#0B192C]' : 'text-slate-600 hover:text-[#0B192C]'
              }`}
            >
              Gate Passcode
            </button>
          </div>

          {error && (
            <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={(e) => void handleDepartmentStaffLogin(e, department)} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {mode === 'password' ? 'Staff Username' : 'Staff Username (optional)'}
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required={mode === 'password'}
                  autoComplete="username"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (error) setError('');
                  }}
                  placeholder={isCar ? 'e.g. carstaff1' : 'e.g. bikestaff1'}
                  className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:border-[#0B192C]"
                />
              </div>
            </div>

            {mode === 'password' ? (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) setError('');
                    }}
                    placeholder="Enter staff password"
                    className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Numeric Gate Passcode (4–8 digits)
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    inputMode="numeric"
                    required
                    value={passcode}
                    onChange={(e) => {
                      setPasscode(e.target.value.replace(/\D/g, '').slice(0, 8));
                      if (error) setError('');
                    }}
                    placeholder="Enter 4–8 digit PIN"
                    className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2.5 text-sm font-mono tracking-[0.25em] focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className={`w-full rounded-lg py-2.5 text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer ${submitBtn}`}
            >
              {loading
                ? 'Verifying Access...'
                : isCar
                ? 'Sign In to Car Panel'
                : 'Sign In to Motorcycle Panel'}
            </button>
          </form>
        </div>

        <div className="mt-5 pt-3 border-t border-slate-100 text-[11px] text-slate-400 flex items-center justify-between">
          <span>{isCar ? 'Car Entries Only' : 'Motorcycle Entries Only'}</span>
          <span>Permissions Managed by Owner</span>
        </div>
      </section>
    );
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      {/* Top Bar */}
      <header className="bg-[#0B192C] text-white border-b border-[#C89B3C]/25">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#C89B3C]/15 border border-[#C89B3C]/40 flex items-center justify-center shrink-0">
              <Building2 className="w-5 h-5 text-[#E8C56E]" />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-base sm:text-lg tracking-tight whitespace-nowrap truncate">
                SHEIKH YASEEN TOWER
              </div>
              <div className="text-[11px] text-slate-300 hidden sm:block">
                Parking Management System · {formatServiceTimings(settings.serviceStartTime, settings.serviceEndTime, settings.is24_7)}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <div className="hidden md:flex items-center gap-2 text-xs text-slate-300">
              <PktClock showSuffix />
            </div>
            <div
              className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md border ${
                isOnline
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
              }`}
            >
              {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              <span>{isOnline ? 'Online' : 'Offline Mode'}</span>
            </div>
            <PWAInstallButton variant="dark" />
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex flex-col justify-center max-w-7xl w-full mx-auto px-4 sm:px-6 py-8">
        {checkingSetup ? (
          <div className="max-w-md mx-auto w-full bg-white border border-slate-200 rounded-xl p-8 text-center">
            <div className="text-sm font-medium text-slate-500">Initializing parking terminal...</div>
          </div>
        ) : needsSetup ? (
          <div className="w-full max-w-2xl mx-auto bg-white border border-slate-200 rounded-xl p-8">
            <div className="border-b border-slate-100 pb-5 mb-6">
              <div className="text-xs font-semibold tracking-wider uppercase text-[#B5892E]">
                First-Run System Configuration
              </div>
              <h1 className="text-2xl font-bold text-[#0B192C] mt-1">
                Initialize Sheikh Yaseen Tower Parking
              </h1>
              <p className="text-sm text-slate-600 mt-1">
                Create your private Owner login, first department Staff account, and initial PKR entry rates.
              </p>
            </div>

            {setupError && (
              <div className="mb-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {setupError}
              </div>
            )}

            <form onSubmit={handleSetupSubmit} className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="space-y-3">
                  <h2 className="text-sm font-bold text-[#0B192C]">Owner Administrator Account</h2>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Owner Username</label>
                    <input
                      type="text"
                      required
                      value={setupOwnerUser}
                      onChange={(e) => setSetupOwnerUser(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Owner Display Name</label>
                    <input
                      type="text"
                      required
                      value={setupOwnerName}
                      onChange={(e) => setSetupOwnerName(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Owner Password (min 6 chars)</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={setupOwnerPass}
                      onChange={(e) => setSetupOwnerPass(e.target.value)}
                      placeholder="Choose strong password"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  <h2 className="text-sm font-bold text-[#0B192C]">Initial Gate Staff Account</h2>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Department</label>
                    <select
                      value={setupStaffDept}
                      onChange={(e) => setSetupStaffDept(e.target.value as StaffDepartment)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
                    >
                      <option value="car">Car Management Department</option>
                      <option value="motorcycle">Motorcycle Management Department</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Staff Username</label>
                    <input
                      type="text"
                      required
                      value={setupStaffUser}
                      onChange={(e) => setSetupStaffUser(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Staff Full Name</label>
                    <input
                      type="text"
                      required
                      value={setupStaffName}
                      onChange={(e) => setSetupStaffName(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Staff Password</label>
                      <input
                        type="password"
                        required
                        minLength={4}
                        value={setupStaffPass}
                        onChange={(e) => setSetupStaffPass(e.target.value)}
                        placeholder="Min 4 chars"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Optional PIN</label>
                      <input
                        type="password"
                        inputMode="numeric"
                        value={setupStaffPin}
                        onChange={(e) => setSetupStaffPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                        placeholder="4–8 digits"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-slate-100">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Car Entry Rate (PKR)</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={setupCarRate}
                    onChange={(e) => setSetupCarRate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Motorcycle Entry Rate (PKR)</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={setupMotoRate}
                    onChange={(e) => setSetupMotoRate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={setupLoading}
                className="w-full rounded-lg bg-[#0B192C] text-white py-3 text-sm font-semibold hover:bg-[#132948] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {setupLoading ? 'Saving System Configuration...' : 'Complete Setup & Open Owner Panel'}
              </button>
            </form>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Portal Heading */}
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <div className="text-xs font-bold uppercase tracking-widest text-[#B5892E]">
                  Role-Based Access Control
                </div>
                <h1 className="text-2xl sm:text-3xl font-bold text-[#0B192C] mt-1">
                  Select Your Department Login Panel
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Car staff, Motorcycle staff, and Admin / Owner authenticate through separate, strictly isolated portals.
                </p>
              </div>

              {/* Compact Mobile Panel Switcher */}
              <div className="grid grid-cols-3 gap-1 p-1 bg-slate-200/70 rounded-lg lg:hidden">
                {(
                  [
                    { id: 'car', label: 'Car Panel' },
                    { id: 'motorcycle', label: 'Bike Panel' },
                    { id: 'owner', label: 'Admin' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setMobilePanel(item.id)}
                    className={`py-2 px-2 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                      mobilePanel === item.id
                        ? 'bg-[#0B192C] text-white'
                        : 'text-slate-700 hover:text-[#0B192C]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Three Clearly Separated Authentication Panels */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
              {renderStaffDepartmentCard('car')}
              {renderStaffDepartmentCard('motorcycle')}

              {/* Panel 3: Admin / Owner */}
              <section
                aria-label="Admin and Owner Login Panel"
                className={`${
                  mobilePanel === 'owner' ? 'flex' : 'hidden lg:flex'
                } flex-col bg-[#0B192C] text-white border border-[#C89B3C]/40 border-t-4 border-t-[#E8C56E] rounded-xl p-6 justify-between`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3 pb-4 border-b border-white/10">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-lg bg-[#C89B3C]/20 border border-[#C89B3C]/50 flex items-center justify-center shrink-0">
                        <ShieldCheck className="w-5 h-5 text-[#E8C56E]" />
                      </div>
                      <div>
                        <div className="text-[11px] font-bold uppercase tracking-wider text-[#E8C56E]">
                          Panel 3 · Full System Control
                        </div>
                        <h2 className="text-lg font-bold text-white">Admin / Owner</h2>
                      </div>
                    </div>
                  </div>

                  <p className="text-xs text-slate-300 mt-3 leading-relaxed">
                    Full administrative control over Car &amp; Motorcycle departments, staff permissions, audit trails, pricing, and backups.
                  </p>

                  {ownerError && (
                    <div className="mt-4 rounded-lg border border-red-400/40 bg-red-500/15 px-3 py-2.5 text-xs font-medium text-red-200">
                      {ownerError}
                    </div>
                  )}

                  <form onSubmit={handleOwnerSubmit} className="mt-4 space-y-3.5">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">Owner Username</label>
                      <div className="relative">
                        <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          required
                          autoComplete="username"
                          value={ownerUsername}
                          onChange={(e) => {
                            setOwnerUsername(e.target.value);
                            if (ownerError) setOwnerError('');
                          }}
                          placeholder="Enter owner username"
                          className="w-full rounded-lg border border-white/20 bg-white/10 text-white placeholder:text-slate-400 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:border-[#E8C56E]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">Password</label>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="password"
                          required
                          autoComplete="current-password"
                          value={ownerPassword}
                          onChange={(e) => {
                            setOwnerPassword(e.target.value);
                            if (ownerError) setOwnerError('');
                          }}
                          placeholder="Enter owner password"
                          className="w-full rounded-lg border border-white/20 bg-white/10 text-white placeholder:text-slate-400 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:border-[#E8C56E]"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={ownerLoading || !isOnline}
                      className="w-full rounded-lg bg-[#C89B3C] text-[#0B192C] py-2.5 text-sm font-bold hover:bg-[#D9AD4E] disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      {ownerLoading ? 'Signing In...' : 'Sign In as Admin / Owner'}
                    </button>
                  </form>
                </div>

                <div className="mt-5 pt-3 border-t border-white/10 text-[11px] text-slate-400 flex items-center justify-between">
                  <span>All Departments &amp; Logs</span>
                  <span>Asia/Karachi (PKT)</span>
                </div>
              </section>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

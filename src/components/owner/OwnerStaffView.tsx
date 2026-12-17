import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Bike,
  Car,
  Edit3,
  Eye,
  EyeOff,
  History,
  KeyRound,
  Plus,
  Power,
  RotateCcw,
  Search,
  Shield,
  Sliders,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import type {
  DepartmentPanelStatus,
  EntryModificationRecord,
  LoginHistoryRecord,
  ParkingEntry,
  PermissionAuditRecord,
  StaffAccount,
  StaffDepartment,
  StaffPermissions,
} from '../../types/parking';
import { EMPTY_STAFF_PERMISSIONS, STAFF_PERMISSION_DEFINITIONS } from '../../types/parking';
import {
  createStaffAccount,
  fetchOwnerControlCenter,
  fetchOwnerDepartmentPanels,
  fetchStaffAccounts,
  fetchStaffMemberActivity,
  revokeStaffAccess,
  updateOwnerDepartmentPanel,
  updateStaffAccount,
  updateStaffPermissions,
} from '../../services/api';
import { useFirebaseSync } from '../../services/firebaseSync';
import { subscribeRealtimeEvents } from '../../services/realtime';
import { formatPkr, formatPktDate, formatPktShortTime } from '../../utils/pktTime';

const PERMISSION_CATEGORIES = [
  { id: 'operations', label: 'Core Operations' },
  { id: 'entries', label: 'Entry Controls' },
  { id: 'reports', label: 'Reports & Finance' },
  { id: 'administration', label: 'Staff Administration' },
] as const;

function countEnabledPermissions(perms?: StaffPermissions): number {
  if (!perms) return 0;
  return STAFF_PERMISSION_DEFINITIONS.reduce((acc, def) => (perms[def.key] ? acc + 1 : acc), 0);
}

export const OwnerStaffView: React.FC = () => {
  const { cloudRole, cloudOperators, authorizeOperator, toggleOperatorActive } = useFirebaseSync();
  const [staff, setStaff] = useState<StaffAccount[]>([]);
  const [summary, setSummary] = useState<{
    total: number;
    active: number;
    inactive: number;
    revoked: number;
    carCount: number;
    motorcycleCount: number;
    bothCount?: number;
  }>({
    total: 0,
    active: 0,
    inactive: 0,
    revoked: 0,
    carCount: 0,
    motorcycleCount: 0,
    bothCount: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Cloud Operators State
  const [opUid, setOpUid] = useState('');
  const [opEmail, setOpEmail] = useState('');
  const [opName, setOpName] = useState('');
  const [opDept, setOpDept] = useState<StaffDepartment>('car');
  const [opStaffId, setOpStaffId] = useState('0');
  const [opSaving, setOpSaving] = useState(false);

  // Control Center Tabs & Global Logs
  const [centerTab, setCenterTab] = useState<'directory' | 'logins' | 'modifications' | 'permission_audits'>(
    'directory'
  );
  const [globalMods, setGlobalMods] = useState<EntryModificationRecord[]>([]);
  const [globalLogins, setGlobalLogins] = useState<LoginHistoryRecord[]>([]);
  const [globalPermAudits, setGlobalPermAudits] = useState<PermissionAuditRecord[]>([]);

  // Directory Search & Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [deptFilter, setDeptFilter] = useState<'all' | StaffDepartment>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'revoked'>('all');

  // Independent Car & Motorcycle Panel Passwords & Access State
  const [panels, setPanels] = useState<{
    car: DepartmentPanelStatus | null;
    motorcycle: DepartmentPanelStatus | null;
  }>({ car: null, motorcycle: null });
  const [carPanelPassInput, setCarPanelPassInput] = useState('');
  const [showCarPanelPass, setShowCarPanelPass] = useState(false);
  const [motoPanelPassInput, setMotoPanelPassInput] = useState('');
  const [showMotoPanelPass, setShowMotoPanelPass] = useState(false);
  const [panelSavingDept, setPanelSavingDept] = useState<StaffDepartment | null>(null);

  // Create Staff Form (all 15 permissions strictly default OFF)
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [department, setDepartment] = useState<StaffDepartment>('car');
  const [password, setPassword] = useState('');
  const [createPerms, setCreatePerms] = useState<StaffPermissions>(() => ({ ...EMPTY_STAFF_PERMISSIONS }));
  const [creating, setCreating] = useState(false);

  // Edit Account Details Modal
  const [editing, setEditing] = useState<StaffAccount | null>(null);
  const [editName, setEditName] = useState('');
  const [editDepartment, setEditDepartment] = useState<StaffDepartment>('car');
  const [editPassword, setEditPassword] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  // Staff Profile & 15-Permission Matrix Modal
  const [inspecting, setInspecting] = useState<StaffAccount | null>(null);
  const [permDraft, setPermDraft] = useState<StaffPermissions>(() => ({ ...EMPTY_STAFF_PERMISSIONS }));
  const [permSaving, setPermSaving] = useState(false);
  const [profileTab, setProfileTab] = useState<'permissions' | 'entries' | 'mods' | 'logins' | 'perm_audits'>(
    'permissions'
  );
  const [memberActivity, setMemberActivity] = useState<{
    entries: ParkingEntry[];
    modifications: EntryModificationRecord[];
    loginHistory: LoginHistoryRecord[];
    permissionAudits: PermissionAuditRecord[];
  } | null>(null);
  const [loadingActivity, setLoadingActivity] = useState(false);

  // Revoke Confirmation Modal
  const [revokeTarget, setRevokeTarget] = useState<StaffAccount | null>(null);
  const [revoking, setRevoking] = useState(false);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [staffRes, ccRes, panelsRes] = await Promise.all([
        fetchStaffAccounts(),
        fetchOwnerControlCenter(),
        fetchOwnerDepartmentPanels(),
      ]);
      setStaff(staffRes.staff);
      setSummary(staffRes.summary);
      setGlobalMods(ccRes.modifications);
      setGlobalLogins(ccRes.loginHistory);
      setGlobalPermAudits(ccRes.permissionAudits);
      setPanels(panelsRes.panels);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Failed to load staff control center.');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    return subscribeRealtimeEvents((evt) => {
      if (
        evt.type === 'entry_created' ||
        evt.type === 'entry_updated' ||
        evt.type === 'entry_deleted' ||
        evt.type === 'entries_synced' ||
        evt.type === 'data_cleared' ||
        evt.type === 'staff_updated' ||
        evt.type === 'permissions_updated'
      ) {
        void loadAll(true);
      }
    });
  }, [loadAll]);

  const filteredStaff = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return staff.filter((m) => {
      if (deptFilter !== 'all' && m.department !== deptFilter) return false;
      if (statusFilter === 'revoked' && !m.revokedAt) return false;
      if (statusFilter === 'active' && (!m.isActive || Boolean(m.revokedAt))) return false;
      if (statusFilter === 'inactive' && (m.isActive || Boolean(m.revokedAt))) return false;
      if (q && !m.fullName.toLowerCase().includes(q) && !m.username.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [staff, searchQuery, deptFilter, statusFilter]);

  const handleSavePanelPassword = async (e: React.FormEvent, dept: StaffDepartment) => {
    e.preventDefault();
    const rawPass = dept === 'car' ? carPanelPassInput : motoPanelPassInput;
    const deptLabel = dept === 'car' ? 'Car Parking Panel' : 'Motorcycle Parking Panel';
    setError('');
    setNotice('');
    if (rawPass.length < 4) {
      setError(`${deptLabel} password must be at least 4 characters.`);
      return;
    }
    setPanelSavingDept(dept);
    try {
      const res = await updateOwnerDepartmentPanel(dept, { password: rawPass });
      setPanels(res.panels);
      if (dept === 'car') {
        setCarPanelPassInput('');
      } else {
        setMotoPanelPassInput('');
      }
      setNotice(`${deptLabel} password updated successfully.`);
      await loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to update ${deptLabel} password.`);
    } finally {
      setPanelSavingDept(null);
    }
  };

  const handleResetPanelPassword = async (dept: StaffDepartment) => {
    const deptLabel = dept === 'car' ? 'Car Parking Panel' : 'Motorcycle Parking Panel';
    setError('');
    setNotice('');
    setPanelSavingDept(dept);
    try {
      const res = await updateOwnerDepartmentPanel(dept, { resetPassword: true });
      setPanels(res.panels);
      if (dept === 'car') {
        setCarPanelPassInput('');
      } else {
        setMotoPanelPassInput('');
      }
      setNotice(`${deptLabel} password reset. Set a new password before staff can sign in.`);
      await loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to reset ${deptLabel} password.`);
    } finally {
      setPanelSavingDept(null);
    }
  };

  const handleTogglePanelEnabled = async (dept: StaffDepartment, nextEnabled: boolean) => {
    const deptLabel = dept === 'car' ? 'Car Parking Panel' : 'Motorcycle Parking Panel';
    setError('');
    setNotice('');
    setPanelSavingDept(dept);
    try {
      const res = await updateOwnerDepartmentPanel(dept, { isEnabled: nextEnabled });
      setPanels(res.panels);
      setNotice(`${deptLabel} ${nextEnabled ? 'enabled' : 'disabled'}.`);
      await loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to update ${deptLabel} status.`);
    } finally {
      setPanelSavingDept(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setCreating(true);
    try {
      await createStaffAccount({
        username,
        fullName,
        password,
        department,
        permissions: createPerms,
      });
      setFullName('');
      setUsername('');
      setPassword('');
      setCreatePerms({ ...EMPTY_STAFF_PERMISSIONS });
      setShowCreateForm(false);
      setNotice('Staff account created successfully.');
      await loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create staff account.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = async (member: StaffAccount) => {
    if (member.revokedAt) return;
    setError('');
    setNotice('');
    try {
      await updateStaffAccount(member.id, { isActive: !member.isActive });
      setNotice(`${member.fullName} ${member.isActive ? 'deactivated' : 'activated'}.`);
      await loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update status.');
    }
  };

  const openEditModal = (member: StaffAccount) => {
    setEditing(member);
    setEditName(member.fullName);
    setEditDepartment(member.department);
    setEditPassword('');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setEditSaving(true);
    setError('');
    setNotice('');
    try {
      await updateStaffAccount(editing.id, {
        fullName: editName,
        department: editDepartment,
        password: editPassword || undefined,
      });
      setEditing(null);
      setNotice('Staff account details updated.');
      await loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update staff account.');
    } finally {
      setEditSaving(false);
    }
  };

  const openProfileModal = async (member: StaffAccount) => {
    setInspecting(member);
    setPermDraft({ ...EMPTY_STAFF_PERMISSIONS, ...member.permissions });
    setProfileTab('permissions');
    setMemberActivity(null);
    setLoadingActivity(true);
    try {
      const activity = await fetchStaffMemberActivity(member.id);
      setMemberActivity(activity);
    } catch {
      // ignore if temporarily unavailable
    } finally {
      setLoadingActivity(false);
    }
  };

  const handleSavePermissions = async () => {
    if (!inspecting) return;
    setPermSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await updateStaffPermissions(inspecting.id, permDraft);
      setInspecting((prev) => (prev ? { ...prev, permissions: res.permissions } : null));
      setNotice(`Permissions updated for ${inspecting.fullName} (applied live).`);
      await loadAll(true);
      const activity = await fetchStaffMemberActivity(inspecting.id);
      setMemberActivity(activity);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save permissions.');
    } finally {
      setPermSaving(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    setError('');
    setNotice('');
    try {
      await revokeStaffAccess(revokeTarget.id);
      setNotice(`Permanently revoked access for ${revokeTarget.fullName}.`);
      setRevokeTarget(null);
      if (inspecting?.id === revokeTarget.id) {
        setInspecting(null);
      }
      await loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke access.');
    } finally {
      setRevoking(false);
    }
  };

  const handleAuthorizeOperator = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setOpSaving(true);
    try {
      await authorizeOperator({
        uid: opUid,
        email: opEmail,
        displayName: opName,
        department: opDept,
        staffId: Number(opStaffId) || 0,
      });
      setOpUid('');
      setOpEmail('');
      setOpName('');
      setOpStaffId('0');
      setNotice('Cloud Operator authorized for Firebase multi-device access.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to authorize Cloud Operator.');
    } finally {
      setOpSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0B192C]">Owner Staff Control Center</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Department assignments, 15 granular staff permissions (all OFF by default), revocation, and audit logs
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          className="inline-flex items-center gap-2 rounded-lg bg-[#0B192C] text-white px-4 py-2.5 text-xs font-semibold hover:bg-[#132948] cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4 text-[#E8C56E]" />
          {showCreateForm ? 'Close Add Staff Form' : 'Add Staff Account'}
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {/* Independent Car & Motorcycle Panel Passwords & Access Control */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#B5892E]" />
            <h2 className="text-base font-bold text-[#0B192C]">
              Staff Panel Passwords &amp; Access Control (Password-Only Login)
            </h2>
          </div>
          <span className="text-xs text-slate-500">
            Staff sign into Car or Motorcycle panels with their panel password only
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {(['car', 'motorcycle'] as const).map((dept) => {
            const isCar = dept === 'car';
            const status = isCar ? panels.car : panels.motorcycle;
            const passValue = isCar ? carPanelPassInput : motoPanelPassInput;
            const setPassValue = isCar ? setCarPanelPassInput : setMotoPanelPassInput;
            const showPass = isCar ? showCarPanelPass : showMotoPanelPass;
            const setShowPass = isCar ? setShowCarPanelPass : setShowMotoPanelPass;
            const busy = panelSavingDept === dept;
            const isEnabled = status ? status.isEnabled : true;
            const hasPassword = status ? status.hasPassword : false;

            return (
              <div
                key={dept}
                className={`rounded-xl border p-5 space-y-4 ${
                  isCar ? 'border-slate-200 bg-slate-50/50' : 'border-[#C89B3C]/35 bg-[#C89B3C]/[0.03]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${
                        isCar
                          ? 'bg-[#0B192C] text-[#E8C56E]'
                          : 'bg-[#C89B3C]/15 text-[#9A6F18] border border-[#C89B3C]/40'
                      }`}
                    >
                      {isCar ? <Car className="w-5 h-5" /> : <Bike className="w-5 h-5" />}
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-[#0B192C]">
                        {isCar ? 'Car Parking Staff Panel' : 'Motorcycle Parking Staff Panel'}
                      </h3>
                      <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                        <span className={`font-semibold ${isEnabled ? 'text-emerald-700' : 'text-red-700'}`}>
                          {isEnabled ? 'Access Enabled' : 'Access Disabled'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className={`font-semibold ${hasPassword ? 'text-[#0B192C]' : 'text-amber-700'}`}>
                          {hasPassword ? 'Password Active' : 'No Password Set'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleTogglePanelEnabled(dept, !isEnabled)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50 shrink-0 ${
                      isEnabled
                        ? 'border-red-200 bg-white text-red-700 hover:bg-red-50'
                        : 'border-emerald-200 bg-white text-emerald-700 hover:bg-emerald-50'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                    {isEnabled ? 'Disable Panel' : 'Enable Panel'}
                  </button>
                </div>

                <form onSubmit={(e) => void handleSavePanelPassword(e, dept)} className="space-y-2.5">
                  <label className="block text-xs font-medium text-slate-600">
                    {hasPassword ? 'Change / Set New Password' : 'Set Initial Panel Password'} (min 4 characters)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <input
                        type={showPass ? 'text' : 'password'}
                        minLength={4}
                        value={passValue}
                        onChange={(e) => setPassValue(e.target.value)}
                        placeholder={
                          isCar ? 'Enter new Car panel password' : 'Enter new Motorcycle panel password'
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white pl-3 pr-9 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass((v) => !v)}
                        aria-label={showPass ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-[#0B192C] cursor-pointer"
                      >
                        {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                    <button
                      type="submit"
                      disabled={busy || passValue.length < 4}
                      className="rounded-lg bg-[#0B192C] text-white px-4 py-2 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {busy ? 'Saving...' : hasPassword ? 'Update Password' : 'Set Password'}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !hasPassword}
                      onClick={() => void handleResetPanelPassword(dept)}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reset
                    </button>
                  </div>
                </form>

                {status?.updatedAt && (
                  <div className="text-[11px] text-slate-500">
                    Last updated: {formatPktDate(status.updatedAt)} {formatPktShortTime(status.updatedAt)}
                    {status.linkedStaffName ? ` · Operator profile: ${status.linkedStaffName}` : ''}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Control Center KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        {[
          { label: 'Total Staff', val: summary.total, tone: 'text-[#0B192C]' },
          { label: 'Active', val: summary.active, tone: 'text-emerald-700' },
          { label: 'Inactive', val: summary.inactive, tone: 'text-amber-700' },
          { label: 'Revoked', val: summary.revoked, tone: 'text-red-700' },
          { label: 'Car Dept', val: summary.carCount, tone: 'text-[#0B192C]' },
          { label: 'Motorcycle Dept', val: summary.motorcycleCount, tone: 'text-[#B5892E]' },
          { label: 'Both Depts', val: summary.bothCount || 0, tone: 'text-[#0B192C]' },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{kpi.label}</div>
            <div className={`text-2xl font-extrabold font-mono tabular-nums mt-1 ${kpi.tone}`}>{kpi.val}</div>
          </div>
        ))}
      </div>

      {/* Add Staff Account Card */}
      {showCreateForm && (
        <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <Plus className="w-4 h-4 text-[#B5892E]" />
              <h2 className="text-base font-bold text-[#0B192C]">Create New Staff Account</h2>
            </div>
            <span className="text-xs text-slate-500">All 15 permissions start OFF unless enabled below</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Department Panel</label>
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value as StaffDepartment)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
              >
                <option value="car">Car Management</option>
                <option value="motorcycle">Motorcycle Management</option>
                <option value="both">Both (Car &amp; Motorcycle)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Full Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Bilal Ahmed"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Internal Account ID</label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. car_gate1"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Password</label>
              <input
                type="password"
                required
                minLength={4}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min 4 chars"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
              />
            </div>
          </div>

          <div className="border-t border-slate-100 pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Initial Permissions ({countEnabledPermissions(createPerms)} / 15 enabled)
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setCreatePerms({
                      ...EMPTY_STAFF_PERMISSIONS,
                      viewDashboard: true,
                      addEntry: true,
                      printReceipts: true,
                    })
                  }
                  className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  Apply Basic Gate Defaults (3)
                </button>
                <button
                  type="button"
                  onClick={() => setCreatePerms({ ...EMPTY_STAFF_PERMISSIONS })}
                  className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Reset All OFF
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
              {PERMISSION_CATEGORIES.map((cat) => (
                <div key={cat.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#B5892E]">{cat.label}</div>
                  {STAFF_PERMISSION_DEFINITIONS.filter((d) => d.category === cat.id).map((def) => (
                    <label key={def.key} className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={createPerms[def.key]}
                        onChange={(e) =>
                          setCreatePerms((prev) => ({ ...prev, [def.key]: e.target.checked }))
                        }
                        className="mt-0.5 rounded border-slate-300 text-[#0B192C]"
                      />
                      <span>{def.label}</span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={creating}
              className="rounded-lg bg-[#0B192C] text-white px-5 py-2.5 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
            >
              {creating ? 'Creating Staff...' : 'Create Staff Account'}
            </button>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="rounded-lg border border-slate-300 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Control Center Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
        {(
          [
            { id: 'directory', label: 'Staff Directory & Permissions' },
            { id: 'logins', label: `Login History (${globalLogins.length})` },
            { id: 'modifications', label: `Entry Modifications (${globalMods.length})` },
            { id: 'permission_audits', label: `Permission Audits (${globalPermAudits.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setCenterTab(tab.id)}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
              centerTab === tab.id ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {centerTab === 'directory' && (
        <>
          {/* Filter Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="sm:col-span-2 relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search staff by name or username..."
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
              />
            </div>
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value as 'all' | StaffDepartment)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
            >
              <option value="all">All Departments</option>
              <option value="car">Car Management</option>
              <option value="motorcycle">Motorcycle Management</option>
              <option value="both">Both (Car &amp; Motorcycle)</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'all' | 'active' | 'inactive' | 'revoked')
              }
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active Only</option>
              <option value="inactive">Inactive Only</option>
              <option value="revoked">Permanently Revoked</option>
            </select>
          </div>

          {/* Staff Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                  <tr>
                    <th className="text-left font-semibold px-4 py-3">Staff Member</th>
                    <th className="text-left font-semibold px-4 py-3">Department</th>
                    <th className="text-left font-semibold px-4 py-3">Status</th>
                    <th className="text-center font-semibold px-4 py-3">Permissions</th>
                    <th className="text-right font-semibold px-4 py-3">Entries</th>
                    <th className="text-right font-semibold px-4 py-3">Collected</th>
                    <th className="text-left font-semibold px-4 py-3">Last Login</th>
                    <th className="text-right font-semibold px-4 py-3">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading && staff.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-5 py-8 text-center text-slate-400">
                        Loading staff accounts...
                      </td>
                    </tr>
                  ) : filteredStaff.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-5 py-8 text-center text-slate-500">
                        No staff accounts match your filters.
                      </td>
                    </tr>
                  ) : (
                    filteredStaff.map((m) => {
                      const isRevoked = Boolean(m.revokedAt);
                      const permCount = countEnabledPermissions(m.permissions);
                      return (
                        <tr key={m.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <div className="font-semibold text-[#0B192C]">{m.fullName}</div>
                            <div className="font-mono text-xs text-slate-500">@{m.username}</div>
                          </td>
                          <td className="px-4 py-3">
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B192C]">
                              {m.department === 'car' ? (
                                <Car className="w-3.5 h-3.5 text-[#B5892E]" />
                              ) : m.department === 'motorcycle' ? (
                                <Bike className="w-3.5 h-3.5 text-[#B5892E]" />
                              ) : (
                                <Shield className="w-3.5 h-3.5 text-[#B5892E]" />
                              )}
                              {m.department === 'car'
                                ? 'Car Dept'
                                : m.department === 'motorcycle'
                                ? 'Motorcycle Dept'
                                : 'Car & Motorcycle'}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs font-semibold">
                            {isRevoked ? (
                              <span className="text-red-700">Permanently Revoked</span>
                            ) : m.isActive ? (
                              <span className="text-emerald-700">Active</span>
                            ) : (
                              <span className="text-amber-700">Inactive</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-center">
                            <span
                              className={`font-mono text-xs font-bold tabular-nums ${
                                permCount === 0 ? 'text-amber-700' : 'text-[#0B192C]'
                              }`}
                            >
                              {permCount} / 15
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{m.totalEntries || 0}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                            {formatPkr(m.totalIncome || 0)}
                          </td>
                          <td className="px-4 py-3 text-xs font-mono text-slate-500 tabular-nums whitespace-nowrap">
                            {m.lastLoginAt
                              ? `${formatPktDate(m.lastLoginAt)} ${formatPktShortTime(m.lastLoginAt)}`
                              : 'Never'}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => void openProfileModal(m)}
                                className="inline-flex items-center gap-1 rounded border border-[#0B192C] bg-[#0B192C] text-white px-2.5 py-1 text-xs font-medium hover:bg-[#132948] cursor-pointer"
                              >
                                <Sliders className="w-3 h-3 text-[#E8C56E]" />
                                Permissions &amp; Profile
                              </button>
                              {!isRevoked && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => openEditModal(m)}
                                    className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleToggleActive(m)}
                                    className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium cursor-pointer ${
                                      m.isActive
                                        ? 'border-amber-200 text-amber-800 hover:bg-amber-50'
                                        : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                                    }`}
                                  >
                                    {m.isActive ? (
                                      <UserX className="w-3 h-3" />
                                    ) : (
                                      <UserCheck className="w-3 h-3" />
                                    )}
                                    {m.isActive ? 'Deactivate' : 'Activate'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setRevokeTarget(m)}
                                    className="inline-flex items-center gap-1 rounded border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 cursor-pointer"
                                  >
                                    <Ban className="w-3 h-3" />
                                    Revoke
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {centerTab === 'logins' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#B5892E]" />
            <h2 className="text-base font-bold text-[#0B192C]">Authentication &amp; Panel Attempt History</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                <tr>
                  <th className="text-left font-semibold px-4 py-3">Date &amp; Time (PKT)</th>
                  <th className="text-left font-semibold px-4 py-3">Username</th>
                  <th className="text-left font-semibold px-4 py-3">Panel</th>
                  <th className="text-left font-semibold px-4 py-3">Account Dept</th>
                  <th className="text-left font-semibold px-4 py-3">Outcome</th>
                  <th className="text-left font-semibold px-4 py-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {globalLogins.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                      No login events recorded yet.
                    </td>
                  </tr>
                ) : (
                  globalLogins.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {formatPktDate(log.createdAt)} {formatPktShortTime(log.createdAt)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold text-[#0B192C]">
                        {log.username || '—'}
                      </td>
                      <td className="px-4 py-2.5 text-xs uppercase font-mono text-slate-700">
                        {log.panelSelected}
                      </td>
                      <td className="px-4 py-2.5 text-xs capitalize text-slate-600">
                        {log.department || log.role || '—'}
                      </td>
                      <td className="px-4 py-2.5 text-xs font-semibold">
                        <span className={log.status === 'success' ? 'text-emerald-700' : 'text-red-700'}>
                          {log.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{log.reason}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {centerTab === 'modifications' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center gap-2">
            <History className="w-4 h-4 text-[#B5892E]" />
            <h2 className="text-base font-bold text-[#0B192C]">Global Entry Edit, Undo &amp; Delete History</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                <tr>
                  <th className="text-left font-semibold px-4 py-3">Date &amp; Time (PKT)</th>
                  <th className="text-left font-semibold px-4 py-3">Ticket</th>
                  <th className="text-left font-semibold px-4 py-3">Action</th>
                  <th className="text-left font-semibold px-4 py-3">Snapshot Diff</th>
                  <th className="text-left font-semibold px-4 py-3">Actor</th>
                  <th className="text-left font-semibold px-4 py-3">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {globalMods.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                      No entry edits, undos, or deletions recorded yet.
                    </td>
                  </tr>
                ) : (
                  globalMods.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {formatPktDate(m.createdAt)} {formatPktShortTime(m.createdAt)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{m.ticketNumber}</td>
                      <td className="px-4 py-2.5 text-xs font-bold uppercase text-[#B5892E]">
                        {m.action.replace('_', ' ')}
                        {m.isUndone && <span className="ml-1 text-slate-400 font-normal">(Undone)</span>}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-[#0B192C]">
                        {m.previousVehicleRegistration} ({formatPkr(m.previousParkingAmount)}) &rarr;{' '}
                        <strong>{m.newVehicleRegistration}</strong> ({formatPkr(m.newParkingAmount)})
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-700">
                        {m.modifiedByName} ({m.modifiedByRole})
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-500">{m.reason || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {centerTab === 'permission_audits' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center gap-2">
            <Shield className="w-4 h-4 text-[#B5892E]" />
            <h2 className="text-base font-bold text-[#0B192C]">Permission Change Audit Log</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
                <tr>
                  <th className="text-left font-semibold px-4 py-3">Date &amp; Time (PKT)</th>
                  <th className="text-left font-semibold px-4 py-3">Staff Member</th>
                  <th className="text-left font-semibold px-4 py-3">Changed By</th>
                  <th className="text-left font-semibold px-4 py-3">Permission Diff Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {globalPermAudits.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-5 py-8 text-center text-slate-500">
                      No permission changes logged yet.
                    </td>
                  </tr>
                ) : (
                  globalPermAudits.map((pa) => (
                    <tr key={pa.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {formatPktDate(pa.createdAt)} {formatPktShortTime(pa.createdAt)}
                      </td>
                      <td className="px-4 py-2.5 text-xs font-semibold text-[#0B192C]">
                        {pa.staffName} <span className="font-mono text-slate-500">(@{pa.staffUsername})</span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{pa.actorUsername}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-700">{pa.summary}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Edit Staff Account Details Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
              <h3 className="text-base font-bold text-[#0B192C]">Edit Staff: @{editing.username}</h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="p-1 rounded hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Assigned Department</label>
                <select
                  value={editDepartment}
                  onChange={(e) => setEditDepartment(e.target.value as StaffDepartment)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#0B192C]"
                >
                  <option value="car">Car Management</option>
                  <option value="motorcycle">Motorcycle Management</option>
                  <option value="both">Both (Car &amp; Motorcycle)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  New Password (leave blank to keep current)
                </label>
                <input
                  type="password"
                  value={editPassword}
                  onChange={(e) => setEditPassword(e.target.value)}
                  placeholder="Min 4 chars"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="rounded-lg bg-[#0B192C] text-white px-4 py-2 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
                >
                  {editSaving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Staff Profile & 15-Permission Matrix Modal */}
      {inspecting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-slate-200 max-w-4xl w-full p-6 my-8 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <div className="text-xs font-mono uppercase tracking-wider text-[#B5892E]">
                  {inspecting.department === 'car'
                    ? 'Car Management Staff'
                    : inspecting.department === 'motorcycle'
                    ? 'Motorcycle Management Staff'
                    : 'Car & Motorcycle Management Staff'}{' '}
                  · @{inspecting.username}
                </div>
                <h3 className="text-xl font-bold text-[#0B192C] mt-0.5">{inspecting.fullName}</h3>
                <div className="text-xs text-slate-500 mt-1 flex flex-wrap gap-3">
                  <span>
                    Status:{' '}
                    <strong className={inspecting.revokedAt ? 'text-red-700' : inspecting.isActive ? 'text-emerald-700' : 'text-amber-700'}>
                      {inspecting.revokedAt ? 'Permanently Revoked' : inspecting.isActive ? 'Active' : 'Inactive'}
                    </strong>
                  </span>
                  <span>Entries: {inspecting.totalEntries || 0}</span>
                  <span>Collected: {formatPkr(inspecting.totalIncome || 0)}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setInspecting(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Sub-Tabs */}
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
              {(
                [
                  { id: 'permissions', label: `Permissions (${countEnabledPermissions(permDraft)} / 15)` },
                  { id: 'entries', label: `Recent Entries (${memberActivity?.entries.length || 0})` },
                  { id: 'mods', label: `Modifications (${memberActivity?.modifications.length || 0})` },
                  { id: 'logins', label: `Logins (${memberActivity?.loginHistory.length || 0})` },
                  { id: 'perm_audits', label: `Permission Audits (${memberActivity?.permissionAudits.length || 0})` },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setProfileTab(t.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                    profileTab === t.id ? 'bg-white text-[#0B192C] shadow-sm' : 'text-slate-600 hover:text-[#0B192C]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {profileTab === 'permissions' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5">
                  <span className="text-xs text-slate-600">
                    Toggle individual Allow / Deny permissions. Changes take effect immediately for active staff sessions.
                  </span>
                  {!inspecting.revokedAt && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setPermDraft({
                            ...EMPTY_STAFF_PERMISSIONS,
                            viewDashboard: true,
                            addEntry: true,
                            printReceipts: true,
                          })
                        }
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                      >
                        Gate Basics
                      </button>
                      <button
                        type="button"
                        onClick={() => setPermDraft({ ...EMPTY_STAFF_PERMISSIONS })}
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50 cursor-pointer"
                      >
                        Deny All (0/15)
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[420px] overflow-y-auto pr-1">
                  {PERMISSION_CATEGORIES.map((cat) => (
                    <div key={cat.id} className="rounded-xl border border-slate-200 p-4 space-y-3">
                      <div className="text-xs font-bold uppercase tracking-wider text-[#B5892E] border-b border-slate-100 pb-1.5">
                        {cat.label}
                      </div>
                      <div className="space-y-2.5">
                        {STAFF_PERMISSION_DEFINITIONS.filter((d) => d.category === cat.id).map((def) => {
                          const enabled = permDraft[def.key];
                          return (
                            <div key={def.key} className="flex items-start justify-between gap-3">
                              <div>
                                <div className="text-xs font-semibold text-[#0B192C]">{def.label}</div>
                                <div className="text-[11px] text-slate-500">{def.description}</div>
                              </div>
                              <button
                                type="button"
                                disabled={Boolean(inspecting.revokedAt)}
                                onClick={() =>
                                  setPermDraft((prev) => ({ ...prev, [def.key]: !prev[def.key] }))
                                }
                                className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-bold border transition-colors cursor-pointer disabled:opacity-50 ${
                                  enabled
                                    ? 'bg-emerald-600 border-emerald-600 text-white'
                                    : 'bg-slate-100 border-slate-300 text-slate-600 hover:bg-slate-200'
                                }`}
                              >
                                {enabled ? 'ALLOW' : 'DENY'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-3">
                  <button
                    type="button"
                    onClick={() => setInspecting(null)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Close
                  </button>
                  {!inspecting.revokedAt && (
                    <button
                      type="button"
                      disabled={permSaving}
                      onClick={() => void handleSavePermissions()}
                      className="rounded-lg bg-[#0B192C] text-white px-5 py-2 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
                    >
                      {permSaving ? 'Saving Permissions...' : 'Save Permission Matrix'}
                    </button>
                  )}
                </div>
              </div>
            )}

            {profileTab !== 'permissions' && (
              <div className="max-h-[420px] overflow-y-auto border border-slate-200 rounded-xl">
                {loadingActivity || !memberActivity ? (
                  <div className="p-8 text-center text-xs text-slate-400">Loading staff activity...</div>
                ) : profileTab === 'entries' ? (
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-slate-500 border-b border-slate-100">
                      <tr>
                        <th className="text-left px-4 py-2.5">Token</th>
                        <th className="text-left px-4 py-2.5">Vehicle</th>
                        <th className="text-right px-4 py-2.5">Amount</th>
                        <th className="text-right px-4 py-2.5">Date &amp; Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {memberActivity.entries.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                            No entries recorded by this staff account.
                          </td>
                        </tr>
                      ) : (
                        memberActivity.entries.map((e) => (
                          <tr key={e.clientEntryId}>
                            <td className="px-4 py-2 font-mono font-bold">#{e.dailyTokenNumber}</td>
                            <td className="px-4 py-2 font-mono font-semibold">{e.vehicleRegistration}</td>
                            <td className="px-4 py-2 text-right font-mono">{formatPkr(e.parkingAmount)}</td>
                            <td className="px-4 py-2 text-right font-mono text-slate-500">
                              {formatPktDate(e.entryDatetime)} {formatPktShortTime(e.entryDatetime)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                ) : profileTab === 'mods' ? (
                  <div className="divide-y divide-slate-100">
                    {memberActivity.modifications.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">No entry modifications performed.</div>
                    ) : (
                      memberActivity.modifications.map((m) => (
                        <div key={m.id} className="px-4 py-3 text-xs space-y-1">
                          <div className="flex justify-between">
                            <strong className="uppercase text-[#B5892E]">{m.action.replace('_', ' ')}</strong>
                            <span className="font-mono text-slate-500">
                              {formatPktDate(m.createdAt)} {formatPktShortTime(m.createdAt)}
                            </span>
                          </div>
                          <div className="font-mono">
                            {m.ticketNumber}: {m.previousVehicleRegistration} &rarr; {m.newVehicleRegistration}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                ) : profileTab === 'logins' ? (
                  <div className="divide-y divide-slate-100">
                    {memberActivity.loginHistory.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">No login attempts recorded.</div>
                    ) : (
                      memberActivity.loginHistory.map((l) => (
                        <div key={l.id} className="px-4 py-3 text-xs flex justify-between gap-3">
                          <div>
                            <strong className={l.status === 'success' ? 'text-emerald-700' : 'text-red-700'}>
                              {l.status.replace('_', ' ')}
                            </strong>{' '}
                            on <strong>{l.panelSelected}</strong> panel — {l.reason}
                          </div>
                          <span className="font-mono text-slate-500 shrink-0">
                            {formatPktDate(l.createdAt)} {formatPktShortTime(l.createdAt)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {memberActivity.permissionAudits.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">No permission audits recorded.</div>
                    ) : (
                      memberActivity.permissionAudits.map((pa) => (
                        <div key={pa.id} className="px-4 py-3 text-xs space-y-1">
                          <div className="flex justify-between">
                            <span className="font-semibold text-[#0B192C]">By @{pa.actorUsername}</span>
                            <span className="font-mono text-slate-500">
                              {formatPktDate(pa.createdAt)} {formatPktShortTime(pa.createdAt)}
                            </span>
                          </div>
                          <div className="text-slate-600">{pa.summary}</div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Permanent Revocation Confirmation Modal */}
      {revokeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-6 space-y-4">
            <div className="flex items-center gap-2 text-red-700">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-base font-bold">Permanently Revoke Staff Access</h3>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Are you sure you want to permanently revoke access for <strong>{revokeTarget.fullName}</strong> (@
              {revokeTarget.username})? Their active session will terminate immediately, login will be blocked, and all
              historical parking entries and audit logs will remain preserved.
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={revoking}
                onClick={() => setRevokeTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={revoking}
                onClick={() => void handleConfirmRevoke()}
                className="rounded-lg bg-red-600 text-white px-4 py-2 text-xs font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
              >
                {revoking ? 'Revoking...' : 'Confirm Permanent Revoke'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Firebase Cloud Operators (Multi-Device Google Auth) */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-[#B5892E]" />
            <h2 className="text-base font-bold text-[#0B192C]">Cloud Operators (Multi-Device Firebase Sync)</h2>
          </div>
          <span className="text-xs text-slate-500">
            {cloudRole === 'admin'
              ? `${cloudOperators.length} authorized cloud operator(s)`
              : 'Connect Google Cloud in Security & Backups to authorize multi-device cloud operators'}
          </span>
        </div>

        {cloudRole === 'admin' ? (
          <>
            <form onSubmit={handleAuthorizeOperator} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <input
                type="text"
                required
                value={opUid}
                onChange={(e) => setOpUid(e.target.value)}
                placeholder="Firebase Auth UID"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#0B192C]"
              />
              <input
                type="email"
                required
                value={opEmail}
                onChange={(e) => setOpEmail(e.target.value)}
                placeholder="operator@gmail.com"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:border-[#0B192C]"
              />
              <input
                type="text"
                required
                value={opName}
                onChange={(e) => setOpName(e.target.value)}
                placeholder="Operator Name"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:border-[#0B192C]"
              />
              <select
                value={opDept}
                onChange={(e) => setOpDept(e.target.value as StaffDepartment)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white focus:outline-none focus:border-[#0B192C]"
              >
                <option value="car">Car Dept</option>
                <option value="motorcycle">Motorcycle Dept</option>
                <option value="both">Both Depts</option>
              </select>
              <button
                type="submit"
                disabled={opSaving}
                className="rounded-lg bg-[#0B192C] text-white px-4 py-2 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
              >
                {opSaving ? 'Authorizing...' : 'Authorize Operator'}
              </button>
            </form>

            {cloudOperators.length > 0 && (
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-100">
                    <tr>
                      <th className="text-left font-semibold px-4 py-2.5">Name</th>
                      <th className="text-left font-semibold px-4 py-2.5">Email</th>
                      <th className="text-left font-semibold px-4 py-2.5">UID</th>
                      <th className="text-left font-semibold px-4 py-2.5">Department</th>
                      <th className="text-left font-semibold px-4 py-2.5">Status</th>
                      <th className="text-right font-semibold px-4 py-2.5">Toggle</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {cloudOperators.map((op) => (
                      <tr key={op.uid}>
                        <td className="px-4 py-2.5 font-semibold text-[#0B192C]">{op.displayName}</td>
                        <td className="px-4 py-2.5 text-slate-600">{op.email}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-500">{op.uid}</td>
                        <td className="px-4 py-2.5 capitalize">{op.department}</td>
                        <td className="px-4 py-2.5 font-semibold">
                          <span className={op.isActive ? 'text-emerald-700' : 'text-amber-700'}>
                            {op.isActive ? 'Active' : 'Disabled'}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void toggleOperatorActive(op.uid, !op.isActive)}
                            className="rounded border border-slate-300 px-2.5 py-1 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
                          >
                            {op.isActive ? 'Disable' : 'Enable'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <div className="text-xs text-slate-500">
            Sign in with your Google Admin account in <strong>Security &amp; Backups</strong> to authorize or manage multi-device cloud operators.
          </div>
        )}
      </section>
    </div>
  );
};


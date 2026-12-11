import React, { useCallback, useEffect, useState } from 'react';
import { Edit3, Plus, ShieldAlert, UserCheck, UserX, X } from 'lucide-react';
import type { AuthUser, StaffAccount } from '../../types/parking';
import { createStaffTeamMember, fetchStaffTeam, updateStaffTeamMember } from '../../services/api';
import { subscribeRealtimeEvents } from '../../services/realtime';
import { formatPktDate, formatPktShortTime } from '../../utils/pktTime';

interface StaffTeamViewProps {
  user: AuthUser;
}

export const StaffTeamView: React.FC<StaffTeamViewProps> = ({ user }) => {
  const [team, setTeam] = useState<StaffAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Create Staff Form (restricted strictly to same department, zero permissions)
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [creating, setCreating] = useState(false);

  // Edit Other Staff Modal
  const [editing, setEditing] = useState<StaffAccount | null>(null);
  const [editName, setEditName] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editPin, setEditPin] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  const deptLabel = user.department === 'motorcycle' ? 'Motorcycle' : 'Car';

  const loadTeam = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const res = await fetchStaffTeam();
      setTeam(res.team);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Failed to load department team.');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTeam(false);
  }, [loadTeam]);

  useEffect(() => {
    return subscribeRealtimeEvents((evt) => {
      if (evt.type === 'staff_updated' || evt.type === 'permissions_updated') {
        void loadTeam(true);
      }
    });
  }, [loadTeam]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setCreating(true);
    try {
      await createStaffTeamMember({
        username,
        fullName,
        password,
        pin: pin || undefined,
      });
      setFullName('');
      setUsername('');
      setPassword('');
      setPin('');
      await loadTeam(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create staff member.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = async (member: StaffAccount) => {
    if (member.id === user.id || member.revokedAt) return;
    setError('');
    try {
      await updateStaffTeamMember(member.id, { isActive: !member.isActive });
      await loadTeam(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update staff status.');
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setError('');
    setEditSaving(true);
    try {
      await updateStaffTeamMember(editing.id, {
        fullName: editName,
        password: editPassword || undefined,
        pin: editPin || undefined,
      });
      setEditing(null);
      await loadTeam(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update staff member.');
    } finally {
      setEditSaving(false);
    }
  };

  return (
    <main className="max-w-6xl w-full mx-auto px-6 py-8 space-y-6">
      <div>
        <div className="text-xs font-semibold uppercase tracking-wider text-[#B5892E]">
          {deptLabel} Management Department
        </div>
        <h1 className="text-2xl font-bold text-[#0B192C] mt-0.5">{deptLabel} Department Staff Team</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Create or toggle {deptLabel.toLowerCase()} department colleagues. You cannot edit your own account or alter permissions.
        </p>
      </div>

      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
        <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
        <span>
          New accounts created here are restricted to the <strong>{deptLabel} Management</strong> panel with all
          15 operational permissions set to <strong>OFF</strong>. Only the Owner / Admin can enable permissions or revoke access.
        </span>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}

      {/* Add Same-Department Staff */}
      <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <Plus className="w-4 h-4 text-[#B5892E]" />
          <h2 className="text-base font-bold text-[#0B192C]">Add {deptLabel} Staff Account</h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Full Name</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Usman Tariq"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Username</label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. car_gate2"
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
              placeholder="Min 4 characters"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Gate Passcode (optional 4–8 digits)</label>
            <input
              type="password"
              inputMode="numeric"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder="Optional PIN"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
            />
          </div>
        </div>
        <button
          type="submit"
          disabled={creating}
          className="rounded-lg bg-[#0B192C] text-white px-5 py-2.5 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
        >
          {creating ? 'Creating Staff...' : `Create ${deptLabel} Staff`}
        </button>
      </form>

      {/* Team Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100">
          <h2 className="text-base font-bold text-[#0B192C]">{deptLabel} Department Directory</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-100">
              <tr>
                <th className="text-left font-semibold px-5 py-3">Staff Name</th>
                <th className="text-left font-semibold px-5 py-3">Username</th>
                <th className="text-left font-semibold px-5 py-3">Status</th>
                <th className="text-left font-semibold px-5 py-3">Last Login</th>
                <th className="text-right font-semibold px-5 py-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && team.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-slate-400">
                    Loading department staff...
                  </td>
                </tr>
              ) : team.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                    No staff members found in {deptLabel} department.
                  </td>
                </tr>
              ) : (
                team.map((m) => {
                  const isSelf = m.id === user.id;
                  const isRevoked = Boolean(m.revokedAt);
                  return (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3 font-semibold text-[#0B192C]">
                        {m.fullName}
                        {isSelf && <span className="ml-2 text-xs font-normal text-slate-400">(You)</span>}
                      </td>
                      <td className="px-5 py-3 font-mono text-xs text-slate-600">{m.username}</td>
                      <td className="px-5 py-3 text-xs font-semibold">
                        {isRevoked ? (
                          <span className="text-red-700">Revoked</span>
                        ) : m.isActive ? (
                          <span className="text-emerald-700">Active</span>
                        ) : (
                          <span className="text-amber-700">Inactive</span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-xs font-mono text-slate-500 tabular-nums">
                        {m.lastLoginAt
                          ? `${formatPktDate(m.lastLoginAt)} ${formatPktShortTime(m.lastLoginAt)}`
                          : 'Never'}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {isSelf ? (
                          <span className="text-xs text-slate-400">Self-edit disabled</span>
                        ) : isRevoked ? (
                          <span className="text-xs text-red-600">Owner Revoked</span>
                        ) : (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setEditing(m);
                                setEditName(m.fullName);
                                setEditPassword('');
                                setEditPin('');
                              }}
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
                                  ? 'border-red-200 text-red-700 hover:bg-red-50'
                                  : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                              }`}
                            >
                              {m.isActive ? <UserX className="w-3 h-3" /> : <UserCheck className="w-3 h-3" />}
                              {m.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Edit Other Staff Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
              <h3 className="text-base font-bold text-[#0B192C]">Update {editing.username}</h3>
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
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  New Gate Passcode (leave blank to keep current)
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  value={editPin}
                  onChange={(e) => setEditPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  placeholder="4–8 digits"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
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
    </main>
  );
};

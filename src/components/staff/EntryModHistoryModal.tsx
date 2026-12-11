import React, { useState } from 'react';
import { History, RotateCcw, Save, Trash2, X } from 'lucide-react';
import type { EntryModificationRecord, ParkingEntry, StaffDepartment } from '../../types/parking';
import { formatPkr, formatPktDate, formatPktShortTime } from '../../utils/pktTime';

interface EntryModHistoryModalProps {
  entry: ParkingEntry;
  isOwner: boolean;
  canEdit: boolean;
  canUndo: boolean;
  canDelete: boolean;
  canRestore?: boolean;
  showFinancial: boolean;
  history: EntryModificationRecord[];
  loadingHistory: boolean;
  onClose: () => void;
  onEdit: (payload: {
    vehicleRegistration: string;
    vehicleType?: StaffDepartment;
    parkingAmount?: number;
    reason?: string;
  }) => Promise<void>;
  onUndo: (reason?: string) => Promise<void>;
  onDelete: (reason?: string) => Promise<void>;
  onRestore?: () => Promise<void>;
}

export const EntryModHistoryModal: React.FC<EntryModHistoryModalProps> = ({
  entry,
  isOwner,
  canEdit,
  canUndo,
  canDelete,
  canRestore,
  showFinancial,
  history,
  loadingHistory,
  onClose,
  onEdit,
  onUndo,
  onDelete,
  onRestore,
}) => {
  const [regInput, setRegInput] = useState(entry.vehicleRegistration);
  const [typeInput, setTypeInput] = useState<StaffDepartment>(entry.vehicleType);
  const [amountInput, setAmountInput] = useState(String(entry.parkingAmount));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await onEdit({
        vehicleRegistration: regInput,
        vehicleType: isOwner ? typeInput : undefined,
        parkingAmount: isOwner ? Number(amountInput) : undefined,
        reason: reason.trim() || undefined,
      });
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save edit.');
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = async () => {
    setErr('');
    setBusy(true);
    try {
      await onUndo(reason.trim() || undefined);
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to undo edit.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    setErr('');
    setBusy(true);
    try {
      await onDelete(reason.trim() || undefined);
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to delete entry.');
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    if (!onRestore) return;
    setErr('');
    setBusy(true);
    try {
      await onRestore();
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to restore entry.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
      <div className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full p-6 my-8 space-y-5">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
          <div>
            <div className="text-xs font-mono text-[#B5892E] font-bold">
              {entry.ticketNumber} · Token #{entry.dailyTokenNumber}
            </div>
            <h3 className="text-lg font-bold text-[#0B192C] mt-0.5">
              Entry Record &amp; Modification History
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {err && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            {err}
          </div>
        )}

        {entry.isDeleted ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 flex items-center justify-between gap-4">
            <div className="text-xs text-amber-900">
              <strong>This entry has been soft-deleted.</strong> Its original data and audit history remain preserved.
            </div>
            {isOwner && canRestore && onRestore && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRestore()}
                className="shrink-0 rounded-lg bg-[#0B192C] text-white px-3.5 py-2 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
              >
                Restore Entry
              </button>
            )}
          </div>
        ) : (
          (canEdit || (canUndo && entry.hasUndoableEdit) || canDelete) && (
            <form onSubmit={handleSaveEdit} className="space-y-4 bg-slate-50 border border-slate-200 rounded-xl p-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Vehicle Registration Number
                  </label>
                  <input
                    type="text"
                    required
                    disabled={!canEdit || busy}
                    value={regInput}
                    onChange={(e) => setRegInput(e.target.value.toUpperCase())}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono font-bold uppercase focus:outline-none focus:border-[#0B192C] disabled:bg-slate-100"
                  />
                </div>

                {isOwner && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Vehicle Type</label>
                      <select
                        disabled={!canEdit || busy}
                        value={typeInput}
                        onChange={(e) => setTypeInput(e.target.value as StaffDepartment)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                      >
                        <option value="car">Car</option>
                        <option value="motorcycle">Motorcycle</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Amount (PKR)</label>
                      <input
                        type="number"
                        min={0}
                        disabled={!canEdit || busy}
                        value={amountInput}
                        onChange={(e) => setAmountInput(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-mono focus:outline-none focus:border-[#0B192C]"
                      />
                    </div>
                  </div>
                )}

                <div className={isOwner ? 'sm:col-span-2' : ''}>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Reason / Audit Note (optional)
                  </label>
                  <input
                    type="text"
                    disabled={busy}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Typo corrected from gate ticket"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  {canEdit && (
                    <button
                      type="submit"
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B192C] text-white px-3.5 py-2 text-xs font-semibold hover:bg-[#132948] disabled:opacity-50 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Save Edit
                    </button>
                  )}

                  {canUndo && entry.hasUndoableEdit && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleUndo()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 px-3.5 py-2 text-xs font-semibold hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Undo Latest Edit
                    </button>
                  )}
                </div>

                {canDelete && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDelete()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 text-red-700 px-3.5 py-2 text-xs font-semibold hover:bg-red-100 disabled:opacity-50 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete Entry
                  </button>
                )}
              </div>
            </form>
          )
        )}

        {/* Immutable Modification Audit Trail */}
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 mb-2.5">
            <History className="w-3.5 h-3.5 text-[#B5892E]" />
            <span>Modification &amp; Undo History</span>
          </div>

          {loadingHistory ? (
            <div className="text-xs text-slate-400 py-4 text-center">Loading modification trail...</div>
          ) : history.length === 0 ? (
            <div className="text-xs text-slate-500 py-4 px-4 rounded-lg border border-slate-100 bg-slate-50 text-center">
              Original entry intact — no edits or deletions recorded.
            </div>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {history.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold uppercase text-[#0B192C]">
                      {item.action.replace('_', ' ')}
                      {item.isUndone && (
                        <span className="ml-2 text-[11px] font-semibold text-amber-700">
                          (Undone by {item.undoneByName || 'Staff'})
                        </span>
                      )}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      {formatPktDate(item.createdAt)} {formatPktShortTime(item.createdAt)}
                    </span>
                  </div>
                  <div className="font-mono text-slate-700">
                    {item.previousVehicleRegistration}
                    {showFinancial ? ` (${formatPkr(item.previousParkingAmount)})` : ''} &rarr;{' '}
                    <strong>{item.newVehicleRegistration}</strong>
                    {showFinancial && item.action !== 'delete' ? ` (${formatPkr(item.newParkingAmount)})` : ''}
                  </div>
                  <div className="text-slate-500 flex flex-wrap justify-between gap-2">
                    <span>
                      By: <strong className="text-slate-700">{item.modifiedByName}</strong> ({item.modifiedByRole})
                    </span>
                    {item.reason && <span className="italic">&ldquo;{item.reason}&rdquo;</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

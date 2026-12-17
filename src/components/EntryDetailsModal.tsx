import React from 'react';
import { Cloud, Printer, X } from 'lucide-react';
import type { ParkingEntry } from '../types/parking';
import { formatPkr, formatPktDate, formatPktShortTime } from '../utils/pktTime';

interface EntryDetailsModalProps {
  entry: ParkingEntry;
  showFinancial: boolean;
  showDriveStatus?: boolean;
  canPrint?: boolean;
  onPrint?: () => void;
  onClose: () => void;
}

export const EntryDetailsModal: React.FC<EntryDetailsModalProps> = ({
  entry,
  showFinancial,
  showDriveStatus = false,
  canPrint = false,
  onPrint,
  onClose,
}) => {
  const driveLabel =
    entry.driveSyncStatus === 'synced'
      ? 'Backed Up to Google Drive'
      : entry.driveSyncStatus === 'failed'
      ? 'Retry Pending'
      : 'Queued for Google Drive';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full overflow-hidden shadow-xl">
        <div className="bg-[#0B192C] text-white px-5 py-4 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#E8C56E]">
              Parking Record Details
            </div>
            <h3 className="text-base font-bold mt-0.5 font-mono">
              {entry.vehicleRegistration} · Token #{entry.dailyTokenNumber}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-300 hover:text-white p-1 cursor-pointer"
            aria-label="Close record details"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <div className="text-slate-500">Vehicle Number</div>
              <div className="font-mono font-bold text-sm text-[#0B192C] mt-0.5">{entry.vehicleRegistration}</div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <div className="text-slate-500">Vehicle Type</div>
              <div className="font-bold text-sm text-[#0B192C] mt-0.5 capitalize">{entry.vehicleType}</div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <div className="text-slate-500">Token Number</div>
              <div className="font-mono font-bold text-sm text-[#0B192C] mt-0.5">
                #{entry.dailyTokenNumber}
                {entry.offlineTokenRef ? (
                  <span className="ml-1 text-[11px] font-normal text-slate-500">(off #{entry.offlineTokenRef})</span>
                ) : null}
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <div className="text-slate-500">Ticket Number</div>
              <div className="font-mono font-semibold text-[#0B192C] mt-0.5">{entry.ticketNumber}</div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <div className="text-slate-500">Entry Date (PKT)</div>
              <div className="font-mono font-semibold text-[#0B192C] mt-0.5">
                {formatPktDate(entry.entryDatetime)}
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <div className="text-slate-500">Entry Time (PKT)</div>
              <div className="font-mono font-semibold text-[#0B192C] mt-0.5">
                {formatPktShortTime(entry.entryDatetime)}
              </div>
            </div>
            {showFinancial && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                <div className="text-slate-500">Parking Amount</div>
                <div className="font-mono font-bold text-sm text-[#0B192C] mt-0.5">
                  {formatPkr(entry.parkingAmount)}
                </div>
              </div>
            )}
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <div className="text-slate-500">Recorded By</div>
              <div className="font-semibold text-[#0B192C] mt-0.5">{entry.staffName}</div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <div className="text-slate-500">Terminal / Device</div>
              <div className="font-mono text-[#0B192C] mt-0.5 truncate">{entry.deviceId}</div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <div className="text-slate-500">Sync Status</div>
              <div className="font-semibold capitalize text-emerald-700 mt-0.5">{entry.syncStatus}</div>
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
            <div className="text-slate-500">Unique Record ID</div>
            <div className="font-mono text-[11px] text-slate-700 mt-0.5 break-all">{entry.clientEntryId}</div>
          </div>

          {showDriveStatus && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-start justify-between gap-2">
              <div>
                <div className="text-slate-500 flex items-center gap-1.5">
                  <Cloud className="w-3.5 h-3.5 text-[#B5892E]" />
                  <span>Google Drive Backup Status</span>
                </div>
                <div
                  className={`font-semibold mt-0.5 ${
                    entry.driveSyncStatus === 'synced'
                      ? 'text-emerald-700'
                      : entry.driveSyncStatus === 'failed'
                      ? 'text-red-700'
                      : 'text-amber-700'
                  }`}
                >
                  {driveLabel}
                </div>
                {entry.driveSyncedAt && (
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Synced: {formatPktDate(entry.driveSyncedAt)} {formatPktShortTime(entry.driveSyncedAt)}
                  </div>
                )}
                {entry.driveLastError && (
                  <div className="text-[11px] text-red-600 mt-0.5">{entry.driveLastError}</div>
                )}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            {canPrint && onPrint && (
              <button
                type="button"
                onClick={onPrint}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Receipt
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-[#0B192C] text-white px-4 py-2 text-xs font-semibold hover:bg-[#132948] cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

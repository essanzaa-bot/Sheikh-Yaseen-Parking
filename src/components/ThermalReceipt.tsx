import React from 'react';
import { createPortal } from 'react-dom';
import type { ParkingEntry, ParkingSettings } from '../types/parking';
import {
  formatPkr,
  formatPktDate,
  formatPktShortTime,
  formatReceiptTimings,
} from '../utils/pktTime';

interface ThermalReceiptProps {
  entry: ParkingEntry;
  settings: ParkingSettings;
  isPrintTarget?: boolean;
}

function getOrCreatePrintPortal(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  let el = document.getElementById('thermal-print-portal');
  if (!el) {
    el = document.createElement('div');
    el.id = 'thermal-print-portal';
    el.className = 'hidden print:block';
    document.body.appendChild(el);
  }
  return el;
}

const ReceiptBody: React.FC<{
  entry: ParkingEntry;
  settings: ParkingSettings;
  id?: string;
  entryIdAttr?: string;
}> = ({ entry, settings, id, entryIdAttr }) => {
  const is58mm = settings.printerPaperWidth === '58mm';
  const businessName = (settings.businessName || 'SHEIKH YASEEN TOWER').trim().toUpperCase();
  const receiptHeader = (settings.receiptHeader || 'PARKING RECEIPT').trim().toUpperCase();
  const receiptFooter = (settings.receiptFooter || 'Thankyou For parking').trim() || 'Thankyou For parking';
  const showCharges = settings.receiptShowCharges !== false;
  const timings = formatReceiptTimings(settings.serviceStartTime, settings.serviceEndTime, settings.is24_7);
  const formattedDate = formatPktDate(entry.entryDatetime);
  const formattedTime = formatPktShortTime(entry.entryDatetime);
  const formattedAmount = formatPkr(entry.parkingAmount);
  const vehicleTypeLabel = entry.vehicleType === 'car' ? 'Car' : 'Motorcycle';
  const plateLen = entry.vehicleRegistration.length;

  const vehSizeClass = is58mm
    ? plateLen >= 11
      ? 'text-[16px]'
      : plateLen >= 8
      ? 'text-[20px]'
      : 'text-[24px]'
    : plateLen >= 11
    ? 'text-[20px]'
    : plateLen >= 8
    ? 'text-[25px]'
    : 'text-[30px]';

  return (
    <div
      id={id}
      data-entry-id={entryIdAttr}
      style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}
      className={`bg-white text-black select-text mx-auto border border-neutral-300 print:border-0 ${
        is58mm
          ? 'paper-58mm w-[220px] px-3 py-3.5 text-[11px]'
          : 'paper-80mm w-[300px] px-4 py-4 text-[12.5px]'
      }`}
    >
      {/* Header matching printed receipt: SHEIKH YASEEN TOWER / PARKING RECEIPT / 24/7 Service */}
      <div className={`text-center ${is58mm ? 'pb-2' : 'pb-2.5'}`}>
        <div
          style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}
          className={`font-bold uppercase tracking-wide text-black ${
            is58mm ? 'text-[15px]' : 'text-[19px]'
          } leading-tight`}
        >
          {businessName}
        </div>
        <div
          className={`font-semibold tracking-[0.05em] uppercase text-black mt-1 ${
            is58mm ? 'text-[11px]' : 'text-[13px]'
          } leading-tight`}
        >
          {receiptHeader}
        </div>
        <div
          className={`font-semibold text-black mt-0.5 ${
            is58mm ? 'text-[10.5px]' : 'text-[12px]'
          } leading-tight`}
        >
          {timings}
        </div>
      </div>

      <div className="border-t border-black" />

      {/* Centered Token Number Block */}
      <div className={`text-center ${is58mm ? 'py-2' : 'py-2.5'}`}>
        <div
          className={`font-semibold uppercase tracking-[0.06em] text-black leading-tight ${
            is58mm ? 'text-[11px]' : 'text-[12.5px]'
          }`}
        >
          TOKEN NO
        </div>
        <div
          className={`font-extrabold leading-none tabular-nums text-black mt-1.5 ${
            is58mm ? 'text-[28px]' : 'text-[36px]'
          }`}
        >
          {entry.dailyTokenNumber}
        </div>
      </div>

      <div className="border-t border-black" />

      {/* Two-Column Vehicle & Billing Details */}
      <div className={is58mm ? 'py-2.5 space-y-2 leading-snug' : 'py-3 space-y-2.5 leading-snug'}>
        <div className="flex items-center justify-between gap-2">
          <span className={`font-semibold uppercase shrink-0 ${is58mm ? 'text-[10px]' : 'text-[11.5px]'}`}>
            VEH NO
          </span>
          <span
            className={`flex-1 font-extrabold tracking-wide text-right leading-none text-black break-words ${vehSizeClass}`}
          >
            {entry.vehicleRegistration}
          </span>
        </div>

        <div className="flex items-baseline justify-between gap-2">
          <span className={`font-semibold uppercase shrink-0 ${is58mm ? 'text-[10px]' : 'text-[11.5px]'}`}>
            VEHICLE TYPE
          </span>
          <span className={`font-semibold text-right text-black ${is58mm ? 'text-[11px]' : 'text-[13px]'}`}>
            {vehicleTypeLabel}
          </span>
        </div>

        <div className="flex items-baseline justify-between gap-2">
          <span className={`font-semibold uppercase shrink-0 ${is58mm ? 'text-[10px]' : 'text-[11.5px]'}`}>
            DATE
          </span>
          <span className={`font-semibold tabular-nums text-right text-black ${is58mm ? 'text-[11px]' : 'text-[13px]'}`}>
            {formattedDate}
          </span>
        </div>

        <div className="flex items-baseline justify-between gap-2">
          <span className={`font-semibold uppercase shrink-0 ${is58mm ? 'text-[10px]' : 'text-[11.5px]'}`}>
            TIME
          </span>
          <span className={`font-semibold tabular-nums text-right text-black ${is58mm ? 'text-[11px]' : 'text-[13px]'}`}>
            {formattedTime}
          </span>
        </div>

        {showCharges && (
          <div className="flex items-baseline justify-between gap-2">
            <span className={`font-semibold uppercase shrink-0 ${is58mm ? 'text-[10px]' : 'text-[11.5px]'}`}>
              PARKING CHARGES
            </span>
            <span className={`font-extrabold tabular-nums text-right text-black ${is58mm ? 'text-[13px]' : 'text-[15.5px]'}`}>
              {formattedAmount}
            </span>
          </div>
        )}
      </div>

      <div className="border-t border-black" />

      {/* Footer */}
      <div className={`text-center ${is58mm ? 'pt-2.5 pb-0.5' : 'pt-3 pb-0.5'}`}>
        <span className={`font-semibold text-black ${is58mm ? 'text-[11.5px]' : 'text-[13.5px]'}`}>
          {receiptFooter}
        </span>
      </div>
    </div>
  );
};

export const ThermalReceipt: React.FC<ThermalReceiptProps> = ({ entry, settings, isPrintTarget = false }) => {
  const portalRoot = isPrintTarget ? getOrCreatePrintPortal() : null;

  return (
    <>
      <ReceiptBody entry={entry} settings={settings} />
      {isPrintTarget && portalRoot
        ? createPortal(
            <ReceiptBody
              entry={entry}
              settings={settings}
              id="thermal-receipt-print-area"
              entryIdAttr={entry.clientEntryId}
            />,
            portalRoot
          )
        : null}
    </>
  );
};

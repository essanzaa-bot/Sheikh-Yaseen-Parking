import React from 'react';
import { createPortal } from 'react-dom';
import type { ParkingEntry, ParkingSettings } from '../types/parking';
import {
  formatPkr,
  formatPktReceiptDateTime,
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
  const heading = entry.vehicleType === 'car' ? 'CAR PARKING' : 'MOTORCYCLE PARKING';
  const timings = formatReceiptTimings(settings.serviceStartTime, settings.serviceEndTime, settings.is24_7);
  const formattedDateTime = formatPktReceiptDateTime(entry.entryDatetime);
  const formattedAmount = formatPkr(entry.parkingAmount);

  return (
    <div
      id={id}
      data-entry-id={entryIdAttr}
      style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}
      className={`bg-white text-black select-text mx-auto border border-neutral-300 print:border-0 ${
        is58mm ? 'paper-58mm w-[220px] px-2.5 py-2.5 text-[11px]' : 'paper-80mm w-[300px] px-3.5 py-3 text-[13px]'
      }`}
    >
      {/* Title */}
      <div className="text-center pb-1.5">
        <div
          style={{ fontFamily: "Georgia, 'Times New Roman', Times, serif" }}
          className={`font-bold tracking-tight text-black ${is58mm ? 'text-[17px]' : 'text-[23px]'} leading-tight`}
        >
          Sheikh Yaseen Tower
        </div>
      </div>

      <div className="border-t-[1.5px] border-black" />

      {/* Receipt Category Heading */}
      <div className="text-center py-1">
        <div className={`font-semibold tracking-[0.08em] uppercase text-black ${is58mm ? 'text-[12px]' : 'text-[15px]'} leading-tight`}>
          {heading}
        </div>
      </div>

      <div className="border-t-[1.5px] border-black" />

      {/* Service Hours / 24/7 Service */}
      <div className="text-center pt-1.5 pb-1">
        <div className={`font-semibold text-black ${is58mm ? 'text-[12px]' : 'text-[14.5px]'} leading-tight`}>
          {timings}
        </div>
      </div>

      {/* DATE, VEH NO, AMOUNT */}
      <div className={`mt-1 mb-2 space-y-1.5 leading-tight ${is58mm ? 'text-[11px]' : 'text-[13.5px]'}`}>
        <div className="flex items-baseline gap-2">
          <div className={`font-medium shrink-0 flex items-baseline justify-between ${is58mm ? 'w-[64px]' : 'w-[84px]'}`}>
            <span>DATE</span>
            <span>:</span>
          </div>
          <div className={`flex-1 font-semibold tabular-nums text-center whitespace-nowrap ${is58mm ? 'text-[10.5px]' : 'text-[13px]'}`}>
            {formattedDateTime}
          </div>
        </div>

        <div className="flex items-baseline gap-2">
          <div className={`font-medium shrink-0 ${is58mm ? 'w-[64px]' : 'w-[84px]'}`}>VEH NO:</div>
          <div className={`flex-1 font-bold tracking-wide text-center ${is58mm ? 'text-[15px]' : 'text-[18px]'}`}>
            {entry.vehicleRegistration}
          </div>
        </div>

        <div className="flex items-baseline gap-2">
          <div className={`font-medium shrink-0 ${is58mm ? 'w-[64px]' : 'w-[84px]'}`}>AMOUNT :</div>
          <div className={`flex-1 font-bold tabular-nums text-center ${is58mm ? 'text-[14px]' : 'text-[17px]'}`}>
            {formattedAmount}
          </div>
        </div>
      </div>

      <div className="border-t-[1.5px] border-black" />

      {/* Daily Token Number */}
      <div className="py-1.5 flex items-center justify-between gap-2">
        <span className={`font-semibold uppercase tracking-wide shrink-0 ${is58mm ? 'text-[13px]' : 'text-[17px]'}`}>
          TOKEN NO:
        </span>
        <span className={`font-bold leading-none tabular-nums pr-2 ${is58mm ? 'text-[30px]' : 'text-[38px]'}`}>
          {entry.dailyTokenNumber}
        </span>
      </div>

      <div className="border-t-[1.5px] border-black" />

      {/* Footer with flanking horizontal lines */}
      <div className="pt-2 pb-0.5 flex items-center gap-2">
        <span className="flex-1 border-t-[1.5px] border-black" />
        <span
          style={{ fontFamily: "Georgia, 'Times New Roman', Times, serif" }}
          className={`font-medium text-black whitespace-nowrap ${is58mm ? 'text-[11px]' : 'text-[13.5px]'}`}
        >
          Thankyou For parking
        </span>
        <span className="flex-1 border-t-[1.5px] border-black" />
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

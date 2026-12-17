import type { ParkingEntry, ParkingSettings, PrinterMode } from '../types/parking';
import {
  formatPkr,
  formatPktDate,
  formatPktShortTime,
  formatReceiptTimings,
} from '../utils/pktTime';

// ESC/POS byte helpers
const ESC = '\x1B';
const GS = '\x1D';
const INIT = `${ESC}@`;
const ALIGN_CENTER = `${ESC}a\x01`;
const ALIGN_LEFT = `${ESC}a\x00`;
const BOLD_ON = `${ESC}E\x01`;
const BOLD_OFF = `${ESC}E\x00`;
const SIZE_NORMAL = `${GS}!\x00`;
const SIZE_DOUBLE_W_H = `${GS}!\x11`;
const SIZE_TOKEN_HUGE = `${GS}!\x22`; // 3x width & 3x height for Token Number
const CUT_PARTIAL = `${GS}V\x42\x00`; // Feed & partial auto-cut

export const LOCAL_BRIDGE_URL = 'http://127.0.0.1:9191';

// Single-print mutex and auto-print idempotency registry
let printLockActive = false;
const AUTO_PRINTED_STORAGE_KEY = 'syt_auto_printed_entry_ids';
const autoPrintedMemorySet = new Set<string>();

function hasBeenAutoPrinted(clientEntryId: string): boolean {
  if (autoPrintedMemorySet.has(clientEntryId)) return true;
  try {
    const raw = window.sessionStorage.getItem(AUTO_PRINTED_STORAGE_KEY);
    if (!raw) return false;
    const list = JSON.parse(raw) as string[];
    return Array.isArray(list) && list.includes(clientEntryId);
  } catch {
    return false;
  }
}

function markAutoPrinted(clientEntryId: string): void {
  autoPrintedMemorySet.add(clientEntryId);
  try {
    const raw = window.sessionStorage.getItem(AUTO_PRINTED_STORAGE_KEY);
    const list: string[] = raw ? (JSON.parse(raw) as string[]) : [];
    if (!list.includes(clientEntryId)) {
      const next = [...list.slice(-200), clientEntryId];
      window.sessionStorage.setItem(AUTO_PRINTED_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage errors in restricted environments
  }
}

export function isPrintLocked(): boolean {
  return printLockActive;
}

function formatEscPosTwoCol(left: string, right: string, widthChars: number): string {
  const cleanLeft = left.trim();
  const cleanRight = right.trim();
  const spaces = Math.max(1, widthChars - cleanLeft.length - cleanRight.length);
  return `${cleanLeft}${' '.repeat(spaces)}${cleanRight}\n`;
}

export function buildEscPosReceiptCommands(entry: ParkingEntry, settings: ParkingSettings): string[] {
  const is58mm = settings.printerPaperWidth === '58mm';
  const widthChars = is58mm ? 32 : 42;
  const solidLine = '-'.repeat(widthChars);
  const businessName = (settings.businessName || 'SHEIKH YASEEN TOWER').trim().toUpperCase();
  const receiptHeader = (settings.receiptHeader || 'PARKING RECEIPT').trim().toUpperCase();
  const receiptFooter = (settings.receiptFooter || 'Thankyou For parking').trim() || 'Thankyou For parking';
  const timings = formatReceiptTimings(settings.serviceStartTime, settings.serviceEndTime, settings.is24_7);
  const dateStr = formatPktDate(entry.entryDatetime);
  const timeStr = formatPktShortTime(entry.entryDatetime);
  const vehicleTypeLabel = entry.vehicleType === 'car' ? 'Car' : 'Motorcycle';
  const amountStr = formatPkr(entry.parkingAmount);
  const showCharges = settings.receiptShowCharges !== false;
  const plateFitsDouble = is58mm ? entry.vehicleRegistration.length <= 10 : entry.vehicleRegistration.length <= 14;

  const lines: string[] = [
    INIT,
    ALIGN_CENTER,
    BOLD_ON,
    `${businessName}\n`,
    `${receiptHeader}\n`,
    BOLD_OFF,
    `${timings}\n`,
    `${solidLine}\n`,
    'TOKEN NO\n',
    BOLD_ON,
    SIZE_TOKEN_HUGE,
    `${entry.dailyTokenNumber}\n`,
    SIZE_NORMAL,
    BOLD_OFF,
    `${solidLine}\n`,
    ALIGN_LEFT,
    'VEH NO: ',
    BOLD_ON,
    plateFitsDouble ? SIZE_DOUBLE_W_H : SIZE_NORMAL,
    `${entry.vehicleRegistration}\n`,
    SIZE_NORMAL,
    BOLD_OFF,
    formatEscPosTwoCol('VEHICLE TYPE', vehicleTypeLabel, widthChars),
    formatEscPosTwoCol('DATE', dateStr, widthChars),
    formatEscPosTwoCol('TIME', timeStr, widthChars),
  ];

  if (showCharges) {
    lines.push(BOLD_ON, formatEscPosTwoCol('PARKING CHARGES', amountStr, widthChars), BOLD_OFF);
  }

  lines.push(
    ALIGN_CENTER,
    `${solidLine}\n`,
    `${receiptFooter}\n`,
    '\n\n',
    CUT_PARTIAL
  );

  return lines;
}

// Keep reference to an opened WebSerial port if paired
interface SerialPortLike {
  open: (opts: { baudRate: number }) => Promise<void>;
  writable: WritableStream<Uint8Array> | null;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

let activeSerialPort: SerialPortLike | null = null;
const serialListeners = new Set<(connected: boolean) => void>();

function notifySerialListeners(): void {
  const connected = isWebSerialConnected();
  for (const cb of serialListeners) {
    cb(connected);
  }
}

export function subscribeSerialStatus(cb: (connected: boolean) => void): () => void {
  serialListeners.add(cb);
  return () => {
    serialListeners.delete(cb);
  };
}

export async function connectWebSerialPrinter(baudRate = 9600): Promise<boolean> {
  const nav = navigator as unknown as {
    serial?: {
      requestPort: () => Promise<SerialPortLike>;
    };
  };
  if (!nav.serial) {
    throw new Error('WebSerial is not supported in this browser. Use Chrome or Edge on desktop.');
  }
  const port = await nav.serial.requestPort();
  await port.open({ baudRate });
  activeSerialPort = port;
  port.addEventListener?.('disconnect', () => {
    if (activeSerialPort === port) {
      activeSerialPort = null;
      notifySerialListeners();
    }
  });
  notifySerialListeners();
  return true;
}

export function isWebSerialConnected(): boolean {
  return activeSerialPort !== null && activeSerialPort.writable !== null;
}

async function sendToWebSerial(commands: string[]): Promise<void> {
  if (!activeSerialPort || !activeSerialPort.writable) {
    activeSerialPort = null;
    notifySerialListeners();
    throw new Error('USB thermal printer is not connected. Connect the printer first or click Reprint.');
  }
  const encoder = new TextEncoder();
  const payload = encoder.encode(commands.join(''));
  const writer = activeSerialPort.writable.getWriter();
  try {
    await writer.write(payload);
  } catch (err) {
    activeSerialPort = null;
    notifySerialListeners();
    throw err instanceof Error
      ? new Error(`USB printer write failed (${err.message}). Reconnect USB cable and click Reprint.`)
      : new Error('USB printer disconnected. Reconnect and click Reprint.');
  } finally {
    writer.releaseLock();
  }
}

async function sendToLocalBridge(
  entry: ParkingEntry,
  settings: ParkingSettings,
  commands: string[],
  isManualReprint: boolean
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${LOCAL_BRIDGE_URL}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(6500),
      body: JSON.stringify({
        clientEntryId: isManualReprint ? `${entry.clientEntryId}:reprint:${Date.now()}` : entry.clientEntryId,
        paperWidth: settings.printerPaperWidth,
        printerName: settings.qzPrinterName || 'POS-80',
        commands,
        rawText: commands.join(''),
      }),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Connection refused';
    throw new Error(
      `Local Print Bridge (127.0.0.1:9191) is offline or unreachable (${detail}). Start print-bridge and click Reprint.`
    );
  }

  let data: { ok?: boolean; error?: string; duplicatePrevented?: boolean } = {};
  try {
    data = (await res.json()) as { ok?: boolean; error?: string; duplicatePrevented?: boolean };
  } catch {
    // ignore non-JSON body
  }

  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Local thermal printer returned error (${res.status}). Check printer power/paper.`);
  }
}

async function sendToQzTrayBridge(commands: string[], printerName: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const ws = new WebSocket('ws://localhost:8181');
      let settled = false;

      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error('QZ Tray is not responding on localhost:8181. Start QZ Tray and click Reprint.'));
      }, 1500);

      ws.onopen = () => {
        if (settled) return;
        const message = JSON.stringify({
          call: 'print',
          params: {
            printer: { name: printerName || 'POS-80' },
            data: commands,
          },
        });
        ws.send(message);
        setTimeout(() => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          try {
            ws.close();
          } catch {
            // ignore
          }
          resolve();
        }, 200);
      };

      ws.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(new Error('Could not connect to QZ Tray printer bridge. Check QZ Tray and click Reprint.'));
      };
    } catch {
      reject(new Error('QZ Tray print failed. Check QZ Tray connection and click Reprint.'));
    }
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildIsolatedReceiptHtml(
  entry: ParkingEntry,
  settings: ParkingSettings,
  pageHeightMm: number
): string {
  const is58mm = settings.printerPaperWidth === '58mm';
  const pageWidthMm = is58mm ? 58 : 80;
  // Keep height strictly > pageWidthMm so print engine never auto-rotates to Landscape
  const portraitHeightMm = Math.max(pageWidthMm + 6, pageHeightMm);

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
  const vehFontPx = is58mm
    ? plateLen >= 11
      ? '16px'
      : plateLen >= 8
      ? '20px'
      : '24px'
    : plateLen >= 11
    ? '20px'
    : plateLen >= 8
    ? '25px'
    : '30px';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Sheikh Yaseen Tower Parking Receipt</title>
  <style>
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      max-width: ${pageWidthMm}mm;
      height: auto;
      min-height: 0;
      background: #ffffff;
      color: #000000;
      font-family: Arial, Helvetica, sans-serif;
      overflow: hidden;
    }
    .receipt-root {
      width: 100%;
      max-width: ${pageWidthMm}mm;
      margin: 0 auto;
      padding: ${is58mm ? '3mm 2.5mm 3.5mm 2.5mm' : '4mm 3mm 4.5mm 3mm'};
      background: #ffffff;
      color: #000000;
      font-size: ${is58mm ? '11px' : '12.5px'};
      line-height: 1.25;
      break-inside: avoid;
      page-break-inside: avoid;
      page-break-before: avoid;
      page-break-after: avoid;
    }
    @media print {
      html, body {
        width: 100% !important;
        max-width: ${pageWidthMm}mm !important;
        height: auto !important;
        max-height: ${portraitHeightMm}mm !important;
        margin: 0 !important;
        padding: 0 !important;
        overflow: hidden !important;
        break-after: avoid !important;
        page-break-after: avoid !important;
      }
      .receipt-root {
        width: 100% !important;
        max-width: ${pageWidthMm}mm !important;
        overflow: hidden !important;
        break-inside: avoid !important;
        page-break-inside: avoid !important;
        break-after: avoid !important;
        page-break-after: avoid !important;
      }
    }
    .header-wrap {
      text-align: center;
      padding-bottom: ${is58mm ? '8px' : '10px'};
    }
    .title {
      font-family: Georgia, 'Times New Roman', serif;
      font-weight: 700;
      letter-spacing: 0.02em;
      text-transform: uppercase;
      font-size: ${is58mm ? '15px' : '19px'};
      line-height: 1.18;
    }
    .heading {
      font-weight: 600;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      margin-top: 4px;
      font-size: ${is58mm ? '11px' : '13px'};
      line-height: 1.2;
    }
    .timings {
      font-weight: 600;
      margin-top: 3px;
      font-size: ${is58mm ? '10.5px' : '12px'};
      line-height: 1.2;
    }
    .rule {
      border-top: 1px solid #000000;
      margin: 0;
    }
    .token-section {
      padding: ${is58mm ? '8px 0' : '10px 0'};
      text-align: center;
    }
    .token-label {
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      line-height: 1.2;
      font-size: ${is58mm ? '11px' : '12.5px'};
    }
    .token-num {
      font-weight: 800;
      line-height: 1;
      font-variant-numeric: tabular-nums;
      margin-top: 6px;
      font-size: ${is58mm ? '28px' : '36px'};
    }
    .details {
      padding: ${is58mm ? '9px 0' : '11px 0'};
      font-size: ${is58mm ? '11px' : '12.5px'};
      line-height: 1.25;
    }
    .row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 6px;
    }
    .row-veh {
      align-items: center;
    }
    .row + .row {
      margin-top: ${is58mm ? '7px' : '9px'};
    }
    .label-col {
      font-weight: 600;
      text-transform: uppercase;
      flex-shrink: 0;
      font-size: ${is58mm ? '10px' : '11.5px'};
    }
    .val-col {
      flex: 1;
      text-align: right;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      font-size: ${is58mm ? '11px' : '13px'};
    }
    .veh-val {
      font-weight: 800;
      letter-spacing: 0.03em;
      line-height: 1;
      word-break: break-word;
      font-size: ${vehFontPx};
    }
    .amount-val {
      font-weight: 800;
      font-size: ${is58mm ? '13px' : '15.5px'};
    }
    .footer-wrap {
      padding: ${is58mm ? '9px 0 2px 0' : '11px 0 2px 0'};
      text-align: center;
    }
    .thanks {
      font-weight: 600;
      font-size: ${is58mm ? '11.5px' : '13.5px'};
    }
  </style>
  <style id="syt-dynamic-page">
    @page {
      size: ${pageWidthMm}mm ${portraitHeightMm}mm;
      margin: 0;
    }
  </style>
</head>
<body>
  <div id="syt-receipt-box" class="receipt-root">
    <div class="header-wrap">
      <div class="title">${escapeHtml(businessName)}</div>
      <div class="heading">${escapeHtml(receiptHeader)}</div>
      <div class="timings">${escapeHtml(timings)}</div>
    </div>
    <div class="rule"></div>
    <div class="token-section">
      <div class="token-label">TOKEN NO</div>
      <div class="token-num">${escapeHtml(String(entry.dailyTokenNumber))}</div>
    </div>
    <div class="rule"></div>
    <div class="details">
      <div class="row row-veh">
        <div class="label-col">VEH NO</div>
        <div class="val-col veh-val">${escapeHtml(entry.vehicleRegistration)}</div>
      </div>
      <div class="row">
        <div class="label-col">VEHICLE TYPE</div>
        <div class="val-col">${escapeHtml(vehicleTypeLabel)}</div>
      </div>
      <div class="row">
        <div class="label-col">DATE</div>
        <div class="val-col">${escapeHtml(formattedDate)}</div>
      </div>
      <div class="row">
        <div class="label-col">TIME</div>
        <div class="val-col">${escapeHtml(formattedTime)}</div>
      </div>
      ${
        showCharges
          ? `<div class="row">
        <div class="label-col">PARKING CHARGES</div>
        <div class="val-col amount-val">${escapeHtml(formattedAmount)}</div>
      </div>`
          : ''
      }
    </div>
    <div class="rule"></div>
    <div class="footer-wrap">
      <span class="thanks">${escapeHtml(receiptFooter)}</span>
    </div>
  </div>
</body>
</html>`;
}

function removeStalePrintFrames(): void {
  const existing = document.getElementById('syt-print-frame');
  if (existing) {
    existing.remove();
  }
}

async function executeSingleBrowserPrint(entry: ParkingEntry, settings: ParkingSettings): Promise<void> {
  const pageWidthMm = settings.printerPaperWidth === '58mm' ? 58 : 80;
  removeStalePrintFrames();

  const iframe = document.createElement('iframe');
  iframe.id = 'syt-print-frame';
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = `position:fixed;left:-9999px;top:0;width:${pageWidthMm}mm;height:200mm;border:0;opacity:0;pointer-events:none;`;
  document.body.appendChild(iframe);

  const iframeWin = iframe.contentWindow;
  const iframeDoc = iframe.contentDocument || iframeWin?.document;
  if (!iframeWin || !iframeDoc) {
    iframe.remove();
    throw new Error('Could not initialize receipt print frame.');
  }

  iframeDoc.open();
  iframeDoc.write(buildIsolatedReceiptHtml(entry, settings, 96));
  iframeDoc.close();

  // Receipt uses instant system fonts (Arial / Georgia) — force synchronous layout measurement immediately
  const receiptBox = iframeDoc.getElementById('syt-receipt-box');
  const pxHeight = receiptBox ? receiptBox.getBoundingClientRect().height || receiptBox.scrollHeight || 0 : 0;
  // Keep Portrait height slightly > width (e.g. >= 86mm for 80mm width) so Chrome stays Portrait and never feeds the full roll
  const minPortraitHeightMm = pageWidthMm + 6;
  const contentHeightMm =
    pxHeight > 0
      ? Math.max(minPortraitHeightMm, Math.min(210, Math.ceil((pxHeight * 25.4) / 96) + 4))
      : Math.max(minPortraitHeightMm, 96);

  const pageStyleEl = iframeDoc.getElementById('syt-dynamic-page');
  if (pageStyleEl) {
    pageStyleEl.textContent = `@page { size: ${pageWidthMm}mm ${contentHeightMm}mm; margin: 0; }`;
  }

  // Commit the updated top-level @page rule in 1 animation frame before triggering print
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  await new Promise<void>((resolve, reject) => {
    let finished = false;
    let printTriggered = false;
    let printStartedAt = 0;
    let focusReleaseTimer: ReturnType<typeof setTimeout> | null = null;
    const mql = typeof iframeWin.matchMedia === 'function' ? iframeWin.matchMedia('print') : null;

    const cleanupFrameLater = () => {
      setTimeout(() => {
        if (iframe.parentNode) {
          iframe.remove();
        }
      }, 1200);
    };

    const done = () => {
      if (finished) return;
      finished = true;
      iframeWin.removeEventListener('afterprint', done);
      window.removeEventListener('focus', onParentFocus);
      if (mql && typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', onMediaChange);
      }
      if (focusReleaseTimer) clearTimeout(focusReleaseTimer);
      clearTimeout(fallbackTimer);
      cleanupFrameLater();
      resolve();
    };

    const onMediaChange = (evt: MediaQueryListEvent) => {
      if (!evt.matches && printTriggered) {
        done();
      }
    };

    const onParentFocus = () => {
      if (!printTriggered || finished) return;
      if (Date.now() - printStartedAt > 120) {
        if (focusReleaseTimer) clearTimeout(focusReleaseTimer);
        focusReleaseTimer = setTimeout(done, 250);
      }
    };

    iframeWin.addEventListener('afterprint', done, { once: true });
    window.addEventListener('focus', onParentFocus);
    if (mql && typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onMediaChange);
    }

    const fallbackTimer = setTimeout(done, 20000);

    try {
      if (!printTriggered) {
        printTriggered = true;
        printStartedAt = Date.now();
        iframeWin.focus();
        iframeWin.print();
      }
    } catch (err) {
      if (!finished) {
        finished = true;
        iframeWin.removeEventListener('afterprint', done);
        window.removeEventListener('focus', onParentFocus);
        if (mql && typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', onMediaChange);
        }
        if (focusReleaseTimer) clearTimeout(focusReleaseTimer);
        clearTimeout(fallbackTimer);
        iframe.remove();
        reject(err instanceof Error ? err : new Error('Browser printing failed.'));
      }
    }
  });
}

export async function checkPrinterStatus(settings: ParkingSettings): Promise<{
  ready: boolean;
  mode: PrinterMode;
  statusText: string;
}> {
  if (settings.printerMode === 'preview_only') {
    return {
      ready: true,
      mode: 'preview_only',
      statusText: 'Preview Only Mode (printing disabled)',
    };
  }

  if (settings.printerMode === 'web_serial') {
    const ok = isWebSerialConnected();
    return {
      ready: ok,
      mode: 'web_serial',
      statusText: ok ? 'USB Thermal Printer Connected' : 'USB Thermal Printer Disconnected',
    };
  }

  if (settings.printerMode === 'local_bridge') {
    if (isWebSerialConnected()) {
      return {
        ready: true,
        mode: 'local_bridge',
        statusText: 'USB Thermal Printer Connected (Direct ESC/POS)',
      };
    }
    try {
      const res = await fetch(`${LOCAL_BRIDGE_URL}/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) {
        return {
          ready: false,
          mode: 'local_bridge',
          statusText: `Print Bridge error (${res.status})`,
        };
      }
      const data = (await res.json()) as {
        ok?: boolean;
        printerReady?: boolean;
        mode?: string;
        details?: string;
      };
      if (data.ok && data.printerReady) {
        return {
          ready: true,
          mode: 'local_bridge',
          statusText: `Direct Print Ready (${data.details || data.mode || 'Bridge'})`,
        };
      }
      return {
        ready: false,
        mode: 'local_bridge',
        statusText: data.details || 'Print Bridge running, thermal printer offline',
      };
    } catch {
      return {
        ready: false,
        mode: 'local_bridge',
        statusText: 'Direct Printer Offline (Start Print Bridge or Connect USB)',
      };
    }
  }

  if (settings.printerMode === 'qz_tray') {
    const ok = await new Promise<boolean>((resolve) => {
      try {
        const ws = new WebSocket('ws://localhost:8181');
        const timer = setTimeout(() => {
          try {
            ws.close();
          } catch {
            // ignore
          }
          resolve(false);
        }, 1000);
        ws.onopen = () => {
          clearTimeout(timer);
          try {
            ws.close();
          } catch {
            // ignore
          }
          resolve(true);
        };
        ws.onerror = () => {
          clearTimeout(timer);
          resolve(false);
        };
      } catch {
        resolve(false);
      }
    });
    return {
      ready: ok,
      mode: 'qz_tray',
      statusText: ok ? `QZ Tray Connected (${settings.qzPrinterName})` : 'QZ Tray Disconnected (localhost:8181)',
    };
  }

  return {
    ready: true,
    mode: 'browser_auto',
    statusText: 'Browser Print Ready (Opens Printer Dialog)',
  };
}

export async function triggerReceiptPrint(
  entry: ParkingEntry,
  settings: ParkingSettings,
  isManualReprint = false
): Promise<'local_bridge' | 'qz_tray' | 'web_serial' | 'browser_print' | 'preview_only' | 'already_printed'> {
  // Never auto-reprint an entry that was already auto-printed
  if (!isManualReprint && hasBeenAutoPrinted(entry.clientEntryId)) {
    return 'already_printed';
  }

  // Enforce strict single print execution lock
  if (printLockActive) {
    throw new Error('A print job is currently in progress. Please wait.');
  }

  printLockActive = true;
  try {
    if (!isManualReprint && settings.printerMode === 'preview_only') {
      markAutoPrinted(entry.clientEntryId);
      return 'preview_only';
    }

    if (settings.printerMode === 'local_bridge') {
      const commands = buildEscPosReceiptCommands(entry, settings);
      if (isWebSerialConnected()) {
        await sendToWebSerial(commands);
        if (!isManualReprint) {
          markAutoPrinted(entry.clientEntryId);
        }
        return 'web_serial';
      }
      await sendToLocalBridge(entry, settings, commands, isManualReprint);
      if (!isManualReprint) {
        markAutoPrinted(entry.clientEntryId);
      }
      return 'local_bridge';
    }

    if (settings.printerMode === 'web_serial') {
      const commands = buildEscPosReceiptCommands(entry, settings);
      await sendToWebSerial(commands);
      if (!isManualReprint) {
        markAutoPrinted(entry.clientEntryId);
      }
      return 'web_serial';
    }

    if (settings.printerMode === 'qz_tray') {
      const commands = buildEscPosReceiptCommands(entry, settings);
      await sendToQzTrayBridge(commands, settings.qzPrinterName);
      if (!isManualReprint) {
        markAutoPrinted(entry.clientEntryId);
      }
      return 'qz_tray';
    }

    // Kiosk silent print only (requires Chrome/Edge launched with --kiosk-printing)
    if (!isManualReprint) {
      markAutoPrinted(entry.clientEntryId);
    }

    await executeSingleBrowserPrint(entry, settings);
    return 'browser_print';
  } finally {
    printLockActive = false;
  }
}

export function escapeReportHtml(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function printA4ReportHtml(title: string, bodyHtml: string): Promise<void> {
  if (typeof document === 'undefined') return;
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    iframe.remove();
    throw new Error('Report printing is unavailable in this browser.');
  }

  doc.open();
  doc.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeReportHtml(title)}</title>
  <style>
    @page { size: A4 portrait; margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      font-family: Arial, Helvetica, sans-serif;
      color: #0b192c;
      background: #ffffff;
      margin: 0;
      padding: 0;
      font-size: 12px;
      line-height: 1.4;
    }
    .hdr { border-bottom: 2px solid #0b192c; padding-bottom: 10px; margin-bottom: 14px; }
    .hdr h1 { margin: 0; font-size: 20px; text-transform: uppercase; letter-spacing: 0.02em; }
    .hdr p { margin: 4px 0 0; font-size: 11px; color: #475569; }
    .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 16px; }
    .kpi { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; }
    .kpi-label { font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .kpi-val { font-size: 16px; font-weight: 800; margin-top: 3px; font-variant-numeric: tabular-nums; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; font-size: 11px; }
    th { background: #f8fafc; font-weight: 700; text-transform: uppercase; font-size: 10px; color: #334155; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .foot { margin-top: 14px; font-size: 10px; color: #64748b; text-align: right; }
  </style>
</head>
<body>${bodyHtml}</body>
</html>`);
  doc.close();

  await new Promise<void>((resolve) => {
    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        setTimeout(() => {
          iframe.remove();
          resolve();
        }, 600);
      }
    }, 150);
  });
}


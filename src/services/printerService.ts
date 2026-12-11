import type { ParkingEntry, ParkingSettings, PrinterMode } from '../types/parking';
import {
  formatPkr,
  formatPktReceiptDateTime,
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

export function buildEscPosReceiptCommands(entry: ParkingEntry, settings: ParkingSettings): string[] {
  const widthChars = settings.printerPaperWidth === '58mm' ? 32 : 42;
  const solidLine = '_'.repeat(widthChars);
  const heading = entry.vehicleType === 'car' ? 'CAR PARKING' : 'MOTORCYCLE PARKING';
  const timings = formatReceiptTimings(settings.serviceStartTime, settings.serviceEndTime, settings.is24_7);
  const dateTimeStr = formatPktReceiptDateTime(entry.entryDatetime);
  const amountStr = formatPkr(entry.parkingAmount);

  return [
    INIT,
    ALIGN_CENTER,
    BOLD_ON,
    SIZE_DOUBLE_W_H,
    'Sheikh Yaseen Tower\n',
    SIZE_NORMAL,
    BOLD_OFF,
    `${solidLine}\n`,
    BOLD_ON,
    `${heading}\n`,
    BOLD_OFF,
    `${solidLine}\n`,
    BOLD_ON,
    `${timings}\n`,
    BOLD_OFF,
    ALIGN_LEFT,
    `DATE    : ${dateTimeStr}\n`,
    'VEH NO:   ',
    BOLD_ON,
    `${entry.vehicleRegistration}\n`,
    BOLD_OFF,
    'AMOUNT :  ',
    BOLD_ON,
    `${amountStr}\n`,
    BOLD_OFF,
    `${solidLine}\n`,
    'TOKEN NO:   ',
    BOLD_ON,
    SIZE_TOKEN_HUGE,
    `${entry.dailyTokenNumber}\n`,
    SIZE_NORMAL,
    BOLD_OFF,
    ALIGN_CENTER,
    `${solidLine}\n`,
    '--- Thankyou For parking ---\n',
    '\n\n',
    CUT_PARTIAL,
  ];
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
  // Always keep pageHeightMm strictly greater than pageWidthMm so Chrome never auto-switches to Landscape
  const portraitHeightMm = Math.max(pageWidthMm + 18, pageHeightMm);

  const heading = entry.vehicleType === 'car' ? 'CAR PARKING' : 'MOTORCYCLE PARKING';
  const timings = formatReceiptTimings(settings.serviceStartTime, settings.serviceEndTime, settings.is24_7);
  const formattedDateTime = formatPktReceiptDateTime(entry.entryDatetime);
  const formattedAmount = formatPkr(entry.parkingAmount);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Parking Receipt #${entry.dailyTokenNumber}</title>
  <style>
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: ${pageWidthMm}mm;
      height: auto;
      min-height: 0;
      background: #ffffff;
      color: #000000;
      font-family: Arial, Helvetica, sans-serif;
      overflow: visible;
    }
    .receipt-root {
      width: ${pageWidthMm}mm;
      max-width: ${pageWidthMm}mm;
      margin: 0 auto;
      padding: ${is58mm ? '2.5mm 3mm' : '3mm 4mm'};
      background: #ffffff;
      color: #000000;
      font-size: ${is58mm ? '11px' : '13px'};
      line-height: 1.25;
      break-inside: avoid;
      page-break-inside: avoid;
      page-break-before: avoid;
      page-break-after: avoid;
    }
    @media print {
      html, body {
        width: ${pageWidthMm}mm !important;
        height: auto !important;
        margin: 0 !important;
        padding: 0 !important;
      }
      .receipt-root {
        width: ${pageWidthMm}mm !important;
        max-width: ${pageWidthMm}mm !important;
      }
    }
    .title-wrap {
      text-align: center;
      padding-bottom: 6px;
    }
    .title {
      font-family: Georgia, 'Times New Roman', Times, serif;
      font-weight: 700;
      letter-spacing: -0.01em;
      font-size: ${is58mm ? '17px' : '23px'};
      line-height: 1.15;
    }
    .rule {
      border-top: 1.5px solid #000000;
      margin: 0;
    }
    .heading-wrap {
      text-align: center;
      padding: 4px 0;
    }
    .heading {
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      font-size: ${is58mm ? '12px' : '15px'};
      line-height: 1.2;
    }
    .timings-wrap {
      text-align: center;
      padding: 6px 0 4px 0;
    }
    .timings {
      font-weight: 600;
      font-size: ${is58mm ? '12px' : '14.5px'};
      line-height: 1.2;
    }
    .details {
      margin-top: 4px;
      margin-bottom: 8px;
      font-size: ${is58mm ? '11px' : '13.5px'};
      line-height: 1.25;
    }
    .row {
      display: flex;
      align-items: baseline;
      gap: 8px;
    }
    .row + .row {
      margin-top: 6px;
    }
    .label-col {
      font-weight: 500;
      flex-shrink: 0;
      width: ${is58mm ? '64px' : '84px'};
    }
    .label-split {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
    }
    .val-col {
      flex: 1;
      text-align: center;
      font-variant-numeric: tabular-nums;
    }
    .date-val {
      font-weight: 600;
      white-space: nowrap;
      font-size: ${is58mm ? '10.5px' : '13px'};
    }
    .veh-val {
      font-weight: 700;
      letter-spacing: 0.03em;
      font-size: ${is58mm ? '15px' : '18px'};
    }
    .amount-val {
      font-weight: 700;
      font-size: ${is58mm ? '14px' : '17px'};
    }
    .token-row {
      padding: 6px 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .token-label {
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      flex-shrink: 0;
      font-size: ${is58mm ? '13px' : '17px'};
    }
    .token-num {
      font-weight: 700;
      line-height: 1;
      font-variant-numeric: tabular-nums;
      padding-right: 8px;
      font-size: ${is58mm ? '30px' : '38px'};
    }
    .footer-line-wrap {
      padding: 8px 0 2px 0;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .footer-rule {
      flex: 1;
      border-top: 1.5px solid #000000;
    }
    .thanks {
      font-family: Georgia, 'Times New Roman', Times, serif;
      font-weight: 500;
      white-space: nowrap;
      font-size: ${is58mm ? '11px' : '13.5px'};
    }
  </style>
  <style id="syt-dynamic-page">
    @page {
      size: ${pageWidthMm}mm ${portraitHeightMm}mm;
      size: ${pageWidthMm}mm auto;
      margin: 0;
    }
  </style>
</head>
<body>
  <div id="syt-receipt-box" class="receipt-root">
    <div class="title-wrap">
      <div class="title">Sheikh Yaseen Tower</div>
    </div>
    <div class="rule"></div>
    <div class="heading-wrap">
      <div class="heading">${escapeHtml(heading)}</div>
    </div>
    <div class="rule"></div>
    <div class="timings-wrap">
      <div class="timings">${escapeHtml(timings)}</div>
    </div>
    <div class="details">
      <div class="row">
        <div class="label-col label-split"><span>DATE</span><span>:</span></div>
        <div class="val-col date-val">${escapeHtml(formattedDateTime)}</div>
      </div>
      <div class="row">
        <div class="label-col">VEH NO:</div>
        <div class="val-col veh-val">${escapeHtml(entry.vehicleRegistration)}</div>
      </div>
      <div class="row">
        <div class="label-col">AMOUNT :</div>
        <div class="val-col amount-val">${escapeHtml(formattedAmount)}</div>
      </div>
    </div>
    <div class="rule"></div>
    <div class="token-row">
      <span class="token-label">TOKEN NO:</span>
      <span class="token-num">${escapeHtml(String(entry.dailyTokenNumber))}</span>
    </div>
    <div class="rule"></div>
    <div class="footer-line-wrap">
      <span class="footer-rule"></span>
      <span class="thanks">Thankyou For parking</span>
      <span class="footer-rule"></span>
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
  iframe.style.cssText = `position:fixed;left:-9999px;top:0;width:${pageWidthMm}mm;height:220mm;border:0;opacity:0;pointer-events:none;`;
  document.body.appendChild(iframe);

  const iframeWin = iframe.contentWindow;
  const iframeDoc = iframe.contentDocument || iframeWin?.document;
  if (!iframeWin || !iframeDoc) {
    iframe.remove();
    throw new Error('Could not initialize receipt print frame.');
  }

  iframeDoc.open();
  iframeDoc.write(buildIsolatedReceiptHtml(entry, settings, 100));
  iframeDoc.close();

  // Wait for layout & fonts inside the isolated frame before measuring height
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  if (iframeDoc.fonts?.ready) {
    await Promise.race([
      iframeDoc.fonts.ready.then(() => undefined).catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 120)),
    ]);
  }
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  const receiptBox = iframeDoc.getElementById('syt-receipt-box');
  const pxHeight = receiptBox ? receiptBox.getBoundingClientRect().height || receiptBox.scrollHeight || 0 : 0;
  // Minimum Portrait height must exceed pageWidthMm (e.g. >= 98mm for 80mm width) so Chrome never auto-flips to Landscape
  const minPortraitHeightMm = pageWidthMm + 18;
  const contentHeightMm =
    pxHeight > 0
      ? Math.max(minPortraitHeightMm, Math.min(220, Math.ceil((pxHeight * 25.4) / 96) + 4))
      : Math.max(minPortraitHeightMm, 100);

  const pageStyleEl = iframeDoc.getElementById('syt-dynamic-page');
  if (pageStyleEl) {
    pageStyleEl.textContent = `@page { size: ${pageWidthMm}mm ${contentHeightMm}mm; size: ${pageWidthMm}mm auto; margin: 0; }`;
  }

  // Commit the updated top-level @page rule before triggering print
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  await new Promise<void>((resolve, reject) => {
    let finished = false;
    let printTriggered = false;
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
      if (mql && typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', onMediaChange);
      }
      clearTimeout(fallbackTimer);
      cleanupFrameLater();
      resolve();
    };

    const onMediaChange = (evt: MediaQueryListEvent) => {
      if (!evt.matches && printTriggered) {
        done();
      }
    };

    iframeWin.addEventListener('afterprint', done, { once: true });
    if (mql && typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onMediaChange);
    }

    const fallbackTimer = setTimeout(done, 4000);

    try {
      if (!printTriggered) {
        printTriggered = true;
        iframeWin.focus();
        iframeWin.print();
      }
    } catch (err) {
      if (!finished) {
        finished = true;
        iframeWin.removeEventListener('afterprint', done);
        if (mql && typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', onMediaChange);
        }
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
          statusText: `Print Bridge Connected (${data.details || data.mode || 'Ready'})`,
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
        statusText: 'Local Print Bridge Offline (start print-bridge)',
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
    statusText: 'Browser Print Ready (use Chrome --kiosk-printing for silent cut)',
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

    // Mark printed before browser print so overlapping events cannot re-trigger
    if (!isManualReprint) {
      markAutoPrinted(entry.clientEntryId);
    }

    await executeSingleBrowserPrint(entry, settings);
    return 'browser_print';
  } finally {
    printLockActive = false;
  }
}

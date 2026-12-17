import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONFIG_PATH = process.env.PRINT_BRIDGE_CONFIG
  ? path.resolve(process.env.PRINT_BRIDGE_CONFIG)
  : path.join(__dirname, 'config.json');

function loadConfig() {
  let fileCfg = {};
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      fileCfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    }
  } catch (err) {
    console.error('Warning: failed to read config.json:', err.message);
  }

  return {
    host: '127.0.0.1',
    port: Number(process.env.PRINT_BRIDGE_PORT || fileCfg.port || 9191),
    mode: String(process.env.PRINT_BRIDGE_MODE || fileCfg.mode || 'windows_printer'),
    printerName: String(process.env.PRINTER_NAME || fileCfg.printerName || 'POS-80'),
    tcpHost: String(process.env.PRINTER_HOST || fileCfg.tcpHost || '192.168.1.200'),
    tcpPort: Number(process.env.PRINTER_PORT || fileCfg.tcpPort || 9100),
    testOutputFile: String(process.env.FILE_TEST_PATH || fileCfg.testOutputFile || ''),
    allowedOrigins: Array.isArray(fileCfg.allowedOrigins) ? fileCfg.allowedOrigins : [],
  };
}

const config = loadConfig();

const MAX_DEDUP_IDS = 2000;
const printedIds = new Set();
let printQueuePromise = Promise.resolve();

function rememberPrintedId(id) {
  if (!id) return;
  printedIds.add(id);
  if (printedIds.size > MAX_DEDUP_IDS) {
    const first = printedIds.values().next().value;
    if (first !== undefined) printedIds.delete(first);
  }
}

function isOriginAllowed(origin) {
  if (!origin) return true;
  if (config.allowedOrigins.includes(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin)) return true;
  if (/^https:\/\/[a-z0-9.-]+\.run\.app$/i.test(origin)) return true;
  if (/^http:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/i.test(origin)) {
    return true;
  }
  return false;
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function buildRawEscPosBuffer(body) {
  let text = '';
  if (Array.isArray(body?.commands) && body.commands.length > 0) {
    text = body.commands.map((c) => String(c)).join('');
  } else if (typeof body?.rawText === 'string') {
    text = body.rawText;
  } else {
    throw new Error('Missing ESC/POS commands payload.');
  }

  // Strip any accidental ASCII Form Feed (0x0C) bytes that cause continuous full-page paper ejection
  text = text.replace(/\x0C/g, '');

  // Ensure ESC/POS auto-cut command (GS V B 0) is appended once with minimal feed if absent
  const CUT_CMD = '\x1DV\x42\x00';
  if (!text.includes('\x1DV')) {
    text += `\n\n${CUT_CMD}`;
  }

  return Buffer.from(text, 'latin1');
}

function probeTcpPrinter(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (ok, details) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve({ ok, details });
    };

    socket.setTimeout(1500);
    socket.on('connect', () => finish(true, `TCP ${host}:${port}`));
    socket.on('timeout', () => finish(false, `TCP timeout connecting to ${host}:${port}`));
    socket.on('error', (err) => finish(false, `TCP ${host}:${port} unreachable (${err.code || err.message})`));
  });
}

function sendTcpRaw(host, port, buffer) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    socket.setTimeout(3500);
    socket.on('timeout', () => fail(new Error(`Thermal printer ${host}:${port} timed out.`)));
    socket.on('error', (err) =>
      fail(new Error(`Thermal printer ${host}:${port} disconnected (${err.code || err.message}).`))
    );
    socket.on('connect', () => {
      socket.write(buffer, (writeErr) => {
        if (writeErr) {
          fail(writeErr);
          return;
        }
        socket.end(() => {
          if (settled) return;
          settled = true;
          resolve();
        });
      });
    });
  });
}

function listInstalledPrinters() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Get-Printer | Select-Object -ExpandProperty Name'],
        { timeout: 2500 },
        (err, stdout) => {
          if (err) {
            resolve([]);
            return;
          }
          resolve(
            String(stdout || '')
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean)
          );
        }
      );
      return;
    }

    execFile('lpstat', ['-a'], { timeout: 2000 }, (err, stdout) => {
      if (err) {
        resolve([]);
        return;
      }
      resolve(
        String(stdout || '')
          .split(/\r?\n/)
          .map((line) => line.trim().split(/\s+/)[0])
          .filter(Boolean)
      );
    });
  });
}

function checkWindowsOrCupsPrinter(printerName) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const psScript =
        '$p = Get-Printer -Name $env:SYT_PRINTER_NAME -ErrorAction SilentlyContinue; if ($p) { Write-Output $p.PrinterStatus; exit 0 } else { exit 1 }';
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { env: { ...process.env, SYT_PRINTER_NAME: printerName }, timeout: 2500 },
        async (err, stdout) => {
          if (err) {
            const available = await listInstalledPrinters();
            const hint = available.length > 0 ? ` Installed: ${available.slice(0, 5).join(', ')}` : '';
            resolve({ ok: false, details: `Windows printer "${printerName}" not found.${hint}` });
            return;
          }
          const status = String(stdout || '').trim();
          const offline = /offline|error|paperout/i.test(status);
          resolve({
            ok: !offline,
            details: offline ? `Printer "${printerName}" status: ${status}` : `Windows: ${printerName} (${status || 'Ready'})`,
          });
        }
      );
      return;
    }

    execFile('lpstat', ['-p', printerName], { timeout: 2000 }, async (err) => {
      if (err) {
        const available = await listInstalledPrinters();
        const hint = available.length > 0 ? ` Installed: ${available.slice(0, 5).join(', ')}` : '';
        resolve({ ok: false, details: `Printer "${printerName}" not registered in CUPS.${hint}` });
        return;
      }
      resolve({ ok: true, details: `CUPS: ${printerName}` });
    });
  });
}

function sendWindowsOrCupsRaw(printerName, buffer) {
  return new Promise((resolve, reject) => {
    const tmpFile = path.join(os.tmpdir(), `syt-escpos-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    fs.writeFileSync(tmpFile, buffer);

    const cleanup = () => {
      fs.unlink(tmpFile, () => {});
    };

    if (process.platform === 'win32') {
      const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
public class SytRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public class DOCINFOA {
    [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
  }
  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);
  [DllImport("winspool.Drv", SetLastError = true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
  [DllImport("winspool.Drv", SetLastError = true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", SetLastError = true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", SetLastError = true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);

  public static void SendFile(string printerName, string filePath) {
    byte[] bytes = File.ReadAllBytes(filePath);
    IntPtr hPrinter;
    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) {
      throw new Exception("OpenPrinter failed for " + printerName + " (Win32 error " + Marshal.GetLastWin32Error() + ")");
    }
    try {
      DOCINFOA di = new DOCINFOA();
      di.pDocName = "Sheikh Yaseen Tower Parking Receipt";
      di.pDataType = "RAW";
      if (!StartDocPrinter(hPrinter, 1, di)) throw new Exception("StartDocPrinter failed");
      try {
        if (!StartPagePrinter(hPrinter)) throw new Exception("StartPagePrinter failed");
        try {
          IntPtr unmanaged = Marshal.AllocCoTaskMem(bytes.Length);
          try {
            Marshal.Copy(bytes, 0, unmanaged, bytes.Length);
            int written;
            if (!WritePrinter(hPrinter, unmanaged, bytes.Length, out written) || written != bytes.Length) {
              throw new Exception("WritePrinter failed");
            }
          } finally {
            Marshal.FreeCoTaskMem(unmanaged);
          }
        } finally {
          EndPagePrinter(hPrinter);
        }
      } finally {
        EndDocPrinter(hPrinter);
      }
    } finally {
      ClosePrinter(hPrinter);
    }
  }
}
"@
[SytRawPrinter]::SendFile($env:SYT_PRINTER_NAME, $env:SYT_PRINT_FILE)
`;
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        {
          env: {
            ...process.env,
            SYT_PRINTER_NAME: printerName,
            SYT_PRINT_FILE: tmpFile,
          },
          timeout: 6000,
        },
        (err, _stdout, stderr) => {
          cleanup();
          if (err) {
            reject(new Error(`Windows spooler print failed: ${stderr?.trim() || err.message}`));
            return;
          }
          resolve();
        }
      );
      return;
    }

    execFile('lp', ['-d', printerName, '-o', 'raw', tmpFile], { timeout: 6000 }, (err, _stdout, stderr) => {
      cleanup();
      if (err) {
        reject(new Error(`CUPS raw print failed for "${printerName}": ${stderr?.trim() || err.message}`));
        return;
      }
      resolve();
    });
  });
}

async function checkHealth() {
  if (config.mode === 'tcp9100') {
    const res = await probeTcpPrinter(config.tcpHost, config.tcpPort);
    return {
      ok: true,
      printerReady: res.ok,
      mode: config.mode,
      target: `${config.tcpHost}:${config.tcpPort}`,
      details: res.details,
    };
  }

  if (config.mode === 'file_test') {
    const targetPath = config.testOutputFile || path.join(__dirname, 'last-receipt.bin');
    const dir = path.dirname(targetPath);
    const writable = fs.existsSync(dir);
    return {
      ok: true,
      printerReady: writable,
      mode: config.mode,
      target: targetPath,
      details: writable ? `File Test Spool (${path.basename(targetPath)})` : 'Test spool directory missing',
    };
  }

  const res = await checkWindowsOrCupsPrinter(config.printerName);
  return {
    ok: true,
    printerReady: res.ok,
    mode: config.mode,
    target: config.printerName,
    details: res.details,
  };
}

async function dispatchPrintJob(body) {
  const buffer = buildRawEscPosBuffer(body);
  const printerName = String(body?.printerName || config.printerName || 'POS-80').trim();

  if (config.mode === 'tcp9100') {
    await sendTcpRaw(config.tcpHost, config.tcpPort, buffer);
    return;
  }

  if (config.mode === 'file_test') {
    const targetPath = config.testOutputFile || path.join(__dirname, 'last-receipt.bin');
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.appendFileSync(targetPath, buffer);
    return;
  }

  await sendWindowsOrCupsRaw(printerName, buffer);
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.headers.origin && !isOriginAllowed(req.headers.origin)) {
    sendJson(res, 403, { ok: false, error: 'Origin not allowed by local print bridge.' });
    return;
  }

  const reqPath = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && reqPath === '/printers') {
    const printers = await listInstalledPrinters();
    sendJson(res, 200, {
      ok: true,
      mode: config.mode,
      configuredPrinter: config.printerName,
      printers,
    });
    return;
  }

  if (req.method === 'GET' && reqPath === '/health') {
    try {
      const health = await checkHealth();
      sendJson(res, 200, health);
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        printerReady: false,
        mode: config.mode,
        details: err instanceof Error ? err.message : 'Health probe failed',
      });
    }
    return;
  }

  if (req.method === 'POST' && reqPath === '/print') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'Invalid request body' });
      return;
    }

    const clientEntryId = String(body?.clientEntryId || '').trim();
    if (!clientEntryId) {
      sendJson(res, 400, { ok: false, error: 'Missing clientEntryId for duplicate protection.' });
      return;
    }

    if (printedIds.has(clientEntryId)) {
      sendJson(res, 200, { ok: true, duplicatePrevented: true });
      return;
    }

    // Serialize physical print dispatch through single FIFO queue
    const jobResult = printQueuePromise.then(async () => {
      if (printedIds.has(clientEntryId)) {
        return { duplicatePrevented: true };
      }
      await dispatchPrintJob(body);
      rememberPrintedId(clientEntryId);
      return { duplicatePrevented: false };
    });

    printQueuePromise = jobResult.catch(() => {});

    try {
      const out = await jobResult;
      sendJson(res, 200, { ok: true, ...out });
    } catch (err) {
      sendJson(res, 502, {
        ok: false,
        error: err instanceof Error ? err.message : 'Thermal printer dispatch failed.',
      });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Not found' });
});

server.listen(config.port, config.host, () => {
  console.log(
    `Sheikh Yaseen Tower Thermal Print Bridge listening on http://${config.host}:${config.port} (mode=${config.mode})`
  );
});

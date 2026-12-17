import React from 'react';

export const SetupGuideView: React.FC = () => {
  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-[#0B192C]">Installation, Thermal Printer &amp; Offline PWA Guide</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Operational setup instructions for Sheikh Yaseen Tower Parking Management
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-6 text-sm text-slate-700 leading-relaxed">
        <section className="space-y-2">
          <h2 className="text-base font-bold text-[#0B192C]">01. Installation &amp; Running Locally</h2>
          <p>
            Requires <strong>Node.js 22+</strong> (includes built-in SQLite engine with zero native compiler setup).
          </p>
          <pre className="bg-[#0B192C] text-slate-100 rounded-lg p-4 text-xs font-mono overflow-x-auto">
{`npm install
npm run build
npm start`}
          </pre>
          <p>
            Open <code>http://localhost:3000</code> in Chrome or Edge.
          </p>
        </section>

        <section className="space-y-2 border-t border-slate-100 pt-5">
          <h2 className="text-base font-bold text-[#0B192C]">02. Thermal Printer &amp; True Silent Auto-Cut Printing</h2>
          <p>
            Standard browser security prevents ordinary web pages from bypassing the OS print dialog unless one of the
            direct hardware paths below is used (configured in <strong>Rates, Hours &amp; Printer</strong>):
          </p>
          <ul className="list-disc pl-5 space-y-2">
            <li>
              <strong>Local Thermal Print Bridge (Recommended — True Silent ESC/POS + Auto-Cut):</strong> Double-click{' '}
              <code>print-bridge\start-print-bridge.bat</code> on the Windows gate PC (configure your printer name or
              LAN IP in <code>print-bridge\config.json</code>), then select <em>Local Thermal Print Bridge</em> in
              Printer Settings. Every <code>ENTER</code> prints directly in raw ESC/POS with automatic feed &amp; cut and
              zero browser dialogs.
            </li>
            <li>
              <strong>Browser Kiosk Silent Printing (1-Click .bat Launcher):</strong> Set your 80mm thermal printer as the
              Windows default printer with headers/footers disabled and margins set to <code>None</code>. Launch the
              app via <code>scripts\start-kiosk-chrome.bat</code> (runs{' '}
              <code>chrome.exe --kiosk-printing --app=http://localhost:3000</code>).
            </li>
            <li>
              <strong>WebSerial USB/Serial Direct (ESC/POS):</strong> Select <em>WebSerial Direct</em>, open Car or
              Motorcycle Parking, click <strong>Connect USB Thermal Printer</strong> once, and every{' '}
              <code>ENTER</code> sends raw ESC/POS bytes directly over USB.
            </li>
            <li>
              <strong>QZ Tray Bridge (ESC/POS):</strong> Install QZ Tray on the gate computer, set your printer name
              (e.g. <code>POS-80</code>), and select <em>QZ Tray Bridge</em>.
            </li>
          </ul>
        </section>

        <section className="space-y-2 border-t border-slate-100 pt-5">
          <h2 className="text-base font-bold text-[#0B192C]">03. Installing the Offline Staff PWA</h2>
          <ol className="list-decimal pl-5 space-y-1.5">
            <li>Open the site on the gate workstation while online and click <strong>Install Offline App</strong> in the top bar.</li>
            <li>Sign in to the <strong>Staff Panel</strong> at least once while online so the workstation securely caches the staff panel password verifier and device sync token in IndexedDB.</li>
            <li>If internet disconnects, staff can open the installed app, sign in with their panel password, enter cars and motorcycles, issue sequential midnight-resetting daily tokens, and print receipts normally.</li>
            <li>When internet returns, all pending entries synchronize automatically to the server database with collision-safe token reconciliation.</li>
          </ol>
        </section>

        <section className="space-y-2 border-t border-slate-100 pt-5">
          <h2 className="text-base font-bold text-[#0B192C]">04. Database Storage &amp; Backups</h2>
          <p>
            All records are stored persistently in <code>data/parking.db</code> (SQLite WAL mode). Use{' '}
            <strong>Security &amp; Backups &rarr; Download SQLite (.db)</strong> regularly to save a hot snapshot.
          </p>
        </section>
      </div>
    </div>
  );
};

# Sheikh Yaseen Tower — Entry-Only Parking Management System

## 1. Installation & Running
Requires **Node.js 22+** (uses built-in SQLite via `node:sqlite`, no C++ compiler required).

```bash
npm install
npm run build
npm start
```
For local development with Vite middleware:
```bash
npm run dev
```
The server runs on `http://0.0.0.0:3000`.

## 2. First-Run Setup & Credentials
1. Open `http://localhost:3000` in your browser.
2. On first launch, complete the **First-Run System Configuration** form to set:
   - Owner Administrator username & password
   - Initial Gate Staff username, password & numeric passcode (4–8 digits)
   - Initial Car & Motorcycle PKR entry rates
3. Optionally, you can pre-configure `OWNER_USERNAME` and `OWNER_PASSWORD` in `.env` (see `.env.example`).

## 3. Accessing Staff Panel & Owner Panel
- **Staff Panel**: Select **Staff Panel** on the login screen and enter your numeric staff passcode.
  - **Car Parking**: Open `Car Parking`, type the registration number, and press `ENTER` once.
  - **Motorcycle Parking**: Open `Motorcycle Parking`, type the registration number, and press `ENTER` once.
  - Pressing `ENTER` saves the entry, generates the daily token (resets to `1` every midnight `Asia/Karachi`), automatically prints the black-and-white receipt, and clears/refocuses the input immediately.
- **Owner / Admin Panel**: Select **Owner / Admin** and sign in with your Owner username and password to access analytics, searchable records, CSV/Excel exports, rate management, staff management, working hours / 24/7 mode, security settings, and database backups.

## 4. Thermal Printer & Silent Automatic Printing
Configure paper width (`80mm` or `58mm`) and printing mode inside **Owner Panel → Rates, Hours & Printer**:
- **Local Thermal Print Bridge (Recommended — True Silent ESC/POS + Auto-Cut)**:
  1. Edit `print-bridge/config.json` with your Windows printer name (e.g. `POS-80`) or LAN thermal printer IP (`tcp9100`).
  2. Double-click `print-bridge/start-print-bridge.bat` on the gate PC to run the bridge on `http://127.0.0.1:9191`.
  3. Select **Local Thermal Print Bridge** in Printer Settings. Every `ENTER` prints raw ESC/POS with auto-cut and zero browser dialog.
- **Browser Kiosk Silent Printing (1-Click Launcher)**:
  1. Install your 80mm or 58mm thermal printer driver and set it as the Windows/Linux default printer with headers/footers disabled and margins set to `None`.
  2. Double-click `scripts/start-kiosk-chrome.bat` (or launch Chrome with `chrome.exe --kiosk-printing --app=http://localhost:3000`).
  3. Every `ENTER` keypress prints silently with zero print dialog popups.
- **QZ Tray (Raw ESC/POS)**: Install QZ Tray on the gate workstation, enter your printer name (e.g. `POS-80`), and select `QZ Tray Bridge`.
- **WebSerial USB/Serial (Raw ESC/POS)**: Select `WebSerial Direct`, click **Connect USB Thermal Printer** once inside Car/Motorcycle Parking, and print raw ESC/POS directly over USB.

## 5. Offline Staff PWA & Synchronization
1. Click **Install Offline App** in the top navigation bar while online.
2. Sign in to the **Staff Panel** once while online so the workstation stores a salted PBKDF2 passcode verifier and registered device sync token in IndexedDB.
3. While offline, staff can unlock the app with their passcode, issue car/motorcycle entries, generate daily tokens, and print receipts.
4. When internet returns, pending entries synchronize automatically to SQLite with idempotency and collision-safe daily token reconciliation.

## 6. Database Backup
- Database file: `data/parking.db` (SQLite WAL mode).
- Download hot backups anytime from **Owner Panel → Security & Backups** (`Download SQLite (.db)` or `Download JSON Archive`).

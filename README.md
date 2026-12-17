# UTAHFlow Desktop

Desktop app (Windows / macOS) for the UTAHFlow panel — it wraps the live web panel
(`https://panel.utah-flow.ir`) in an Electron shell so every feature of the panel is
available as-is, plus native desktop notifications, tray support and persistent login.

## Features

- Same UI/features as the web panel (Chromium engine — Alpine, chat, boards, uploads…)
- Native notifications (Windows Toast / macOS Notification Center) from the desktop feed
  (`GET /notifications/feed`) — shown even when the window is closed to the tray
- Click a notification → focuses the app and jumps to the lead / chat / task
- Unread badge (Windows taskbar overlay / macOS Dock badge) + tray tooltip
- Tray icon (like Teams): closing the window keeps the app running in the tray
- Optional "Start with Windows / Start at login"
- Persistent session: cookies are stored per user; the desktop app signs in with
  "remember me" so you stay logged in
- External links open in the default browser; downloads go to the Downloads folder
  (with a "Download complete" notification)
- Window size/position remembered

## Development

Requirements: Node.js 18+ (20 recommended)

```bash
npm install
npm start
```

## Build

### Windows (run on Windows)

```bash
npm run dist:win
```

Produces in `dist/`:

- `UTAHFlow Setup <version>.exe` — NSIS installer
- `UTAHFlow Portable <version>.exe` — portable build
- `win-unpacked/` — unpacked app

### macOS (must be built on macOS or GitHub Actions)

```bash
npm run dist:mac
```

Produces in `dist/`:

- `UTAHFlow <version> mac universal.dmg`
- `UTAHFlow <version> mac universal.zip`

### GitHub Actions (macOS DMG)

1. Create a **private** GitHub repository (e.g. `utahflow-desktop`) and push this folder.
2. Actions → **Build macOS DMG** → **Run workflow**.
3. Wait ~3–5 minutes, then download the `UTAHFlow-macOS` artifact (DMG + ZIP).

The workflow is unsigned (`CSC_IDENTITY_AUTO_DISCOVERY: 'false'`).

## Installing on macOS (unsigned build)

1. Open the `.dmg`, drag **UTAHFlow** into **Applications**.
2. First launch: right-click the app → **Open** (or System Settings → Privacy & Security →
   **Open Anyway**).
   Terminal alternative: `xattr -dr com.apple.quarantine /Applications/UTAHFlow.app`
3. Allow notifications: System Settings → **Notifications** → UTAHFlow → **Allow**.
4. Log in once; the session is remembered on that Mac.

## Installing on Windows (unsigned build)

Run `UTAHFlow Setup <version>.exe` (install for the current user). On first run Windows may
show a SmartScreen warning → **More info → Run anyway**.

- Closing the window minimizes to the tray (settings in the tray menu).
- Notifications appear as Windows Toasts while the app is running (tray included).
- Tray menu → **Test notification** verifies the notification pipeline.

## Notification notes

- The desktop app polls `GET /notifications/feed?since=<cursor>` every 15 seconds in the
  main process (uses the app session cookies; no VAPID / Web Push required).
- Each account keeps its own cursor, so notifications are shown once per app install even
  if they were already read in a browser.
- While a tab/window of the panel is open in a browser, the browser version of
  notifications still works as before (the desktop app sends a `UTAHFlowDesktop/1.0.0`
  User-Agent token so the web page skips its own browser-notification code inside the app).
- If the app is fully quit (tray → Quit), no notifications are shown until it is opened
  again.

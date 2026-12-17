const { app, BrowserWindow, Tray, Menu, Notification, session, shell, nativeImage, screen, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

const APP_URL = 'https://panel.utah-flow.ir';
const APP_ORIGIN = new URL(APP_URL).origin;

const UA_TOKEN = 'UTAHFlowDesktop/1.0.0';
const POLL_MS = 15000;

const ASSETS = path.join(__dirname, '..', 'assets');
const ICON_PATH = path.join(ASSETS, 'icon.png');
const TRAY_PATH = path.join(ASSETS, 'tray.png');
const OVERLAY_PATH = path.join(ASSETS, 'overlay.png');

const START_HIDDEN = process.argv.includes('--hidden');

let mainWindow = null;
let tray = null;
let quitting = false;
let pollTimer = null;
let pollInFlight = false;
let lastUnread = 0;
let saveTimer = null;

let settings = {
    bounds: null,
    maximize: false,
    minimizeToTray: true,
    notifUser: null,
    notifCursor: {},
};

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function settingsFile() {
    return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
    try {
        const parsed = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
        settings = { ...settings, ...parsed };
        if (!settings.notifCursor || typeof settings.notifCursor !== 'object') {
            settings.notifCursor = {};
        }
    } catch (e) { /* first run */ }
}

function saveSettings() {
    try {
        fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
    } catch (e) { /* ignore */ }
}

function log(...parts) {
    try {
        const line = `[${new Date().toISOString()}] ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`;
        fs.appendFileSync(path.join(app.getPath('userData'), 'app.log'), line);
    } catch (e) { /* ignore */ }
}

/** Loads an image from disk/asar safely (nativeImage.createFromPath cannot read asar). */
function loadImage(filePath) {
    try {
        const buf = fs.readFileSync(filePath);
        return nativeImage.createFromBuffer(buf);
    } catch (e) {
        return null;
    }
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function isAppUrl(url) {
    try {
        return new URL(url).origin === APP_ORIGIN;
    } catch (e) {
        return false;
    }
}

function showWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow(true);
        return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    if (process.platform === 'darwin' && app.dock) app.dock.show();
}

function boundsTimer() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(rememberBounds, 400);
}

function rememberBounds() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    settings.maximize = mainWindow.isMaximized();
    if (!settings.maximize) {
        settings.bounds = mainWindow.getNormalBounds();
    }
    saveSettings();
}

function resolveBounds() {
    const b = settings.bounds;
    if (!b || typeof b.width !== 'number' || typeof b.height !== 'number') return null;

    try {
        const displays = screen.getAllDisplays();
        const visible = displays.some((d) => {
            const area = d.workArea;
            return b.x < area.x + area.width - 80 && b.x + b.width > area.x + 80
                && b.y < area.y + area.height - 80 && b.y + b.height > area.y + 80;
        });
        if (!visible) return null;
    } catch (e) { /* ignore */ }

    return { x: b.x, y: b.y, width: Math.max(1024, b.width), height: Math.max(640, b.height) };
}

/* ------------------------------------------------------------------ */
/* Window                                                              */
/* ------------------------------------------------------------------ */

function createWindow(showNow) {
    const bounds = resolveBounds();

    mainWindow = new BrowserWindow({
        width: bounds ? bounds.width : 1400,
        height: bounds ? bounds.height : 900,
        x: bounds ? bounds.x : undefined,
        y: bounds ? bounds.y : undefined,
        minWidth: 1024,
        minHeight: 640,
        show: false,
        title: 'UTAHFlow',
        backgroundColor: '#ffffff',
        autoHideMenuBar: true,
        icon: process.platform === 'linux' ? ICON_PATH : undefined,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
        },
    });

    if (settings.maximize) mainWindow.maximize();

    mainWindow.once('ready-to-show', () => {
        if (showNow || !START_HIDDEN) {
            mainWindow.show();
        }
    });

    mainWindow.on('resize', boundsTimer);
    mainWindow.on('move', boundsTimer);
    mainWindow.on('maximize', boundsTimer);
    mainWindow.on('unmaximize', boundsTimer);

    mainWindow.on('close', (e) => {
        rememberBounds();

        if (quitting) return;

        // Windows/Linux: closing the window keeps the app in the tray (like Teams).
        if (process.platform !== 'darwin' && settings.minimizeToTray) {
            e.preventDefault();
            mainWindow.hide();
            return;
        }

        // Closing the app entirely also stops notifications.
        if (process.platform !== 'darwin' && !settings.minimizeToTray) {
            quitting = true;
            app.quit();
        }
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });

    // External links open in the default browser, the panel stays in-app.
    mainWindow.webContents.on('will-navigate', (e, url) => {
        if (!isAppUrl(url)) {
            e.preventDefault();
            shell.openExternal(url);
        }
    });

    mainWindow.webContents.on('will-redirect', (e, url) => {
        if (!isAppUrl(url)) {
            e.preventDefault();
            shell.openExternal(url);
        }
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (isAppUrl(url)) {
            return {
                action: 'allow',
                overrideBrowserWindowOptions: {
                    width: 1100,
                    height: 800,
                    autoHideMenuBar: true,
                    icon: process.platform === 'linux' ? ICON_PATH : undefined,
                    webPreferences: { contextIsolation: true, nodeIntegration: false },
                },
            };
        }

        shell.openExternal(url);
        return { action: 'deny' };
    });

    mainWindow.loadURL(APP_URL);

    mainWindow.webContents.on('did-finish-load', () => {
        log('page loaded:', mainWindow.webContents.getURL());
    });

    mainWindow.webContents.on('did-fail-load', (e, code, description, url) => {
        if (code !== -3) { // -3 = aborted (normal during navigation)
            log('page load failed:', code, description, url);
        }
    });
}

/* ------------------------------------------------------------------ */
/* Downloads (save to the user's Downloads folder)                     */
/* ------------------------------------------------------------------ */

function uniquePath(dir, filename) {
    let target = path.join(dir, filename);
    if (!fs.existsSync(target)) return target;

    const ext = path.extname(filename);
    const base = filename.slice(0, filename.length - ext.length);
    let i = 1;
    while (fs.existsSync(target)) {
        target = path.join(dir, `${base} (${i})${ext}`);
        i++;
    }
    return target;
}

function setupDownloads() {
    session.defaultSession.on('will-download', (event, item) => {
        let target;
        try {
            target = uniquePath(app.getPath('downloads'), item.getFilename());
            item.setSavePath(target);
        } catch (e) { /* keep default behaviour */ }

        item.once('done', (e, state) => {
            if (state === 'completed' && target) {
                showNativeNotification({
                    title: 'Download complete',
                    body: path.basename(target),
                    onClick: () => shell.showItemInFolder(target),
                });
            }
        });
    });
}

/* ------------------------------------------------------------------ */
/* Native notifications                                                */
/* ------------------------------------------------------------------ */

function showNativeNotification({ title, body, link, onClick }) {
    if (!Notification.isSupported()) {
        log('notification skipped (not supported)');
        return;
    }

    try {
        const icon = loadImage(ICON_PATH);
        const n = new Notification({
            title: title || 'UTAHFlow',
            body: body || '',
            icon: icon || undefined,
            silent: false,
        });

        n.on('click', () => {
            if (typeof onClick === 'function') {
                onClick();
                return;
            }
            openLink(link);
        });

        n.on('show', () => log('notification shown:', title, '|', body));
        n.on('failed', (e, err) => log('notification failed:', String(err)));

        n.show();
    } catch (e) {
        log('notification error:', String(e));
    }
}

function openLink(link) {
    showWindow();
    if (!link) return;

    if (isAppUrl(link)) {
        mainWindow.webContents.loadURL(link);
    } else {
        shell.openExternal(link);
    }
}

/* ------------------------------------------------------------------ */
/* Polling /notifications/feed (desktop feed, independent cursor)      */
/* ------------------------------------------------------------------ */

function getJson(pathname) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };

        try {
            const req = net.request({
                method: 'GET',
                url: APP_ORIGIN + pathname,
                session: session.defaultSession,
                useSessionCookies: true,
            });

            req.setHeader('Accept', 'application/json');
            req.setHeader('X-Requested-With', 'XMLHttpRequest');

            req.on('response', (res) => {
                if (res.statusCode !== 200) {
                    res.on('data', () => {});
                    res.on('end', () => finish(null));
                    return;
                }
                let body = '';
                res.on('data', (chunk) => { body += chunk.toString('utf8'); });
                res.on('end', () => {
                    try {
                        finish(JSON.parse(body));
                    } catch (e) {
                        finish(null);
                    }
                });
            });

            req.on('error', () => finish(null));
            req.end();
        } catch (e) {
            finish(null);
        }
    });
}

function updateBadge(count) {
    lastUnread = Math.max(0, parseInt(count || 0, 10) || 0);

    if (process.platform === 'darwin' && app.dock) {
        app.dock.setBadge(lastUnread > 0 ? String(lastUnread) : '');
    } else if (process.platform === 'linux') {
        try { app.setBadgeCount(lastUnread); } catch (e) { /* ignore */ }
    }

    if (process.platform === 'win32' && mainWindow && !mainWindow.isDestroyed()) {
        try {
            const img = lastUnread > 0 ? loadImage(OVERLAY_PATH) : null;
            mainWindow.setOverlayIcon(img && !img.isEmpty() ? img : null, lastUnread > 0 ? `${lastUnread} unread notifications` : '');
        } catch (e) { /* ignore */ }
    }

    if (tray) {
        tray.setToolTip(lastUnread > 0 ? `UTAHFlow — ${lastUnread} unread` : 'UTAHFlow');
    }
}

async function pollNotifications() {
    if (pollInFlight) return;
    pollInFlight = true;

    try {
        const knownUser = settings.notifUser;
        const knownCursor = knownUser !== null && settings.notifCursor[String(knownUser)] !== undefined
            ? settings.notifCursor[String(knownUser)]
            : 0;

        const data = await getJson('/notifications/feed?since=' + encodeURIComponent(knownCursor));

        if (!data || !data.user_id) {
            updateBadge(0);
            return;
        }

        const userId = String(data.user_id);
        const previousUser = settings.notifUser === null ? null : String(settings.notifUser);

        if (previousUser !== userId) {
            log('account for notifications:', userId);
        }

        // Account changed (or first login): start from "now", do not replay history.
        if (previousUser !== userId) {
            settings.notifUser = userId;
            if (settings.notifCursor[userId] === undefined) {
                settings.notifCursor[userId] = data.max_id || 0;
            }
            saveSettings();
        } else if (settings.notifCursor[userId] === undefined) {
            settings.notifCursor[userId] = data.max_id || 0;
            saveSettings();
        }

        const items = Array.isArray(data.notifications) ? data.notifications : [];
        const cursor = settings.notifCursor[userId] || 0;

        const fresh = items.filter((n) => n && n.id > cursor);

        for (const n of fresh) {
            showNativeNotification({
                title: n.title || 'UTAHFlow',
                body: n.message || '',
                link: n.link,
            });
        }

        if (fresh.length > 0) {
            const lastId = fresh[fresh.length - 1].id;
            settings.notifCursor[userId] = items.length >= 50 ? lastId : Math.max(lastId, data.max_id || 0);
            saveSettings();
        } else if (cursor < (data.max_id || 0)) {
            // Nothing unread/new for this user but the feed moved on: keep the cursor fresh.
            const newer = items.filter((n) => n && n.id > cursor);
            if (newer.length === 0) {
                settings.notifCursor[userId] = data.max_id || cursor;
                saveSettings();
            }
        }

        updateBadge(data.unread || 0);
    } catch (e) {
        /* ignore */
    } finally {
        pollInFlight = false;
    }
}

function startPolling() {
    if (pollTimer) return;
    pollNotifications();
    pollTimer = setInterval(pollNotifications, POLL_MS);
}

/* ------------------------------------------------------------------ */
/* Tray + menus                                                        */
/* ------------------------------------------------------------------ */

function createTray() {
    try {
        const trayImage = loadImage(TRAY_PATH);
        tray = new Tray(trayImage && !trayImage.isEmpty() ? trayImage : TRAY_PATH);
    } catch (e) {
        log('tray failed:', String(e));
        tray = null;
        return;
    }

    log('tray created');

    const loginLabel = process.platform === 'darwin' ? 'Start at login' : 'Start with Windows';

    const rebuildMenu = () => {
        let openAtLogin = false;
        try {
            openAtLogin = app.getLoginItemSettings().openAtLogin;
        } catch (e) { /* ignore */ }

        tray.setContextMenu(Menu.buildFromTemplate([
            { label: 'Open UTAHFlow', click: () => showWindow() },
            { type: 'separator' },
            {
                label: 'Test notification',
                click: () => showNativeNotification({
                    title: 'UTAHFlow — test notification',
                    body: 'Notifications are working correctly.',
                }),
            },
            {
                label: 'Minimize to tray when closed',
                type: 'checkbox',
                checked: settings.minimizeToTray,
                click: (item) => { settings.minimizeToTray = item.checked; saveSettings(); },
            },
            {
                label: loginLabel,
                type: 'checkbox',
                checked: openAtLogin,
                click: (item) => {
                    try {
                        app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] });
                    } catch (e) { /* ignore */ }
                    rebuildMenu();
                },
            },
            { type: 'separator' },
            {
                label: 'Reload panel',
                click: () => {
                    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
                },
            },
            {
                label: 'Open in browser',
                click: () => shell.openExternal(APP_URL),
            },
            { type: 'separator' },
            {
                label: 'Quit',
                click: () => {
                    quitting = true;
                    app.quit();
                },
            },
        ]));
    };

    rebuildMenu();
    tray.setToolTip('UTAHFlow');
    tray.on('click', () => showWindow());
}

function createAppMenu() {
    const isMac = process.platform === 'darwin';
    const template = [];

    if (isMac) {
        template.push({ role: 'appMenu' });
    }

    template.push({ role: 'editMenu' });
    template.push({ role: 'viewMenu' });
    template.push({ role: 'windowMenu' });

    try {
        Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* Windows: make sure the app has a Start-menu shortcut with the       */
/* AppUserModelID, otherwise Windows silently drops toast notifications */
/* (this matters for the Portable build, which has no installer).      */
/* ------------------------------------------------------------------ */

function ensureStartMenuShortcut() {
    if (process.platform !== 'win32') return;

    const portableFile = process.env.PORTABLE_EXECUTABLE_FILE;
    const target = portableFile || process.execPath;
    if (!target) return;

    const programsDir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const lnkPath = path.join(programsDir, 'UTAHFlow.lnk');

    // Installed builds already have a proper shortcut; portable/unpacked need one.
    if (fs.existsSync(lnkPath)) return;

    try {
        fs.mkdirSync(programsDir, { recursive: true });
        const ok = shell.writeShortcutLink(lnkPath, 'create', {
            target,
            cwd: path.dirname(target),
            description: 'UTAHFlow',
            icon: target,
            iconIndex: 0,
            appUserModelId: 'ir.utahflow.desktop',
        });
        log('start-menu shortcut:', ok ? 'created' : 'not created', lnkPath);
    } catch (e) {
        log('start-menu shortcut failed:', String(e));
    }
}

/* ------------------------------------------------------------------ */
/* App lifecycle                                                       */
/* ------------------------------------------------------------------ */

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
    app.quit();
} else {
    app.on('second-instance', () => showWindow());

    app.whenReady().then(() => {
        app.setAppUserModelId('ir.utahflow.desktop');
        loadSettings();
        ensureStartMenuShortcut();

        session.defaultSession.setUserAgent(session.defaultSession.getUserAgent() + ' ' + UA_TOKEN);

        setupDownloads();
        createAppMenu();
        createWindow(!START_HIDDEN);
        createTray();
        startPolling();

        log('app started', app.getVersion(), process.platform, 'ua=' + session.defaultSession.getUserAgent());

        if (process.argv.includes('--test-notification')) {
            setTimeout(() => showNativeNotification({
                title: 'UTAHFlow — test notification',
                body: 'Notifications are working correctly.',
            }), 1500);
        }

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow(true);
            } else {
                showWindow();
            }
        });
    });

    app.on('window-all-closed', () => {
        // Stay alive in the tray for notifications (macOS keeps apps running by default).
        if (process.platform !== 'darwin' && !settings.minimizeToTray) {
            app.quit();
        }
    });

    app.on('before-quit', () => {
        quitting = true;
        rememberBounds();
        if (pollTimer) clearInterval(pollTimer);
    });
}

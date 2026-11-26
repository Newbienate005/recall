'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, Notification, globalShortcut, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const SRS = require('./src/srs.js');

// ---------------------------------------------------------------------------
// Security posture: the renderer is sandboxed with no Node access. This process
// never spawns shells or other programs. The only files touched are the app's
// own data file and CSV files the user explicitly picks in a file dialog.
// ---------------------------------------------------------------------------

const APP_ID = 'app.recall.flashcards';
app.setAppUserModelId(APP_ID); // needed for Windows toast notifications

if (!app.requestSingleInstanceLock()) { app.quit(); }

const wantsReview = argv => argv.some(a => a === '--review');
let win = null, tray = null, data = null, quitting = false;
let notifyTimer = null, registeredShortcut = null;

const dataDir = () => app.getPath('userData');
const dataFile = () => path.join(dataDir(), 'recall-data.json');

function loadData() {
  for (const f of [dataFile(), dataFile() + '.bak']) {
    try {
      if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (e) { console.error('Failed to read', f, e); }
  }
  return null;
}

function saveData(obj) {
  fs.mkdirSync(dataDir(), { recursive: true });
  const tmp = dataFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  if (fs.existsSync(dataFile())) { try { fs.copyFileSync(dataFile(), dataFile() + '.bak'); } catch (_) {} }
  fs.renameSync(tmp, dataFile());
}

const settings = () => (data && data.settings) || {};

// Main-process-only state (kept apart so the UI's saves never overwrite it)
const stateFile = () => path.join(dataDir(), 'recall-main-state.json');
let mainState = {};
function loadMainState() { try { mainState = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) || {}; } catch (_) { mainState = {}; } }
function saveMainState() { try { fs.mkdirSync(dataDir(), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(mainState)); } catch (_) {} }
const iconPath = () => path.join(__dirname, 'build', 'icon.png');

function createWindow(openReview) {
  win = new BrowserWindow({
    width: 1200, height: 820, minWidth: 760, minHeight: 560,
    backgroundColor: '#14161a', show: false, title: 'Recall',
    icon: iconPath(), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true }
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'src', 'index.html'), openReview ? { hash: 'review' } : undefined);
  win.once('ready-to-show', () => win.show());
  win.on('close', e => {
    if (!quitting && settings().closeToTray !== false) {
      e.preventDefault(); win.hide();
      if (!mainState.trayHintShown) {
        notify('Recall is still running', 'It stays in the system tray so reminders and your review shortcut keep working. Right-click the tray icon to quit.');
        mainState.trayHintShown = true; saveMainState();
      }
    }
  });
  win.webContents.on('before-input-event', (e, input) => {
    // Allow DevTools only in development
    if (input.key === 'F12' && !app.isPackaged) win.webContents.toggleDevTools();
  });
}

function showWindow(openReview) {
  if (!win || win.isDestroyed()) { createWindow(openReview); return; }
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  if (openReview) win.webContents.send('navigate', 'review');
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 }));
  tray.setToolTip('Recall flashcards');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Recall', click: () => showWindow(false) },
    { label: "Start today's review", click: () => showWindow(true) },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', () => showWindow(false));
}

// ---------- Global shortcut ----------
function applyShortcut() {
  if (registeredShortcut) { globalShortcut.unregister(registeredShortcut); registeredShortcut = null; }
  const s = settings();
  const accel = s.shortcut === undefined ? 'CommandOrControl+Shift+R' : s.shortcut;
  if (!accel) return { ok: true, accel: '' };
  try {
    const ok = globalShortcut.register(accel, () => showWindow(true));
    if (ok) registeredShortcut = accel;
    return { ok, accel, error: ok ? null : 'Another program is already using this shortcut.' };
  } catch (e) { return { ok: false, accel, error: 'Invalid shortcut.' }; }
}

// ---------- Daily reminder ----------
function checkReminder() {
  const s = settings();
  if (!data || s.notifyEnabled === false || !s.notifyTime) return;
  const now = Date.now();
  const [h, m] = s.notifyTime.split(':').map(Number);
  const target = new Date(); target.setHours(h, m, 0, 0);
  const today = new Date().toDateString();
  if (now < target.getTime() || mainState.lastNotified === today) return;
  mainState.lastNotified = today; saveMainState();
  const due = SRS.dueSummary(data, null, now).total;
  if (!due) return;
  notify('Recall', `You have ${due} card${due === 1 ? '' : 's'} due.`, () => showWindow(true));
}

// The portable build runs from a temp folder; register the real .exe instead.
const exePath = () => process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;

function applyLoginItem() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: settings().launchAtLogin !== false, path: exePath(), args: ['--hidden'] });
}

// Windows only shows toast notifications for apps that have a Start Menu shortcut carrying
// their AppUserModelID. The installer creates one; the portable/zip builds need this.
function ensureStartMenuShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Recall.lnk');
    const op = fs.existsSync(lnk) ? 'update' : 'create';
    shell.writeShortcutLink(lnk, op, { target: exePath(), appUserModelId: APP_ID, description: 'Recall flashcards' });
  } catch (e) { console.error('Shortcut creation failed', e); }
}

function notify(title, body, onClick) {
  const fallback = () => { if (tray) tray.displayBalloon({ title, content: body, iconType: 'info' }); };
  if (!Notification.isSupported()) return fallback();
  const n = new Notification({ title, body, icon: iconPath() });
  if (onClick) n.on('click', onClick);
  n.on('failed', fallback);
  n.show();
}

// ---------- IPC ----------
ipcMain.handle('data:load', () => data);
ipcMain.handle('data:save', (_e, obj) => {
  if (!obj || !Array.isArray(obj.decks) || !Array.isArray(obj.cards)) throw new Error('Refusing to save malformed data');
  data = obj; saveData(data); return true;
});
ipcMain.handle('settings:apply', () => { applyLoginItem(); checkReminder(); return applyShortcut(); });
ipcMain.handle('notify:test', () => { notify('Recall', 'Test reminder — notifications are working.', () => showWindow(false)); return true; });
ipcMain.handle('app:info', () => ({ dataFile: dataFile(), version: app.getVersion(), platform: process.platform }));

ipcMain.handle('link:open', (_e, url) => {
  try {
    const u = new URL(String(url));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    shell.openExternal(u.toString());
    return true;
  } catch (_) { return false; }
});

ipcMain.handle('csv:open', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a CSV file to import', properties: ['openFile'],
    filters: [{ name: 'CSV / text', extensions: ['csv', 'tsv', 'txt'] }]
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const f = r.filePaths[0];
  const stat = fs.statSync(f);
  if (stat.size > 20 * 1024 * 1024) throw new Error('File is larger than 20 MB.');
  return { name: path.basename(f), text: fs.readFileSync(f, 'utf8') };
});

ipcMain.handle('csv:save', async (_e, { defaultName, text }) => {
  const safe = String(defaultName || 'deck').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120);
  const r = await dialog.showSaveDialog(win, {
    title: 'Export deck to CSV', defaultPath: path.join(app.getPath('documents'), safe + '.csv'),
    filters: [{ name: 'CSV', extensions: ['csv'] }]
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, '﻿' + text, 'utf8'); // BOM so Excel opens UTF-8 correctly
  return path.basename(r.filePath);
});

// ---------- Lifecycle ----------
app.on('second-instance', (_e, argv) => showWindow(wantsReview(argv)));

app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) e.preventDefault(); });
});

app.whenReady().then(() => {
  data = loadData();
  loadMainState();
  ensureStartMenuShortcut();
  createTray();
  const hidden = process.argv.includes('--hidden');
  if (!hidden) createWindow(wantsReview(process.argv));
  applyShortcut();
  applyLoginItem();
  notifyTimer = setInterval(checkReminder, 30 * 1000);
  setTimeout(checkReminder, 5000);
});

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); clearInterval(notifyTimer); });
app.on('window-all-closed', () => { /* stay alive in tray */ });

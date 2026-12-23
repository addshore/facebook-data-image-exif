'use strict';
const { app, BrowserWindow, dialog, ipcMain, protocol, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { SelectedFiles, within } = require('./files.cjs');

const origin = 'app://local';
const start = origin + '/index.html';
const dist = path.resolve(__dirname, '..', 'dist');
const smoke = process.argv.includes('--smoke-test');
// No updater, telemetry, or background Chromium services are needed here.
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self'; img-src 'self' blob: data:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

let mainWindow;
async function registerProtocol() {
  protocol.handle('app', async request => {
    try {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      const url = new URL(request.url);
      if (url.host !== 'local' || url.username || url.password) return new Response('Not found', { status: 404 });
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.includes('\\') || pathname.includes('\0')) return new Response('Not found', { status: 404 });
      const file = path.resolve(dist, '.' + pathname);
      if (!within(dist, file)) return new Response('Not found', { status: 404 });
      const stat = await fs.stat(file);
      if (!stat.isFile()) return new Response('Not found', { status: 404 });
      // Only immutable packaged build files are served by the local scheme.
      const mimeTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
      const headers = new Headers({ 'Content-Type': mimeTypes[path.extname(file)] || 'application/octet-stream' });
      headers.set('Content-Security-Policy', csp);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(await fs.readFile(file), { headers });
    } catch { return new Response('Not found', { status: 404 }); }
  });
}
function secureSession() {
  const local = session.defaultSession;
  local.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !(details.url.startsWith(origin + '/') || details.url.startsWith('blob:' + origin + '/') || details.url.startsWith('data:')) });
  });
  local.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  local.setPermissionCheckHandler(() => false);
}
function attachIpc() {
  const files = new SelectedFiles();
  function guarded(channel, handler) {
    ipcMain.handle('desktop:' + channel, async (event, ...args) => {
      if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || event.senderFrame.url !== start) {
        throw new Error('Invalid request origin');
      }
      return handler(...args);
    });
  }
  guarded('chooseFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { title: 'Select Facebook export folder', properties: ['openDirectory'] });
    return result.canceled ? null : files.selectSource(result.filePaths[0]);
  });
  guarded('chooseOutputFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { title: 'Select separate output folder', properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? false : files.selectOutput(result.filePaths[0]);
  });
  guarded('readFile', relative => files.readFile(relative));
  guarded('writeFile', (relative, bytes, mode, expectedSha256) => files.writeFile(relative, bytes, mode, expectedSha256));
}
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1150, height: 850, minWidth: 700, minHeight: 600, show: !smoke,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.webContents.on('will-frame-navigate', event => event.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault());
  mainWindow.webContents.on('render-process-gone', () => { if (smoke) app.exit(1); });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL(start).catch(error => { console.error(error); app.exit(1); });
  if (smoke) {
    // Smoke mode is a packaging check; no input data or network access.
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const assets = await fs.readdir(path.join(dist, 'assets'));
        const workerName = assets.find(name => /^metadata-worker-.*\.js$/.test(name));
        if (!workerName) throw new Error('Metadata module Worker missing from build');
        const loaded = await mainWindow.webContents.executeJavaScript(`
          (async () => {
            await new Promise(resolve => setTimeout(resolve, 500));
            if (!window.desktop || !document.body.textContent.trim() || typeof require !== "undefined") return false;
            const scoped = await window.desktop.readFile('not-selected.jpg').then(() => false, error => String(error).includes('File is not in your selected folder'));
            if (!scoped) return false;
            const sample = Uint8Array.from(atob("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwC2Acn7/9k="), character => character.charCodeAt(0));
            const worker = new Worker(new URL(${JSON.stringify('assets/' + workerName)}, location.href), { type: 'module' });
            const workerOK = await new Promise(resolve => {
              const timer = setTimeout(() => resolve(false), 10000);
              const finish = value => { clearTimeout(timer); resolve(value); };
              worker.onmessage = event => finish(event.data?.id === 1 && !event.data.error && event.data.bytes?.length > sample.length);
              worker.onerror = () => finish(false);
              worker.postMessage({ id: 1, bytes: sample, tags: { DateTimeOriginal: '2020:01:01 12:00:00' }, path: 'test.jpg' });
            });
            worker.terminate();
            return workerOK;
          })()
        `);
        if (!loaded) throw new Error('UI/preload did not initialize');
        const marker = process.argv.find(a => a.startsWith('--smoke-marker='));
        if (marker) await fs.writeFile(marker.slice('--smoke-marker='.length), 'ok');
        app.exit(0);
      } catch (error) { console.error(error); app.exit(1); }
    });
  }
}
app.whenReady().then(async () => {
  await registerProtocol();
  secureSession();
  attachIpc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch(error => { console.error(error); app.exit(1); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

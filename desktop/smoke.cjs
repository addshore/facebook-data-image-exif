'use strict';
// Run against electron-builder's unpacked distribution, not the source tree.
// On Linux use xvfb-run -a node desktop/smoke.cjs.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const release = path.resolve(__dirname, '..', 'release');
const folder = fs.readdirSync(release).find(name => process.platform === 'darwin'
  ? /^mac(?:-arm64|-x64)?$/.test(name)
  : name === (process.platform === 'win32' ? 'win-unpacked' : 'linux-unpacked'));
if (!folder) throw new Error('Packaged app not found');
const dir = path.join(release, folder);
const executable = process.platform === 'darwin'
  ? path.join(dir, 'Facebook Data Image EXIF.app', 'Contents', 'MacOS', 'Facebook Data Image EXIF')
  : path.join(dir, 'facebook-data-image-exif' + (process.platform === 'win32' ? '.exe' : ''));
const markerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exif-app-smoke-'));
const marker = path.join(markerDir, 'ok');
try {
  const headless = process.platform === 'linux' && process.argv.includes('--headless');
  const platformArgs = headless ? ['--ozone-platform=headless', '--headless', '--disable-gpu'] : [];
  const result = spawnSync(executable, [...platformArgs, '--smoke-test', '--smoke-marker=' + marker], {
    timeout: 45_000,
    stdio: 'inherit',
  });
  if (result.error || result.status !== 0 || !fs.existsSync(marker) || fs.readFileSync(marker, 'utf8') !== 'ok') {
    throw new Error('Packaged app smoke test failed: ' + (result.error?.message || result.status));
  }
  console.log('Packaged app started successfully');
} finally {
  fs.rmSync(markerDir, { recursive: true, force: true });
}

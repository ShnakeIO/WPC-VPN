// Custom auto-updater for WPC VPN.
//
// electron-updater won't work for unsigned macOS apps. This module hand-rolls
// the flow: fetch latest release from the GitHub API, download the matching
// DMG via Electron's `net` (which does NOT set the quarantine xattr because
// the request isn't coming from a Gatekeeper-aware browser), mount it, swap
// the .app at /Applications/WPC VPN.app in place, strip quarantine as a
// safety net, and relaunch via a detached shell script that outlives our
// process.
//
// Because we replace the .app in place at the same bundle ID and path that
// the user already approved via right-click→Open, LaunchServices keeps the
// approval and the user is NOT re-prompted by Gatekeeper.

const { app, net, shell } = require('electron');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const GITHUB_REPO = 'ShnakeIO/WPC-VPN';
const LATEST_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const APP_NAME = 'WPC VPN';
const APP_PATH_APPLICATIONS = `/Applications/${APP_NAME}.app`;

function log(send, msg) {
  if (send) send({ time: Date.now(), msg: '[updater] ' + msg });
}

function parseVersion(v) {
  const m = String(v).replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
}

function compareVersions(a, b) {
  const A = parseVersion(a), B = parseVersion(b);
  if (!A || !B) return 0;
  for (let i = 0; i < 3; i++) {
    if (A[i] !== B[i]) return A[i] > B[i] ? 1 : -1;
  }
  return 0;
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = net.request({ method: 'GET', url, redirect: 'follow' });
    req.setHeader('Accept', 'application/vnd.github+json');
    req.setHeader('User-Agent', `WPC-VPN/${app.getVersion()}`);
    let body = '';
    req.on('response', (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        return reject(new Error(`HTTP ${res.statusCode} from ${url}`));
      }
      res.on('data', (c) => { body += c.toString(); });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); }
        catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function pickAsset(release) {
  const isArm = process.arch === 'arm64';
  const assets = release.assets || [];
  // Match patterns like "WPC VPN-1.2.0-arm64.dmg" or "WPC.VPN-1.2.0.dmg"
  const armAsset = assets.find((a) => /arm64\.dmg$/i.test(a.name));
  const x64Asset = assets.find((a) => /\.dmg$/i.test(a.name) && !/arm64/i.test(a.name));
  return isArm ? (armAsset || x64Asset) : (x64Asset || armAsset);
}

async function checkForUpdate() {
  if (!app.isPackaged) return { available: false, reason: 'dev-mode' };
  const release = await fetchJson(LATEST_URL);
  const latestTag = release.tag_name;
  const current = app.getVersion();
  const cmp = compareVersions(latestTag, current);
  if (cmp <= 0) {
    return { available: false, latest: latestTag, current };
  }
  const asset = pickAsset(release);
  if (!asset) return { available: false, reason: 'no-matching-asset', latest: latestTag };
  return {
    available: true,
    latest: latestTag,
    current,
    url: asset.browser_download_url,
    size: asset.size,
    notes: release.body || '',
    name: asset.name,
  };
}

function downloadDmg(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    let received = 0;
    let total = 0;
    let cancelled = false;

    const req = net.request({ method: 'GET', url, redirect: 'follow' });
    req.setHeader('User-Agent', `WPC-VPN/${app.getVersion()}`);

    req.on('response', (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        file.close();
        fs.unlink(dest, () => {});
        return reject(new Error(`HTTP ${res.statusCode} downloading ${url}`));
      }
      total = parseInt(res.headers['content-length'] || '0', 10);
      res.on('data', (chunk) => {
        if (cancelled) return;
        file.write(chunk);
        received += chunk.length;
        if (onProgress) onProgress({ received, total });
      });
      res.on('end', () => {
        file.end(() => resolve(dest));
      });
      res.on('error', (err) => {
        cancelled = true;
        file.close();
        fs.unlink(dest, () => {});
        reject(err);
      });
    });
    req.on('error', (err) => {
      cancelled = true;
      file.close();
      fs.unlink(dest, () => {});
      reject(err);
    });
    req.end();
  });
}

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, opts, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || stdout || err.message).toString().trim()));
      resolve(stdout.toString());
    });
  });
}

async function mountDmg(dmgPath) {
  // -plist would be cleaner but parsing is heavy; this is reliable enough.
  const out = await execFileAsync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-noautoopen', dmgPath]);
  // The last whitespace-separated column on each line is the mount point.
  const lines = out.trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const cols = lines[i].split('\t').map((s) => s.trim()).filter(Boolean);
    const last = cols[cols.length - 1];
    if (last && last.startsWith('/Volumes/')) return last;
  }
  // Fallback: parse with regex
  const m = out.match(/\/Volumes\/[^\n]+/);
  if (m) return m[0].trim();
  throw new Error('Could not find DMG mount point');
}

async function detachDmg(mountPoint) {
  try { await execFileAsync('/usr/bin/hdiutil', ['detach', mountPoint, '-quiet']); } catch (_) {}
}

async function applyUpdate(dmgPath, send) {
  log(send, 'Mounting DMG…');
  const mount = await mountDmg(dmgPath);
  log(send, `Mounted at ${mount}`);

  // Find the .app inside the DMG (typically /Volumes/<name>/<APP_NAME>.app).
  let appInDmg = path.join(mount, `${APP_NAME}.app`);
  if (!fs.existsSync(appInDmg)) {
    const entries = fs.readdirSync(mount);
    const found = entries.find((e) => e.endsWith('.app'));
    if (!found) {
      await detachDmg(mount);
      throw new Error('No .app found inside DMG');
    }
    appInDmg = path.join(mount, found);
  }

  // Stage the new .app to /tmp so we can detach the DMG before the swap.
  const stageDir = path.join(os.tmpdir(), 'wpc-update-staging');
  try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(stageDir, { recursive: true });
  const stagedApp = path.join(stageDir, `${APP_NAME}.app`);

  log(send, 'Staging new app bundle…');
  await execFileAsync('/usr/bin/ditto', [appInDmg, stagedApp]);

  log(send, 'Detaching DMG…');
  await detachDmg(mount);

  // Where is the running app? Prefer /Applications, but fall back to wherever
  // the current bundle actually lives. We resolve from app.getAppPath() which
  // sits at <App>.app/Contents/Resources/app (or .asar) when packaged.
  let runningAppPath = APP_PATH_APPLICATIONS;
  try {
    let cursor = app.getAppPath();
    while (cursor && cursor !== '/' && !cursor.endsWith('.app')) {
      cursor = path.dirname(cursor);
    }
    if (cursor && cursor.endsWith('.app')) runningAppPath = cursor;
  } catch (_) {}

  log(send, `Swap target: ${runningAppPath}`);

  // Write a detached shell script that waits for our process to exit, swaps
  // the bundle, strips quarantine, deletes the staged copy and the DMG, and
  // relaunches. We can't do this in-process — we're about to terminate.
  const scriptPath = path.join(os.tmpdir(), `wpc-update-${Date.now()}.sh`);
  const myPid = process.pid;
  const script = `#!/bin/bash
set -e
# Wait for the current WPC VPN process to actually exit (max ~15s).
for i in $(seq 1 50); do
  if ! kill -0 ${myPid} 2>/dev/null; then break; fi
  sleep 0.3
done
sleep 0.5

TARGET=${shellQuote(runningAppPath)}
STAGED=${shellQuote(stagedApp)}

# Move the old bundle aside (so a failed swap is recoverable) then replace it.
BACKUP="\${TARGET}.old-$$"
if [ -d "$TARGET" ]; then
  mv "$TARGET" "$BACKUP" || true
fi

# ditto preserves extended attributes, code signatures (none here), and resource forks.
if /usr/bin/ditto "$STAGED" "$TARGET"; then
  # Strip quarantine so the new copy doesn't trigger Gatekeeper.
  /usr/bin/xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null || true
  # Success — clean up.
  rm -rf "$BACKUP" 2>/dev/null || true
  rm -rf "$(dirname "$STAGED")" 2>/dev/null || true
  rm -f ${shellQuote(dmgPath)} 2>/dev/null || true
else
  # Restore on failure.
  if [ -d "$BACKUP" ]; then
    rm -rf "$TARGET" 2>/dev/null || true
    mv "$BACKUP" "$TARGET"
  fi
fi

# Relaunch.
open "$TARGET"

# Self-delete.
rm -f "$0" 2>/dev/null || true
`;

  fs.writeFileSync(scriptPath, script, { mode: 0o755 });
  log(send, 'Launching swap script and quitting…');

  const child = spawn('/bin/bash', [scriptPath], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  // Give the shell a moment to actually start before we exit.
  await new Promise((r) => setTimeout(r, 300));

  app.quit();
}

function shellQuote(s) {
  // Single-quote and escape any embedded single quotes.
  return `'` + String(s).replace(/'/g, `'\\''`) + `'`;
}

module.exports = {
  checkForUpdate,
  downloadDmg,
  applyUpdate,
};

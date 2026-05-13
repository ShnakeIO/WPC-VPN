const { app, BrowserWindow, ipcMain, shell, dialog, net } = require('electron');
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const updater = require('./updater');

const GD_STEAM_APPID = 322170;
const QUICK_LAUNCH = {
  'geometry-dash': `steam://rungameid/${GD_STEAM_APPID}`,
  'steam': 'steam://open/main',
  'discord': 'discord://',
  'roblox': 'roblox://',
};

const WARP_CLI_CANDIDATES = [
  '/Applications/Cloudflare WARP.app/Contents/Resources/warp-cli',
  '/usr/local/bin/warp-cli',
  '/opt/homebrew/bin/warp-cli',
];
const BREW_CANDIDATES = [
  '/opt/homebrew/bin/brew',
  '/usr/local/bin/brew',
];
const WARP_MODES = ['warp', 'warp+doh'];

let mainWindow;
let pollTimer = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 520,
    height: 900,
    resizable: false,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0a0028',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
  // Auto-check for updates 4s after startup, then every 6h.
  setTimeout(() => runAutoUpdateCheck(false), 4000);
  setInterval(() => runAutoUpdateCheck(false), 6 * 60 * 60 * 1000);
});

app.on('window-all-closed', async () => {
  // Best-effort disconnect so the tunnel doesn't outlive the app.
  const cli = findWarpCli();
  if (cli) {
    try { await runCli(cli, ['disconnect'], 5000); } catch (_) {}
  }
  if (process.platform !== 'darwin') app.quit();
  else app.quit();
});

// ── Helpers ─────────────────────────────────────────────────────

function findFirstExisting(paths) {
  for (const p of paths) {
    try { if (fs.existsSync(p)) return p; } catch (_) {}
  }
  return null;
}

function findWarpCli() { return findFirstExisting(WARP_CLI_CANDIDATES); }
function findBrew()    { return findFirstExisting(BREW_CANDIDATES); }

function runCli(cli, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(cli, ['--accept-tos', ...args], { timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({
        code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
        stdout: (stdout || '').toString(),
        stderr: (stderr || '').toString(),
      });
    });
  });
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function log(msg) { send('log', { time: Date.now(), msg }); }

async function ensureBrew() {
  let brew = findBrew();
  if (brew) return brew;
  log('Homebrew not found.');

  const choice = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['Install Homebrew', 'Open install page', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: 'Homebrew is required to install Cloudflare WARP.',
    detail: 'Homebrew is the macOS package manager. Installing it requires your password (for sudo) and a few minutes.',
  });

  if (choice.response === 1) {
    shell.openExternal('https://brew.sh');
    throw new Error('Open Homebrew install page — re-launch app once installed.');
  }
  if (choice.response === 2) throw new Error('Cancelled by user.');

  // Run the official installer in Terminal so the user can authenticate.
  const script = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';
  const osa = `tell application "Terminal"\nactivate\ndo script "${script.replace(/"/g, '\\"')}"\nend tell`;

  log('Launching Terminal to install Homebrew…');
  await new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-e', osa], () => resolve());
  });

  throw new Error('Finish the Homebrew install in the Terminal window, then click Connect again.');
}

async function ensureWarp() {
  let cli = findWarpCli();
  if (cli) return cli;

  log('Cloudflare WARP not found. Installing…');
  const brew = await ensureBrew();
  log('Running: brew install --cask cloudflare-warp');

  await new Promise((resolve, reject) => {
    const child = spawn(brew, ['install', '--cask', 'cloudflare-warp'], { env: process.env });
    child.stdout.on('data', (d) => log(d.toString().trimEnd()));
    child.stderr.on('data', (d) => log(d.toString().trimEnd()));
    child.on('exit', (code) => code === 0 ? resolve() : reject(new Error('brew install failed')));
    child.on('error', reject);
  });

  // Give the app a moment to land.
  await new Promise((r) => setTimeout(r, 2000));
  cli = findWarpCli();
  if (!cli) throw new Error('WARP installed but warp-cli was not found.');
  return cli;
}

async function ensureRegistered(cli) {
  const status = await runCli(cli, ['status']);
  const text = `${status.stdout}\n${status.stderr}`.toLowerCase();
  if (text.includes('registration missing') || status.code !== 0) {
    log('Registering this Mac with Cloudflare…');
    const reg = await runCli(cli, ['registration', 'new'], 30000);
    if (reg.code !== 0) {
      throw new Error('Registration failed: ' + (reg.stderr || reg.stdout).trim());
    }
  }
}

async function setFullDeviceMode(cli) {
  for (const mode of WARP_MODES) {
    const r = await runCli(cli, ['mode', mode]);
    if (r.code === 0) {
      log(`Mode set: ${mode}`);
      return mode;
    }
  }
  throw new Error('Could not switch WARP into full-device mode.');
}

async function waitForConnect(cli, timeoutSec = 30) {
  for (let i = 0; i < timeoutSec; i++) {
    const r = await runCli(cli, ['status']);
    const text = `${r.stdout}\n${r.stderr}`.toLowerCase();
    if (text.includes('connected')) return r.stdout.trim();
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error('Timed out waiting for WARP to connect.');
}

async function getStatus() {
  const cli = findWarpCli();
  if (!cli) return { installed: false, connected: false, brewInstalled: !!findBrew() };
  const r = await runCli(cli, ['status'], 5000);
  const text = `${r.stdout}\n${r.stderr}`.toLowerCase();
  return {
    installed: true,
    connected: text.includes('connected') && !text.includes('disconnected'),
    brewInstalled: !!findBrew(),
    raw: r.stdout.trim(),
  };
}

// ── IPC ─────────────────────────────────────────────────────────

ipcMain.handle('status', async () => getStatus());

ipcMain.handle('connect', async () => {
  try {
    log('Bringing up WPC tunnel…');
    const cli = await ensureWarp();
    await ensureRegistered(cli);
    await setFullDeviceMode(cli);
    log('Connecting…');
    await runCli(cli, ['connect']);
    const summary = await waitForConnect(cli);
    log('Tunnel active.');
    startPolling();
    return { ok: true, summary };
  } catch (e) {
    log('ERROR: ' + e.message);
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('disconnect', async () => {
  try {
    const cli = findWarpCli();
    if (!cli) return { ok: true };
    await runCli(cli, ['disconnect']);
    log('Disconnected.');
    stopPolling();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('open-external', async (_e, url) => {
  shell.openExternal(url);
});

ipcMain.handle('launch', async (_e, key) => {
  const url = QUICK_LAUNCH[key];
  if (!url) return { ok: false, error: 'unknown launcher: ' + key };
  try {
    await shell.openExternal(url);
    log(`Launched ${key}`);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('trace', async () => {
  return new Promise((resolve) => {
    const req = net.request({ method: 'GET', url: 'https://www.cloudflare.com/cdn-cgi/trace' });
    let body = '';
    req.on('response', (res) => {
      res.on('data', (chunk) => { body += chunk.toString(); });
      res.on('end', () => {
        const out = {};
        body.split('\n').forEach((line) => {
          const i = line.indexOf('=');
          if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
        });
        resolve({ ok: true, data: out });
      });
    });
    req.on('error', (err) => resolve({ ok: false, error: err.message }));
    req.end();
  });
});

// ── Auto-update ─────────────────────────────────────────────────

let updateInFlight = false;
let lastUpdateInfo = null;

async function runAutoUpdateCheck(userTriggered) {
  if (updateInFlight) return;
  try {
    const info = await updater.checkForUpdate();
    if (info.available) {
      lastUpdateInfo = info;
      log(`Update available: ${info.latest} (current ${info.current})`);
      send('update-available', info);
    } else if (userTriggered) {
      send('update-none', { current: info.current, latest: info.latest });
    }
  } catch (e) {
    if (userTriggered) log('Update check failed: ' + e.message);
  }
}

ipcMain.handle('check-update', async () => {
  await runAutoUpdateCheck(true);
  return { ok: true, info: lastUpdateInfo };
});

ipcMain.handle('install-update', async () => {
  if (updateInFlight) return { ok: false, error: 'already in progress' };
  if (!lastUpdateInfo || !lastUpdateInfo.available) {
    return { ok: false, error: 'no update available' };
  }
  updateInFlight = true;
  const info = lastUpdateInfo;
  const dest = path.join(os.tmpdir(), info.name || `WPC-VPN-update-${Date.now()}.dmg`);
  try {
    log(`Downloading update ${info.latest}…`);
    send('update-progress', { received: 0, total: info.size || 0 });
    await updater.downloadDmg(info.url, dest, (p) => {
      send('update-progress', p);
    });
    log('Download complete. Applying update…');
    send('update-applying', {});
    // Before applying, gracefully disconnect WARP so the new process can take over cleanly.
    try {
      const cli = findWarpCli();
      if (cli) await runCli(cli, ['disconnect'], 5000);
    } catch (_) {}
    await updater.applyUpdate(dest, (m) => send('log', m));
    return { ok: true };
  } catch (e) {
    updateInFlight = false;
    log('Update failed: ' + e.message);
    send('update-error', { error: e.message });
    return { ok: false, error: e.message };
  }
});

function startPolling() {
  stopPolling();
  pollTimer = setInterval(async () => {
    const s = await getStatus();
    send('status-update', s);
  }, 4000);
}
function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

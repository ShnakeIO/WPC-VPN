const powerBtn   = document.getElementById('powerBtn');
const powerLabel = document.getElementById('powerLabel');
const statusPill = document.getElementById('statusPill');
const statusText = document.getElementById('statusText');
const hint       = document.getElementById('hint');
const brewVal    = document.getElementById('brewVal');
const warpVal    = document.getElementById('warpVal');
const tunVal     = document.getElementById('tunVal');
const consoleEl  = document.getElementById('console');
const setupBtn   = document.getElementById('setupBtn');
const clearBtn   = document.getElementById('clearBtn');

let connected = false;
let busy = false;
let sessionStart = null;
let traceTimer = null;

const statIp   = document.getElementById('statIp');
const statLoc  = document.getElementById('statLoc');
const statWarp = document.getElementById('statWarp');
const statColo = document.getElementById('statColo');
const sessionTime = document.getElementById('sessionTime');
const launchButtons = document.querySelectorAll('[data-key]');

function setMeter(el, text, cls) {
  el.textContent = text;
  el.classList.remove('ok', 'bad', 'warn');
  if (cls) el.classList.add(cls);
}

function setPill(state, text) {
  statusPill.classList.remove('on', 'off', 'busy');
  statusPill.classList.add(state);
  statusText.textContent = text;
}

function setPower(state) {
  powerBtn.classList.remove('on', 'off', 'busy');
  powerBtn.classList.add(state);
}

function logLine(msg, isErr = false) {
  const row = document.createElement('div');
  const ts = new Date().toLocaleTimeString([], { hour12: false });
  row.innerHTML = `<span class="ts">${ts}</span><span class="${isErr ? 'err' : ''}"></span>`;
  row.lastChild.textContent = msg;
  consoleEl.appendChild(row);
  consoleEl.scrollTop = consoleEl.scrollHeight;
}

function applyStatus(s) {
  setMeter(brewVal, s.brewInstalled ? 'READY' : 'MISSING', s.brewInstalled ? 'ok' : 'bad');
  setMeter(warpVal, s.installed ? 'READY' : 'MISSING', s.installed ? 'ok' : 'bad');
  if (s.connected) {
    setMeter(tunVal, 'ACTIVE', 'ok');
    const wasConnected = connected;
    connected = true;
    if (!wasConnected) {
      sessionStart = Date.now();
      startTraceLoop();
    }
    if (!busy) {
      setPill('on', 'TUNNEL ACTIVE');
      setPower('on');
      powerLabel.textContent = 'DISCONNECT';
      hint.textContent = 'All traffic routed through Cloudflare WARP';
    }
  } else {
    setMeter(tunVal, 'OFFLINE', 'bad');
    connected = false;
    sessionStart = null;
    stopTraceLoop();
    resetStats();
    if (!busy) {
      setPill('off', s.installed ? 'STANDBY' : 'NOT INSTALLED');
      setPower('off');
      powerLabel.textContent = 'CONNECT';
      hint.textContent = s.installed
        ? 'Tap the cube to start the tunnel'
        : 'Tap CONNECT — we’ll install everything';
    }
  }
  launchButtons.forEach((b) => { b.disabled = !connected; });
}

function resetStats() {
  statIp.textContent = '—';   statIp.className = 'v';
  statLoc.textContent = '—';  statLoc.className = 'v';
  statWarp.textContent = '—'; statWarp.className = 'v';
  statColo.textContent = '—'; statColo.className = 'v';
  sessionTime.textContent = '00:00';
}

async function refreshTrace() {
  try {
    const r = await window.wpc.trace();
    if (!r.ok || !r.data) return;
    const d = r.data;
    statIp.textContent = d.ip || '—';
    statIp.className = 'v ok';
    statLoc.textContent = d.loc || '—';
    statLoc.className = 'v ok';
    const warpOn = d.warp === 'on' || d.warp === 'plus';
    statWarp.textContent = warpOn ? 'ON' : (d.warp || 'OFF').toUpperCase();
    statWarp.className = 'v ' + (warpOn ? 'ok' : 'bad');
    statColo.textContent = d.colo || '—';
    statColo.className = 'v ok';
  } catch (_) {}
}

function startTraceLoop() {
  refreshTrace();
  if (traceTimer) clearInterval(traceTimer);
  traceTimer = setInterval(refreshTrace, 10000);
}
function stopTraceLoop() {
  if (traceTimer) { clearInterval(traceTimer); traceTimer = null; }
}

setInterval(() => {
  if (!sessionStart) return;
  const s = Math.floor((Date.now() - sessionStart) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  sessionTime.textContent = h > 0
    ? `${h}:${pad(m)}:${pad(sec)}`
    : `${pad(m)}:${pad(sec)}`;
}, 1000);

launchButtons.forEach((btn) => {
  btn.addEventListener('click', async () => {
    if (btn.disabled) return;
    const key = btn.dataset.key;
    const r = await window.wpc.launch(key);
    if (!r.ok) logLine('Launch failed: ' + r.error, true);
  });
});

async function refresh() {
  try {
    const s = await window.wpc.status();
    applyStatus(s);
  } catch (e) {
    logLine('status error: ' + e.message, true);
  }
}

async function toggle() {
  if (busy) return;
  busy = true;
  setPower('busy');
  setPill('busy', connected ? 'DISCONNECTING…' : 'CONNECTING…');
  powerLabel.textContent = connected ? 'WAIT…' : 'WAIT…';
  hint.textContent = connected ? 'Tearing down tunnel…' : 'Setting up your Mac…';

  try {
    if (connected) {
      const r = await window.wpc.disconnect();
      if (!r.ok) logLine(r.error, true);
    } else {
      const r = await window.wpc.connect();
      if (!r.ok) logLine(r.error, true);
    }
  } finally {
    busy = false;
    await refresh();
  }
}

powerBtn.addEventListener('click', toggle);
setupBtn.addEventListener('click', async () => {
  if (busy || connected) return;
  // Same as connect — main process handles brew + warp install end-to-end.
  toggle();
});
clearBtn.addEventListener('click', () => { consoleEl.innerHTML = ''; });

window.wpc.onLog((p) => logLine(p.msg, /error/i.test(p.msg)));
window.wpc.onStatus((s) => { if (!busy) applyStatus(s); });

// ── Update banner wiring ────────────────────────────────────
const updateBanner       = document.getElementById('updateBanner');
const updateText         = document.getElementById('updateText');
const updateInstallBtn   = document.getElementById('updateInstall');
const updateDismissBtn   = document.getElementById('updateDismiss');
const updateProgressWrap = document.getElementById('updateProgressWrap');
const updateBarFill      = document.getElementById('updateBarFill');
const updatePct          = document.getElementById('updatePct');
const updateCheckBtn     = document.getElementById('updateCheckBtn');

function showUpdate(info) {
  updateText.textContent = `New version ${info.latest} available (you have ${info.current})`;
  updateBanner.classList.remove('hidden');
}
function hideUpdate() { updateBanner.classList.add('hidden'); }

window.wpc.onUpdateAvailable((info) => showUpdate(info));
window.wpc.onUpdateNone((info) => {
  logLine(`You're on the latest version (${info.current}).`);
});
window.wpc.onUpdateProgress((p) => {
  updateProgressWrap.classList.remove('hidden');
  updateInstallBtn.disabled = true;
  updateInstallBtn.textContent = 'DOWNLOADING…';
  if (p.total) {
    const pct = Math.min(100, Math.floor((p.received / p.total) * 100));
    updateBarFill.style.width = pct + '%';
    updatePct.textContent = pct + '%';
  } else {
    updatePct.textContent = `${Math.floor(p.received / (1024 * 1024))} MB`;
  }
});
window.wpc.onUpdateApplying(() => {
  updateInstallBtn.textContent = 'INSTALLING…';
  updateBarFill.style.width = '100%';
  updatePct.textContent = 'Applying — relaunching shortly…';
});
window.wpc.onUpdateError((e) => {
  logLine('Update error: ' + e.error, true);
  updateInstallBtn.disabled = false;
  updateInstallBtn.textContent = 'RETRY';
});

updateInstallBtn.addEventListener('click', async () => {
  updateInstallBtn.disabled = true;
  updateInstallBtn.textContent = 'STARTING…';
  await window.wpc.installUpdate();
});
updateDismissBtn.addEventListener('click', hideUpdate);
updateCheckBtn.addEventListener('click', async () => {
  logLine('Checking for updates…');
  await window.wpc.checkUpdate();
});

refresh();
setInterval(() => { if (!busy) refresh(); }, 5000);

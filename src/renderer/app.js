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
    connected = true;
    if (!busy) {
      setPill('on', 'TUNNEL ACTIVE');
      setPower('on');
      powerLabel.textContent = 'DISCONNECT';
      hint.textContent = 'All traffic routed through Cloudflare WARP';
    }
  } else {
    setMeter(tunVal, 'OFFLINE', 'bad');
    connected = false;
    if (!busy) {
      setPill('off', s.installed ? 'STANDBY' : 'NOT INSTALLED');
      setPower('off');
      powerLabel.textContent = 'CONNECT';
      hint.textContent = s.installed
        ? 'Tap the cube to start the tunnel'
        : 'Tap CONNECT — we’ll install everything';
    }
  }
}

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

refresh();
setInterval(() => { if (!busy) refresh(); }, 5000);

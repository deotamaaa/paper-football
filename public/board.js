'use strict';

/* Board client: renders authoritative state from the server. Display only. */

const W = 1000, H = 640;
const GOAL_HALF = 80, PLAYER_W = 44, PLAYER_H = 34, PLAYER_R = 20, BALL_R = 13;
const KICK_RADIUS = 72;

const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const elQr = document.getElementById('qr');
const elCode = document.getElementById('code');
const elUrl = document.getElementById('url');
const elWatch = document.getElementById('watchUrl');
const elMasterBadge = document.getElementById('masterBadge');
const elTurn = document.getElementById('turn');
const elScoreRed = document.getElementById('scoreRed');
const elScoreBlue = document.getElementById('scoreBlue');
const elDot0 = document.getElementById('dot0');
const elDot1 = document.getElementById('dot1');
const elName0 = document.getElementById('name0');
const elName1 = document.getElementById('name1');
const joinPanel = document.getElementById('join');
const btnAgain = document.getElementById('btnAgain');
const btnSettings = document.getElementById('btnSettings');
const btnFree = document.getElementById('btnFree');
const btnStop = document.getElementById('btnStop');
const btnMatch = document.getElementById('btnMatch');
const matchMenu = document.getElementById('matchMenu');
const btnJoinToggle = document.getElementById('btnJoinToggle');
const btnHelp = document.getElementById('btnHelp');
const helpOverlay = document.getElementById('helpOverlay');
const btnHelpClose = document.getElementById('btnHelpClose');
const setSoundInput = document.getElementById('setSound');
const btnLog = document.getElementById('btnLog');
const btnClearLog = document.getElementById('btnClearLog');
const botLogPanel = document.getElementById('botLogPanel');
const botLogBody = document.getElementById('botLogBody');
const botLogHead = document.getElementById('botLogHead');
const botLogInput = document.getElementById('setBotLog');
const btnSaveSettings = document.getElementById('btnSaveSettings');
const settingsPanel = document.getElementById('settingsPanel');
const rosterEls = [document.getElementById('roster0'), document.getElementById('roster1')];

const settingInputs = {
  turnTime: document.getElementById('setTurn'),
  setupTime: document.getElementById('setSetup'),
  halfDuration: document.getElementById('setHalf'),
  halves: document.getElementById('setHalves'),
  winScore: document.getElementById('setWinScore'),
  halftimeTime: document.getElementById('setHalftime'),
  kickoffTime: document.getElementById('setKickoff'),
  pauseTime: document.getElementById('setPauseTime'),
  pauses: document.getElementById('setPauses'),
  statMin: document.getElementById('setStatMin'),
  statTotalMin: document.getElementById('setTotMin'),
  statTotalMax: document.getElementById('setTotMax'),
  maxMoves: document.getElementById('setMaxMoves'),
};
const colorInputs = [
  document.getElementById('setTeamColor0'),
  document.getElementById('setTeamColor1'),
];
const timerInputs = {
  turnTimer: document.getElementById('setTurnTimer'),
  setupTimer: document.getElementById('setSetupTimer'),
  kickoffTimer: document.getElementById('setKickoffTimer'),
  halftimeTimer: document.getElementById('setHalftimeTimer'),
  matchTimer: document.getElementById('setMatchTimer'),
  pauseTimer: document.getElementById('setPauseTimer'),
};
const modeInput = document.getElementById('setMode');
const botInputs = [0, 1, 2, 3].map(i => document.getElementById('setBot' + i));
// 1v1 uses only slots A1/B1 — A2/B2 bot selectors are disabled until 2v2
function updateBotSlotEnablement() {
  const is2v2 = !modeInput || modeInput.value === '2v2';
  [1, 3].forEach(i => { if (botInputs[i]) botInputs[i].disabled = !is2v2; });
}
if (modeInput) modeInput.addEventListener('change', updateBotSlotEnablement);
updateBotSlotEnablement();
const DURATION_KEYS = new Set(['turnTime', 'setupTime', 'halfDuration', 'halftimeTime', 'kickoffTime', 'pauseTime']);

function fmtMS(sec) {
  const s = Math.max(0, Math.round(+sec || 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function parseMS(v) {
  if (typeof v === 'number') return v;
  const m = String(v || '').trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  if (!m) return NaN;
  return (m[1] ? +m[1] : 0) * 60 + +m[2];
}

const TEAMS = [
  { color: '#e4572e', dark: '#a83a1b' },
  { color: '#3b7dd8', dark: '#24518f' },
];

let latest = null;
let lastRosterSig = null;
let ws;
let amMaster = false;
let hudForceShow = false;
let hudPeekTimer = null;
let lastLogSig = '';
let logClearedSeq = 0;
let lastLogEntries = [];
let joinVisible = true;
let lastRoomFull = false;

function connect() {
  ws = new WebSocket(`ws://${location.host}`);
  ws.onopen = () => {
    const params = new URLSearchParams(location.search);
    const pin = params.get('master') || '';
    const room = params.get('room') || '';
    ws.send(JSON.stringify({ type: 'hello', role: 'board', pin, room }));
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'hello') {
      if (m.qr) elQr.src = m.qr;
      elCode.textContent = m.roomCode;
      elUrl.textContent = m.roomUrl;
      elUrl.href = m.roomUrl;
      if (elWatch && m.boardUrl) { elWatch.textContent = m.boardUrl; elWatch.href = m.boardUrl; }
      amMaster = !!m.master;
      updateMasterUI();
    } else if (m.type === 'master') {
      amMaster = !!m.master;
      updateMasterUI();
    } else if (m.type === 'state') {
      latest = m;
      window.pfLatest = m;
      updateHud(m);
      updateSlideSound(m);
      window.dispatchEvent(new CustomEvent('pf:state', { detail: m }));
    } else if (m.type === 'sound') {
      playSound(m);
    } else if (m.type === 'camRotate') {
      window.dispatchEvent(new CustomEvent('pf:camrotate', { detail: { dx: m.dx, dy: m.dy } }));
    }
  };
  ws.onclose = () => { elTurn.textContent = 'disconnected — reconnecting…'; setTimeout(connect, 1500); };
}
connect();

// ---------------- game sounds (WebAudio synth, board speakers) ----------------
let audioCtx = null, masterGain = null, noiseBuf = null, slideGainNode = null;
let soundOn = localStorage.getItem('pf.sound') !== 'off';
let lastAudioState = null, lastAudioAt = 0, lastTickSec = -1;

function ensureAudio() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = new AC();
    masterGain = audioCtx.createGain();
    masterGain.gain.value = soundOn ? 0.55 : 0;
    masterGain.connect(audioCtx.destination);
    const len = audioCtx.sampleRate;
    noiseBuf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = audioCtx.createBufferSource();
    src.buffer = noiseBuf; src.loop = true;
    const bp = audioCtx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.8;
    slideGainNode = audioCtx.createGain();
    slideGainNode.gain.value = 0;
    src.connect(bp); bp.connect(slideGainNode); slideGainNode.connect(masterGain);
    src.start();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}
window.addEventListener('pointerdown', ensureAudio, { passive: true });
window.addEventListener('keydown', ensureAudio);

function tone(freq, dur, o = {}) {
  if (!audioCtx) return;
  const { type = 'sine', vol = 0.2, to = null, delay = 0 } = o;
  const t0 = audioCtx.currentTime + delay;
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.008);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(g); g.connect(masterGain);
  osc.start(t0); osc.stop(t0 + dur + 0.05);
}
function noiseHit(dur, vol, freq, type = 'bandpass', delay = 0, toFreq = null) {
  if (!audioCtx) return;
  const t0 = audioCtx.currentTime + delay;
  const src = audioCtx.createBufferSource();
  src.buffer = noiseBuf;
  const f = audioCtx.createBiquadFilter();
  f.type = type; f.frequency.setValueAtTime(freq, t0);
  if (toFreq) f.frequency.exponentialRampToValueAtTime(toFreq, t0 + dur);
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.008);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  src.connect(f); f.connect(g); g.connect(masterGain);
  src.start(t0); src.stop(t0 + dur + 0.05);
}
function playSound(m) {
  if (!audioCtx || !soundOn) return;
  switch (m.name) {
    case 'kick': {
      const p = (typeof m.power === 'number') ? m.power : 0.5;
      if (m.lob) {
        noiseHit(0.28, 0.25 + p * 0.3, 500, 'bandpass', 0, 1900);
        tone(300 + p * 200, 0.22, { vol: 0.12 + p * 0.15, to: 520 });
      } else if (p < 0.5) {
        noiseHit(0.07, 0.25, 900); tone(240, 0.07, { vol: 0.12 });
      } else if (p < 0.85) {
        noiseHit(0.1, 0.45, 1300); tone(150, 0.12, { vol: 0.25, to: 70 });
      } else {
        noiseHit(0.13, 0.65, 1800); tone(110, 0.2, { vol: 0.45, to: 45 });
        noiseHit(0.2, 0.2, 500, 'lowpass', 0.03);
      }
      break;
    }
    case 'goal':
      [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.22, { type: 'triangle', vol: 0.22, delay: i * 0.09 }));
      noiseHit(0.6, 0.18, 1400, 'bandpass', 0, 900);
      break;
    case 'start':
      [392, 523, 659].forEach((f, i) => tone(f, 0.16, { type: 'triangle', vol: 0.18, delay: i * 0.08 }));
      break;
    case 'whistle':
      tone(2200, 0.16, { type: 'square', vol: 0.08 });
      tone(2200, 0.22, { type: 'square', vol: 0.08, delay: 0.2 });
      break;
    case 'wall': {
      const v = Math.min(0.5, (m.speed || 200) / 900 * 0.5);
      tone(170, 0.07, { vol: v, to: 80 });
      noiseHit(0.05, v * 0.7, 700, 'lowpass');
      break;
    }
    case 'bounce': {
      const v = Math.min(0.35, (m.speed || 150) / 900 * 0.4);
      tone(130, 0.08, { vol: v, to: 70 });
      break;
    }
    case 'tackle':
      if (m.moverWon) { noiseHit(0.09, 0.4, 2400, 'highpass'); tone(620, 0.16, { vol: 0.2, to: 180 }); }
      else { tone(180, 0.18, { vol: 0.3, to: 75 }); noiseHit(0.12, 0.25, 500, 'lowpass'); }
      break;
    case 'ready':
      tone(880, 0.09, { vol: 0.12 }); tone(1175, 0.1, { vol: 0.1, delay: 0.07 });
      break;
    case 'gameover':
      [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, 0.24, { type: 'triangle', vol: 0.18, delay: i * 0.13 }));
      break;
  }
}
function updateSlideSound(s) {
  if (!audioCtx || !slideGainNode) return;
  const now = performance.now();
  if (lastAudioState && s.players && lastAudioState.players) {
    const dt = Math.max(1, now - lastAudioAt) / 1000;
    let maxV = 0;
    for (let t = 0; t < 2; t++) {
      for (let i = 0; i < s.players[t].length; i++) {
        const c = s.players[t][i], pv = lastAudioState.players[t] && lastAudioState.players[t][i];
        if (pv) maxV = Math.max(maxV, Math.hypot(c.x - pv.x, c.y - pv.y) / dt);
      }
    }
    const target = soundOn ? Math.min(1, Math.max(0, (maxV - 25) / 350)) * 0.14 : 0;
    slideGainNode.gain.setTargetAtTime(target, audioCtx.currentTime, 0.09);
  }
  lastAudioState = s; lastAudioAt = now;
  if (s.phase === 'turn' && s.turnMs > 0) {
    const sec = Math.ceil(s.turnMs / 1000);
    if (sec <= 5 && sec >= 1 && sec !== lastTickSec) { lastTickSec = sec; if (soundOn) tone(1200, 0.05, { vol: 0.08 }); }
  } else lastTickSec = -1;
}
function updateSoundBtn() { if (setSoundInput) setSoundInput.checked = soundOn; }
updateSoundBtn();
if (setSoundInput) setSoundInput.addEventListener('change', () => {
  soundOn = setSoundInput.checked;
  localStorage.setItem('pf.sound', soundOn ? 'on' : 'off');
  ensureAudio();
  if (masterGain) masterGain.gain.value = soundOn ? 0.55 : 0;
});

// ---------------- 2D / 3D view toggle ----------------
const btnView = document.getElementById('btnView');
const btnRosters = document.getElementById('btnRosters');
const btnCamera = document.getElementById('btnCamera');
const btnRotateCam = document.getElementById('btnRotateCam');
const btnViewMenu = document.getElementById('btnViewMenu');
const viewMenu = document.getElementById('viewMenu');
let viewMode = new URLSearchParams(location.search).get('view') || localStorage.getItem('pf.view') || '3d';
let cameraMode = new URLSearchParams(location.search).get('camera') || localStorage.getItem('pf.camera') || 'auto';
const CAMERA_LABELS = { auto: 'Auto', overhead: 'Overhead', orbit: 'Look' };

function setView(mode, transient) {
  viewMode = mode === '2d' ? '2d' : '3d';
  if (!transient) localStorage.setItem('pf.view', viewMode);
  document.body.classList.toggle('mode-3d', viewMode === '3d');
  btnView.textContent = viewMode === '3d' ? '2D view' : '3D view';
  window.pfView = viewMode;
  window.dispatchEvent(new CustomEvent('pf:view', { detail: viewMode }));
}
window.pfSetView = setView;
setView(viewMode, true);

function setCameraMode(mode, transient) {
  cameraMode = ['auto', 'overhead', 'orbit'].includes(mode) ? mode : 'auto';
  if (!transient) localStorage.setItem('pf.camera', cameraMode);
  if (btnCamera) btnCamera.textContent = 'Camera: ' + (CAMERA_LABELS[cameraMode] || 'Auto');
  window.pfCameraMode = cameraMode;
  window.dispatchEvent(new CustomEvent('pf:camera', { detail: cameraMode }));
}
window.pfSetCameraMode = setCameraMode;
setCameraMode(cameraMode, true);

function cycleCameraMode() {
  const order = ['auto', 'overhead', 'orbit'];
  setCameraMode(order[(order.indexOf(cameraMode) + 1) % order.length]);
}

function rotateCamera() {
  window.dispatchEvent(new CustomEvent('pf:camrotate'));
}
window.pfRotateCamera = rotateCamera;

btnView.addEventListener('click', () => setView(viewMode === '3d' ? '2d' : '3d'));
if (btnCamera) btnCamera.addEventListener('click', cycleCameraMode);
if (btnRotateCam) btnRotateCam.addEventListener('click', rotateCamera);
if (btnViewMenu && viewMenu) {
  btnViewMenu.addEventListener('click', () => {
    const open = viewMenu.style.display !== 'flex';
    viewMenu.style.display = open ? 'flex' : 'none';
    if (open) settingsPanel.style.display = 'none';
  });
  viewMenu.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { viewMenu.style.display = 'none'; }));
}
btnRosters.addEventListener('click', () => document.body.classList.toggle('rosters-hidden'));
window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'v' || e.key === 'V') setView(viewMode === '3d' ? '2d' : '3d');
  else if ((e.key === 'r' || e.key === 'R') && viewMode === '3d') document.body.classList.toggle('rosters-hidden');
  else if ((e.key === 'c' || e.key === 'C') && viewMode === '3d') cycleCameraMode();
  else if ((e.key === 't' || e.key === 'T') && viewMode === '3d') rotateCamera();
  else if (e.key === 'h' || e.key === 'H') { hudForceShow = !hudForceShow; if (latest) updateHud(latest); }
});

function updateMasterUI() {
  if (elMasterBadge) {
    elMasterBadge.textContent = amMaster ? '★ Room Master' : 'Spectator';
    elMasterBadge.className = 'badge' + (amMaster ? ' master' : '');
  }
  [btnSettings, btnFree, btnAgain, btnSaveSettings, btnStop, btnMatch].forEach(b => { if (b) b.disabled = !amMaster; });
  document.body.classList.toggle('spectator-board', !amMaster);
  if (!amMaster) { settingsPanel.style.display = 'none'; if (matchMenu) matchMenu.style.display = 'none'; }
  applyJoinVisibility();
}

// how-to-play overlay (replaces the old share-watch-link copy button;
// the watch link still lives in the QR join card)
function closeHelp() { if (helpOverlay) helpOverlay.style.display = 'none'; }
if (btnHelp) btnHelp.addEventListener('click', () => { if (helpOverlay) helpOverlay.style.display = 'flex'; });
if (btnHelpClose) btnHelpClose.addEventListener('click', closeHelp);
if (helpOverlay) helpOverlay.addEventListener('click', (e) => { if (e.target === helpOverlay) closeHelp(); });
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && helpOverlay && helpOverlay.style.display !== 'none') closeHelp();
});

// peek HUD by hovering the top edge during a live match
window.addEventListener('mousemove', (e) => {
  if (!document.body.classList.contains('match-live')) return;
  if (e.clientY < 28) {
    document.body.classList.add('hud-peek');
    clearTimeout(hudPeekTimer);
    hudPeekTimer = setTimeout(() => document.body.classList.remove('hud-peek'), 2500);
  }
});

btnAgain.addEventListener('click', () => ws.send(JSON.stringify({ type: 'reset' })));
if (btnStop) btnStop.addEventListener('click', () => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'stopMatch' })); });

function applyJoinVisibility() {
  const shown = amMaster && joinVisible && !lastRoomFull;
  joinPanel.style.display = shown ? 'flex' : 'none';
  if (btnJoinToggle) btnJoinToggle.textContent = shown ? 'Hide QR' : 'Show QR';
}
if (btnJoinToggle) btnJoinToggle.addEventListener('click', () => { joinVisible = !joinVisible; applyJoinVisibility(); });

if (btnMatch && matchMenu) {
  btnMatch.addEventListener('click', () => {
    const open = matchMenu.style.display !== 'flex';
    matchMenu.style.display = open ? 'flex' : 'none';
    if (open) settingsPanel.style.display = 'none';
  });
  matchMenu.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { matchMenu.style.display = 'none'; }));
}
if (btnFree) btnFree.addEventListener('click', () => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'freeMatch' })); });
btnSettings.addEventListener('click', () => {
  if (!amMaster) return;
  const show = settingsPanel.style.display === 'none';
  settingsPanel.style.display = show ? 'block' : 'none';
  if (show && latest && latest.settings) fillSettings(latest.settings);
  if (show) fillTeamColors(latest);
});
btnSaveSettings.addEventListener('click', () => {
  const s = {};
  for (const k in settingInputs) {
    if (DURATION_KEYS.has(k)) {
      const v = parseMS(settingInputs[k].value);
      s[k] = Number.isFinite(v) ? v : (latest && latest.settings ? latest.settings[k] : 0);
    } else {
      s[k] = +settingInputs[k].value;
    }
  }
  for (const k in timerInputs) if (timerInputs[k]) s[k] = timerInputs[k].checked;
  if (modeInput) s.mode = modeInput.value;
  s.botSlots = botInputs.map(inp => inp ? inp.value : 'human');
  s.teamColors = colorInputs.map((inp, i) => inp ? inp.value : TEAMS[i].color);
  sendSettings(s);
  settingsPanel.style.display = 'none';
});
colorInputs.forEach((inp) => {
  if (!inp) return;
  inp.addEventListener('input', () => {
    sendSettings({ teamColors: colorInputs.map((x, i) => x ? x.value : TEAMS[i].color) });
  });
});

function sendSettings(s) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'setSettings', settings: s }));
}

function fillSettings(s) {
  for (const k in settingInputs) {
    settingInputs[k].value = (DURATION_KEYS.has(k) && typeof s[k] === 'number') ? fmtMS(s[k]) : s[k];
  }
  for (const k in timerInputs) if (timerInputs[k] && typeof s[k] === 'boolean') timerInputs[k].checked = s[k];
  if (modeInput && (s.mode === '1v1' || s.mode === '2v2')) modeInput.value = s.mode;
  updateBotSlotEnablement();
  if (Array.isArray(s.botSlots)) s.botSlots.forEach((v, i) => { if (botInputs[i]) botInputs[i].value = v; });
  if (botLogInput) botLogInput.checked = logVisible;
}

function fillTeamColors(s) {
  if (!s || !Array.isArray(s.teamColors)) return;
  s.teamColors.forEach((tc, i) => {
    if (tc && tc.color && colorInputs[i]) colorInputs[i].value = tc.color;
  });
}

function isHexColor(v) { return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()); }

// Browser-console helpers, e.g. pfSetTeamColor(0, '#22aa77') / pfSetTeamColors('#22aa77', '#7755cc')
window.pfSetTeamColor = function (team, color) {
  const t = Number(team);
  if ((t !== 0 && t !== 1) || !isHexColor(color)) {
    console.warn('Usage: pfSetTeamColor(0|1, "#rrggbb")');
    return false;
  }
  const cols = TEAMS.map(x => x.color);
  cols[t] = color.trim().toLowerCase();
  TEAMS[t].color = cols[t];
  if (colorInputs[t]) colorInputs[t].value = cols[t];
  sendSettings({ teamColors: cols });
  return true;
};
window.pfSetTeamColors = function (a, b) {
  if (!isHexColor(a) || !isHexColor(b)) {
    console.warn('Usage: pfSetTeamColors("#rrggbb", "#rrggbb")');
    return false;
  }
  const cols = [a.trim().toLowerCase(), b.trim().toLowerCase()];
  cols.forEach((c, t) => {
    TEAMS[t].color = c;
    if (colorInputs[t]) colorInputs[t].value = c;
  });
  sendSettings({ teamColors: cols });
  return true;
};

function readableTextColor(hex) {
  const n = parseInt(String(hex || '').replace('#', ''), 16);
  if (Number.isNaN(n)) return '#fff';
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum > 0.62 ? '#2b2118' : '#fff';
}

function syncTeamColors(s) {
  if (!s || !Array.isArray(s.teamColors)) return;
  s.teamColors.forEach((tc, t) => {
    if (!tc || !tc.color || !TEAMS[t]) return;
    TEAMS[t].color = tc.color;
    if (tc.dark) TEAMS[t].dark = tc.dark;
    if (rosterEls[t]) rosterEls[t].style.setProperty('--c', tc.color);
  });
  elScoreRed.style.background = TEAMS[0].color;
  elScoreRed.style.color = readableTextColor(TEAMS[0].color);
  elScoreBlue.style.background = TEAMS[1].color;
  elScoreBlue.style.color = readableTextColor(TEAMS[1].color);
  elDot0.style.background = s.connected && s.connected[0] ? TEAMS[0].color : '';
  elDot1.style.background = s.connected && s.connected[1] ? TEAMS[1].color : '';
}

let logVisible = localStorage.getItem('pf.botlog') !== 'off';
if (botLogPanel) botLogPanel.style.display = logVisible ? '' : 'none';
if (botLogInput) {
  botLogInput.checked = logVisible;
  botLogInput.addEventListener('change', () => {
    logVisible = botLogInput.checked;
    localStorage.setItem('pf.botlog', logVisible ? 'on' : 'off');
    if (botLogPanel) botLogPanel.style.display = logVisible ? '' : 'none';
    lastLogSig = '';
    if (latest) renderBotLog(latest);
  });
}
// drag the log panel by its header (position saved)
if (botLogPanel && botLogHead) {
  try {
    const pos = JSON.parse(localStorage.getItem('pf.botlogpos') || 'null');
    if (pos && isFinite(pos.x) && isFinite(pos.y)) {
      botLogPanel.style.left = pos.x + 'px';
      botLogPanel.style.top = pos.y + 'px';
      botLogPanel.style.bottom = 'auto';
    }
  } catch (err) { /* ignore bad stored pos */ }
  let logDrag = null;
  botLogHead.addEventListener('pointerdown', (e) => {
    if (e.target === btnClearLog) return;
    const r = botLogPanel.getBoundingClientRect();
    logDrag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, h: r.height };
    try { botLogHead.setPointerCapture(e.pointerId); } catch (err) { /* synthetic */ }
    botLogPanel.style.left = r.left + 'px';
    botLogPanel.style.top = r.top + 'px';
    botLogPanel.style.bottom = 'auto';
    e.preventDefault();
  });
  botLogHead.addEventListener('pointermove', (e) => {
    if (!logDrag || e.pointerId !== logDrag.id) return;
    const nx = Math.max(0, Math.min(window.innerWidth - logDrag.w, e.clientX - logDrag.dx));
    const ny = Math.max(0, Math.min(window.innerHeight - logDrag.h, e.clientY - logDrag.dy));
    botLogPanel.style.left = nx + 'px';
    botLogPanel.style.top = ny + 'px';
  });
  const endLogDrag = (e) => {
    if (!logDrag || e.pointerId !== logDrag.id) return;
    logDrag = null;
    try { localStorage.setItem('pf.botlogpos', JSON.stringify({ x: botLogPanel.offsetLeft, y: botLogPanel.offsetTop })); } catch (err) { /* ignore */ }
  };
  botLogHead.addEventListener('pointerup', endLogDrag);
  botLogHead.addEventListener('pointercancel', endLogDrag);
}
if (btnClearLog) btnClearLog.addEventListener('click', () => {
  logClearedSeq = lastLogEntries.length ? lastLogEntries[lastLogEntries.length - 1].seq : logClearedSeq;
  lastLogSig = '';
  if (latest) renderBotLog(latest);
});

function renderBotLog(s) {
  if (!botLogBody || !botLogPanel) return;
  const entries = s.botLog || [];
  lastLogEntries = entries;
  if (s.phase === undefined) return;
  const vis = entries.filter(e => e.seq > logClearedSeq);
  const sig = (vis.length ? vis[vis.length - 1].seq + '/' + vis.length : '0') + '|' + (s.names || []).join('|');
  if (sig === lastLogSig) return;
  lastLogSig = sig;
  if (!vis.length) {
    botLogBody.innerHTML = '<div class="blEmpty">No bot decisions yet — set a slot to Bot in Settings.</div>';
    return;
  }
  botLogBody.innerHTML = vis.map(e => {
    const tc = (s.teamColors && s.teamColors[e.team]) || {};
    const diffCap = e.diff === 'bot' ? 'Bot' : ('Bot · ' + e.diff[0].toUpperCase() + e.diff.slice(1));
    return `<div class="blRow"><span class="blTime">${esc(e.time)}</span> <span class="blWho" style="--c:${tc.color || '#d7e0e8'}">${esc((s.names && s.names[e.team]) || '')} P${e.slot + 1} · ${esc(diffCap)}</span> — ${esc(e.text)}</div>`;
  }).join('');
  botLogBody.scrollTop = botLogBody.scrollHeight;
}

function updateHud(s) {
  syncTeamColors(s);
  colorInputs.forEach(inp => { if (inp) inp.disabled = s.phase !== 'setup'; });
  elScoreRed.textContent = `${s.names[0]} ${s.score[0]}`;
  elScoreBlue.textContent = `${s.score[1]} ${s.names[1]}`;
  const maxPt = s.maxPerTeam || (s.settings && s.settings.mode === '2v2' ? 2 : 1);
  const counts = s.remoteCount || [s.connected[0] ? 1 : 0, s.connected[1] ? 1 : 0];
  const cntTxt = t => (maxPt > 1) ? ` (${counts[t]}/${maxPt})` : '';
  elName0.textContent = s.names[0] + cntTxt(0);
  elName1.textContent = s.names[1] + cntTxt(1);

  if (btnFree) btnFree.textContent = s.freeMatch ? 'Restart free match' : 'Free match';
  if (btnStop) {
    btnStop.style.display = s.phase === 'setup' ? 'none' : '';
    btnStop.disabled = !amMaster || s.phase === 'setup';
  }
  const live = s.phase !== 'setup' && s.phase !== 'gameover' && !hudForceShow;
  document.body.classList.toggle('match-live', live);
  if (!live) document.body.classList.remove('hud-peek');

  const tStg = s.settings || {};
  const setupT = tStg.setupTimer !== false, turnT = tStg.turnTimer !== false, matchT = tStg.matchTimer !== false;
  const pauseT = tStg.pauseTimer !== false, htT = tStg.halftimeTimer !== false, kickT = tStg.kickoffTimer !== false;
  let turn;
  if (s.phase === 'setup') turn = s.stopped ? 'Match stopped — start again from the Match menu' : (s.waiting ? 'Waiting for players… · free ball — kick around!' : (setupT ? `Setup · ${Math.ceil(s.setupMs / 1000)}s` : 'Setup · timer off'));
  else if (s.phase === 'turn') turn = s.freeMatch ? `Free match · ${s.names[s.currentTeam]}'s turn` : `${matchT ? `Half ${s.half}/${s.settings.halves} · ${Math.ceil(s.halfMs / 1000)}s — ` : ''}${s.names[s.currentTeam]}'s turn${turnT ? ` · ${Math.ceil(s.turnMs / 1000)}s` : ''}`;
  else if (s.phase === 'simulate') turn = s.freeMatch ? 'Free match · ball rolling' : (matchT ? `Half ${s.half}/${s.settings.halves} · ${Math.ceil(s.halfMs / 1000)}s` : 'Ball rolling');
  else if (s.phase === 'goal') turn = 'GOAL!';
  else if (s.phase === 'paused') turn = `Paused — ${s.names[s.pausedBy]} re-strategizing${pauseT ? ` · ${Math.ceil(s.pauseMs / 1000)}s` : ''}`;
  else if (s.phase === 'halftime') {
    const hr = s.halftimeReady || [false, false];
    turn = `Half time — reposition${htT ? ` · ${Math.ceil(s.halftimeMs / 1000)}s` : ''} · ${s.names[0]} ${hr[0] ? '✓' : '…'} / ${s.names[1]} ${hr[1] ? '✓' : '…'}`;
  }
  else if (s.phase === 'kickoff') {
    const kr = s.kickoffReady || [false, false];
    turn = `Kickoff setup${kickT ? ` · ${Math.ceil(s.kickoffMs / 1000)}s` : ''} · ${s.names[s.kickoffTeam]} to kick off · tap your taker · ${s.names[0]} ${kr[0] ? '✓' : '…'} / ${s.names[1]} ${kr[1] ? '✓' : '…'}`;
  }
  else if (s.phase === 'gameover') turn = 'Full time';
  elTurn.textContent = turn;

  elDot0.className = 'dot red' + (s.connected[0] ? ' on' : '');
  elDot1.className = 'dot blue' + (s.connected[1] ? ' on' : '');

  lastRoomFull = counts[0] >= maxPt && counts[1] >= maxPt;
  applyJoinVisibility();

  renderRosters(s);
  renderBotLog(s);
}

// ---------------- roster panels ----------------
function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function starRating(st) {
  const avg = (st.power + st.speed + st.accuracy + st.toughness) / 4;
  return Math.max(1, Math.min(5, Math.round(avg / 20)));
}

function starString(n) { return '★'.repeat(n) + '☆'.repeat(5 - n); }

function statRow(label, val) {
  return `<div class="stat"><span class="sl">${label}</span><div class="sb"><div class="sf" style="width:${val}%"></div></div><span class="sv">${val}</span></div>`;
}

function renderRosters(s) {
  const sig = JSON.stringify([s.names, s.teamColors, s.users, s.phase, s.currentTeam, s.activeSlot, s.players.map(t => t.map(p => [p.name, p.stats])), s.rerollsLeft]);
  if (sig === lastRosterSig) return;
  lastRosterSig = sig;

  for (let t = 0; t < 2; t++) {
    let html = `<div class="rhead">${esc(s.names[t])}</div>`;
    const users = (s.users && s.users[t]) || [];
    html += `<div class="rusers">` + users.map(u => {
      const isActive = s.phase === 'turn' && t === s.currentTeam && u.slot === s.activeSlot;
      return `<div class="urow${u.connected ? '' : ' off'}${isActive ? ' active' : ''}"><span class="udot"></span><span class="uname">${isActive ? '▶ ' : ''}${esc(u.name || ('P' + (u.slot + 1) + ' — waiting…'))}</span></div>`;
    }).join('') + `</div>`;
    for (let i = 0; i < s.players[t].length; i++) {
      const p = s.players[t][i];
      const st = p.stats;
      const name = p.name ? esc(p.name) : 'Player ' + (i + 1);
      html += `<div class="prow">
        <div class="phead"><span class="pnum">${i + 1}</span><span class="pname">${name}</span><span class="pstar">${starString(starRating(st))}</span></div>
        <div class="stats">
          ${statRow('PWR', st.power)}
          ${statRow('SPD', st.speed)}
          ${statRow('ACC', st.accuracy)}
          ${statRow('TGH', st.toughness)}
        </div>
      </div>`;
    }
    rosterEls[t].innerHTML = html;
  }
}

// ---------------- drawing ----------------
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawBackground() {
  ctx.fillStyle = '#f4ecd8';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(120,105,80,0.10)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 0; y <= H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
}

function drawField() {
  ctx.strokeStyle = '#7a5c3e';
  ctx.lineWidth = 10;
  ctx.strokeRect(2, 2, W - 4, H - 4);
  ctx.strokeStyle = 'rgba(120,95,60,0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(W / 2, 6); ctx.lineTo(W / 2, H - 6); ctx.stroke();
  ctx.beginPath(); ctx.arc(W / 2, H / 2, 70, 0, Math.PI * 2); ctx.stroke();
}

function drawGoals() {
  const mTop = H / 2 - GOAL_HALF, mBot = H / 2 + GOAL_HALF;
  // keeper lanes: no positioning allowed here (warned/blocked on the server)
  const laneTop = mTop - 10, laneBot = mBot + 10, laneDepth = 90;
  ctx.fillStyle = 'rgba(200,50,40,0.12)';
  ctx.fillRect(0, laneTop, laneDepth, laneBot - laneTop);
  ctx.fillRect(W - laneDepth, laneTop, laneDepth, laneBot - laneTop);
  ctx.strokeStyle = 'rgba(200,50,40,0.55)';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 5]);
  ctx.beginPath(); ctx.moveTo(laneDepth, laneTop); ctx.lineTo(laneDepth, laneBot); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(W - laneDepth, laneTop); ctx.lineTo(W - laneDepth, laneBot); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(60,40,20,0.06)';
  ctx.fillRect(2, mTop, 26, mBot - mTop);
  ctx.fillRect(W - 2 - 26, mTop, 26, mBot - mTop);
  ctx.strokeStyle = 'rgba(120,95,60,0.5)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(2, mTop); ctx.lineTo(2, mBot); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(W - 2, mTop); ctx.lineTo(W - 2, mBot); ctx.stroke();
  ctx.fillStyle = '#3a2a18';
  ctx.fillRect(0, mTop - 5, 10, 10);
  ctx.fillRect(0, mBot - 5, 10, 10);
  ctx.fillRect(W - 10, mTop - 5, 10, 10);
  ctx.fillRect(W - 10, mBot - 5, 10, 10);
}

function drawBall() {
  if (!latest || (latest.phase === 'setup' && !latest.waiting)) return;
  const b = latest.ball;
  const bh = b.h || 0;
  const r = BALL_R + Math.min(bh * 0.08, 11);
  // ground shadow (lighter + offset as the ball rises)
  ctx.fillStyle = `rgba(0,0,0,${Math.max(0.04, 0.18 - bh * 0.0012)})`;
  ctx.beginPath(); ctx.arc(b.x + 3 + bh * 0.08, b.y + 4 + bh * 0.05, BALL_R, 0, Math.PI * 2); ctx.fill();
  ctx.save();
  ctx.translate(b.x, b.y - bh * 0.35);
  ctx.fillStyle = '#fbf7ee';
  ctx.strokeStyle = '#b9a98c';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.rotate(b.angle);
  ctx.strokeStyle = 'rgba(150,130,100,0.5)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(-r * 0.72, 0); ctx.lineTo(r * 0.72, 0); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, -r * 0.72); ctx.lineTo(0, r * 0.72); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 0, r * 0.5, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = 'rgba(150,130,100,0.7)';
  ctx.beginPath(); ctx.arc(r * 0.5, 0, 2.5, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawPlayer(p, color, dark, idx, holderSlots) {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.wobble);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  roundRect(-PLAYER_W / 2 + 3, -PLAYER_H / 2 + 4, PLAYER_W, PLAYER_H, 6);
  ctx.fill();
  ctx.fillStyle = color;
  roundRect(-PLAYER_W / 2, -PLAYER_H / 2, PLAYER_W, PLAYER_H, 6);
  ctx.fill();
  ctx.strokeStyle = dark;
  ctx.lineWidth = 2;
  roundRect(-PLAYER_W / 2, -PLAYER_H / 2, PLAYER_W, PLAYER_H, 6);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-PLAYER_W / 2 + 6, -PLAYER_H / 2 + 6); ctx.lineTo(PLAYER_W / 2 - 6, PLAYER_H / 2 - 6); ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 14px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(idx + 1), 0, 1);
  if (holderSlots && holderSlots.length) {
    // per-slot rings: slot 1 gold, slot 2 violet (outer second ring if both hold this player)
    holderSlots.forEach((sl, k) => {
      const off = 4 + k * 5;
      ctx.strokeStyle = sl === 0 ? '#f4c430' : '#b78bff';
      ctx.lineWidth = 4;
      roundRect(-PLAYER_W / 2 - off, -PLAYER_H / 2 - off, PLAYER_W + off * 2, PLAYER_H + off * 2, 8);
      ctx.stroke();
    });
  }
  ctx.restore();
  if (p.name) {
    ctx.fillStyle = '#3a2a18';
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(p.name, p.x, p.y - PLAYER_H / 2 - 4);
  }
}

function drawPlayers() {
  if (!latest) return;
  for (let t = 0; t < 2; t++) {
    for (let i = 0; i < latest.players[t].length; i++) {
      const selList = (latest.selectedSlots && latest.selectedSlots[t]) || [latest.selected[t]];
      let holderSlots = [];
      if (latest.phase === 'setup' || latest.phase === 'halftime' || latest.phase === 'kickoff') holderSlots = [0, 1].filter(sl => selList[sl] === i);
      else if (latest.phase === 'paused' && latest.pausedBy === t) holderSlots = [0, 1].filter(sl => selList[sl] === i);
      else if (latest.phase === 'turn' && t === latest.currentTeam) holderSlots = [0, 1].filter(sl => selList[sl] === i);
      drawPlayer(latest.players[t][i], TEAMS[t].color, TEAMS[t].dark, i, holderSlots);
    }
  }
  // active-slot tag: whose move is live, in their slot color
  if (latest.phase === 'turn' && latest.currentTeam != null && latest.activeSlot != null) {
    const t = latest.currentTeam, asl = latest.activeSlot;
    const idx = (latest.selectedSlots && latest.selectedSlots[t]) ? latest.selectedSlots[t][asl] : null;
    if (idx != null && latest.players[t] && latest.players[t][idx]) {
      const p = latest.players[t][idx];
      const uname = (latest.users && latest.users[t] && latest.users[t][asl] && latest.users[t][asl].name) || ('P' + (asl + 1));
      const label = uname + ' · P' + (asl + 1);
      ctx.font = '800 13px system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 14;
      const tx = Math.max(tw / 2 + 2, Math.min(W - tw / 2 - 2, p.x));
      const ty = Math.max(16, p.y - PLAYER_H / 2 - 34);
      ctx.fillStyle = asl === 0 ? '#f4c430' : '#b78bff';
      roundRect(tx - tw / 2, ty - 11, tw, 22, 7);
      ctx.fill();
      ctx.fillStyle = '#2b2118';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, tx, ty + 1);
    }
  }
}

function drawHints() {
  if (!latest || latest.phase !== 'turn') return;
  ctx.strokeStyle = 'rgba(120,95,60,0.28)';
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(latest.ball.x, latest.ball.y, KICK_RADIUS, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  if (latest.move) {
    ctx.strokeStyle = 'rgba(120,95,60,0.4)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(latest.move.x, latest.move.y, latest.move.r, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
  }
}

function drawAim() {
  if (!latest || !latest.aim || latest.phase !== 'turn') return;
  const a = latest.aim;
  const p = latest.players[a.team][a.player];
  const mag = Math.hypot(a.dx, a.dy) || 1;
  const dirx = a.dx / mag, diry = a.dy / mag;
  const power = a.power;
  const arrowLen = 30 + power * 180;
  const sx = p.x + dirx * (PLAYER_R + 6), sy = p.y + diry * (PLAYER_R + 6);
  const ax = p.x + dirx * (PLAYER_R + 6 + arrowLen), ay = p.y + diry * (PLAYER_R + 6 + arrowLen);
  ctx.strokeStyle = 'rgba(60,40,20,0.6)';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([7, 6]);
  ctx.beginPath(); ctx.moveTo(sx, sy);
  {
    const bl = latest.ball, bp = p;
    let dx0 = bl.x - bp.x, dy0 = bl.y - bp.y;
    const dl = Math.hypot(dx0, dy0) || 1; dx0 /= dl; dy0 /= dl;
    const st = latest.players[a.team][a.player].stats;
    const accF = 0.35 + 0.65 * (st.accuracy / 100);
    const curl = (dx0 * diry - dy0 * dirx) * power * accF;
    const mx = (sx + ax) / 2 - diry * curl * 45;
    const my = (sy + ay) / 2 + dirx * curl * 45 - (a.lob ? 30 + power * 70 : 0);
    ctx.quadraticCurveTo(mx, my, ax, ay);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(60,40,20,0.8)';
  ctx.save(); ctx.translate(ax, ay); ctx.rotate(Math.atan2(diry, dirx));
  ctx.beginPath(); ctx.moveTo(8, 0); ctx.lineTo(-4, 6); ctx.lineTo(-4, -6); ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#5b4528';
  ctx.font = 'bold 14px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText((a.lob ? 'LOB ' : '') + Math.round(power * 100) + '%', ax, ay - 12);
}

function draw() {
  if (viewMode === '3d') { requestAnimationFrame(draw); return; }
  drawBackground();
  drawField();
  drawGoals();
  drawHints();
  drawBall();
  drawPlayers();
  drawAim();
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);

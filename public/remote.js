'use strict';

/* Remote client: dual-joystick controller + mini field mirror. */

const elConn = document.getElementById('conn');
const elScore = document.getElementById('score');
const elHalf = document.getElementById('half');
const elTurn = document.getElementById('turn');
const elTimer = document.getElementById('timer');
const elTimerBar = document.getElementById('timerBar');
const elMsg = document.getElementById('msg');
const nameInput = document.getElementById('nameInput');
const playerNameWrap = document.getElementById('playerNameWrap');
const playerNameInput = document.getElementById('playerNameInput');
const playerNameLabel = document.getElementById('playerNameLabel');
const mirror = document.getElementById('mirror');
const mctx = mirror.getContext('2d');
const joyMove = document.getElementById('joyMove');
const knobMove = document.getElementById('knobMove');
const joyShoot = document.getElementById('joyShoot');
const knobShoot = document.getElementById('knobShoot');
const btnPause = document.getElementById('btnPause');
const btnResume = document.getElementById('btnResume');
const btnCancel = document.getElementById('btnCancel');
const btnSkip = document.getElementById('btnSkip');
const btnReady = document.getElementById('btnReady');
const btnReroll = document.getElementById('btnReroll');
const pbtns = Array.from(document.querySelectorAll('.pbtn'));

const MW = 1000, MH = 640;

let team = 0;
let otherName = 'Blue';
let curSelected = 0;
let ws;

function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

// ---- orientation / landscape layout ----
const mq = window.matchMedia('(orientation: landscape)');

// reserved zones in landscape (must match remote.html CSS)
const HUD_H = 54;      // top strip height
const BOT_H = 60;      // bottom action band height
const JOY_COL = 138;   // side column width for each joystick

function layoutMirror() {
  const landscape = mq.matches;
  document.body.classList.toggle('landscape', landscape);

  if (!landscape) {
    mirror.style.position = '';
    mirror.style.left = '';
    mirror.style.top = '';
    mirror.style.width = '';
    mirror.style.height = '';
    return;
  }

  const w = window.innerWidth;
  const h = window.innerHeight;
  const namingActive = playerNameWrap.classList.contains('naming');
  const botH = namingActive ? 110 : BOT_H;
  const availW = Math.max(160, w - 2 * JOY_COL);
  const availH = Math.max(100, h - HUD_H - botH);
  const aspect = MW / MH;

  let cw = availW;
  let ch = cw / aspect;
  if (ch > availH) { ch = availH; cw = ch * aspect; }

  const left = JOY_COL + (availW - cw) / 2;
  const top = HUD_H + (availH - ch) / 2;

  mirror.style.position = 'fixed';
  mirror.style.left = left + 'px';
  mirror.style.top = top + 'px';
  mirror.style.width = cw + 'px';
  mirror.style.height = ch + 'px';
}

if (mq.addEventListener) mq.addEventListener('change', layoutMirror);
window.addEventListener('resize', layoutMirror);
window.addEventListener('orientationchange', () => setTimeout(layoutMirror, 150));
layoutMirror();

function connect() {
  ws = new WebSocket(`ws://${location.host}`);
  ws.onopen = () => {
    const room = new URLSearchParams(location.search).get('room');
    send({ type: 'hello', role: 'remote', room });
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'welcome') {
      team = m.team;
      otherName = team === 0 ? 'Blue' : 'Red';
      document.body.classList.remove('team0', 'team1');
      document.body.classList.add('team' + team);
      elConn.textContent = `Connected as ${m.name}`;
      elConn.style.color = m.color;
      if (!nameInput.dataset.touched) nameInput.value = m.name;
    } else if (m.type === 'reject') {
      elConn.textContent = 'Room full';
    } else if (m.type === 'status') {
      onStatus(m);
    } else if (m.type === 'state') {
      drawMirror(m);
    }
  };
  ws.onclose = () => {
    elConn.textContent = 'Disconnected — reconnecting…';
    setTimeout(connect, 1500);
  };
}
connect();

// ---------------- mini mirror ----------------
function drawMirror(s) {
  mctx.clearRect(0, 0, MW, MH);
  mctx.fillStyle = '#e9dfc7';
  mctx.fillRect(0, 0, MW, MH);
  mctx.strokeStyle = '#6b4f33';
  mctx.lineWidth = 12;
  mctx.strokeRect(2, 2, MW - 4, MH - 4);
  mctx.strokeStyle = 'rgba(100,80,50,0.4)';
  mctx.lineWidth = 2;
  mctx.beginPath(); mctx.moveTo(MW / 2, 6); mctx.lineTo(MW / 2, MH - 6); mctx.stroke();

  const mT = MH / 2 - 80, mB = MH / 2 + 80;
  mctx.fillStyle = '#2c1f12';
  mctx.fillRect(0, mT - 6, 12, 12);
  mctx.fillRect(0, mB - 6, 12, 12);
  mctx.fillRect(MW - 12, mT - 6, 12, 12);
  mctx.fillRect(MW - 12, mB - 6, 12, 12);

  const cols = [['#e4572e', '#a83a1b'], ['#3b7dd8', '#24518f']];
  for (let t = 0; t < 2; t++) {
    for (let i = 0; i < s.players[t].length; i++) {
      const p = s.players[t][i];
      const sel = (s.phase === 'turn' && t === s.currentTeam && s.selected[t] === i) ||
                  (s.phase === 'setup' && s.selected[t] === i);
      mctx.fillStyle = cols[t][0];
      mctx.fillRect(p.x - 7, p.y - 5, 14, 10);
      if (sel) {
        mctx.strokeStyle = '#f4c430';
        mctx.lineWidth = 3;
        mctx.strokeRect(p.x - 9, p.y - 7, 18, 14);
      }
    }
  }

  if (s.phase !== 'setup') {
    mctx.fillStyle = '#fbf7ee';
    mctx.strokeStyle = '#8a7a5c';
    mctx.lineWidth = 1.5;
    mctx.beginPath(); mctx.arc(s.ball.x, s.ball.y, 9, 0, Math.PI * 2); mctx.fill(); mctx.stroke();
  }

  if (s.aim && s.phase === 'turn') {
    const a = s.aim;
    const p = s.players[a.team][a.player];
    const mag = Math.hypot(a.dx, a.dy) || 1;
    const ex = p.x + (a.dx / mag) * 55, ey = p.y + (a.dy / mag) * 55;
    mctx.strokeStyle = 'rgba(60,40,20,0.7)';
    mctx.lineWidth = 2;
    mctx.setLineDash([4, 3]);
    mctx.beginPath(); mctx.moveTo(p.x, p.y); mctx.lineTo(ex, ey); mctx.stroke();
    mctx.setLineDash([]);
  }
}

// ---------------- status ----------------
function onStatus(s) {
  otherName = s.names[1 - team];
  elScore.textContent = `${s.names[0]} ${s.score[0]} – ${s.score[1]} ${s.names[1]}`;

  const inTurn = s.phase === 'turn' && s.yourTurn;
  const inSetup = s.phase === 'setup';
  const inPause = s.paused;                       // this team is pausing
  const inHalftime = s.phase === 'halftime';

  if (s.selected != null) curSelected = s.selected;

  // phase label
  let phaseLabel = '';
  if (s.phase === 'turn' || s.phase === 'simulate') phaseLabel = `Half ${s.half} · ${Math.ceil(s.halfMs / 1000)}s`;
  else if (s.phase === 'paused') phaseLabel = 'Paused';
  else if (s.phase === 'halftime') phaseLabel = 'Half time — reposition';
  else if (s.phase === 'goal') phaseLabel = 'GOAL!';
  else if (s.phase === 'gameover') phaseLabel = 'Full time';
  elHalf.textContent = phaseLabel;

  // turn text + timer
  let turnText;
  let rem = 0, total = 1, showTimer = false;
  if (s.phase === 'setup') {
    turnText = s.waiting ? 'Waiting for players…' : `Setup${s.ready ? ' · ready ✓' : ''}`;
    if (!s.waiting) { rem = s.setupMs; total = s.setupTotal; showTimer = true; }
  } else if (s.phase === 'turn') {
    turnText = (s.yourTurn ? 'YOUR TURN' : `${otherName}'s turn`);
    if (s.yourTurn) turnText += ` · ${s.movesLeft} move${s.movesLeft === 1 ? '' : 's'}`;
    rem = s.turnMs; total = s.turnTotal; showTimer = true;
  } else if (s.phase === 'paused') {
    turnText = s.paused ? 'Your pause — reposition' : `${otherName} paused`;
    rem = s.pauseMs; total = s.pauseTotal; showTimer = true;
  } else if (s.phase === 'halftime') {
    turnText = 'Reposition (60s)';
    rem = s.halftimeMs; total = s.halftimeMs + 1; showTimer = true;
  } else if (s.phase === 'simulate') {
    turnText = '…';
  } else if (s.phase === 'goal') {
    turnText = 'GOAL!';
  } else if (s.phase === 'gameover') {
    turnText = 'Full time';
  }
  elTurn.textContent = turnText;

  if (showTimer) {
    elTimer.textContent = Math.ceil(rem / 1000) + 's';
    elTimerBar.style.width = (100 * Math.max(0, rem) / total).toFixed(1) + '%';
  } else {
    elTimer.textContent = '—';
    elTimerBar.style.width = '0%';
  }

  document.body.classList.toggle('yourturn', inTurn);

  pbtns.forEach(b => {
    b.classList.toggle('sel', +b.dataset.n === s.selected);
    b.disabled = !(inTurn || inSetup || inPause || inHalftime);
  });

  // buttons
  btnPause.style.display = inTurn ? '' : 'none';
  btnPause.disabled = !inTurn || s.pausesLeft <= 0;
  btnPause.textContent = 'Pause (' + s.pausesLeft + ')';
  btnResume.style.display = inPause ? '' : 'none';
  btnCancel.style.display = inTurn ? '' : 'none';
  btnSkip.style.display = inTurn ? '' : 'none';
  btnReady.style.display = inSetup ? '' : 'none';
  btnReroll.style.display = inSetup ? '' : 'none';
  btnReady.disabled = s.ready;
  btnReroll.disabled = s.rerollsLeft <= 0;
  btnReroll.textContent = 'Re-roll (' + s.rerollsLeft + ')';

  // joysticks
  const moveActive = inTurn || inSetup || inPause || inHalftime;
  joyMove.classList.toggle('disabled', !moveActive);
  const shootActive = inTurn && s.inRange && !s.kicked;
  joyShoot.classList.toggle('disabled', !shootActive);

  // per-player naming (setup only)
  const showNaming = inSetup;
  if (playerNameWrap.classList.contains('naming') !== showNaming) {
    playerNameWrap.classList.toggle('naming', showNaming);
    playerNameWrap.style.display = showNaming ? 'flex' : 'none';
    layoutMirror();
  }
  if (showNaming) {
    playerNameLabel.textContent = 'Player ' + (curSelected + 1);
    const curName = (s.playerNames && s.playerNames[curSelected]) || '';
    if (document.activeElement !== playerNameInput) playerNameInput.value = curName;
  }

  elMsg.textContent = s.message || '';
}

// ---- team name ----
nameInput.addEventListener('change', () => { nameInput.dataset.touched = '1'; send({ type: 'name', name: nameInput.value }); });
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { nameInput.blur(); nameInput.dataset.touched = '1'; send({ type: 'name', name: nameInput.value }); } });

// ---- player name ----
playerNameInput.addEventListener('change', () => send({ type: 'playerName', n: curSelected, name: playerNameInput.value }));
playerNameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { playerNameInput.blur(); send({ type: 'playerName', n: curSelected, name: playerNameInput.value }); } });

// ---- buttons ----
pbtns.forEach(b => b.addEventListener('click', () => send({ type: 'select', n: +b.dataset.n })));
btnPause.addEventListener('click', () => send({ type: 'pause' }));
btnResume.addEventListener('click', () => send({ type: 'resume' }));
btnCancel.addEventListener('click', () => send({ type: 'cancel' }));
btnSkip.addEventListener('click', () => send({ type: 'skip' }));
btnReady.addEventListener('click', () => send({ type: 'ready' }));
btnReroll.addEventListener('click', () => send({ type: 'reroll' }));

// ---- joysticks ----
function joyVector(joyEl, e) {
  const r = joyEl.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  let dx = e.clientX - cx, dy = e.clientY - cy;
  const R = r.width / 2 - 6;
  const d = Math.hypot(dx, dy);
  if (d > R) { dx *= R / d; dy *= R / d; }
  return { dx: dx / R, dy: dy / R, px: dx, py: dy };
}

function makeJoystick(joyEl, knobEl, onDown, onDrag, onUp) {
  let id = null;
  joyEl.addEventListener('pointerdown', (e) => {
    joyEl.setPointerCapture(e.pointerId);
    id = e.pointerId;
    onDown(e);
  });
  joyEl.addEventListener('pointermove', (e) => { if (e.pointerId === id) onDrag(e); });
  function end(e) {
    if (e.pointerId !== id) return;
    id = null;
    knobEl.style.transform = 'translate(-50%, -50%)';
    onUp();
  }
  joyEl.addEventListener('pointerup', end);
  joyEl.addEventListener('pointercancel', end);
}

makeJoystick(joyMove, knobMove,
  (e) => { send({ type: 'joyStart' }); moveDrag(e); },
  moveDrag,
  () => send({ type: 'joyRelease' })
);
makeJoystick(joyShoot, knobShoot,
  (e) => shootDrag(e),
  shootDrag,
  () => send({ type: 'aimRelease' })
);

function moveDrag(e) {
  const v = joyVector(joyMove, e);
  knobMove.style.transform = `translate(calc(-50% + ${v.px}px), calc(-50% + ${v.py}px))`;
  send({ type: 'joy', dx: v.dx, dy: v.dy });
}
function shootDrag(e) {
  const v = joyVector(joyShoot, e);
  knobShoot.style.transform = `translate(calc(-50% + ${v.px}px), calc(-50% + ${v.py}px))`;
  send({ type: 'aim', dx: v.dx, dy: v.dy });
}

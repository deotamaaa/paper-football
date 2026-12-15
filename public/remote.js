'use strict';

/* Remote client: minimal controller. Sends inputs, shows status + timer. */

const elConn = document.getElementById('conn');
const elScore = document.getElementById('score');
const elTurn = document.getElementById('turn');
const elTimer = document.getElementById('timer');
const elTimerBar = document.getElementById('timerBar');
const elMsg = document.getElementById('msg');
const nameInput = document.getElementById('nameInput');
const playerNameWrap = document.getElementById('playerNameWrap');
const playerNameInput = document.getElementById('playerNameInput');
const playerNameLabel = document.getElementById('playerNameLabel');
const joy = document.getElementById('joy');
const knob = document.getElementById('knob');
const btnMove = document.getElementById('btnMove');
const btnKick = document.getElementById('btnKick');
const btnCancel = document.getElementById('btnCancel');
const btnSkip = document.getElementById('btnSkip');
const btnReady = document.getElementById('btnReady');
const btnReroll = document.getElementById('btnReroll');
const pbtns = Array.from(document.querySelectorAll('.pbtn'));

let team = 0;          // assigned by server
let myName = 'Red';
let otherName = 'Blue';
let curMode = null;    // local echo of move/kick mode for toggle
let curSelected = 0;   // currently selected player index (this team)
let ws;

const R = 56;          // joystick max travel (px)

function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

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
      myName = m.name;
      otherName = team === 0 ? 'Blue' : 'Red';
      document.body.className = 'team' + team;
      elConn.textContent = `Connected as ${m.name}`;
      elConn.style.color = m.color;
      if (!nameInput.dataset.touched) nameInput.value = m.name;
    } else if (m.type === 'reject') {
      elConn.textContent = 'Room full';
    } else if (m.type === 'status') {
      onStatus(m);
    }
  };
  ws.onclose = () => {
    elConn.textContent = 'Disconnected — reconnecting…';
    setTimeout(connect, 1500);
  };
}
connect();

function onStatus(s) {
  myName = s.names[team];
  otherName = s.names[1 - team];

  elScore.textContent = `${s.names[0]} ${s.score[0]} – ${s.score[1]} ${s.names[1]}`;

  const inTurn = s.phase === 'turn' && s.yourTurn;
  const inSetup = s.phase === 'setup';

  if (s.selected != null) curSelected = s.selected;

  let turnText;
  let rem = 0, total = 1, showTimer = false;
  if (s.phase === 'setup') {
    if (s.waiting) {
      turnText = 'Waiting for players…';
      showTimer = false;
    } else {
      turnText = `Setup${s.ready ? ' · ready ✓' : ''}`;
      rem = s.setupMs; total = s.setupTotal; showTimer = true;
    }
  } else if (s.phase === 'turn') {
    turnText = (s.yourTurn ? 'YOUR TURN' : `${otherName}'s turn`);
    if (s.yourTurn) turnText += ` · ${s.movesLeft} move${s.movesLeft === 1 ? '' : 's'}`;
    rem = s.turnMs; total = s.turnTotal; showTimer = true;
  } else if (s.phase === 'simulate') {
    turnText = '…';
  } else if (s.phase === 'goal') {
    turnText = 'GOAL!';
  } else if (s.phase === 'gameover') {
    turnText = 'Game over';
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
    b.disabled = !(inTurn || inSetup);
  });

  btnMove.style.display = inTurn ? '' : 'none';
  btnKick.style.display = inTurn ? '' : 'none';
  btnCancel.style.display = inTurn ? '' : 'none';
  btnSkip.style.display = inTurn ? '' : 'none';
  btnReady.style.display = inSetup ? '' : 'none';
  btnReroll.style.display = inSetup ? '' : 'none';

  const canMoveSel = inTurn && s.movesLeft > 0 && s.selected != null && !s.movedPlayers.includes(s.selected);
  btnMove.disabled = !canMoveSel;
  btnKick.disabled = !inTurn || s.kicked || !s.inRange;
  btnCancel.disabled = !inTurn;
  btnSkip.disabled = !inTurn;
  btnReady.disabled = s.ready;
  btnReroll.disabled = s.rerollsLeft <= 0;
  btnReroll.textContent = 'Re-roll (' + s.rerollsLeft + ')';

  if (!inTurn) curMode = null;
  updateModeButtons();

  if (inSetup) {
    playerNameWrap.style.display = 'flex';
    playerNameLabel.textContent = 'Player ' + (curSelected + 1);
    const curName = (s.playerNames && s.playerNames[curSelected]) || '';
    if (document.activeElement !== playerNameInput) playerNameInput.value = curName;
  } else {
    playerNameWrap.style.display = 'none';
  }

  elMsg.textContent = s.message || '';
}

function updateModeButtons() {
  btnMove.classList.toggle('active', curMode === 'move');
  btnKick.classList.toggle('active', curMode === 'kick');
}

function toggleMode(m) {
  curMode = (curMode === m) ? null : m;
  send({ type: 'mode', mode: curMode });
  updateModeButtons();
}

// ---- team name input ----
nameInput.addEventListener('change', () => {
  nameInput.dataset.touched = '1';
  send({ type: 'name', name: nameInput.value });
});
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { nameInput.blur(); nameInput.dataset.touched = '1'; send({ type: 'name', name: nameInput.value }); }
});

// ---- per-player name input ----
playerNameInput.addEventListener('change', () => {
  send({ type: 'playerName', n: curSelected, name: playerNameInput.value });
});
playerNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { playerNameInput.blur(); send({ type: 'playerName', n: curSelected, name: playerNameInput.value }); }
});

// ---- buttons ----
pbtns.forEach(b => b.addEventListener('click', () => {
  send({ type: 'select', n: +b.dataset.n });
  curMode = null;
  updateModeButtons();
}));
btnMove.addEventListener('click', () => toggleMode('move'));
btnKick.addEventListener('click', () => toggleMode('kick'));
btnCancel.addEventListener('click', () => { send({ type: 'cancel' }); curMode = null; updateModeButtons(); });
btnSkip.addEventListener('click', () => { send({ type: 'skip' }); curMode = null; });
btnReady.addEventListener('click', () => send({ type: 'ready' }));
btnReroll.addEventListener('click', () => send({ type: 'reroll' }));

// ---- joystick ----
let joyId = null;

function updateJoy(e) {
  const r = joy.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  let dx = e.clientX - cx, dy = e.clientY - cy;
  const d = Math.hypot(dx, dy);
  if (d > R) { dx *= R / d; dy *= R / d; }
  knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  send({ type: 'joy', dx: dx / R, dy: dy / R });
}

joy.addEventListener('pointerdown', (e) => {
  joy.setPointerCapture(e.pointerId);
  joyId = e.pointerId;
  updateJoy(e);
});
joy.addEventListener('pointermove', (e) => { if (e.pointerId === joyId) updateJoy(e); });
function endJoy(e) {
  if (e.pointerId !== joyId) return;
  joyId = null;
  knob.style.transform = 'translate(-50%, -50%)';
  send({ type: 'joyRelease' });
  curMode = null;
  updateModeButtons();
}
joy.addEventListener('pointerup', endJoy);
joy.addEventListener('pointercancel', endJoy);

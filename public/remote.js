'use strict';

/* Remote client: dual-joystick controller + mini field mirror. */

const elConn = document.getElementById('conn');
const elScore = document.getElementById('score');
const elHalf = document.getElementById('half');
const elTurn = document.getElementById('turn');
const elTimer = document.getElementById('timer');
const elTimerBar = document.getElementById('timerBar');
const elMsg = document.getElementById('msg');
const elSlotChip = document.getElementById('slotChip');
const btnSquad = document.getElementById('btnSquad');
const waitOverlay = document.getElementById('waitOverlay');
const waitText = document.getElementById('waitText');
const nameInput = document.getElementById('nameInput');
const nameInputLand = document.getElementById('nameInputLand');
const userNameInput = document.getElementById('userNameInput');
const userNameLand = document.getElementById('userNameLand');
const teamColorInput = document.getElementById('teamColorInput');
const teamColorWrap = document.getElementById('teamColorWrap');
const playerNameWrap = document.getElementById('playerNameWrap');
const playerNameInput = document.getElementById('playerNameInput');
const playerNameLabel = document.getElementById('playerNameLabel');
const mirror = document.getElementById('mirror');
const playerListEl = document.getElementById('playerList');
const playerListBody = document.getElementById('playerListBody');
const mctx = mirror.getContext('2d');
const joyMove = document.getElementById('joyMove');
const knobMove = document.getElementById('knobMove');
const btnLand = document.getElementById('btnLand');
const btnLob = document.getElementById('btnLob');
const btnPause = document.getElementById('btnPause');
const btnResume = document.getElementById('btnResume');
const btnCancel = document.getElementById('btnCancel');
const btnSkip = document.getElementById('btnSkip');
const btnReady = document.getElementById('btnReady');
const btnReroll = document.getElementById('btnReroll');
const btnFree = document.getElementById('btnFree');
const btnStopPhone = document.getElementById('btnStopPhone');
const btnUndo = document.getElementById('btnUndo');
const btnEndTurn = document.getElementById('btnEndTurn');
const cancelZone = document.getElementById('cancelZone');
const pbtns = Array.from(document.querySelectorAll('.pbtn'));

const MW = 1000, MH = 640;

let team = 0;
let mySlot = 0;
let otherName = 'Team B';
let nameTouched = false;
let userNameTouched = false;

function syncUserInputs(name) {
  [userNameInput, userNameLand].forEach(inp => {
    if (inp && document.activeElement !== inp) inp.value = name;
  });
}

function syncNameInputs(name) {
  [nameInput, nameInputLand].forEach(inp => {
    if (inp && document.activeElement !== inp) inp.value = name;
  });
}
let curSelected = 0;
let prevMySlotTurn = false;
let msgFlashTimer = null;
let ws;

function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

// ---- orientation / landscape layout ----
const mq = window.matchMedia('(orientation: landscape)');

// reserved zones in landscape (must match remote.html CSS)
const HUD_H = 68;      // two-tier top strip height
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
      mySlot = m.slot || 0;
      otherName = team === 0 ? 'Team B' : 'Team A';
      document.body.classList.remove('team0', 'team1');
      document.body.classList.add('team' + team);
      if (m.color) {
        document.body.style.setProperty('--accent', m.color);
        if (teamColorInput) teamColorInput.value = m.color;
      }
      elConn.textContent = `Connected as ${m.name}${m.maxPerTeam > 1 ? ' · P' + ((m.slot || 0) + 1) : ''}`;
      elConn.style.color = m.color;
      if (!nameTouched) syncNameInputs(m.name);
      if (!userNameTouched && m.userName) syncUserInputs(m.userName);
    } else if (m.type === 'reject') {
      elConn.textContent = m.reason || 'Room full';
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

// ---------------- player list (right side, during match) ----------------
// hidden by default; the Squad pill toggles it (choice remembered per device)
let squadOpen = false;
try { squadOpen = localStorage.getItem('pf.squadOpen') === '1'; } catch {}
function applySquad() {
  document.body.classList.toggle('squad-open', squadOpen);
  if (btnSquad) btnSquad.classList.toggle('open', squadOpen);
}
if (btnSquad) btnSquad.addEventListener('click', () => {
  squadOpen = !squadOpen;
  try { localStorage.setItem('pf.squadOpen', squadOpen ? '1' : '0'); } catch {}
  applySquad();
});
applySquad();
let lastListSig = '';
function escHtml(v) {
  return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function starStr(st) {
  const avg = (st.power + st.speed + st.accuracy + st.toughness) / 4;
  const n = Math.max(1, Math.min(5, Math.round(avg / 20)));
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}
function renderPlayerList(s) {
  if (!playerListEl || !playerListBody) return;
  if (s.phase === 'setup') { lastListSig = ''; return; } // visibility via body.squad-open / .in-setup
  const sig = JSON.stringify([s.names[team], s.teamColors && s.teamColors[team], s.users && s.users[team],
    s.selectedSlots && s.selectedSlots[team], s.players[team].map(p => [p.name, p.stats])]);
  if (sig === lastListSig) return;
  lastListSig = sig;
  let html = '';
  for (let t = team; t <= team; t++) {
    const tc = (s.teamColors && s.teamColors[t]) || {};
    const color = tc.color || '#888888';
    html += `<div class="plTeam" style="--c:${color}">${escHtml(s.names[t])}</div>`;
    const users = (s.users && s.users[t]) || [];
    if (users.length) {
      html += `<div class="plUsers">${users.map(u => escHtml(u.name || ('P' + (u.slot + 1)))).join(' · ')}</div>`;
    }
    const ownSel = (s.selectedSlots && s.selectedSlots[t] && s.selectedSlots[t][mySlot] != null)
      ? s.selectedSlots[t][mySlot]
      : (s.selected ? s.selected[t] : curSelected);
    s.players[t].forEach((p, i) => {
      const nm = p.name || ('P' + (i + 1));
      const st = p.stats;
      html += `<div class="plRow${i === ownSel ? ' sel' : ''}" style="--c:${color}">`
        + `<span class="plDot"></span><span class="plName">${i + 1}. ${escHtml(nm)}</span>`
        + `<span class="plStar">${starStr(st)}</span></div>`
        + `<div class="plStats">PWR ${st.power} · SPD ${st.speed} · ACC ${st.accuracy} · TGH ${st.toughness}</div>`;
    });
  }
  playerListBody.innerHTML = html;
}

// ---------------- mini mirror ----------------
function drawMirror(s) {
  renderPlayerList(s);
  mctx.clearRect(0, 0, MW, MH);
  mctx.fillStyle = '#e9dfc7';
  mctx.fillRect(0, 0, MW, MH);
  mctx.strokeStyle = '#6b4f33';
  mctx.lineWidth = 12;
  mctx.strokeRect(2, 2, MW - 4, MH - 4);
  mctx.strokeStyle = 'rgba(100,80,50,0.4)';
  mctx.lineWidth = 2;
  mctx.beginPath(); mctx.moveTo(MW / 2, 6); mctx.lineTo(MW / 2, MH - 6); mctx.stroke();

  // keeper lanes (no positioning allowed)
  mctx.fillStyle = 'rgba(200,50,40,0.16)';
  mctx.fillRect(0, MH / 2 - 90, 90, 180);
  mctx.fillRect(MW - 90, MH / 2 - 90, 90, 180);

  const mT = MH / 2 - 80, mB = MH / 2 + 80;
  mctx.fillStyle = '#2c1f12';
  mctx.fillRect(0, mT - 6, 12, 12);
  mctx.fillRect(0, mB - 6, 12, 12);
  mctx.fillRect(MW - 12, mT - 6, 12, 12);
  mctx.fillRect(MW - 12, mB - 6, 12, 12);

  const cols = (Array.isArray(s.teamColors) && s.teamColors.length >= 2)
    ? s.teamColors.map(tc => [tc.color || '#999999', tc.dark || tc.color || '#666666'])
    : [['#e4572e', '#a83a1b'], ['#3b7dd8', '#24518f']];
  mctx.font = '700 19px system-ui, sans-serif';
  mctx.textAlign = 'center';
  mctx.textBaseline = 'middle';
  for (let t = 0; t < 2; t++) {
    for (let i = 0; i < s.players[t].length; i++) {
      const p = s.players[t][i];
      const selList = (s.selectedSlots && s.selectedSlots[t]) || [s.selected[t]];
      const sel = (s.phase === 'turn' && t === s.currentTeam && selList.includes(i)) ||
                  (s.phase === 'setup' && selList.includes(i)) ||
                  (s.phase === 'halftime' && selList.includes(i)) ||
                  (s.phase === 'kickoff' && selList.includes(i));
      const label = p.name ? p.name : String(i + 1);
      const tw = mctx.measureText(label).width;
      const wp = Math.max(34, tw + 18), hp = 27;
      mctx.fillStyle = cols[t][0];
      mctx.beginPath();
      if (mctx.roundRect) mctx.roundRect(p.x - wp / 2, p.y - hp / 2, wp, hp, 7);
      else mctx.rect(p.x - wp / 2, p.y - hp / 2, wp, hp);
      mctx.fill();
      mctx.strokeStyle = cols[t][1];
      mctx.lineWidth = 1.5;
      mctx.stroke();
      mctx.lineWidth = 3;
      mctx.strokeStyle = cols[t][1];
      mctx.strokeText(label, p.x, p.y + 1);
      mctx.fillStyle = '#ffffff';
      mctx.fillText(label, p.x, p.y + 1);
      if (sel) {
        // per-slot rings: slot 1 gold, slot 2 violet (double ring if both hold this player)
        const holderSlots = [0, 1].filter(sl => selList[sl] === i);
        holderSlots.forEach((sl, k) => {
          const off = 3 + k * 4;
          mctx.strokeStyle = sl === 0 ? '#f4c430' : '#b78bff';
          mctx.lineWidth = 3.5;
          mctx.strokeRect(p.x - wp / 2 - off, p.y - hp / 2 - off, wp + off * 2, hp + off * 2);
        });
      }
    }
  }

  // active-slot tag: whose move is live, in their slot color
  if (s.phase === 'turn' && s.currentTeam != null && s.activeSlot != null) {
    const at = s.currentTeam, asl = s.activeSlot;
    const aidx = s.selectedSlots && s.selectedSlots[at] ? s.selectedSlots[at][asl] : null;
    if (aidx != null && s.players[at] && s.players[at][aidx]) {
      const p = s.players[at][aidx];
      const uname = (s.users && s.users[at] && s.users[at][asl] && s.users[at][asl].name) || ('P' + (asl + 1));
      const label = uname + ' · P' + (asl + 1);
      mctx.font = '800 17px system-ui, sans-serif';
      const tw2 = mctx.measureText(label).width + 18;
      const tx = Math.max(tw2 / 2 + 2, Math.min(MW - tw2 / 2 - 2, p.x));
      const ty = Math.max(18, p.y - 44);
      mctx.fillStyle = asl === 0 ? '#f4c430' : '#b78bff';
      mctx.beginPath();
      if (mctx.roundRect) mctx.roundRect(tx - tw2 / 2, ty - 13, tw2, 26, 7);
      else mctx.rect(tx - tw2 / 2, ty - 13, tw2, 26);
      mctx.fill();
      mctx.fillStyle = '#2b2118';
      mctx.fillText(label, tx, ty + 1);
      mctx.font = '700 19px system-ui, sans-serif';
    }
  }

  if (s.phase !== 'setup' || s.waiting) {
    const bh = s.ball.h || 0;
    const br = 9 + Math.min(bh * 0.05, 7);
    mctx.fillStyle = `rgba(0,0,0,${Math.max(0.05, 0.18 - bh * 0.0012)})`;
    mctx.beginPath(); mctx.arc(s.ball.x + 2 + bh * 0.05, s.ball.y + 3, 9, 0, Math.PI * 2); mctx.fill();
    mctx.fillStyle = '#fbf7ee';
    mctx.strokeStyle = '#8a7a5c';
    mctx.lineWidth = 1.5;
    mctx.beginPath(); mctx.arc(s.ball.x, s.ball.y - bh * 0.35, br, 0, Math.PI * 2); mctx.fill(); mctx.stroke();
  }

  if (s.aim && s.phase === 'turn') {
    const a = s.aim;
    const p = s.players[a.team][a.player];
    const mag = Math.hypot(a.dx, a.dy) || 1;
    const ex = p.x + (a.dx / mag) * 55, ey = p.y + (a.dy / mag) * 55;
    mctx.strokeStyle = 'rgba(60,40,20,0.7)';
    mctx.lineWidth = 2;
    mctx.setLineDash([4, 3]);
    let cdx = s.ball.x - p.x, cdy = s.ball.y - p.y;
    const cdl = Math.hypot(cdx, cdy) || 1; cdx /= cdl; cdy /= cdl;
    const stA = s.players[a.team][a.player].stats;
    const curlM = (cdx * (a.dy / mag) - cdy * (a.dx / mag)) * a.power * (0.35 + 0.65 * (stA.accuracy / 100));
    const mx = (p.x + ex) / 2 - (a.dy / mag) * curlM * 38;
    const my = (p.y + ey) / 2 + (a.dx / mag) * curlM * 38 - (a.lob ? 16 : 0);
    mctx.beginPath(); mctx.moveTo(p.x, p.y); mctx.quadraticCurveTo(mx, my, ex, ey); mctx.stroke();
    mctx.setLineDash([]);
  }
}

// ---------------- status ----------------
function onStatus(s) {
  otherName = s.names[1 - team];
  if (!nameTouched) syncNameInputs(s.names[team]);
  if (!userNameTouched && s.userName) syncUserInputs(s.userName);
  if (Array.isArray(s.teamColors) && s.teamColors[team] && s.teamColors[team].color) {
    document.body.style.setProperty('--accent', s.teamColors[team].color);
    if (s.color) elConn.style.color = s.color;
    if (teamColorInput && document.activeElement !== teamColorInput) teamColorInput.value = s.teamColors[team].color;
  }
  elScore.textContent = `${s.names[0]} ${s.score[0]} – ${s.score[1]} ${s.names[1]}`;

  const inTurn = s.phase === 'turn' && s.yourTurn;
  const inSetup = s.phase === 'setup';
  // team name + colour are setup-only: hidden once the match starts
  if (teamColorWrap) teamColorWrap.style.display = inSetup ? 'flex' : 'none';
  if (nameInput) nameInput.style.display = inSetup ? '' : 'none';
  if (nameInputLand) nameInputLand.style.display = inSetup ? '' : 'none';
  if (userNameInput) userNameInput.style.display = inSetup ? '' : 'none';
  if (userNameLand) userNameLand.style.display = inSetup ? '' : 'none';
  const inPause = s.paused;                       // this team is pausing
  const inHalftime = s.phase === 'halftime';
  const inKickoff = s.phase === 'kickoff';
  document.body.classList.toggle('in-setup', inSetup);
  const mySlotNow = (s.slot != null ? s.slot : mySlot);
  const partnerSlot = mySlotNow === 0 ? 1 : 0;
  const partnerUser = (s.users && s.users[team] && s.users[team][partnerSlot]) || null;
  const partnerName = (partnerUser && partnerUser.name) || ('P' + (partnerSlot + 1));
  const canMoveMine = s.canMove !== false;
  const mySlotTurn = inTurn && canMoveMine;

  if (s.selected != null) curSelected = s.selected;

  // phase label
  let phaseLabel = '';
  if ((s.phase === 'turn' || s.phase === 'simulate') && !s.freeMatch && s.matchTimer !== false) phaseLabel = `Half ${s.half} · ${Math.ceil(s.halfMs / 1000)}s`;
  else if ((s.phase === 'turn' || s.phase === 'simulate') && s.freeMatch) phaseLabel = 'FREE MATCH';
  else if (s.phase === 'turn' || s.phase === 'simulate') phaseLabel = `Half ${s.half}`;
  else if (s.phase === 'kickoff') phaseLabel = 'KICKOFF SETUP';
  else if (s.phase === 'paused') phaseLabel = s.freeMatch ? 'FREE MATCH · PAUSED' : 'Paused';
  else if (s.phase === 'halftime') phaseLabel = 'Half time — reposition';
  else if (s.phase === 'goal') phaseLabel = 'GOAL!';
  else if (s.phase === 'gameover') phaseLabel = 'Full time';
  elHalf.textContent = phaseLabel;

  // turn text + timer
  let turnText;
  let rem = 0, total = 1, showTimer = false;
  if (s.phase === 'setup') {
    if (s.stopped) {
      turnText = 'Stopped — waiting for the master to start';
    } else if (s.waiting) {
      turnText = 'Waiting for players… · free ball — kick around!';
    } else if (s.setupTimer === false) {
      turnText = `Setup${s.ready ? ' · ready ✓' : ' · timer off'}`;
    } else {
      turnText = `Setup${s.ready ? ' · ready ✓' : ''}`;
      rem = s.setupMs; total = s.setupTotal; showTimer = true;
    }
  } else if (s.phase === 'turn') {
    if (s.freeMatch) {
      turnText = `FREE MATCH · ${s.names[s.currentTeam]}'s turn · ${s.movesLeft} move${s.movesLeft === 1 ? '' : 's'}`;
    } else {
      if (!s.yourTurn) turnText = `${otherName}'s turn`;
      else if (canMoveMine) turnText = `YOUR TURN · ${s.movesLeft} move${s.movesLeft === 1 ? '' : 's'}`;
      else turnText = `${partnerName}'s move — WAIT`;
      rem = s.turnMs; total = s.turnTotal; showTimer = s.turnTimer !== false;
    }
  } else if (s.phase === 'paused') {
    if (s.freeMatch) {
      turnText = 'Paused — press Resume';
    } else {
      turnText = s.paused ? 'Your pause — reposition' : `${otherName} paused`;
      rem = s.pauseMs; total = s.pauseTotal; showTimer = s.pauseTimer !== false;
    }
  } else if (s.phase === 'halftime') {
    turnText = `Reposition${s.halftimeReady ? ' · ready ✓' : ''}`;
    rem = s.halftimeMs; total = s.halftimeMs + 1; showTimer = s.halftimeTimer !== false;
  } else if (s.phase === 'kickoff') {
    turnText = `Kickoff setup — ${s.names[s.kickoffTeam]} to start · tap your taker${s.kickoffReady ? ' · ready ✓' : ''}`;
    rem = s.kickoffMs; total = s.kickoffTotal || 1; showTimer = s.kickoffTimer !== false;
  } else if (s.phase === 'simulate') {
    turnText = s.freeMatch ? 'FREE MATCH …' : '…';
  } else if (s.phase === 'goal') {
    turnText = 'GOAL!';
  } else if (s.phase === 'gameover') {
    turnText = 'Full time';
  }
  elTurn.textContent = turnText;

  // 2v2 slot chip: YOU (gold) vs PARTNER · name (violet)
  if (elSlotChip) {
    const showChip = s.maxPerTeam > 1 && inTurn;
    elSlotChip.classList.toggle('show', showChip);
    elSlotChip.classList.toggle('you', showChip && canMoveMine);
    elSlotChip.classList.toggle('partner', showChip && !canMoveMine);
    elSlotChip.textContent = !showChip ? '' : (canMoveMine ? `YOU · P${mySlotNow + 1}` : `PARTNER · ${partnerName}`);
  }

  if (showTimer) {
    elTimer.textContent = Math.ceil(rem / 1000) + 's';
    elTimerBar.style.width = (100 * Math.max(0, rem) / total).toFixed(1) + '%';
  } else {
    elTimer.textContent = '—';
    elTimerBar.style.width = '0%';
  }

  document.body.classList.toggle('yourturn', mySlotTurn);

  const partnerSel = (s.selectedSlots && s.selectedSlots[team] && s.selectedSlots[team].length > 1)
    ? s.selectedSlots[team][partnerSlot] : null;
  pbtns.forEach(b => {
    b.classList.toggle('sel', +b.dataset.n === s.selected);
    b.classList.toggle('lockedPartner', partnerSel != null && +b.dataset.n === partnerSel && +b.dataset.n !== s.selected);
    b.disabled = !(inTurn || inSetup || inPause || inHalftime || inKickoff);
  });

  // buttons
  btnPause.style.display = s.phase === 'turn' ? '' : 'none';
  btnPause.disabled = s.phase !== 'turn' || s.pausesLeft <= 0;
  btnPause.textContent = 'Pause (' + s.pausesLeft + ')';
  btnResume.style.display = inPause ? '' : 'none';
  btnCancel.style.display = inTurn ? '' : 'none';
  btnCancel.disabled = !inTurn || s.canCancel === false;
  const is2v2Turn = s.maxPerTeam > 1 && !s.freeMatch;
  btnSkip.style.display = inTurn ? '' : 'none';
  btnSkip.textContent = is2v2Turn ? 'End team turn' : 'Skip';
  btnSkip.classList.toggle('endTeam', is2v2Turn);
  btnSkip.disabled = !inTurn || (is2v2Turn && !mySlotTurn);
  if (btnEndTurn) btnEndTurn.style.display = (is2v2Turn && mySlotTurn) ? '' : 'none';
  if (btnUndo) {
    btnUndo.style.display = inTurn ? '' : 'none';
    const canUndoNow = s.canUndo === true;
    btnUndo.classList.toggle('disabled', !canUndoNow);
    btnUndo.disabled = !canUndoNow;
  }
  btnReady.style.display = (inSetup || inHalftime || inKickoff) ? '' : 'none';
  btnReroll.style.display = inSetup ? '' : 'none';
  btnReady.disabled = inKickoff ? s.kickoffReady : (inHalftime ? s.halftimeReady : s.ready);
  btnReady.textContent = inKickoff ? 'Ready for kickoff' : (inHalftime ? 'Ready for next half' : 'Ready');
  btnReroll.disabled = s.rerollsLeft <= 0;
  btnReroll.textContent = 'Re-roll (' + s.rerollsLeft + ')';
  if (btnFree) {
    btnFree.style.display = (inSetup || s.freeMatch || s.phase === 'gameover') ? '' : 'none';
    btnFree.textContent = s.freeMatch ? 'Restart free' : 'Free match';
  }
  if (btnStopPhone) {
    btnStopPhone.style.display = (s.phase !== 'setup' && s.phase !== 'gameover') ? '' : 'none';
  }

  // joysticks
  const moveActive = inTurn || inSetup || inPause || inHalftime || inKickoff;
  joyMove.classList.toggle('disabled', !(moveActive && s.canMove !== false));
  const warmup = s.phase === 'setup' && s.waiting;
  const shootActive = ((inTurn || warmup) && s.inRange && !s.kicked && (warmup || s.freeMatch || s.maxPerTeam <= 1 || canMoveMine));
  [btnLand, btnLob].forEach(b => { if (b) b.classList.toggle('disabled', !shootActive); });

  // WAIT overlay whenever I can't move in the turn phase (partner slot or opponent)
  const waiting = s.phase === 'turn' && !s.freeMatch && !canMoveMine;
  if (waitOverlay) waitOverlay.classList.toggle('show', waiting);
  if (waitText) waitText.textContent = (waiting && s.yourTurn) ? `WAIT · ${partnerName.toUpperCase()}` : 'WAIT';
  // double-pulse buzz when the turn reaches my slot
  if (mySlotTurn && !prevMySlotTurn && navigator.vibrate) { try { navigator.vibrate([60, 40, 60]); } catch {} }
  prevMySlotTurn = mySlotTurn;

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

  const newMsg = s.message || '';
  if (elMsg.textContent !== newMsg) {
    elMsg.textContent = newMsg;
    elMsg.classList.toggle('show', !!newMsg);
    clearTimeout(msgFlashTimer);
    if (newMsg) msgFlashTimer = setTimeout(() => elMsg.classList.remove('show'), 2600);
  }
}

// ---- team colour (own team only; server enforces this) ----
if (teamColorInput) {
  teamColorInput.addEventListener('input', () => {
    document.body.style.setProperty('--accent', teamColorInput.value);
    send({ type: 'setTeamColor', color: teamColorInput.value });
  });
}

// ---- team name (portrait + landscape fields stay in sync) ----
function bindNameInput(inp) {
  if (!inp) return;
  inp.addEventListener('change', () => { nameTouched = true; syncNameInputs(inp.value); send({ type: 'name', name: inp.value }); });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { inp.blur(); nameTouched = true; syncNameInputs(inp.value); send({ type: 'name', name: inp.value }); } });
}
bindNameInput(nameInput);
bindNameInput(nameInputLand);

// ---- user name (per-phone identity, shown on the board roster) ----
function bindUserInput(inp) {
  if (!inp) return;
  inp.addEventListener('change', () => { userNameTouched = true; syncUserInputs(inp.value); send({ type: 'userName', name: inp.value }); });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { inp.blur(); userNameTouched = true; syncUserInputs(inp.value); send({ type: 'userName', name: inp.value }); } });
}
bindUserInput(userNameInput);
bindUserInput(userNameLand);

// ---- player name ----
playerNameInput.addEventListener('change', () => send({ type: 'playerName', n: curSelected, name: playerNameInput.value }));
playerNameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { playerNameInput.blur(); send({ type: 'playerName', n: curSelected, name: playerNameInput.value }); } });

// ---- buttons ----
pbtns.forEach(b => b.addEventListener('click', () => send({ type: 'select', n: +b.dataset.n })));
btnPause.addEventListener('click', () => send({ type: 'pause' }));
btnResume.addEventListener('click', () => send({ type: 'resume' }));
btnCancel.addEventListener('click', () => send({ type: 'cancel' }));
if (btnUndo) btnUndo.addEventListener('click', () => send({ type: 'undo' }));
if (btnEndTurn) btnEndTurn.addEventListener('click', () => send({ type: 'endTurn' }));
btnSkip.addEventListener('click', () => send({ type: 'skip' }));
btnReady.addEventListener('click', () => send({ type: 'ready' }));
btnReroll.addEventListener('click', () => send({ type: 'reroll' }));
if (btnFree) btnFree.addEventListener('click', () => send({ type: 'freeMatch' }));
if (btnStopPhone) btnStopPhone.addEventListener('click', () => send({ type: 'stopMatch' }));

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
// LAND / LOB round buttons: press + drag to aim/power (from the button centre),
// release to shoot — releasing over the floating ✕ zone cancels the shot instead.
function bindShootPad(el, lob) {
  if (!el) return;
  let pid = null;
  let aborted = false; // second-finger Cancel tap while aiming: stop re-sending aim
  const zoneHit = (e) => {
    if (!cancelZone) return false;
    const r = cancelZone.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  };
  const hideZone = () => {
    if (cancelZone) cancelZone.classList.remove('show', 'armed');
    el.classList.remove('cancelArmed');
  };
  const drag = (e) => {
    if (aborted) return;
    const armed = zoneHit(e);
    if (cancelZone) cancelZone.classList.toggle('armed', armed);
    el.classList.toggle('cancelArmed', armed);
    const v = joyVector(el, e);
    send({ type: 'aim', dx: v.dx, dy: v.dy, lob });
  };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointers */ }
    pid = e.pointerId;
    aborted = false;
    el.classList.add('active');
    if (cancelZone) cancelZone.classList.add('show');
    drag(e);
  });
  el.addEventListener('pointermove', (e) => { if (e.pointerId === pid) drag(e); });
  if (btnCancel) btnCancel.addEventListener('pointerdown', () => {
    if (pid != null) { aborted = true; hideZone(); }
  });
  const end = (e) => {
    if (e.pointerId !== pid) return;
    pid = null;
    el.classList.remove('active');
    const inZone = zoneHit(e);
    hideZone();
    if (aborted) { aborted = false; return; } // the Cancel tap already sent aim-cancel
    if (e.type === 'pointercancel' || inZone) send({ type: 'cancel' });
    else send({ type: 'aimRelease' });
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}
bindShootPad(btnLand, false);
bindShootPad(btnLob, true);

function moveDrag(e) {
  const v = joyVector(joyMove, e);
  knobMove.style.transform = `translate(calc(-50% + ${v.px}px), calc(-50% + ${v.py}px))`;
  send({ type: 'joy', dx: v.dx, dy: v.dy });
}
// (phone camera joystick removed — board camera controls live on the laptop)

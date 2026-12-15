'use strict';

/* ============================================================
   Paper Football 5v5 — Phase 1 (single-screen core, vanilla JS)
   Open index.html in a browser. No build step.
   ============================================================ */

// ---------------- constants ----------------
const W = 1000;
const H = 640;
const GOAL_HALF = 80;        // half the goal-mouth width (vertical)
const PLAYER_W = 44;
const PLAYER_H = 34;
const PLAYER_R = 20;         // player collision radius (vs ball)
const PLAYER_SEP = 46;       // min center distance between two players
const BALL_R = 13;
const KICK_RADIUS = 72;      // player must be within this of the ball to kick
const MOVE_RADIUS = 95;      // bounded nudge distance per turn
const FRICTION = 2.3;        // velocity damping rate
const STOP_SPEED = 12;       // speed below which the ball "comes to rest"
const WALL_BOUNCE = 0.72;    // restitution off walls
const PLAYER_BOUNCE = 0.5;   // restitution off players
const MAX_DRAG = 260;        // drag length for full power
const MAX_SPEED = 950;       // ball speed at full power
const TURN_TIME = 20;        // seconds per turn
const SETUP_TIME = 60;       // seconds for setup
const WIN_SCORE = 5;

// ---------------- DOM ----------------
const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const elStatus = document.getElementById('status');
const elMsg = document.getElementById('msg');
const btnMove = document.getElementById('btnMove');
const btnKick = document.getElementById('btnKick');
const btnSkip = document.getElementById('btnSkip');
const btnReadyRed = document.getElementById('btnReadyRed');
const btnReadyBlue = document.getElementById('btnReadyBlue');
const btnAgain = document.getElementById('btnAgain');
const setupBar = document.getElementById('setupBar');
const turnBar = document.getElementById('turnBar');
const againBar = document.getElementById('againBar');

// ---------------- teams ----------------
const teams = [
  { name: 'Red',  color: '#e4572e', dark: '#a83a1b', players: [] }, // defends LEFT goal, attacks RIGHT
  { name: 'Blue', color: '#3b7dd8', dark: '#24518f', players: [] }, // defends RIGHT goal, attacks LEFT
];

let state = null;
const pointer = { down: false, sx: 0, sy: 0, x: 0, y: 0, startPos: null, movedFar: false, dragTeam: null, dragPlayer: null };
let toastState = { text: '', until: 0 };

// ---------------- helpers ----------------
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

function toast(text, ms = 2200) {
  toastState.text = text;
  toastState.until = performance.now() + ms;
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------------- state setup ----------------
function placeDefaultFormation() {
  const A = [
    [130, 200], [130, 440],
    [260, 120], [260, 520],
    [400, 320],
  ];
  teams[0].players = A.map(([x, y]) => ({ x, y, wobble: Math.random() * 0.1 - 0.05 }));
  teams[1].players = A.map(([x, y]) => ({ x: W - x, y, wobble: Math.random() * 0.1 - 0.05 }));
}

function newState() {
  const s = {
    phase: 'setup',            // setup | turn | simulate | goal | gameover
    currentTeam: 0,
    score: [0, 0],
    lastGoalTeam: 0,
    selected: null,
    mode: null,                // null | 'move' | 'kick'
    moved: false,
    kicked: false,
    isKickoff: true,
    ready: [false, false],
    turnDeadline: 0,
    setupDeadline: performance.now() + SETUP_TIME * 1000,
    restTimer: 0,
    goalTimer: 0,
    ball: { x: W / 2, y: H / 2, vx: 0, vy: 0, angle: 0, spin: 0 },
  };
  placeDefaultFormation();
  return s;
}

function playerInRange(team, idx) {
  const p = teams[team].players[idx];
  return Math.hypot(p.x - state.ball.x, p.y - state.ball.y) <= KICK_RADIUS;
}

function nearestPlayer(team) {
  let best = 0, bd = Infinity;
  teams[team].players.forEach((p, i) => {
    const d = Math.hypot(p.x - state.ball.x, p.y - state.ball.y);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

function overlapsAny(t, i, includeBall) {
  const pl = teams[t].players[i];
  for (let tt = 0; tt < 2; tt++) {
    for (let j = 0; j < teams[tt].players.length; j++) {
      if (tt === t && j === i) continue;
      const o = teams[tt].players[j];
      if (Math.hypot(pl.x - o.x, pl.y - o.y) < PLAYER_SEP) return true;
    }
  }
  if (includeBall && Math.hypot(pl.x - state.ball.x, pl.y - state.ball.y) < PLAYER_R + BALL_R + 4) return true;
  return false;
}

// ---------------- turn management ----------------
function beginTurn(team) {
  state.currentTeam = team;
  state.selected = nearestPlayer(team);
  state.mode = null;
  state.moved = false;
  state.kicked = false;
  state.turnDeadline = performance.now() + TURN_TIME * 1000;
  state.phase = 'turn';
}

function nextTurn() {
  state.isKickoff = false;
  beginTurn(1 - state.currentTeam);
}

function resetKickoff(team) {
  const b = state.ball;
  b.x = W / 2; b.y = H / 2; b.vx = 0; b.vy = 0; b.angle = 0; b.spin = 0;
  state.isKickoff = true;
  beginTurn(team);
  toast(teams[team].name + ' kicks off');
}

function startMatch() {
  const t = Math.random() < 0.5 ? 0 : 1;
  state.isKickoff = true;
  beginTurn(t);
  toast(teams[t].name + ' won the coin flip — kicks off');
}

function scoreGoal(teamId) {
  state.score[teamId]++;
  state.lastGoalTeam = teamId;
  state.phase = 'goal';
  state.goalTimer = 2.0;
  state.ball.vx = 0; state.ball.vy = 0; state.ball.spin = 0;
  toast(teams[teamId].name + ' scores!');
}

function doKick(dx, dy, len) {
  const pl = teams[state.currentTeam].players[state.selected];
  const power = Math.min(len, MAX_DRAG) / MAX_DRAG;
  const speed = power * MAX_SPEED;
  const b = state.ball;
  const d = PLAYER_R + BALL_R + 2;
  b.x = pl.x + dx * d;
  b.y = pl.y + dy * d;
  b.vx = dx * speed;
  b.vy = dy * speed;
  b.angle = Math.atan2(dy, dx);
  b.spin = 0;
  state.kicked = true;
  state.mode = null;
  state.restTimer = 0;
  state.phase = 'simulate';
}

// ---------------- physics ----------------
function stepBall(dt) {
  const b = state.ball;
  const damp = Math.exp(-FRICTION * dt);
  b.vx *= damp;
  b.vy *= damp;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.angle += b.spin * dt;
  b.spin *= Math.exp(-1.6 * dt);

  // player collisions (circles)
  for (let t = 0; t < 2; t++) {
    for (const p of teams[t].players) {
      const dx = b.x - p.x, dy = b.y - p.y;
      const d = Math.hypot(dx, dy);
      const minD = PLAYER_R + BALL_R;
      if (d < minD && d > 0.0001) {
        const nx = dx / d, ny = dy / d;
        b.x = p.x + nx * minD;
        b.y = p.y + ny * minD;
        const vn = b.vx * nx + b.vy * ny;
        if (vn < 0) {
          b.vx -= (1 + PLAYER_BOUNCE) * vn * nx;
          b.vy -= (1 + PLAYER_BOUNCE) * vn * ny;
          const tx = -ny, ty = nx;
          const vt = b.vx * tx + b.vy * ty;
          b.spin += vt * 0.02;
        }
      }
    }
  }

  // walls + goals
  const mTop = H / 2 - GOAL_HALF, mBot = H / 2 + GOAL_HALF;
  if (b.x < BALL_R) {
    if (b.y > mTop + BALL_R && b.y < mBot - BALL_R) { scoreGoal(1); return; } // Blue scores left
    b.x = BALL_R; b.vx = -b.vx * WALL_BOUNCE; b.spin += b.vy * 0.02;
  } else if (b.x > W - BALL_R) {
    if (b.y > mTop + BALL_R && b.y < mBot - BALL_R) { scoreGoal(0); return; } // Red scores right
    b.x = W - BALL_R; b.vx = -b.vx * WALL_BOUNCE; b.spin += b.vy * 0.02;
  }
  if (b.y < BALL_R) { b.y = BALL_R; b.vy = -b.vy * WALL_BOUNCE; b.spin += b.vx * 0.02; }
  else if (b.y > H - BALL_R) { b.y = H - BALL_R; b.vy = -b.vy * WALL_BOUNCE; b.spin += b.vx * 0.02; }

  const speed = Math.hypot(b.vx, b.vy);
  if (speed < STOP_SPEED) {
    b.vx = 0; b.vy = 0;
    state.restTimer += dt;
    if (state.restTimer > 0.12) nextTurn();
  } else {
    state.restTimer = 0;
  }
}

// ---------------- update ----------------
function update(now, dt) {
  if (performance.now() > toastState.until) toastState.text = '';

  if (state.phase === 'setup') {
    if (now >= state.setupDeadline && !(state.ready[0] && state.ready[1])) {
      toast('Setup time up — starting');
      startMatch();
    } else if (state.ready[0] && state.ready[1]) {
      startMatch();
    }
    return;
  }

  if (state.phase === 'turn') {
    if (now >= state.turnDeadline) {
      toast("Time's up!");
      nextTurn();
    }
    return;
  }

  if (state.phase === 'simulate') {
    stepBall(dt);
    return;
  }

  if (state.phase === 'goal') {
    state.goalTimer -= dt;
    if (state.goalTimer <= 0) {
      if (state.score[state.lastGoalTeam] >= WIN_SCORE) {
        state.phase = 'gameover';
        toast(teams[state.lastGoalTeam].name + ' wins ' + state.score[0] + '–' + state.score[1] + '!', Infinity);
      } else {
        resetKickoff(1 - state.lastGoalTeam);
      }
    }
    return;
  }
}

// ---------------- input ----------------
function toLogical(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
}

function hitPlayer(p) {
  return Math.abs(p.x - pointer.x) <= PLAYER_W / 2 + 8 &&
         Math.abs(p.y - pointer.y) <= PLAYER_H / 2 + 8;
}

function onDown(e) {
  canvas.setPointerCapture(e.pointerId);
  const p = toLogical(e);
  pointer.down = true;
  pointer.sx = p.x; pointer.sy = p.y;
  pointer.x = p.x; pointer.y = p.y;
  pointer.movedFar = false;

  if (state.phase === 'setup') {
    for (let t = 0; t < 2; t++) {
      for (let i = 0; i < teams[t].players.length; i++) {
        if (hitPlayer(teams[t].players[i])) {
          pointer.dragTeam = t;
          pointer.dragPlayer = i;
          pointer.startPos = { x: teams[t].players[i].x, y: teams[t].players[i].y };
          return;
        }
      }
    }
    return;
  }

  if (state.phase === 'turn') {
    // tapping one of your players selects it (and cancels any mode)
    for (let i = 0; i < teams[state.currentTeam].players.length; i++) {
      if (hitPlayer(teams[state.currentTeam].players[i])) {
        state.selected = i;
        state.mode = null;
        return;
      }
    }
    // empty space: start a move/kick drag if a mode is active
    if (state.mode === 'move' && state.selected != null && !state.moved) {
      pointer.startPos = {
        x: teams[state.currentTeam].players[state.selected].x,
        y: teams[state.currentTeam].players[state.selected].y,
      };
      return;
    }
    if (state.mode === 'kick' && state.selected != null && !state.kicked) {
      return; // aiming, aim derived from pointer in render
    }
  }
}

function onMove(e) {
  const p = toLogical(e);
  pointer.x = p.x; pointer.y = p.y;
  if (!pointer.down) return;
  if (Math.hypot(p.x - pointer.sx, p.y - pointer.sy) > 4) pointer.movedFar = true;

  if (state.phase === 'setup' && pointer.dragPlayer != null) {
    const pl = teams[pointer.dragTeam].players[pointer.dragPlayer];
    pl.x = p.x; pl.y = p.y;
    pl.x = clamp(pl.x, PLAYER_R, W - PLAYER_R);
    pl.y = clamp(pl.y, PLAYER_R, H - PLAYER_R);
    if (pointer.dragTeam === 0) pl.x = Math.min(pl.x, W / 2);
    else pl.x = Math.max(pl.x, W / 2);
    return;
  }

  if (state.phase === 'turn' && state.mode === 'move' && state.selected != null && pointer.startPos) {
    const pl = teams[state.currentTeam].players[state.selected];
    const base = pointer.startPos;
    let nx = base.x + (p.x - pointer.sx);
    let ny = base.y + (p.y - pointer.sy);
    if (!state.isKickoff) {
      const d = Math.hypot(nx - base.x, ny - base.y);
      if (d > MOVE_RADIUS) {
        const s = MOVE_RADIUS / d;
        nx = base.x + (nx - base.x) * s;
        ny = base.y + (ny - base.y) * s;
      }
    }
    pl.x = clamp(nx, PLAYER_R, W - PLAYER_R);
    pl.y = clamp(ny, PLAYER_R, H - PLAYER_R);
  }
}

function onUp(e) {
  pointer.down = false;

  if (state.phase === 'setup') {
    if (pointer.dragPlayer != null) {
      const t = pointer.dragTeam, i = pointer.dragPlayer;
      if (overlapsAny(t, i, false)) {
        teams[t].players[i].x = pointer.startPos.x;
        teams[t].players[i].y = pointer.startPos.y;
        toast("Players can't overlap");
      }
      pointer.dragTeam = null; pointer.dragPlayer = null; pointer.startPos = null;
    }
    return;
  }

  if (state.phase === 'turn') {
    if (state.mode === 'move' && state.selected != null && pointer.startPos) {
      const pl = teams[state.currentTeam].players[state.selected];
      if (pointer.movedFar) {
        if (overlapsAny(state.currentTeam, state.selected, true)) {
          pl.x = pointer.startPos.x;
          pl.y = pointer.startPos.y;
          toast("Can't place there");
        } else {
          state.moved = true;
          toast('Moved — now kick or skip');
        }
      }
      state.mode = null;
      pointer.startPos = null;
      return;
    }

    if (state.mode === 'kick' && state.selected != null && !state.kicked) {
      const pl = teams[state.currentTeam].players[state.selected];
      const dx = pointer.x - pl.x, dy = pointer.y - pl.y;
      const len = Math.hypot(dx, dy);
      if (len > 6) {
        if (playerInRange(state.currentTeam, state.selected)) {
          doKick(dx / len, dy / len, len);
        } else {
          toast('Too far from the ball');
          state.mode = null;
        }
      }
      return;
    }
  }
}

canvas.addEventListener('pointerdown', onDown);
canvas.addEventListener('pointermove', onMove);
canvas.addEventListener('pointerup', onUp);
canvas.addEventListener('pointercancel', onUp);

// ---------------- buttons ----------------
btnMove.addEventListener('click', () => {
  if (state.phase !== 'turn') return;
  if (state.mode === 'move') { state.mode = null; return; }
  if (state.moved) { toast('Already moved this turn'); return; }
  if (state.selected == null) { toast('Tap one of your players first'); return; }
  state.mode = 'move';
});

btnKick.addEventListener('click', () => {
  if (state.phase !== 'turn') return;
  if (state.mode === 'kick') { state.mode = null; return; }
  if (state.kicked) return;
  if (state.selected == null) { toast('Tap one of your players first'); return; }
  if (!playerInRange(state.currentTeam, state.selected)) { toast('Too far from the ball — move a player closer'); return; }
  state.mode = 'kick';
});

btnSkip.addEventListener('click', () => {
  if (state.phase !== 'turn') return;
  nextTurn();
  toast(teams[state.currentTeam].name + "'s turn");
});

btnReadyRed.addEventListener('click', () => { state.ready[0] = true; toast('Red ready'); });
btnReadyBlue.addEventListener('click', () => { state.ready[1] = true; toast('Blue ready'); });
btnAgain.addEventListener('click', () => { state = newState(); });

// ---------------- render ----------------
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
  if (state.phase === 'setup') return;
  const b = state.ball;
  ctx.save();
  ctx.translate(b.x, b.y);
  ctx.rotate(b.angle);
  ctx.fillStyle = 'rgba(0,0,0,0.15)';
  ctx.beginPath();
  ctx.moveTo(BALL_R + 3, 3);
  ctx.lineTo(-BALL_R * 0.8 + 3, BALL_R * 0.7 + 3);
  ctx.lineTo(-BALL_R * 0.8 + 3, -BALL_R * 0.7 + 3);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#fbf7ee';
  ctx.strokeStyle = '#b9a98c';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(BALL_R, 0);
  ctx.lineTo(-BALL_R * 0.8, BALL_R * 0.7);
  ctx.lineTo(-BALL_R * 0.8, -BALL_R * 0.7);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(BALL_R, 0);
  ctx.lineTo(-BALL_R * 0.8, 0);
  ctx.strokeStyle = 'rgba(150,130,100,0.55)';
  ctx.stroke();
  ctx.restore();
}

function drawPlayer(p, color, dark, idx, team) {
  const sel = state.phase === 'turn' && state.currentTeam === team && state.selected === idx;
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
  if (sel) {
    ctx.strokeStyle = '#f4c430';
    ctx.lineWidth = 4;
    roundRect(-PLAYER_W / 2 - 4, -PLAYER_H / 2 - 4, PLAYER_W + 8, PLAYER_H + 8, 8);
    ctx.stroke();
  }
  ctx.restore();
}

function drawPlayers() {
  for (let t = 0; t < 2; t++) {
    for (let i = 0; i < teams[t].players.length; i++) {
      drawPlayer(teams[t].players[i], teams[t].color, teams[t].dark, i, t);
    }
  }
}

function drawHints() {
  if (state.phase === 'turn') {
    ctx.strokeStyle = 'rgba(120,95,60,0.28)';
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(state.ball.x, state.ball.y, KICK_RADIUS, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
  }
  if (state.phase === 'turn' && state.mode === 'move' && state.selected != null && pointer.startPos && !state.isKickoff) {
    ctx.strokeStyle = 'rgba(120,95,60,0.4)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(pointer.startPos.x, pointer.startPos.y, MOVE_RADIUS, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
  }
}

function drawAim() {
  if (state.phase === 'turn' && state.mode === 'kick' && state.selected != null && pointer.down) {
    const pl = teams[state.currentTeam].players[state.selected];
    const dx = pointer.x - pl.x, dy = pointer.y - pl.y;
    const len = Math.hypot(dx, dy);
    if (len < 4) return;
    const dirx = dx / len, diry = dy / len;
    const power = Math.min(len, MAX_DRAG) / MAX_DRAG;
    const arrowLen = 30 + power * 180;
    const sx = pl.x + dirx * (PLAYER_R + 6), sy = pl.y + diry * (PLAYER_R + 6);
    const ax = pl.x + dirx * (PLAYER_R + 6 + arrowLen), ay = pl.y + diry * (PLAYER_R + 6 + arrowLen);
    ctx.strokeStyle = 'rgba(60,40,20,0.6)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([7, 6]);
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ax, ay); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(60,40,20,0.8)';
    ctx.save(); ctx.translate(ax, ay); ctx.rotate(Math.atan2(diry, dirx));
    ctx.beginPath(); ctx.moveTo(8, 0); ctx.lineTo(-4, 6); ctx.lineTo(-4, -6); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#5b4528';
    ctx.font = 'bold 14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(Math.round(power * 100) + '%', ax, ay - 12);
  }
}

function render() {
  drawBackground();
  drawField();
  drawGoals();
  drawHints();
  drawBall();
  drawPlayers();
  drawAim();
  updateUI();
}

// ---------------- UI ----------------
function updateUI() {
  let s = '';
  if (state.phase === 'setup') {
    const left = Math.max(0, Math.ceil((state.setupDeadline - performance.now()) / 1000));
    s = `Setup · ${left}s · Red ${state.ready[0] ? 'ready' : '…'} / Blue ${state.ready[1] ? 'ready' : '…'}`;
  } else if (state.phase === 'turn') {
    const left = Math.max(0, Math.ceil((state.turnDeadline - performance.now()) / 1000));
    s = `${teams[state.currentTeam].name}'s turn · ${left}s`;
  } else if (state.phase === 'simulate') {
    s = '…';
  } else if (state.phase === 'goal') {
    s = 'GOAL!';
  } else if (state.phase === 'gameover') {
    s = 'Game over';
  }
  elStatus.innerHTML =
    `<span class="score red">${teams[0].name} ${state.score[0]}</span>` +
    `<span class="vs">vs</span>` +
    `<span class="score blue">${teams[1].name} ${state.score[1]}</span>` +
    `<span class="info">${s}</span>`;

  setupBar.style.display = state.phase === 'setup' ? 'flex' : 'none';
  turnBar.style.display = state.phase === 'turn' ? 'flex' : 'none';
  againBar.style.display = state.phase === 'gameover' ? 'flex' : 'none';

  if (state.phase === 'turn') {
    const canMove = !state.moved && state.selected != null;
    const canKick = !state.kicked && state.selected != null && playerInRange(state.currentTeam, state.selected);
    btnMove.disabled = !canMove;
    btnKick.disabled = !canKick;
    btnSkip.disabled = false;
    btnMove.classList.toggle('active', state.mode === 'move');
    btnKick.classList.toggle('active', state.mode === 'kick');
  }

  elMsg.textContent = toastState.text;
}

// ---------------- main loop ----------------
let last = performance.now();
function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  update(now, dt);
  render();
  requestAnimationFrame(loop);
}

state = newState();
requestAnimationFrame(loop);

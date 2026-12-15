'use strict';

/* ============================================================
   Paper Football 5v5 — Phase 2 (v0.7)
   Node server: static host + WebSocket + authoritative engine.

   v0.7: pause/timeout (per-team counter, free re-strategy),
         60s halftime reposition, dual-joystick input (move/aim).
   ============================================================ */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

// ---------------- constants (physics / feel) ----------------
const W = 1000;
const H = 640;
const GOAL_HALF = 80;
const GOAL_LANE_DEPTH = 90;   // px in front of each goal where players can't be positioned (anti keeper-block)
const GOAL_LANE_PAD = 10;     // extra px beyond the goalposts
const PLAYER_W = 44;
const PLAYER_H = 34;
const PLAYER_R = 20;
const PLAYER_SEP = 46;
const BALL_R = 13;
const KICK_RADIUS = 72;
const MOVE_RADIUS = 95;
const FRICTION = 2.3;
const STOP_SPEED = 12;
const WALL_BOUNCE = 0.72;
const PLAYER_BOUNCE = 0.5;
const MAX_SPEED = 950;
const MOVE_SPEED = 340;
const TACKLE_DIST = 58;
const KNOCKBACK = 55;
const TACKLE_COOLDOWN = 500;
const ACC_ERR = 0.12;
const REROLLS = 3;

// ---------------- adjustable settings ----------------
const settings = {
  timersEnabled: true, // master switch: turn/setup/half/halftime/pause clocks
  turnTime: 20,       // seconds per turn
  setupTime: 90,      // seconds for setup
  halfDuration: 90,   // seconds per half
  halves: 2,          // number of halves
  halftimeTime: 60,   // seconds to reposition between halves
  pauseTime: 30,      // seconds per timeout/pause
  pauses: 2,          // timeouts per team per match
  winScore: 3,        // goals needed to win the match
  statMin: 35,        // base stat every player starts from
  statMax: 100,
  statTotalMin: 240,
  statTotalMax: 300,
  maxMoves: 2,
};

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');

// ---------------- meta ----------------
function localIP() {
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const inf of ifs[name]) {
      if (inf.family === 'IPv4' && !inf.internal) return inf.address;
    }
  }
  return 'localhost';
}

const ROOM_CODE = (() => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 4; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
})();
const IP = localIP();
const ROOM_URL = `http://${IP}:${PORT}/remote?room=${ROOM_CODE}`;

// ---------------- teams & state ----------------
const teams = [
  { name: 'Team A', color: '#e4572e', dark: '#a83a1b', players: [] },
  { name: 'Team B', color: '#3b7dd8', dark: '#24518f', players: [] },
];

let state = newState();
let connected = [false, false];
let qrDataUrl = null;

function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

function message(text, ms = 2500) { state.message = text; state.messageUntil = Date.now() + ms; }
function activeMessage() { return Date.now() < state.messageUntil ? state.message : null; }

function normalizeHexColor(value) {
  if (typeof value !== 'string') return null;
  const m = value.trim().match(/^#?([0-9a-f]{6})$/i);
  return m ? '#' + m[1].toLowerCase() : null;
}

function shadeColor(hex, factor) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.round(((n >> 16) & 255) * factor);
  const g = Math.round(((n >> 8) & 255) * factor);
  const b = Math.round((n & 255) * factor);
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

function applyTeamColor(team, color) {
  const c = normalizeHexColor(color);
  if (!c || team < 0 || team > 1) return false;
  teams[team].color = c;
  teams[team].dark = shadeColor(c, 0.72);
  return true;
}

function rollStats() {
  // Every stat starts at the base (statMin, default 35); the remaining budget
  // (total - 4*base) is shared out by random weights, so totals stay consistent
  // and no stat can fall below the base.
  const keys = ['power', 'speed', 'accuracy', 'toughness'];
  const min = settings.statMin, max = settings.statMax;
  const lo = Math.max(settings.statTotalMin, keys.length * min);
  const hi = Math.max(lo, Math.min(settings.statTotalMax, keys.length * max));
  const total = lo + Math.floor(Math.random() * (hi - lo + 1));
  let remaining = total - keys.length * min;
  const vals = keys.map(() => min);
  const weights = keys.map(() => Math.random());
  while (remaining > 0) {
    const active = keys.map((_, i) => i).filter(i => vals[i] < max);
    if (!active.length) break;
    const wsum = active.reduce((a, i) => a + weights[i], 0) || active.length;
    let assigned = 0;
    for (const i of active) {
      const add = Math.min(Math.floor(remaining * weights[i] / wsum), max - vals[i]);
      vals[i] += add; assigned += add;
    }
    remaining -= assigned;
    if (assigned === 0) {
      let best = active[0];
      for (const i of active) if (weights[i] > weights[best]) best = i;
      vals[best]++; remaining--;
    }
  }
  const out = {};
  keys.forEach((k, i) => { out[k] = vals[i]; });
  return out;
}

function placeDefaultFormation() {
  const A = [
    [130, 200], [130, 440],
    [260, 120], [260, 520],
    [400, 320],
  ];
  const old0 = teams[0].players, old1 = teams[1].players;
  teams[0].players = A.map(([x, y], i) => ({ x, y, wobble: Math.random() * 0.1 - 0.05, name: old0[i] ? old0[i].name : '', stats: rollStats() }));
  teams[1].players = A.map(([x, y], i) => ({ x: W - x, y, wobble: Math.random() * 0.1 - 0.05, name: old1[i] ? old1[i].name : '', stats: rollStats() }));
}

function newState() {
  const s = {
    phase: 'setup',            // setup | turn | simulate | goal | paused | halftime | gameover
    currentTeam: 0,
    score: [0, 0],
    lastGoalTeam: 0,
    half: 1,
    halfDeadline: 0,
    firstKickoffTeam: 0,
    selected: [0, 0],
    ready: [false, false],
    rerollsLeft: [REROLLS, REROLLS],
    pausesLeft: [settings.pauses, settings.pauses],
    pausedTeam: null,
    pauseDeadline: 0,
    pauseStart: 0,
    halftimeDeadline: 0,
    halftimeReady: [false, false],
    freeMatch: false,
    joy: [null, null],         // left joystick (move) per team
    aim: null,                 // live aim preview {team,player,dx,dy,power}
    kicked: false,
    movesUsed: 0,
    movedPlayers: [],
    moveHistory: [],
    moveStart: null,
    moveRadius: 0,
    isKickoff: true,
    formation: null,
    turnDeadline: 0,
    setupDeadline: 0,
    restTimer: 0,
    goalTimer: 0,
    tackleCooldown: 0,
    message: '',
    messageUntil: 0,
    ball: { x: W / 2, y: H / 2, vx: 0, vy: 0, angle: 0, spin: 0 },
  };
  placeDefaultFormation();
  return s;
}

// ---------------- engine helpers ----------------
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

function effectiveTeam(team) {
  if (!state.freeMatch) return team;
  if (state.phase === 'turn') return state.currentTeam;
  if (state.phase === 'paused' && state.pausedTeam != null) return state.pausedTeam;
  return team;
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

function inGoalLane(x, y) {
  const top = H / 2 - GOAL_HALF - GOAL_LANE_PAD;
  const bot = H / 2 + GOAL_HALF + GOAL_LANE_PAD;
  if (y < top || y > bot) return false;
  return x < GOAL_LANE_DEPTH || x > W - GOAL_LANE_DEPTH;
}

let lastLaneWarnAt = 0;
function warnGoalLane() {
  const now = Date.now();
  if (now - lastLaneWarnAt > 800) {
    lastLaneWarnAt = now;
    message('⚠ No blocking the keeper — keep players out of the goal lane', 1800);
  }
}

// ---------------- turn / match management ----------------
function snapshotFormation() {
  return [
    teams[0].players.map(p => ({ x: p.x, y: p.y })),
    teams[1].players.map(p => ({ x: p.x, y: p.y })),
  ];
}

function kickoffTeamForHalf(h) {
  return h % 2 === 1 ? state.firstKickoffTeam : 1 - state.firstKickoffTeam;
}

function beginTurn(team) {
  state.currentTeam = team;
  state.selected[team] = nearestPlayer(team);
  state.kicked = false;
  state.movesUsed = 0;
  state.movedPlayers = [];
  state.moveHistory = [];
  state.moveStart = null;
  state.moveRadius = 0;
  state.aim = null;
  state.turnDeadline = Date.now() + settings.turnTime * 1000;
  state.phase = 'turn';
}

function nextTurn() {
  state.isKickoff = false;
  beginTurn(1 - state.currentTeam);
}

function resetKickoff(team, resetFormation = true) {
  if (resetFormation && state.formation) {
    for (let t = 0; t < 2; t++) {
      for (let i = 0; i < 5; i++) {
        teams[t].players[i].x = state.formation[t][i].x;
        teams[t].players[i].y = state.formation[t][i].y;
      }
    }
  }
  const b = state.ball;
  b.x = W / 2; b.y = H / 2; b.vx = 0; b.vy = 0; b.angle = 0; b.spin = 0;
  state.isKickoff = true;
  beginTurn(team);
  message(teams[team].name + ' kicks off');
}

function startMatch() {
  const t = Math.random() < 0.5 ? 0 : 1;
  state.firstKickoffTeam = t;
  state.half = 1;
  state.halfDeadline = Date.now() + settings.halfDuration * 1000;
  state.formation = [
    teams[0].players.map(p => ({ x: p.x, y: p.y })),
    teams[1].players.map(p => ({ x: p.x, y: p.y })),
  ];
  const b = state.ball;
  b.x = W / 2; b.y = H / 2; b.vx = 0; b.vy = 0; b.angle = 0; b.spin = 0;
  state.isKickoff = true;
  beginTurn(t);
  message(teams[t].name + ' won the coin flip — kicks off');
}

function beginFreeMatch() {
  const inPlay = ['turn', 'simulate', 'goal', 'paused'].includes(state.phase);
  const t = inPlay ? state.currentTeam : 0;
  state.freeMatch = true;
  state.score = [0, 0];
  state.half = 1;
  state.firstKickoffTeam = t;
  state.halfDeadline = 0;
  state.setupDeadline = 0;
  state.pausedTeam = null;
  state.pauseDeadline = 0;
  state.halftimeDeadline = 0;
  state.halftimeReady = [false, false];
  state.rerollsLeft = [REROLLS, REROLLS];
  state.pausesLeft = [settings.pauses, settings.pauses];
  state.ready = [true, true];
  state.joy = [null, null];
  state.aim = null;
  state.moveStart = null;
  state.moveRadius = 0;
  state.formation = [
    teams[0].players.map(p => ({ x: p.x, y: p.y })),
    teams[1].players.map(p => ({ x: p.x, y: p.y })),
  ];
  const b = state.ball;
  b.x = W / 2; b.y = H / 2; b.vx = 0; b.vy = 0; b.angle = 0; b.spin = 0;
  state.isKickoff = true;
  beginTurn(t);
  message('Free match (test) — timers off, one phone drives both teams');
}

function finishMatch() {
  const [a, b] = state.score;
  const n0 = teams[0].name, n1 = teams[1].name;
  if (a > b) message(n0 + ' wins ' + a + '-' + b + '!', 3600000);
  else if (b > a) message(n1 + ' wins ' + b + '-' + a + '!', 3600000);
  else message('Draw ' + a + '-' + b + '!', 3600000);
  state.phase = 'gameover';
}

function endHalf() {
  state.ball.vx = 0; state.ball.vy = 0; state.ball.spin = 0;
  if (state.half < settings.halves) {
    state.half++;
    state.phase = 'halftime';
    state.halftimeReady = [false, false];
    state.halftimeDeadline = settings.timersEnabled ? Date.now() + settings.halftimeTime * 1000 : 0;
    message('Half time — reposition your players' + (settings.timersEnabled ? ' (' + settings.halftimeTime + 's)' : '') + ' — press Ready when done');
  } else {
    finishMatch();
  }
}

function resumePlay() {
  const paused = Date.now() - state.pauseStart;
  state.turnDeadline += paused;
  state.halfDeadline += paused;
  state.phase = 'turn';
  state.pausedTeam = null;
  state.moveStart = null;
  state.moveRadius = 0;
  state.aim = null;
}

function scoreGoal(teamId) {
  state.score[teamId]++;
  state.lastGoalTeam = teamId;
  state.phase = 'goal';
  state.goalTimer = 2.0;
  state.ball.vx = 0; state.ball.vy = 0; state.ball.spin = 0;
  message(teams[teamId].name + ' scores!');
}

function doKick(team, idx, dx, dy, power) {
  const pl = teams[team].players[idx];
  const st = pl.stats;
  const maxPower = st.power >= 90 ? 1.0 : st.power / 100;
  const effPower = Math.min(power, maxPower);
  const speed = effPower * MAX_SPEED;
  const maxErr = (100 - st.accuracy) * ACC_ERR * (Math.PI / 180);
  const ang = (Math.random() * 2 - 1) * maxErr;
  const cos = Math.cos(ang), sin = Math.sin(ang);
  const rdx = dx * cos - dy * sin;
  const rdy = dx * sin + dy * cos;
  const b = state.ball;
  const d = PLAYER_R + BALL_R + 2;
  b.x = pl.x + rdx * d;
  b.y = pl.y + rdy * d;
  b.vx = rdx * speed;
  b.vy = rdy * speed;
  b.angle = Math.atan2(rdy, rdx);
  b.spin = 0;
  state.kicked = true;
  state.aim = null;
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

  const mTop = H / 2 - GOAL_HALF, mBot = H / 2 + GOAL_HALF;
  if (b.x < BALL_R) {
    if (b.y > mTop + BALL_R && b.y < mBot - BALL_R) { scoreGoal(1); return; }
    b.x = BALL_R; b.vx = -b.vx * WALL_BOUNCE; b.spin += b.vy * 0.02;
  } else if (b.x > W - BALL_R) {
    if (b.y > mTop + BALL_R && b.y < mBot - BALL_R) { scoreGoal(0); return; }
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

// ---------------- movement ----------------
function applySetupMovement(dt) {
  for (let t = 0; t < 2; t++) {
    const j = state.joy[t];
    if (!j) continue;
    const i = state.selected[t];
    if (i == null) continue;
    const p = teams[t].players[i];
    let nx = p.x + j.dx * MOVE_SPEED * dt;
    let ny = p.y + j.dy * MOVE_SPEED * dt;
    nx = clamp(nx, PLAYER_R, W - PLAYER_R);
    ny = clamp(ny, PLAYER_R, H - PLAYER_R);
    if (t === 0) nx = Math.min(nx, W / 2); else nx = Math.max(nx, W / 2);
    if (inGoalLane(nx, ny)) { warnGoalLane(); continue; }
    const ox = p.x, oy = p.y;
    p.x = nx; p.y = ny;
    if (overlapsAny(t, i, false)) { p.x = ox; p.y = oy; }
  }
}

function applyFreeMovement(dt, team) {
  const j = state.joy[team];
  if (!j) return;
  const i = state.selected[team];
  if (i == null) return;
  const p = teams[team].players[i];
  let nx = p.x + j.dx * MOVE_SPEED * dt;
  let ny = p.y + j.dy * MOVE_SPEED * dt;
  nx = clamp(nx, PLAYER_R, W - PLAYER_R);
  ny = clamp(ny, PLAYER_R, H - PLAYER_R);
  if (inGoalLane(nx, ny)) { warnGoalLane(); return; }
  const ox = p.x, oy = p.y;
  p.x = nx; p.y = ny;
  if (overlapsAny(team, i, false)) { p.x = ox; p.y = oy; }
}

function applyTurnMovement(dt) {
  if (!state.moveStart) return;
  const j = state.joy[state.currentTeam];
  if (!j) return;
  const i = state.selected[state.currentTeam];
  if (i == null) return;
  const p = teams[state.currentTeam].players[i];
  let nx = p.x + j.dx * MOVE_SPEED * dt;
  let ny = p.y + j.dy * MOVE_SPEED * dt;
  if (state.moveStart && !state.isKickoff) {
    const sp = p.stats.speed;
    const radius = MOVE_RADIUS * (sp >= 90 ? 1.0 : Math.max(0.3, sp / 100));
    const dx = nx - state.moveStart.x, dy = ny - state.moveStart.y;
    const d = Math.hypot(dx, dy);
    if (d > radius) { nx = state.moveStart.x + dx / d * radius; ny = state.moveStart.y + dy / d * radius; }
  }
  nx = clamp(nx, PLAYER_R, W - PLAYER_R);
  ny = clamp(ny, PLAYER_R, H - PLAYER_R);
  const ox = p.x, oy = p.y;
  p.x = nx; p.y = ny;
  if (overlapsAny(state.currentTeam, i, true)) { p.x = ox; p.y = oy; }
}

function applyTackles(now) {
  if (now < state.tackleCooldown) return;
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      const a = teams[0].players[i], b = teams[1].players[j];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < TACKLE_DIST && d > 0.01) {
        let victim, other;
        if (a.stats.toughness > b.stats.toughness) { victim = b; other = a; }
        else if (b.stats.toughness > a.stats.toughness) { victim = a; other = b; }
        else { victim = Math.random() < 0.5 ? a : b; other = victim === a ? b : a; }
        const ang = Math.random() * Math.PI * 2;
        victim.x = clamp(victim.x + Math.cos(ang) * KNOCKBACK, PLAYER_R, W - PLAYER_R);
        victim.y = clamp(victim.y + Math.sin(ang) * KNOCKBACK, PLAYER_R, H - PLAYER_R);
        let ox = victim.x - other.x, oy = victim.y - other.y;
        const od = Math.hypot(ox, oy);
        if (od < PLAYER_SEP && od > 0.01) {
          victim.x = other.x + ox / od * PLAYER_SEP;
          victim.y = other.y + oy / od * PLAYER_SEP;
        }
        state.tackleCooldown = now + TACKLE_COOLDOWN;
        return;
      }
    }
  }
}

// ---------------- update (tick) ----------------
function update(dt) {
  if (settings.timersEnabled && !state.freeMatch && (state.phase === 'turn' || state.phase === 'simulate') && Date.now() >= state.halfDeadline) {
    endHalf();
    return;
  }

  if (state.phase === 'setup') {
    applySetupMovement(dt);
    const allConnected = connected[0] && connected[1];
    if (settings.timersEnabled && allConnected && state.setupDeadline === 0) state.setupDeadline = Date.now() + settings.setupTime * 1000;
    if (!allConnected) state.setupDeadline = 0;
    if (state.ready[0] && state.ready[1]) startMatch();
    else if (settings.timersEnabled && allConnected && Date.now() >= state.setupDeadline) { message('Setup time up'); startMatch(); }
    return;
  }
  if (state.phase === 'turn') {
    applyTurnMovement(dt);
    applyTackles(Date.now());
    if (settings.timersEnabled && !state.freeMatch && Date.now() >= state.turnDeadline) { message("Time's up!"); nextTurn(); }
    return;
  }
  if (state.phase === 'simulate') { stepBall(dt); return; }
  if (state.phase === 'goal') {
    state.goalTimer -= dt;
    if (state.goalTimer <= 0) {
      if (state.score[state.lastGoalTeam] >= settings.winScore) finishMatch();
      else resetKickoff(1 - state.lastGoalTeam);
    }
    return;
  }
  if (state.phase === 'paused') {
    if (state.pausedTeam != null) applyFreeMovement(dt, state.pausedTeam);
    if (settings.timersEnabled && !state.freeMatch && Date.now() >= state.pauseDeadline) { resumePlay(); message('Resuming'); }
    return;
  }
  if (state.phase === 'halftime') {
    applySetupMovement(dt);
    const bothReady = state.halftimeReady[0] && state.halftimeReady[1];
    const timedOut = settings.timersEnabled && state.halftimeDeadline > 0 && Date.now() >= state.halftimeDeadline;
    if (bothReady || timedOut) {
      state.halftimeReady = [false, false];
      state.halftimeDeadline = 0;
      // The halftime positioning becomes the formation for the rest of the match.
      state.formation = snapshotFormation();
      state.halfDeadline = settings.timersEnabled ? Date.now() + settings.halfDuration * 1000 : 0;
      resetKickoff(kickoffTeamForHalf(state.half), false);
      message('Half ' + state.half + ' — ' + teams[state.currentTeam].name + ' kicks off');
    }
    return;
  }
}

// ---------------- remote input ----------------
function handleRemote(team, msg) {
  switch (msg.type) {
    case 'name': {
      const name = String(msg.name || '').trim().slice(0, 14);
      if (name) teams[team].name = name;
      break;
    }
    case 'playerName': {
      const n = clamp(Math.floor(msg.n) || 0, 0, 4);
      teams[team].players[n].name = String(msg.name || '').trim().slice(0, 10);
      break;
    }
    case 'reroll': {
      if (state.phase !== 'setup') break;
      if (state.rerollsLeft[team] <= 0) { message('No re-rolls left'); break; }
      for (const p of teams[team].players) p.stats = rollStats();
      state.rerollsLeft[team]--;
      message(teams[team].name + ' re-rolled (' + state.rerollsLeft[team] + ' left)');
      break;
    }
    case 'select': {
      const selTeam = effectiveTeam(team);
      if (state.phase === 'turn' && selTeam === state.currentTeam && state.moveStart && state.selected[selTeam] != null) {
        const p = teams[selTeam].players[state.selected[selTeam]];
        p.x = state.moveStart.x; p.y = state.moveStart.y;
        state.moveStart = null; state.moveRadius = 0;
      }
      const n = clamp(Math.floor(msg.n) || 0, 0, 4);
      state.selected[selTeam] = n;
      state.aim = null;
      break;
    }
    case 'joyStart': {
      const actTeam = effectiveTeam(team);
      if (state.phase !== 'turn' || state.currentTeam !== actTeam) break;
      const idx = state.selected[actTeam];
      if (idx == null) break;
      if (state.movesUsed >= settings.maxMoves) { message('No moves left'); break; }
      if (state.movedPlayers.includes(idx)) { message('That player already moved'); break; }
      const p = teams[actTeam].players[idx];
      state.moveStart = { x: p.x, y: p.y };
      const sp = p.stats.speed;
      state.moveRadius = MOVE_RADIUS * (sp >= 90 ? 1.0 : Math.max(0.3, sp / 100));
      break;
    }
    case 'joy': {
      const dx = clamp(msg.dx, -1, 1);
      const dy = clamp(msg.dy, -1, 1);
      state.joy[effectiveTeam(team)] = { dx, dy };
      break;
    }
    case 'joyRelease': {
      const actTeam = effectiveTeam(team);
      state.joy[actTeam] = null;
      if (team !== actTeam) state.joy[team] = null;
      if (state.phase === 'turn' && state.currentTeam === actTeam && state.moveStart) {
        const idx = state.selected[actTeam];
        if (idx != null) {
          const p = teams[actTeam].players[idx];
          const dist = Math.hypot(p.x - state.moveStart.x, p.y - state.moveStart.y);
          if (dist > 2) {
            state.movesUsed++;
            state.movedPlayers.push(idx);
            state.moveHistory.push({ idx, fx: state.moveStart.x, fy: state.moveStart.y });
          } else {
            p.x = state.moveStart.x; p.y = state.moveStart.y;
          }
        }
      }
      state.moveStart = null; state.moveRadius = 0;
      break;
    }
    case 'aim': {
      const actTeam = effectiveTeam(team);
      if (state.phase !== 'turn' || state.currentTeam !== actTeam) break;
      if (state.kicked || state.selected[actTeam] == null) break;
      if (!playerInRange(actTeam, state.selected[actTeam])) break;
      const dx = clamp(msg.dx, -1, 1);
      const dy = clamp(msg.dy, -1, 1);
      const mag = Math.hypot(dx, dy);
      state.aim = { team: actTeam, player: state.selected[actTeam], dx, dy, power: Math.min(mag, 1) };
      break;
    }
    case 'aimRelease': {
      const actTeam = effectiveTeam(team);
      if (state.phase !== 'turn' || state.currentTeam !== actTeam) { state.aim = null; break; }
      const a = state.aim;
      state.aim = null;
      if (!a || state.kicked) break;
      const mag = Math.hypot(a.dx, a.dy);
      if (mag > 0.08 && state.selected[a.team] != null) {
        const idx = a.player;
        if (playerInRange(a.team, idx)) doKick(a.team, idx, a.dx / mag, a.dy / mag, Math.min(mag, 1));
        else message('Too far from the ball');
      }
      break;
    }
    case 'pause': {
      // Either team may call a pause during the turn phase to re-strategize;
      // in free match the single phone acts for the current team.
      const actTeam = state.freeMatch ? effectiveTeam(team) : team;
      if (state.phase !== 'turn') break;
      if (state.freeMatch && state.currentTeam !== actTeam) break;
      if (!state.freeMatch) {
        if (state.pausesLeft[actTeam] <= 0) { message('No pauses left'); break; }
        state.pausesLeft[actTeam]--;
      }
      state.pausedTeam = actTeam;
      state.pauseStart = Date.now();
      state.pauseDeadline = Date.now() + settings.pauseTime * 1000;
      state.phase = 'paused';
      state.aim = null; state.moveStart = null; state.moveRadius = 0; state.joy[actTeam] = null;
      message(teams[actTeam].name + ' paused — re-strategize');
      break;
    }
    case 'resume': {
      if (state.phase === 'paused' && (state.freeMatch || state.pausedTeam === team)) resumePlay();
      break;
    }
    case 'cancel': {
      const actTeam = effectiveTeam(team);
      if (state.phase !== 'turn' || state.currentTeam !== actTeam) break;
      state.joy[actTeam] = null;
      if (team !== actTeam) state.joy[team] = null;
      if (state.moveStart) {
        const idx = state.selected[actTeam];
        if (idx != null) {
          teams[actTeam].players[idx].x = state.moveStart.x;
          teams[actTeam].players[idx].y = state.moveStart.y;
        }
        state.moveStart = null; state.moveRadius = 0;
      } else if (state.moveHistory.length > 0) {
        const last = state.moveHistory.pop();
        const p = teams[actTeam].players[last.idx];
        p.x = last.fx; p.y = last.fy;
        state.movesUsed--;
        state.movedPlayers = state.movedPlayers.filter(n => n !== last.idx);
        message('Move undone');
      }
      break;
    }
    case 'skip': {
      if (state.phase === 'turn' && state.currentTeam === effectiveTeam(team)) {
        nextTurn();
        message(teams[state.currentTeam].name + "'s turn");
      }
      break;
    }
    case 'ready': {
      if (state.phase === 'setup') { state.ready[team] = true; message(teams[team].name + ' ready'); }
      else if (state.phase === 'halftime') { state.halftimeReady[team] = true; message(teams[team].name + ' ready for next half'); }
      break;
    }
    case 'setTeamColor': {
      const t = (team === 0 || team === 1) ? team : clamp(Math.floor(msg.team) || 0, 0, 1);
      if (applyTeamColor(t, msg.color)) message(teams[t].name + ' color updated', 1200);
      break;
    }
    case 'freeMatch': {
      beginFreeMatch();
      break;
    }
    case 'setSettings': {
      const s = msg.settings || {};
      if (typeof s.timersEnabled === 'boolean') settings.timersEnabled = s.timersEnabled;
      if (typeof s.turnTime === 'number') settings.turnTime = clamp(Math.round(s.turnTime), 5, 120);
      if (typeof s.setupTime === 'number') settings.setupTime = clamp(Math.round(s.setupTime), 10, 600);
      if (typeof s.halfDuration === 'number') settings.halfDuration = clamp(Math.round(s.halfDuration), 15, 600);
      if (typeof s.halves === 'number') settings.halves = clamp(Math.round(s.halves), 1, 10);
      if (typeof s.halftimeTime === 'number') settings.halftimeTime = clamp(Math.round(s.halftimeTime), 5, 300);
      if (typeof s.pauseTime === 'number') settings.pauseTime = clamp(Math.round(s.pauseTime), 5, 120);
      if (typeof s.pauses === 'number') settings.pauses = clamp(Math.round(s.pauses), 0, 10);
      if (typeof s.winScore === 'number') settings.winScore = clamp(Math.round(s.winScore), 1, 99);
      if (typeof s.statMin === 'number') settings.statMin = clamp(Math.round(s.statMin), 0, 90);
      if (typeof s.statTotalMin === 'number') settings.statTotalMin = clamp(Math.round(s.statTotalMin), 80, 400);
      if (typeof s.statTotalMax === 'number') settings.statTotalMax = clamp(Math.round(s.statTotalMax), settings.statTotalMin, 400);
      if (typeof s.maxMoves === 'number') settings.maxMoves = clamp(Math.round(s.maxMoves), 1, 5);
      if (Array.isArray(s.teamColors)) {
        s.teamColors.slice(0, 2).forEach((c, i) => applyTeamColor(i, c));
      }
      if (typeof s.teamAColor === 'string') applyTeamColor(0, s.teamAColor);
      if (typeof s.teamBColor === 'string') applyTeamColor(1, s.teamBColor);
      message('Settings saved', 1500);
      break;
    }
  }
}

// ---------------- outbound snapshots ----------------
function boardState() {
  return {
    type: 'state',
    phase: state.phase,
    score: state.score,
    names: [teams[0].name, teams[1].name],
    teamColors: teams.map(t => ({ color: t.color, dark: t.dark })),
    currentTeam: state.currentTeam,
    freeMatch: state.freeMatch,
    half: state.half,
    pausedBy: state.pausedTeam,
    halfMs: (settings.timersEnabled && !state.freeMatch && (state.phase === 'turn' || state.phase === 'simulate')) ? Math.max(0, state.halfDeadline - Date.now()) : 0,
    turnMs: (settings.timersEnabled && !state.freeMatch && state.phase === 'turn') ? Math.max(0, state.turnDeadline - Date.now()) : 0,
    setupMs: (state.phase === 'setup' && state.setupDeadline > 0) ? Math.max(0, state.setupDeadline - Date.now()) : 0,
    pauseMs: (state.phase === 'paused' && settings.timersEnabled) ? Math.max(0, state.pauseDeadline - Date.now()) : 0,
    halftimeMs: state.phase === 'halftime' ? Math.max(0, state.halftimeDeadline - Date.now()) : 0,
    timersEnabled: settings.timersEnabled,
    halftimeReady: state.halftimeReady,
    waiting: state.phase === 'setup' && !(connected[0] && connected[1]),
    isKickoff: state.isKickoff,
    ball: { x: state.ball.x, y: state.ball.y, angle: state.ball.angle },
    players: [
      teams[0].players.map(p => ({ x: p.x, y: p.y, wobble: p.wobble, name: p.name, stats: p.stats })),
      teams[1].players.map(p => ({ x: p.x, y: p.y, wobble: p.wobble, name: p.name, stats: p.stats })),
    ],
    selected: state.selected,
    rerollsLeft: state.rerollsLeft,
    pausesLeft: state.pausesLeft,
    aim: state.aim,
    move: (state.moveStart && !state.isKickoff) ? { x: state.moveStart.x, y: state.moveStart.y, r: state.moveRadius } : null,
    connected,
    ready: state.ready,
    settings: { ...settings },
    message: activeMessage(),
  };
}

function remoteStatus(team) {
  const effTeam = effectiveTeam(team);
  const idx = state.selected[effTeam];
  return {
    type: 'status',
    team,
    names: [teams[0].name, teams[1].name],
    teamColors: teams.map(t => ({ color: t.color, dark: t.dark })),
    color: teams[team].color,
    phase: state.phase,
    currentTeam: state.currentTeam,
    freeMatch: state.freeMatch,
    yourTurn: state.phase === 'turn' && (state.freeMatch || state.currentTeam === team),
    half: state.half,
    pausedBy: state.pausedTeam,
    paused: state.phase === 'paused' && (state.freeMatch || state.pausedTeam === team),
    halfMs: (settings.timersEnabled && !state.freeMatch && (state.phase === 'turn' || state.phase === 'simulate')) ? Math.max(0, state.halfDeadline - Date.now()) : 0,
    halfTotal: settings.halfDuration * 1000,
    turnMs: (settings.timersEnabled && !state.freeMatch && state.phase === 'turn') ? Math.max(0, state.turnDeadline - Date.now()) : 0,
    turnTotal: settings.turnTime * 1000,
    setupMs: (state.phase === 'setup' && state.setupDeadline > 0) ? Math.max(0, state.setupDeadline - Date.now()) : 0,
    setupTotal: settings.setupTime * 1000,
    pauseMs: (state.phase === 'paused' && settings.timersEnabled) ? Math.max(0, state.pauseDeadline - Date.now()) : 0,
    pauseTotal: settings.pauseTime * 1000,
    halftimeMs: state.phase === 'halftime' ? Math.max(0, state.halftimeDeadline - Date.now()) : 0,
    timersEnabled: settings.timersEnabled,
    halftimeReady: state.halftimeReady[team],
    waiting: state.phase === 'setup' && !(connected[0] && connected[1]),
    score: state.score,
    selected: idx,
    playerNames: teams[team].players.map(p => p.name),
    rerollsLeft: state.rerollsLeft[team],
    pausesLeft: state.pausesLeft[team],
    ready: state.ready[team],
    movesLeft: settings.maxMoves - state.movesUsed,
    movedPlayers: state.movedPlayers,
    kicked: state.kicked,
    inRange: playerInRange(effTeam, idx),
    isKickoff: state.isKickoff,
    message: activeMessage(),
  };
}

// ---------------- net ----------------
function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }

function serveStatic(req, res) {
  let url = (req.url || '/').split('?')[0];
  let file;
  if (url === '/' || url === '/board.html') file = 'board.html';
  else if (url === '/remote' || url === '/remote.html') file = 'remote.html';
  else file = url.slice(1);
  const p = path.join(PUBLIC, file);
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    const ext = path.extname(p);
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(data);
  });
}

const server = http.createServer(serveStatic);
const wss = new WebSocketServer({ server });
const sockets = new Set();

wss.on('connection', (ws) => {
  sockets.add(ws);
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }

    if (msg.type === 'hello') {
      ws.role = msg.role;
      if (msg.role === 'board') {
        send(ws, { type: 'hello', roomUrl: ROOM_URL, roomCode: ROOM_CODE, qr: qrDataUrl });
      } else if (msg.role === 'remote') {
        const team = connected[0] ? (connected[1] ? -1 : 1) : 0;
        if (team === -1) { send(ws, { type: 'reject', reason: 'Room full' }); ws.close(); return; }
        ws.team = team;
        connected[team] = true;
        send(ws, { type: 'welcome', team, name: teams[team].name, color: teams[team].color, dark: teams[team].dark, teamColors: teams.map(t => ({ color: t.color, dark: t.dark })) });
      }
      return;
    }

    if (msg.type === 'reset' && ws.role === 'board') { state = newState(); message('New match — place your players'); return; }
    if ((msg.type === 'setSettings' || msg.type === 'setTeamColor' || msg.type === 'freeMatch') && ws.role === 'board') { handleRemote(-1, msg); return; }
    if (msg.type === 'camRotate' && ws.role === 'remote') {
      const dx = clamp(+msg.dx || 0, -2, 2), dy = clamp(+msg.dy || 0, -2, 2);
      if (dx || dy) for (const s of sockets) if (s.role === 'board') send(s, { type: 'camRotate', dx, dy });
      return;
    }
    if (ws.role === 'remote' && ws.team != null) handleRemote(ws.team, msg);
  });
  ws.on('close', () => {
    sockets.delete(ws);
    if (ws.role === 'remote' && ws.team != null) connected[ws.team] = false;
  });
});

function broadcast() {
  const bs = boardState();
  for (const ws of sockets) {
    if (ws.role === 'board') send(ws, bs);
    else if (ws.role === 'remote' && ws.team != null) {
      send(ws, bs);
      send(ws, remoteStatus(ws.team));
    }
  }
}

// ---------------- main loop ----------------
let last = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  update(dt);
  broadcast();
}, 16);

async function main() {
  qrDataUrl = await QRCode.toDataURL(ROOM_URL, { margin: 1, width: 240 });
  server.listen(PORT, () => {
    console.log('Paper Football 5v5 — server running');
    console.log('  Board : http://' + IP + ':' + PORT + '/');
    console.log('  Remote: ' + ROOM_URL);
    console.log('  Code  : ' + ROOM_CODE);
    console.log('(phones must be on the same Wi-Fi network)');
  });
}
main();

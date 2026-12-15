'use strict';

/* ============================================================
   Paper Football 5v5 — Phase 2 (v0.5)
   Node server: static host + WebSocket + authoritative game
   engine. Board renders state; phones send inputs.

   v0.5: per-player random 0–100 stats (power/speed/accuracy/
         toughness) rolled each match, wired into kick/move/tackle,
         plus 3 whole-roster re-rolls per team during setup.
   ============================================================ */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

// ---------------- constants (must match board.js) ----------------
const W = 1000;
const H = 640;
const GOAL_HALF = 80;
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
const TURN_TIME = 20;
const SETUP_TIME = 90;
const WIN_SCORE = 5;
const MAX_MOVES = 2;          // moves allowed per turn (on different players)
const TACKLE_DIST = 58;       // opponents within this distance trigger a tackle
const KNOCKBACK = 55;         // how far the victim is knocked back
const TACKLE_COOLDOWN = 500;  // ms between tackles
const ACC_ERR = 0.12;         // degrees of aim error per point below 100 accuracy
const REROLLS = 3;            // stat re-rolls allowed per team per match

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
  { name: 'Red',  color: '#e4572e', dark: '#a83a1b', players: [] }, // defends LEFT, attacks RIGHT
  { name: 'Blue', color: '#3b7dd8', dark: '#24518f', players: [] }, // defends RIGHT, attacks LEFT
];

let state = newState();
let connected = [false, false];
let qrDataUrl = null;

function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

function message(text, ms = 2500) { state.message = text; state.messageUntil = Date.now() + ms; }
function activeMessage() { return Date.now() < state.messageUntil ? state.message : null; }

function rollStats() {
  // floor of 20 keeps every player usable (no near-zero stats)
  const roll = () => Math.floor(Math.random() * 81) + 20; // 20..100
  return { power: roll(), speed: roll(), accuracy: roll(), toughness: roll() };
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
    phase: 'setup',            // setup | turn | simulate | goal | gameover
    currentTeam: 0,
    score: [0, 0],
    lastGoalTeam: 0,
    selected: [0, 0],          // per-team selected player index
    ready: [false, false],
    rerollsLeft: [REROLLS, REROLLS],
    joy: [null, null],         // per-team live joystick vector {dx,dy}
    mode: null,                // null | 'move' | 'kick' (turn-level)
    kicked: false,
    movesUsed: 0,
    movedPlayers: [],          // player indices already moved this turn
    moveHistory: [],           // [{idx, fx, fy}] for undo
    moveStart: null,           // origin of the current move (radius clamp / cancel)
    moveRadius: 0,             // current move radius (from speed stat)
    aim: null,                 // live aim preview {team,player,dx,dy,power}
    isKickoff: true,
    formation: null,           // snapshot of setup positions, restored after each goal
    turnDeadline: 0,
    setupDeadline: 0,          // 0 = not armed; starts once both players join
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
  state.selected[team] = nearestPlayer(team);
  state.mode = null;
  state.kicked = false;
  state.movesUsed = 0;
  state.movedPlayers = [];
  state.moveHistory = [];
  state.moveStart = null;
  state.moveRadius = 0;
  state.aim = null;
  state.turnDeadline = Date.now() + TURN_TIME * 1000;
  state.phase = 'turn';
}

function nextTurn() {
  state.isKickoff = false;
  beginTurn(1 - state.currentTeam);
}

function resetKickoff(team) {
  // restore the setup formation after a goal
  if (state.formation) {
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
  // power cap: >=90 means full power, otherwise scaled
  const maxPower = st.power >= 90 ? 1.0 : st.power / 100;
  const effPower = Math.min(power, maxPower);
  const speed = effPower * MAX_SPEED;
  // accuracy wobble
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
  state.mode = null;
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

// ---------------- movement & tackles ----------------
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
    const ox = p.x, oy = p.y;
    p.x = nx; p.y = ny;
    if (overlapsAny(t, i, false)) { p.x = ox; p.y = oy; }
  }
}

function applyTurnMovement(dt) {
  if (state.mode !== 'move') return;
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
        // higher toughness wins the tackle; tie -> random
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
  if (state.phase === 'setup') {
    applySetupMovement(dt);
    const allConnected = connected[0] && connected[1];
    if (allConnected && state.setupDeadline === 0) state.setupDeadline = Date.now() + SETUP_TIME * 1000;
    if (!allConnected) state.setupDeadline = 0; // pause while waiting for players
    if (state.ready[0] && state.ready[1]) startMatch();
    else if (allConnected && Date.now() >= state.setupDeadline) { message('Setup time up'); startMatch(); }
    return;
  }
  if (state.phase === 'turn') {
    applyTurnMovement(dt);
    applyTackles(Date.now());
    if (Date.now() >= state.turnDeadline) { message("Time's up!"); nextTurn(); }
    return;
  }
  if (state.phase === 'simulate') { stepBall(dt); return; }
  if (state.phase === 'goal') {
    state.goalTimer -= dt;
    if (state.goalTimer <= 0) {
      if (state.score[state.lastGoalTeam] >= WIN_SCORE) {
        state.phase = 'gameover';
        message(teams[state.lastGoalTeam].name + ' wins ' + state.score[0] + '-' + state.score[1] + '!', 3600000);
      } else {
        resetKickoff(1 - state.lastGoalTeam);
      }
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
      if (state.phase === 'turn' && state.currentTeam === team && state.mode === 'move' && state.moveStart && state.selected[team] != null) {
        const p = teams[team].players[state.selected[team]];
        p.x = state.moveStart.x; p.y = state.moveStart.y;
      }
      const n = clamp(Math.floor(msg.n) || 0, 0, 4);
      state.selected[team] = n;
      if (state.phase === 'turn' && state.currentTeam === team) {
        state.mode = null; state.moveStart = null; state.aim = null;
      }
      break;
    }
    case 'mode': {
      if (state.phase !== 'turn' || state.currentTeam !== team) break;
      const m = msg.mode;
      if (m === 'move') {
        const idx = state.selected[team];
        if (idx == null) break;
        if (state.movesUsed >= MAX_MOVES) { message('No moves left'); break; }
        if (state.movedPlayers.includes(idx)) { message('That player already moved'); break; }
        state.mode = 'move';
        const p = teams[team].players[idx];
        state.moveStart = { x: p.x, y: p.y };
        const sp = p.stats.speed;
        state.moveRadius = MOVE_RADIUS * (sp >= 90 ? 1.0 : Math.max(0.3, sp / 100));
        state.aim = null;
      } else if (m === 'kick') {
        if (state.kicked || state.selected[team] == null) break;
        if (!playerInRange(team, state.selected[team])) { message('Too far from the ball'); break; }
        state.mode = 'kick';
        state.moveStart = null;
        state.aim = null;
      } else {
        state.mode = null; state.moveStart = null; state.aim = null;
      }
      break;
    }
    case 'joy': {
      const dx = clamp(msg.dx, -1, 1);
      const dy = clamp(msg.dy, -1, 1);
      state.joy[team] = { dx, dy };
      if (state.phase === 'turn' && state.currentTeam === team && state.mode === 'kick' && state.selected[team] != null) {
        const mag = Math.hypot(dx, dy);
        state.aim = { team, player: state.selected[team], dx, dy, power: Math.min(mag, 1) };
      }
      break;
    }
    case 'joyRelease': {
      const j = state.joy[team];
      state.joy[team] = null;
      state.aim = null;
      if (state.phase !== 'turn' || state.currentTeam !== team) break;
      if (state.mode === 'kick') {
        if (j) {
          const mag = Math.hypot(j.dx, j.dy);
          if (mag > 0.08 && state.selected[team] != null) {
            const idx = state.selected[team];
            if (playerInRange(team, idx)) doKick(team, idx, j.dx / mag, j.dy / mag, Math.min(mag, 1));
            else message('Too far from the ball');
          }
        }
        state.mode = null; state.moveStart = null;
      } else if (state.mode === 'move') {
        const idx = state.selected[team];
        if (idx != null && state.moveStart) {
          const p = teams[team].players[idx];
          const dist = Math.hypot(p.x - state.moveStart.x, p.y - state.moveStart.y);
          if (dist > 2) {
            state.movesUsed++;
            state.movedPlayers.push(idx);
            state.moveHistory.push({ idx, fx: state.moveStart.x, fy: state.moveStart.y });
          } else {
            p.x = state.moveStart.x; p.y = state.moveStart.y;
          }
        }
        state.mode = null; state.moveStart = null;
      }
      break;
    }
    case 'cancel': {
      if (state.phase !== 'turn' || state.currentTeam !== team) break;
      state.joy[team] = null;
      if (state.mode === 'kick') {
        state.mode = null; state.aim = null;
      } else if (state.mode === 'move') {
        const idx = state.selected[team];
        if (idx != null && state.moveStart) {
          teams[team].players[idx].x = state.moveStart.x;
          teams[team].players[idx].y = state.moveStart.y;
        }
        state.mode = null; state.moveStart = null;
      } else if (state.moveHistory.length > 0) {
        const last = state.moveHistory.pop();
        const p = teams[team].players[last.idx];
        p.x = last.fx; p.y = last.fy;
        state.movesUsed--;
        state.movedPlayers = state.movedPlayers.filter(n => n !== last.idx);
        message('Move undone');
      }
      break;
    }
    case 'skip': {
      if (state.phase === 'turn' && state.currentTeam === team) {
        nextTurn();
        message(teams[state.currentTeam].name + "'s turn");
      }
      break;
    }
    case 'ready': {
      if (state.phase === 'setup') { state.ready[team] = true; message(teams[team].name + ' ready'); }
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
    currentTeam: state.currentTeam,
    turnMs: state.phase === 'turn' ? Math.max(0, state.turnDeadline - Date.now()) : 0,
    setupMs: (state.phase === 'setup' && state.setupDeadline > 0) ? Math.max(0, state.setupDeadline - Date.now()) : 0,
    waiting: state.phase === 'setup' && !(connected[0] && connected[1]),
    isKickoff: state.isKickoff,
    ball: { x: state.ball.x, y: state.ball.y, angle: state.ball.angle },
    players: [
      teams[0].players.map(p => ({ x: p.x, y: p.y, wobble: p.wobble, name: p.name, stats: p.stats })),
      teams[1].players.map(p => ({ x: p.x, y: p.y, wobble: p.wobble, name: p.name, stats: p.stats })),
    ],
    selected: state.selected,
    rerollsLeft: state.rerollsLeft,
    aim: state.aim,
    move: (state.mode === 'move' && state.moveStart && !state.isKickoff) ? { x: state.moveStart.x, y: state.moveStart.y, r: state.moveRadius } : null,
    connected,
    ready: state.ready,
    message: activeMessage(),
  };
}

function remoteStatus(team) {
  const idx = state.selected[team];
  return {
    type: 'status',
    team,
    names: [teams[0].name, teams[1].name],
    phase: state.phase,
    yourTurn: state.phase === 'turn' && state.currentTeam === team,
    turnMs: state.phase === 'turn' ? Math.max(0, state.turnDeadline - Date.now()) : 0,
    turnTotal: TURN_TIME * 1000,
    setupMs: (state.phase === 'setup' && state.setupDeadline > 0) ? Math.max(0, state.setupDeadline - Date.now()) : 0,
    setupTotal: SETUP_TIME * 1000,
    waiting: state.phase === 'setup' && !(connected[0] && connected[1]),
    score: state.score,
    selected: idx,
    playerNames: teams[team].players.map(p => p.name),
    rerollsLeft: state.rerollsLeft[team],
    ready: state.ready[team],
    movesLeft: MAX_MOVES - state.movesUsed,
    movedPlayers: state.movedPlayers,
    kicked: state.kicked,
    inRange: playerInRange(team, idx),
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
        send(ws, { type: 'welcome', team, name: teams[team].name, color: teams[team].color });
      }
      return;
    }

    if (msg.type === 'reset' && ws.role === 'board') { state = newState(); message('New match — place your players'); return; }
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
    else if (ws.role === 'remote' && ws.team != null) send(ws, remoteStatus(ws.team));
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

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
const GOAL_BAR_H = 45;        // ball centre height (px) above which it flies over the crossbar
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
const TACKLE_RANGE = 55;      // mover must end within this of an opponent (center distance)
const TACKLE_BASE_KB = 30;    // knockback base px
const TACKLE_KB_PER_GAP = 0.6;
const TACKLE_MAX_KB = 75;
const ACC_ERR = 0.12;
const CURVE_GAIN = 1.1;       // heading turn rate (rad/s) per unit curl spin
const CURVE_DECAY = 0.9;      // curl spin decay rate (/s)
const CURVE_MAX_ACCEL = 300;  // px/s^2 cap on curve lateral acceleration
const REROLLS = 3;
const GRAVITY = 900;          // px/s^2 for lob shots
const LOB_VY = 520;           // upward velocity at full lob power
const AIR_CLEAR_H = 34;       // above this height the ball flies over players

// ---------------- adjustable settings ----------------
const DEFAULT_SETTINGS = {
  // per-timer toggles (each clock independent; all on by default)
  turnTimer: true, setupTimer: true, kickoffTimer: true,
  halftimeTimer: true, matchTimer: true, pauseTimer: true,
  turnTime: 20,       // seconds per turn
  setupTime: 90,      // seconds for setup
  halfDuration: 90,   // seconds per half
  halves: 2,          // number of halves
  halftimeTime: 60,   // seconds to reposition between halves
  kickoffTime: 20,    // seconds to position around the centre circle at kickoff
  pauseTime: 30,      // seconds per timeout/pause
  pauses: 2,          // timeouts per team per match
  winScore: 3,        // goals needed to win the match
  mode: '1v1',        // '1v1' (1 phone/team) | '2v2' (2 phones/team, shared turn)
  botSlots: ['human', 'human', 'human', 'human'], // per A1,A2,B1,B2: human|easy|normal|hard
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

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomCode(len) {
  let s = '';
  for (let i = 0; i < len; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return s;
}
const ROOM_CODE = randomCode(8); // required to join as a player (in the QR link)
const MASTER_PIN = (() => {
  const env = (process.env.ROOM_MASTER_PIN || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return env.length >= 4 ? env : randomCode(6);
})();
const IP = localIP();
// PUBLIC_BASE_URL lets a tunnel/reverse-proxy URL be shared for watch + phone links, e.g. https://xyz.ngrok.app
const BASE_URL = (process.env.PUBLIC_BASE_URL || `http://${IP}:${PORT}`).replace(/\/+$/, '');
const BOARD_URL = BASE_URL + '/';
const ROOM_URL = `${BASE_URL}/remote?room=${ROOM_CODE}`;

// ---------------- teams & state (per-room, context-swapped) ----------------
const DEFAULT_TEAMS = [
  { name: 'Team A', color: '#e4572e', dark: '#a83a1b', players: [] },
  { name: 'Team B', color: '#3b7dd8', dark: '#24518f', players: [] },
];

let settings = null, teams = null, state = null;
let remoteSlots = [[], []];
let slotNames = [[null, null], [null, null]];
let botRuntime = {};
let masterWs = null;
const rooms = new Map();
let activeRoom = null;

function cloneRoomData(o) { return JSON.parse(JSON.stringify(o)); }
function makeRoom(code, pin) {
  return {
    code, masterPin: pin,
    settings: cloneRoomData(DEFAULT_SETTINGS),
    teams: cloneRoomData(DEFAULT_TEAMS),
    remoteSlots: [[], []], slotNames: [[null, null], [null, null]],
    botRuntime: {}, masterWs: null, state: null, qrDataUrl: null, botLog: [], botLogSeq: 0,
    createdAt: Date.now(),
  };
}
function activateRoom(room) {
  activeRoom = room;
  settings = room.settings; teams = room.teams; state = room.state;
  remoteSlots = room.remoteSlots; slotNames = room.slotNames;
  botRuntime = room.botRuntime; masterWs = room.masterWs;
}
function syncActiveRoom() {
  if (!activeRoom) return;
  activeRoom.state = state; activeRoom.teams = teams; activeRoom.settings = settings;
  activeRoom.remoteSlots = remoteSlots; activeRoom.slotNames = slotNames;
  activeRoom.botRuntime = botRuntime; activeRoom.masterWs = masterWs;
}
function roomUrl(room) { return `${BASE_URL}/remote?room=${room.code}`; }
function boardUrlFor(room) { return `${BASE_URL}/?room=${room.code}`; }
async function initRoom(room) {
  activateRoom(room);
  room.state = newState();
  state = room.state;
  room.qrDataUrl = await QRCode.toDataURL(roomUrl(room), { margin: 1, width: 240 });
  syncActiveRoom();
  return room;
}
const defaultRoom = makeRoom(ROOM_CODE, MASTER_PIN);
rooms.set(defaultRoom.code, defaultRoom);
activateRoom(defaultRoom);
state = newState();
syncActiveRoom();

function maxPerTeam() { return settings.mode === '2v2' ? 2 : 1; }
function teamRemoteCount(t) { return remoteSlots[t].filter(Boolean).length; }
function botDifficulty(team, slot) {
  const v = settings.botSlots[team * 2 + slot];
  return (v === 'easy' || v === 'normal' || v === 'hard') ? v : null;
}
function isBotSlot(team, slot) { return !!botDifficulty(team, slot) && !remoteSlots[team][slot]; }
function slotFilled(team, slot) { return !!remoteSlots[team][slot] || isBotSlot(team, slot); }
function botLabel(team, slot) {
  const d = botDifficulty(team, slot);
  if (!d) return null;
  const cap = d[0].toUpperCase() + d.slice(1);
  const bothBots = maxPerTeam() > 1 && isBotSlot(team, 0) && isBotSlot(team, 1);
  return 'Bot · ' + cap + (bothBots ? ' P' + (slot + 1) : '');
}
function allTeamsConnected() {
  return [0, 1].every(t => Array.from({ length: maxPerTeam() }, (_, s) => s).every(s => slotFilled(t, s)));
}
function selOf(team, slot) { return state.selectedBySlot[team][slot === 1 ? 1 : 0]; }
function firstConnectedSlot(team) {
  for (let s = 0; s < maxPerTeam(); s++) if (slotFilled(team, s)) return s;
  return 0;
}
function advanceActiveSlot(team, current) {
  const max = maxPerTeam();
  if (max <= 1) return 0;
  for (let k = 1; k <= max; k++) {
    const s = (current + k) % max;
    if (slotFilled(team, s)) return s;
  }
  return current;
}
function usersSnapshot() {
  return [0, 1].map(t => Array.from({ length: maxPerTeam() }, (_, slot) => ({
    slot,
    name: slotNames[t][slot] || botLabel(t, slot) || null,
    connected: slotFilled(t, slot),
    bot: isBotSlot(t, slot),
  })));
}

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
    activeSlot: 0,             // 2v2: which teammate controller may move next (sequential turns)
    turnSerial: 0,
    score: [0, 0],
    lastGoalTeam: 0,
    half: 1,
    halfDeadline: 0,
    firstKickoffTeam: 0,
    selectedBySlot: [[0, 0], [0, 0]], // [team][controller slot] -> player index
    ready: [false, false],
    rerollsLeft: [REROLLS, REROLLS],
    pausesLeft: [settings.pauses, settings.pauses],
    pausedTeam: null,
    pauseDeadline: 0,
    pauseStart: 0,
    halftimeDeadline: 0,
    halftimeReady: [false, false],
    kickoffTeam: 0,
    kickoffReady: [false, false],
    kickoffPasser: -1,
    kickoffPasserSlot: 0,
    kickoffSeq: null,
    subTurnUsed: false,        // 2v2: active slot already committed its one move this sub-turn
    botRerollDone: [false, false],
    kickoffDeadline: 0,
    kickoffStart: 0,
    freeMatch: false,
    stopped: false,
    _warmupWas: false,
    joyBySlot: [[null, null], [null, null]],      // move joystick per team/slot
    aims: [[null, null], [null, null]],           // aim preview per team/slot {team,slot,player,dx,dy,power,lob}
    kicked: false,
    movesUsed: 0,
    movedPlayers: [],
    moveOwners: [null, null, null, null, null],   // per player index: slot that claimed/moved it this turn
    moveHistory: [],
    undoAvailable: [[false, false], [false, false]], // per team/slot: one undo per committed move
    moveStarts: [[null, null], [null, null]],     // move-drag origin per team/slot
    moveRadii: [[0, 0], [0, 0]],
    isKickoff: true,
    formation: null,
    turnDeadline: 0,
    setupDeadline: 0,
    restTimer: 0,
    goalTimer: 0,
    tackleCooldown: 0,
    message: '',
    messageUntil: 0,
    ball: { x: W / 2, y: H / 2, vx: 0, vy: 0, angle: 0, spin: 0, h: 0, vh: 0, curl: 0 },
  };
  for (const k in botRuntime) delete botRuntime[k];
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

// Slide-resolve a movement step against player separation (and optionally the ball).
// Instead of reverting the whole step when the candidate lands too close to a
// neighbour, cancel only the inward radial component (slide tangentially around
// them). Steps that don't get closer (escaping an already-overlapped start, or
// orbiting at the same radius) are allowed untouched — so a player who starts
// a drag overlapped (e.g. after tackle knockback into a group) can always move
// away instead of freezing. `px,py` is the pre-step position, `nx,ny` the candidate.
function resolveStep(px, py, nx, ny, selfT, selfI, includeBall) {
  const obstacles = [];
  for (let tt = 0; tt < 2; tt++) {
    for (let j = 0; j < teams[tt].players.length; j++) {
      if (tt === selfT && j === selfI) continue;
      const o = teams[tt].players[j];
      obstacles.push([o.x, o.y, PLAYER_SEP]);
    }
  }
  if (includeBall) obstacles.push([state.ball.x, state.ball.y, PLAYER_R + BALL_R + 4]);
  for (let iter = 0; iter < 3; iter++) {
    for (const [ox, oy, minD] of obstacles) {
      const nd = Math.hypot(nx - ox, ny - oy);
      if (nd >= minD) continue;
      const pdx = px - ox, pdy = py - oy;
      const pd = Math.hypot(pdx, pdy);
      if (nd >= pd - 0.5) continue; // escaping / orbiting: allow
      let ux, uy;
      if (pd > 0.001) { ux = pdx / pd; uy = pdy / pd; }
      else {
        const sx0 = nx - px, sy0 = ny - py, sl = Math.hypot(sx0, sy0) || 1;
        ux = -sx0 / sl; uy = -sy0 / sl;
      }
      let sx = nx - px, sy = ny - py;
      const sn = sx * ux + sy * uy;
      if (sn < 0) { sx -= sn * ux; sy -= sn * uy; nx = px + sx; ny = py + sy; }
      const nd2 = Math.hypot(nx - ox, ny - oy);
      if (nd2 < minD && nd2 > 0.001 && pd >= minD) {
        nx = ox + (nx - ox) / nd2 * minD;
        ny = oy + (ny - oy) / nd2 * minD;
      }
    }
  }
  return [nx, ny];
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

function clearMoveAimState(team) {
  if (team == null) {
    state.moveStarts = [[null, null], [null, null]];
    state.moveRadii = [[0, 0], [0, 0]];
    state.aims = [[null, null], [null, null]];
  } else {
    state.moveStarts[team] = [null, null];
    state.moveRadii[team] = [0, 0];
    state.aims[team] = [null, null];
  }
}

function beginTurn(team) {
  state.currentTeam = team;
  state.turnSerial++;
  state.kickoffSeq = null;
  state.subTurnUsed = false;
  state.activeSlot = firstConnectedSlot(team);
  const near = nearestPlayer(team);
  state.selectedBySlot[team] = [near, near];
  state.kicked = false;
  state.movesUsed = 0;
  state.movedPlayers = [];
  state.moveOwners = [null, null, null, null, null];
  state.undoAvailable = [[false, false], [false, false]];
  state.moveHistory = [];
  clearMoveAimState();
  state.turnDeadline = Date.now() + settings.turnTime * 1000;
  state.phase = 'turn';
}

function nextTurn() {
  state.isKickoff = false;
  beginTurn(1 - state.currentTeam);
}

function enterKickoffPhase(team) {
  state.kickoffTeam = team;
  state.phase = 'kickoff';
  state.isKickoff = true;
  state.kickoffReady = [false, false];
  state.kickoffStart = Date.now();
  state.kickoffDeadline = (settings.kickoffTimer && !state.freeMatch) ? Date.now() + settings.kickoffTime * 1000 : 0;
  state.joyBySlot = [[null, null], [null, null]];
  clearMoveAimState();
  message(teams[team].name + ' kicks off — position around the centre circle');
}

function startKickoffSequence(team) {
  const slot = firstConnectedSlot(team);
  let idx = remoteSlots[team][slot] ? state.selectedBySlot[team][slot] : nearestPlayer(team);
  if (idx == null || idx < 0 || idx > 4) idx = nearestPlayer(team);
  const passer = teams[team].players[idx];
  passer.x = W / 2; passer.y = H / 2;
  // opponents inside the centre circle are pushed out to its edge
  const opp = 1 - team;
  teams[opp].players.forEach(p => {
    let dx = p.x - W / 2, dy = p.y - H / 2;
    let d = Math.hypot(dx, dy);
    if (d >= 70) return;
    if (d < 1) { dx = opp === 0 ? -1 : 1; dy = 0; d = 1; }
    p.x = clamp(W / 2 + dx / d * 70, PLAYER_R, W - PLAYER_R);
    p.y = clamp(H / 2 + dy / d * 70, PLAYER_R, H - PLAYER_R);
  });
  beginTurn(team);
  state.selectedBySlot[team] = [idx, idx];
  state.activeSlot = slot;
  state.isKickoff = true;
  state.kickoffPasser = idx;
  state.kickoffPasserSlot = slot;
  state.kickoffSeq = { team, passer: idx, stage: 'pass' };
  if (isBotSlot(team, slot)) addBotLog(team, slot, 'kickoff', `Designated taker P${idx + 1} snapped to centre spot`);
  sendSound('whistle');
  message(`${teams[team].name} kickoff — Player ${idx + 1} must pass to a teammate`);
}

function startReceiverTurn(team, receiverIdx) {
  const passerSlot = state.kickoffPasserSlot || 0;
  state.kickoffSeq = null;
  const b = state.ball;
  b.vx = 0; b.vy = 0; b.vh = 0; b.h = 0;
  beginTurn(team);
  state.selectedBySlot[team] = [receiverIdx, receiverIdx];
  state.activeSlot = passerSlot;
  state.isKickoff = false;
  message(`Player ${receiverIdx + 1} controls the kickoff pass`);
}

function startKickoffKick() {
  const team = state.kickoffTeam;
  if (settings.matchTimer && !state.freeMatch && state.halfDeadline > 0 && state.kickoffStart) {
    state.halfDeadline += Date.now() - state.kickoffStart; // kickoff setup doesn't eat half time
  }
  state.kickoffDeadline = 0;
  state.kickoffReady = [false, false];
  startKickoffSequence(team);
}

function resetKickoff(team, resetFormation = true, mode = 'positioning') {
  if (resetFormation && state.formation) {
    for (let t = 0; t < 2; t++) {
      for (let i = 0; i < 5; i++) {
        teams[t].players[i].x = state.formation[t][i].x;
        teams[t].players[i].y = state.formation[t][i].y;
      }
    }
  }
  const b = state.ball;
  b.x = W / 2; b.y = H / 2; b.vx = 0; b.vy = 0; b.angle = 0; b.spin = 0; b.h = 0; b.vh = 0; b.curl = 0;
  state.isKickoff = true;
  if (state.freeMatch) { startKickoffSequence(team); return; }
  if (mode === 'positioning') { enterKickoffPhase(team); return; }
  if (mode === 'sequence') { startKickoffSequence(team); return; }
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
  b.x = W / 2; b.y = H / 2; b.vx = 0; b.vy = 0; b.angle = 0; b.spin = 0; b.h = 0; b.vh = 0; b.curl = 0;
  state.isKickoff = true;
  enterKickoffPhase(t);
  sendSound('start');
  message(teams[t].name + ' won the coin flip — kickoff setup: position around the centre circle');
}

function stopMatch() {
  // Stop = full reset to the lobby, latched stopped: bots stay idle and the
  // match does not auto-start again until the master starts one (New/Free).
  state = newState();
  state.stopped = true;
  message('Match stopped — press New match or Free match to start again');
}

function beginFreeMatch() {
  const inPlay = ['turn', 'simulate', 'goal', 'paused'].includes(state.phase);
  const t = inPlay ? state.currentTeam : 0;
  state.freeMatch = true;
  state.stopped = false;
  state.score = [0, 0];
  state.half = 1;
  state.firstKickoffTeam = t;
  state.halfDeadline = 0;
  state.setupDeadline = 0;
  state.pausedTeam = null;
  state.pauseDeadline = 0;
  state.halftimeDeadline = 0;
  state.halftimeReady = [false, false];
  state.kickoffReady = [false, false];
  state.kickoffDeadline = 0;
  state.rerollsLeft = [REROLLS, REROLLS];
  state.pausesLeft = [settings.pauses, settings.pauses];
  state.ready = [true, true];
  state.joyBySlot = [[null, null], [null, null]];
  state.moveOwners = [null, null, null, null, null];
  clearMoveAimState();
  state.formation = [
    teams[0].players.map(p => ({ x: p.x, y: p.y })),
    teams[1].players.map(p => ({ x: p.x, y: p.y })),
  ];
  const b = state.ball;
  b.x = W / 2; b.y = H / 2; b.vx = 0; b.vy = 0; b.angle = 0; b.spin = 0; b.h = 0; b.vh = 0; b.curl = 0;
  state.isKickoff = true;
  beginTurn(t);
  sendSound('start');
  message('Free match (test) — timers off, one phone drives both teams');
}

function finishMatch() {
  const [a, b] = state.score;
  const n0 = teams[0].name, n1 = teams[1].name;
  if (a > b) message(n0 + ' wins ' + a + '-' + b + '!', 3600000);
  else if (b > a) message(n1 + ' wins ' + b + '-' + a + '!', 3600000);
  else message('Draw ' + a + '-' + b + '!', 3600000);
  sendSound('gameover');
  state.phase = 'gameover';
}

function endHalf() {
  state.ball.vx = 0; state.ball.vy = 0; state.ball.spin = 0;
  if (state.half < settings.halves) {
    state.half++;
    state.phase = 'halftime';
    state.halftimeReady = [false, false];
    state.halftimeDeadline = settings.halftimeTimer ? Date.now() + settings.halftimeTime * 1000 : 0;
    message('Half time — reposition your players' + (settings.halftimeTimer ? ' (' + settings.halftimeTime + 's)' : '') + ' — press Ready when done');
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
  clearMoveAimState();
}

function scoreGoal(teamId) {
  state.score[teamId]++;
  state.lastGoalTeam = teamId;
  state.phase = 'goal';
  state.goalTimer = 2.0;
  state.ball.vx = 0; state.ball.vy = 0; state.ball.spin = 0; state.ball.vh = 0; state.ball.curl = 0;
  sendSound('goal', { team: teamId });
  message(teams[teamId].name + ' scores!');
}

function computeCurl(team, idx, rdx, rdy, effPower) {
  const pl = teams[team].players[idx];
  const b = state.ball;
  let dx = b.x - pl.x, dy = b.y - pl.y;
  const d = Math.hypot(dx, dy);
  if (d < 1) return 0;
  dx /= d; dy /= d;
  const sinTheta = dx * rdy - dy * rdx;
  const accFactor = 0.35 + 0.65 * (pl.stats.accuracy / 100);
  return clamp(sinTheta * effPower * accFactor, -1, 1);
}

function doKick(team, idx, dx, dy, power, lob = false) {
  const pl = teams[team].players[idx];
  const st = pl.stats;
  const maxPower = st.power >= 90 ? 1.0 : st.power / 100;
  const effPower = Math.min(power, maxPower);
  const maxErr = (100 - st.accuracy) * ACC_ERR * (Math.PI / 180);
  const ang = (Math.random() * 2 - 1) * maxErr;
  const cos = Math.cos(ang), sin = Math.sin(ang);
  const rdx = dx * cos - dy * sin;
  const rdy = dx * sin + dy * cos;
  const curl = computeCurl(team, idx, rdx, rdy, effPower);
  const speed = effPower * MAX_SPEED * (lob ? 0.72 : 1) * (1 - 0.12 * Math.abs(curl));
  const b = state.ball;
  const d = PLAYER_R + BALL_R + 2;
  b.x = pl.x + rdx * d;
  b.y = pl.y + rdy * d;
  b.vx = rdx * speed;
  b.vy = rdy * speed;
  b.angle = Math.atan2(rdy, rdx);
  b.spin = 0;
  b.curl = curl;
  b.h = 0;
  b.vh = lob ? effPower * LOB_VY : 0;
  sendSound('kick', { power: Math.round(effPower * 100) / 100, lob });
  state.kicked = true;
  clearMoveAimState();
  state.restTimer = 0;
  state.phase = 'simulate';
}

// Warm-up free kick while waiting in setup: same launch math, no turn/score effects.
function doKickFree(team, idx, dx, dy, power, lob = false) {
  const pl = teams[team].players[idx];
  const st = pl.stats;
  const maxPower = st.power >= 90 ? 1.0 : st.power / 100;
  const effPower = Math.min(power, maxPower);
  const maxErr = (100 - st.accuracy) * ACC_ERR * (Math.PI / 180);
  const ang = (Math.random() * 2 - 1) * maxErr;
  const cos = Math.cos(ang), sin = Math.sin(ang);
  const rdx = dx * cos - dy * sin;
  const rdy = dx * sin + dy * cos;
  const curl = computeCurl(team, idx, rdx, rdy, effPower);
  const speed = effPower * MAX_SPEED * (lob ? 0.72 : 1) * (1 - 0.12 * Math.abs(curl));
  const b = state.ball;
  const d = PLAYER_R + BALL_R + 2;
  b.x = pl.x + rdx * d;
  b.y = pl.y + rdy * d;
  b.vx = rdx * speed;
  b.vy = rdy * speed;
  b.angle = Math.atan2(rdy, rdx);
  b.spin = 0;
  b.curl = curl;
  b.h = 0;
  b.vh = lob ? effPower * LOB_VY : 0;
  sendSound('kick', { power: Math.round(effPower * 100) / 100, lob });
}

// ---------------- physics ----------------
function stepBall(dt, free = false) {
  const b = state.ball;
  const airborne = (b.h || 0) > 0.01;
  const damp = Math.exp(-(airborne ? 0.55 : FRICTION) * dt);
  b.vx *= damp;
  b.vy *= damp;
  if (b.curl) {
    let ax = b.curl * (-b.vy) * CURVE_GAIN;
    let ay = b.curl * (b.vx) * CURVE_GAIN;
    const am = Math.hypot(ax, ay);
    if (am > CURVE_MAX_ACCEL) { ax *= CURVE_MAX_ACCEL / am; ay *= CURVE_MAX_ACCEL / am; }
    b.vx += ax * dt;
    b.vy += ay * dt;
    b.curl *= Math.exp(-CURVE_DECAY * dt);
    if (Math.abs(b.curl) < 0.001) b.curl = 0;
  }
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.angle += (b.spin + (b.curl || 0) * 6) * dt;
  b.spin *= Math.exp(-1.6 * dt);

  // lob flight: gravity + ground bounce
  if ((b.h || 0) > 0 || (b.vh || 0) > 0) {
    b.vh -= GRAVITY * dt;
    b.h += b.vh * dt;
    if (b.h <= 0) {
      b.h = 0;
      if (Math.abs(b.vh) > 70) b.vh = -b.vh * 0.42;
      else b.vh = 0;
    }
  }
  const overPlayers = (b.h || 0) > AIR_CLEAR_H;

  for (let t = 0; t < 2; t++) {
    for (let pi = 0; pi < teams[t].players.length; pi++) {
      const p = teams[t].players[pi];
      const dx = b.x - p.x, dy = b.y - p.y;
      const d = Math.hypot(dx, dy);
      const minD = PLAYER_R + BALL_R;
      if (!overPlayers && d < minD && d > 0.0001) {
        if (state.kickoffSeq && state.kickoffSeq.stage === 'pass') {
          if (t === state.kickoffSeq.team && pi !== state.kickoffSeq.passer) {
            startReceiverTurn(t, pi);
            return;
          }
          if (t !== state.kickoffSeq.team) state.kickoffSeq = null; // intercepted: sequence dead, play on
        }
        const nx = dx / d, ny = dy / d;
        b.x = p.x + nx * minD;
        b.y = p.y + ny * minD;
        const vn = b.vx * nx + b.vy * ny;
        if (vn < 0) {
          playerBounceSound(-vn);
          b.vx -= (1 + PLAYER_BOUNCE) * vn * nx;
          b.vy -= (1 + PLAYER_BOUNCE) * vn * ny;
          const tx = -ny, ty = nx;
          const vt = b.vx * tx + b.vy * ty;
          b.spin += vt * 0.02;
          if (b.curl) b.curl *= 0.4;
        }
      }
    }
  }

  const mTop = H / 2 - GOAL_HALF, mBot = H / 2 + GOAL_HALF;
  if (b.x < BALL_R) {
    if (!free && (b.h || 0) <= GOAL_BAR_H && b.y > mTop + BALL_R && b.y < mBot - BALL_R) { scoreGoal(1); return; }
    wallBounceSound(Math.abs(b.vx));
    b.x = BALL_R; b.vx = -b.vx * WALL_BOUNCE; b.spin += b.vy * 0.02; if (b.curl) b.curl *= 0.6;
  } else if (b.x > W - BALL_R) {
    if (!free && (b.h || 0) <= GOAL_BAR_H && b.y > mTop + BALL_R && b.y < mBot - BALL_R) { scoreGoal(0); return; }
    wallBounceSound(Math.abs(b.vx));
    b.x = W - BALL_R; b.vx = -b.vx * WALL_BOUNCE; b.spin += b.vy * 0.02; if (b.curl) b.curl *= 0.6;
  }
  if (b.y < BALL_R) { wallBounceSound(Math.abs(b.vy)); b.y = BALL_R; b.vy = -b.vy * WALL_BOUNCE; b.spin += b.vx * 0.02; if (b.curl) b.curl *= 0.6; }
  else if (b.y > H - BALL_R) { wallBounceSound(Math.abs(b.vy)); b.y = H - BALL_R; b.vy = -b.vy * WALL_BOUNCE; b.spin += b.vx * 0.02; if (b.curl) b.curl *= 0.6; }

  const speed = Math.hypot(b.vx, b.vy);
  if ((b.h || 0) > 0.01) {
    state.restTimer = 0;
  } else if (speed < STOP_SPEED) {
    b.vx = 0; b.vy = 0;
    if (!free) {
      state.restTimer += dt;
      if (state.restTimer > 0.12) nextTurn();
    }
  } else {
    state.restTimer = 0;
  }
}

// ---------------- movement ----------------
function applySetupMovement(dt) {
  const warmup = state.phase === 'setup' && !allTeamsConnected();
  for (let t = 0; t < 2; t++) {
    for (let slot = 0; slot < 2; slot++) {
      const j = state.joyBySlot[t][slot];
      if (!j) continue;
      const i = state.selectedBySlot[t][slot];
      if (i == null) continue;
      const p = teams[t].players[i];
      let nx = p.x + j.dx * MOVE_SPEED * dt;
      let ny = p.y + j.dy * MOVE_SPEED * dt;
      nx = clamp(nx, PLAYER_R, W - PLAYER_R);
      ny = clamp(ny, PLAYER_R, H - PLAYER_R);
      if (!warmup) {
        if (t === 0) nx = Math.min(nx, W / 2); else nx = Math.max(nx, W / 2);
        if (inGoalLane(nx, ny)) { warnGoalLane(); continue; }
      }
      [nx, ny] = resolveStep(p.x, p.y, nx, ny, t, i, false);
      p.x = clamp(nx, PLAYER_R, W - PLAYER_R);
      p.y = clamp(ny, PLAYER_R, H - PLAYER_R);
    }
  }
}

function applyFreeMovement(dt, team) {
  for (let slot = 0; slot < 2; slot++) {
    const j = state.joyBySlot[team][slot];
    if (!j) continue;
    const i = state.selectedBySlot[team][slot];
    if (i == null) continue;
    const p = teams[team].players[i];
    let nx = p.x + j.dx * MOVE_SPEED * dt;
    let ny = p.y + j.dy * MOVE_SPEED * dt;
    nx = clamp(nx, PLAYER_R, W - PLAYER_R);
    ny = clamp(ny, PLAYER_R, H - PLAYER_R);
    if (inGoalLane(nx, ny)) { warnGoalLane(); continue; }
    [nx, ny] = resolveStep(p.x, p.y, nx, ny, team, i, false);
    p.x = clamp(nx, PLAYER_R, W - PLAYER_R);
    p.y = clamp(ny, PLAYER_R, H - PLAYER_R);
  }
}

function applyTurnMovement(dt) {
  const t = state.currentTeam;
  for (let slot = 0; slot < 2; slot++) {
    const start = state.moveStarts[t][slot];
    if (!start) continue;
    const j = state.joyBySlot[t][slot];
    if (!j) continue;
    const i = state.selectedBySlot[t][slot];
    if (i == null) continue;
    const p = teams[t].players[i];
    let nx = p.x + j.dx * MOVE_SPEED * dt;
    let ny = p.y + j.dy * MOVE_SPEED * dt;
    if (!state.isKickoff) {
      const sp = p.stats.speed;
      const radius = MOVE_RADIUS * (sp >= 90 ? 1.0 : Math.max(0.3, sp / 100));
      const dx = nx - start.x, dy = ny - start.y;
      const d = Math.hypot(dx, dy);
      if (d > radius) { nx = start.x + dx / d * radius; ny = start.y + dy / d * radius; }
    }
    nx = clamp(nx, PLAYER_R, W - PLAYER_R);
    ny = clamp(ny, PLAYER_R, H - PLAYER_R);
    [nx, ny] = resolveStep(p.x, p.y, nx, ny, t, i, true);
    p.x = clamp(nx, PLAYER_R, W - PLAYER_R);
    p.y = clamp(ny, PLAYER_R, H - PLAYER_R);
  }
}

function resolveMoveTackle(moverTeam, moverIdx, moverSlot = 0) {
  const mover = teams[moverTeam].players[moverIdx];
  const oppTeam = 1 - moverTeam;
  let oppIdx = -1, oppDist = Infinity;
  teams[oppTeam].players.forEach((p, i) => {
    const d = Math.hypot(p.x - mover.x, p.y - mover.y);
    if (d < oppDist) { oppDist = d; oppIdx = i; }
  });
  if (oppIdx < 0 || oppDist > TACKLE_RANGE) return null;
  const opp = teams[oppTeam].players[oppIdx];
  const gap = mover.stats.toughness - opp.stats.toughness;
  const winChance = clamp(50 + gap * 1.5, 15, 85) / 100;
  const moverWins = Math.random() < winChance;
  const winner = moverWins ? mover : opp;
  const loser = moverWins ? opp : mover;
  const loserTeam = moverWins ? oppTeam : moverTeam;
  const loserIdx = moverWins ? oppIdx : moverIdx;
  const victimFrom = { team: loserTeam, idx: loserIdx, fx: loser.x, fy: loser.y };
  let dirx = loser.x - winner.x, diry = loser.y - winner.y;
  const dl = Math.hypot(dirx, diry);
  if (dl < 0.01) { dirx = 1; diry = 0; } else { dirx /= dl; diry /= dl; }
  const kb = Math.min(TACKLE_BASE_KB + Math.abs(gap) * TACKLE_KB_PER_GAP, TACKLE_MAX_KB);
  let nx = loser.x + dirx * kb, ny = loser.y + diry * kb;
  for (let iter = 0; iter < 10; iter++) {
    nx = clamp(nx, PLAYER_R, W - PLAYER_R);
    ny = clamp(ny, PLAYER_R, H - PLAYER_R);
    let bad = false;
    for (let t = 0; t < 2 && !bad; t++) {
      for (let i = 0; i < 5; i++) {
        if (t === loserTeam && i === loserIdx) continue;
        const p = teams[t].players[i];
        if (Math.hypot(p.x - nx, p.y - ny) < PLAYER_SEP) { bad = true; break; }
      }
    }
    if (!bad && Math.hypot(state.ball.x - nx, state.ball.y - ny) < PLAYER_R + BALL_R + 4) bad = true;
    if (!bad) break;
    nx += dirx * 8; ny += diry * 8;
  }
  loser.x = clamp(nx, PLAYER_R, W - PLAYER_R);
  loser.y = clamp(ny, PLAYER_R, H - PLAYER_R);
  const winnerTeam = moverWins ? moverTeam : oppTeam;
  const winnerIdx = moverWins ? moverIdx : oppIdx;
  sendSound('tackle', { moverWon: moverWins });
  if (isBotSlot(moverTeam, moverSlot) || [0, 1].some(sl => isBotSlot(loserTeam, sl))) {
    addBotLog(moverTeam, moverSlot, 'duel',
      `Duel P${moverIdx + 1} vs P${oppIdx + 1}: ${moverWins ? 'won' : 'lost'} (chance ${Math.round(winChance * 100)}%, gap ${gap}) — knockback ${Math.round(kb)}px`);
  }
  message(`${teams[winnerTeam].name} P${winnerIdx + 1} wins the duel! ${teams[loserTeam].name} P${loserIdx + 1} knocked back`, 2600);
  return victimFrom;
}

// ---------------- update (tick) ----------------
function update(dt) {
  if (settings.matchTimer && !state.freeMatch && (state.phase === 'turn' || state.phase === 'simulate') && Date.now() >= state.halfDeadline) {
    endHalf();
    return;
  }

  if (state.phase === 'setup') {
    applySetupMovement(dt);
    const allConnected = allTeamsConnected();
    if (!allConnected) {
      stepBall(dt, true); // warm-up free ball while waiting for players
    } else if (state._warmupWas) {
      const b = state.ball;
      b.x = W / 2; b.y = H / 2; b.vx = 0; b.vy = 0; b.angle = 0; b.spin = 0; b.h = 0; b.vh = 0; b.curl = 0;
    }
    state._warmupWas = !allConnected;
    if (settings.setupTimer && allConnected && state.setupDeadline === 0) state.setupDeadline = Date.now() + settings.setupTime * 1000;
    if (!allConnected) state.setupDeadline = 0;
    if (!state.stopped && state.ready[0] && state.ready[1]) startMatch();
    else if (!state.stopped && settings.setupTimer && allConnected && Date.now() >= state.setupDeadline) { message('Setup time up'); startMatch(); }
    return;
  }
  if (state.phase === 'turn') {
    applyTurnMovement(dt);
    if (settings.turnTimer && !state.freeMatch && Date.now() >= state.turnDeadline) { message("Time's up!"); nextTurn(); }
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
    if (settings.pauseTimer && !state.freeMatch && Date.now() >= state.pauseDeadline) { resumePlay(); message('Resuming'); }
    return;
  }
  if (state.phase === 'kickoff') {
    applySetupMovement(dt);
    const bothReady = state.kickoffReady[0] && state.kickoffReady[1];
    const timedOut = settings.kickoffTimer && state.kickoffDeadline > 0 && Date.now() >= state.kickoffDeadline;
    if (bothReady || timedOut) startKickoffKick();
    return;
  }
  if (state.phase === 'halftime') {
    applySetupMovement(dt);
    const bothReady = state.halftimeReady[0] && state.halftimeReady[1];
    const timedOut = settings.halftimeTimer && state.halftimeDeadline > 0 && Date.now() >= state.halftimeDeadline;
    if (bothReady || timedOut) {
      state.halftimeReady = [false, false];
      state.halftimeDeadline = 0;
      // The halftime positioning becomes the formation for the rest of the match.
      state.formation = snapshotFormation();
      state.halfDeadline = settings.matchTimer ? Date.now() + settings.halfDuration * 1000 : 0;
      resetKickoff(kickoffTeamForHalf(state.half), false, 'sequence');
      message('Half ' + state.half + ' — ' + teams[state.currentTeam].name + ' kicks off');
    }
    return;
  }
}

// ---------------- remote input ----------------
// Undo this controller's last committed move (once per committed move).
function doUndoMove(actTeam, effSlot) {
  if (!state.undoAvailable[actTeam][effSlot]) { message('Cancel already used — make a move to re-enable'); return false; }
  for (let i = state.moveHistory.length - 1; i >= 0; i--) {
    const h = state.moveHistory[i];
    if (h.team === actTeam && h.slot === effSlot) {
      state.moveHistory.splice(i, 1);
      const p = teams[actTeam].players[h.idx];
      p.x = h.fx; p.y = h.fy;
      if (h.victim) {
        const v = teams[h.victim.team].players[h.victim.idx];
        v.x = h.victim.fx; v.y = h.victim.fy;
      }
      state.movesUsed--;
      state.movedPlayers = state.movedPlayers.filter(n => n !== h.idx);
      state.moveOwners[h.idx] = null;
      state.undoAvailable[actTeam][effSlot] = false;
      if (!state.freeMatch) { state.activeSlot = h.slot; state.subTurnUsed = false; }
      message('Move undone');
      return true;
    }
  }
  return false;
}

function handleRemote(team, slot, msg) {
  const effSlot = slot === 1 ? 1 : 0;
  switch (msg.type) {
    case 'userName': {
      if (state.phase !== 'setup') break; // user names lock once the match starts
      if (team < 0 || team > 1) break;
      slotNames[team][effSlot] = String(msg.name || '').trim().slice(0, 14) || null;
      break;
    }
    case 'name': {
      if (state.phase !== 'setup') break; // team names lock once the match starts
      const name = String(msg.name || '').trim().slice(0, 14);
      if (name) teams[team].name = name;
      break;
    }
    case 'playerName': {
      if (state.phase !== 'setup') break;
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
      // 2v2 selection lock (turn phase, both teammate controllers human):
      // first tap holds the player for that slot; partner tapping it is blocked.
      if (state.phase === 'turn' && !state.freeMatch && selTeam === state.currentTeam && maxPerTeam() > 1) {
        const partnerSlot = effSlot === 0 ? 1 : 0;
        const bothHuman = !!remoteSlots[selTeam][effSlot] && !!remoteSlots[selTeam][partnerSlot];
        if (bothHuman) {
          const pn = clamp(Math.floor(msg.n) || 0, 0, 4);
          if (state.selectedBySlot[selTeam][partnerSlot] === pn &&
              state.selectedBySlot[selTeam][effSlot] !== pn) {
            message('Player ' + (pn + 1) + ' is held by your teammate — pick another');
            break;
          }
        }
      }
      const start = state.moveStarts[selTeam][effSlot];
      if (state.phase === 'turn' && selTeam === state.currentTeam && start && state.selectedBySlot[selTeam][effSlot] != null) {
        const curIdx = state.selectedBySlot[selTeam][effSlot];
        const p = teams[selTeam].players[curIdx];
        p.x = start.x; p.y = start.y;
        if (state.moveOwners[curIdx] === effSlot) state.moveOwners[curIdx] = null;
        state.moveStarts[selTeam][effSlot] = null; state.moveRadii[selTeam][effSlot] = 0;
      }
      const n = clamp(Math.floor(msg.n) || 0, 0, 4);
      state.selectedBySlot[selTeam][effSlot] = n;
      state.aims[selTeam][effSlot] = null;
      break;
    }
    case 'joyStart': {
      const actTeam = effectiveTeam(team);
      if (state.phase !== 'turn' || state.currentTeam !== actTeam) break;
      const idx = state.selectedBySlot[actTeam][effSlot];
      if (idx == null) break;
      if (!state.freeMatch && effSlot !== state.activeSlot) { message('Wait for your teammate to move'); break; }
      if (!state.freeMatch && maxPerTeam() > 1 && state.subTurnUsed && effSlot === state.activeSlot) { message('You already moved — shoot or End your turn'); break; }
      if (state.kickoffSeq && state.kickoffSeq.stage === 'pass') { message('Kickoff pass first — no moves before the pass'); break; }
      if (state.movesUsed >= settings.maxMoves) { message('No moves left'); break; }
      if (state.movedPlayers.includes(idx)) {
        message(state.moveOwners[idx] != null && state.moveOwners[idx] !== effSlot
          ? 'Player ' + (idx + 1) + ' already handled by your teammate'
          : 'That player already moved');
        break;
      }
      if (state.moveOwners[idx] != null && state.moveOwners[idx] !== effSlot) {
        message('Player ' + (idx + 1) + ' is being moved by your teammate'); break;
      }
      const p = teams[actTeam].players[idx];
      state.moveOwners[idx] = effSlot; // claim: the other teammate can't move this player now
      state.moveStarts[actTeam][effSlot] = { x: p.x, y: p.y };
      const sp = p.stats.speed;
      state.moveRadii[actTeam][effSlot] = MOVE_RADIUS * (sp >= 90 ? 1.0 : Math.max(0.3, sp / 100));
      state.aims[actTeam][effSlot] = null;
      break;
    }
    case 'joy': {
      const dx = clamp(msg.dx, -1, 1);
      const dy = clamp(msg.dy, -1, 1);
      state.joyBySlot[effectiveTeam(team)][effSlot] = { dx, dy };
      break;
    }
    case 'joyRelease': {
      const actTeam = effectiveTeam(team);
      state.joyBySlot[actTeam][effSlot] = null;
      if (team !== actTeam) state.joyBySlot[team][effSlot] = null;
      const start = state.moveStarts[actTeam][effSlot];
      if (state.phase === 'turn' && state.currentTeam === actTeam && start) {
        const idx = state.selectedBySlot[actTeam][effSlot];
        if (idx != null) {
          const p = teams[actTeam].players[idx];
          const dist = Math.hypot(p.x - start.x, p.y - start.y);
          if (dist > 2) {
            const victim = resolveMoveTackle(actTeam, idx, effSlot);
            state.movesUsed++;
            if (!state.movedPlayers.includes(idx)) state.movedPlayers.push(idx);
            state.moveHistory.push({ team: actTeam, slot: effSlot, idx, fx: start.x, fy: start.y, victim });
            state.undoAvailable[actTeam][effSlot] = true;
            if (!state.freeMatch && maxPerTeam() > 1) state.subTurnUsed = true; // token stays: shoot or End your turn
          } else {
            p.x = start.x; p.y = start.y;
            if (state.moveOwners[idx] === effSlot) state.moveOwners[idx] = null;
          }
        }
      }
      state.moveStarts[actTeam][effSlot] = null; state.moveRadii[actTeam][effSlot] = 0;
      break;
    }
    case 'aim': {
      const warmup = state.phase === 'setup' && !allTeamsConnected();
      const actTeam = warmup ? team : effectiveTeam(team);
      if (!warmup && (state.phase !== 'turn' || state.currentTeam !== actTeam)) break;
      if (!warmup && !state.freeMatch && maxPerTeam() > 1 && effSlot !== state.activeSlot) break; // kick rights: token holder only
      if (state.kicked || state.selectedBySlot[actTeam][effSlot] == null) break;
      if (state.kickoffSeq && state.kickoffSeq.stage === 'pass' &&
          state.selectedBySlot[actTeam][effSlot] !== state.kickoffSeq.passer) break;
      if (!playerInRange(actTeam, state.selectedBySlot[actTeam][effSlot])) break;
      const dx = clamp(msg.dx, -1, 1);
      const dy = clamp(msg.dy, -1, 1);
      const mag = Math.hypot(dx, dy);
      state.aims[actTeam][effSlot] = { team: actTeam, slot: effSlot, player: state.selectedBySlot[actTeam][effSlot], dx, dy, power: Math.min(mag, 1), lob: !!msg.lob };
      break;
    }
    case 'aimRelease': {
      const warmup = state.phase === 'setup' && !allTeamsConnected();
      const actTeam = warmup ? team : effectiveTeam(team);
      if (!warmup && (state.phase !== 'turn' || state.currentTeam !== actTeam)) { state.aims[actTeam][effSlot] = null; break; }
      if (!warmup && !state.freeMatch && maxPerTeam() > 1 && effSlot !== state.activeSlot) { state.aims[actTeam][effSlot] = null; break; }
      const a = state.aims[actTeam][effSlot];
      state.aims[actTeam][effSlot] = null;
      if (!a || state.kicked) break;
      const mag = Math.hypot(a.dx, a.dy);
      if (mag > 0.08) {
        const idx = a.player;
        if (state.kickoffSeq && state.kickoffSeq.stage === 'pass') {
          const attackDir = a.team === 0 ? 1 : -1;
          if (idx !== state.kickoffSeq.passer) { message('Only the designated kickoff taker can pass'); break; }
          if ((a.dx / mag) * attackDir > 0.15) { message('Kickoff must pass to a teammate in your own half'); break; }
        }
        if (playerInRange(a.team, idx)) {
          if (warmup) doKickFree(a.team, idx, a.dx / mag, a.dy / mag, Math.min(mag, 1), !!a.lob);
          else doKick(a.team, idx, a.dx / mag, a.dy / mag, Math.min(mag, 1), !!a.lob);
        }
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
      clearMoveAimState(actTeam); state.joyBySlot[actTeam] = [null, null];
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
      state.joyBySlot[actTeam][effSlot] = null;
      if (team !== actTeam) state.joyBySlot[team][effSlot] = null;
      const start = state.moveStarts[actTeam][effSlot];
      if (start) {
        // aborting a live drag doesn't consume the once-per-move undo
        const idx = state.selectedBySlot[actTeam][effSlot];
        if (idx != null) {
          teams[actTeam].players[idx].x = start.x;
          teams[actTeam].players[idx].y = start.y;
          if (state.moveOwners[idx] === effSlot) state.moveOwners[idx] = null;
        }
        state.moveStarts[actTeam][effSlot] = null; state.moveRadii[actTeam][effSlot] = 0;
        break;
      }
      if (state.aims[actTeam][effSlot]) { state.aims[actTeam][effSlot] = null; break; }
      doUndoMove(actTeam, effSlot);
      break;
    }
    case 'undo': {
      // big UNDO button: undo-only (never cancels aim/drag)
      const actTeam = effectiveTeam(team);
      if (state.phase !== 'turn' || state.currentTeam !== actTeam) break;
      if (state.moveStarts[actTeam][effSlot] || state.aims[actTeam][effSlot]) break;
      doUndoMove(actTeam, effSlot);
      break;
    }
    case 'endTurn': {
      // 2v2: token holder voluntarily passes the sub-turn to the partner
      if (state.freeMatch || maxPerTeam() <= 1) break;
      const actTeam = effectiveTeam(team);
      if (state.phase !== 'turn' || state.currentTeam !== actTeam) break;
      if (effSlot !== state.activeSlot) break;
      state.joyBySlot[actTeam][effSlot] = null;
      const start = state.moveStarts[actTeam][effSlot];
      if (start) { // cancel live drag without consuming the move
        const idx = state.selectedBySlot[actTeam][effSlot];
        if (idx != null) {
          const p = teams[actTeam].players[idx];
          p.x = start.x; p.y = start.y;
          if (state.moveOwners[idx] === effSlot) state.moveOwners[idx] = null;
        }
        state.moveStarts[actTeam][effSlot] = null; state.moveRadii[actTeam][effSlot] = 0;
      }
      state.aims[actTeam][effSlot] = null;
      const nextSlot = advanceActiveSlot(actTeam, effSlot);
      if (nextSlot !== effSlot) {
        state.activeSlot = nextSlot;
        state.subTurnUsed = false;
        message(teams[actTeam].name + ': ' + (slotNames[actTeam][nextSlot] || ('P' + (nextSlot + 1))) + "'s move");
      }
      break;
    }
    case 'skip': {
      if (state.phase === 'turn' && state.currentTeam === effectiveTeam(team)) {
        if (!state.freeMatch && maxPerTeam() > 1 && effSlot !== state.activeSlot) break; // End Team Turn: holder only
        nextTurn();
        message(teams[state.currentTeam].name + "'s turn");
      }
      break;
    }
    case 'ready': {
      if (state.phase === 'setup') { state.ready[team] = true; sendSound('ready'); message(teams[team].name + ' ready'); }
      else if (state.phase === 'halftime') { state.halftimeReady[team] = true; sendSound('ready'); message(teams[team].name + ' ready for next half'); }
      else if (state.phase === 'kickoff') { state.kickoffReady[team] = true; sendSound('ready'); message(teams[team].name + ' ready for kickoff'); }
      break;
    }
    case 'setTeamColor': {
      if (state.phase !== 'setup') break; // colours lock once the match starts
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
      if (typeof s.turnTimer === 'boolean') settings.turnTimer = s.turnTimer;
      if (typeof s.setupTimer === 'boolean') settings.setupTimer = s.setupTimer;
      if (typeof s.kickoffTimer === 'boolean') settings.kickoffTimer = s.kickoffTimer;
      if (typeof s.halftimeTimer === 'boolean') settings.halftimeTimer = s.halftimeTimer;
      if (typeof s.matchTimer === 'boolean') settings.matchTimer = s.matchTimer;
      if (typeof s.pauseTimer === 'boolean') settings.pauseTimer = s.pauseTimer;
      if (typeof s.turnTime === 'number') settings.turnTime = clamp(Math.round(s.turnTime), 5, 120);
      if (typeof s.setupTime === 'number') settings.setupTime = clamp(Math.round(s.setupTime), 10, 600);
      if (typeof s.halfDuration === 'number') settings.halfDuration = clamp(Math.round(s.halfDuration), 15, 600);
      if (typeof s.halves === 'number') settings.halves = clamp(Math.round(s.halves), 1, 10);
      if (typeof s.halftimeTime === 'number') settings.halftimeTime = clamp(Math.round(s.halftimeTime), 5, 300);
      if (typeof s.kickoffTime === 'number') settings.kickoffTime = clamp(Math.round(s.kickoffTime), 5, 120);
      if (typeof s.pauseTime === 'number') settings.pauseTime = clamp(Math.round(s.pauseTime), 5, 120);
      if (typeof s.pauses === 'number') settings.pauses = clamp(Math.round(s.pauses), 0, 10);
      if (typeof s.winScore === 'number') settings.winScore = clamp(Math.round(s.winScore), 1, 99);
      if (typeof s.statMin === 'number') settings.statMin = clamp(Math.round(s.statMin), 0, 90);
      if (typeof s.statTotalMin === 'number') settings.statTotalMin = clamp(Math.round(s.statTotalMin), 80, 400);
      if (typeof s.statTotalMax === 'number') settings.statTotalMax = clamp(Math.round(s.statTotalMax), settings.statTotalMin, 400);
      if (typeof s.maxMoves === 'number') settings.maxMoves = clamp(Math.round(s.maxMoves), 1, 5);
      if (state.phase === 'setup') {
        if (Array.isArray(s.teamColors)) {
          s.teamColors.slice(0, 2).forEach((c, i) => applyTeamColor(i, c));
        }
        if (typeof s.teamAColor === 'string') applyTeamColor(0, s.teamAColor);
        if (typeof s.teamBColor === 'string') applyTeamColor(1, s.teamBColor);
      }
      if (s.mode === '1v1' || s.mode === '2v2') settings.mode = s.mode;
      if (Array.isArray(s.botSlots)) {
        const allowed = ['human', 'easy', 'normal', 'hard'];
        s.botSlots.slice(0, 4).forEach((v, i) => { if (allowed.includes(v)) settings.botSlots[i] = v; });
      }
      message('Settings saved', 1500);
      break;
    }
  }
}

// ---------------- outbound snapshots ----------------
function boardState() {
  const aimNow = (state.aims[state.currentTeam] || []).find(Boolean) || state.aims[0].find(Boolean) || state.aims[1].find(Boolean) || null;
  const ms0 = state.moveStarts[state.currentTeam][0], ms1 = state.moveStarts[state.currentTeam][1];
  const moveNow = (ms0 && !state.isKickoff) ? { x: ms0.x, y: ms0.y, r: state.moveRadii[state.currentTeam][0] }
    : (ms1 && !state.isKickoff) ? { x: ms1.x, y: ms1.y, r: state.moveRadii[state.currentTeam][1] } : null;
  return {
    type: 'state',
    phase: state.phase,
    score: state.score,
    names: [teams[0].name, teams[1].name],
    teamColors: teams.map(t => ({ color: t.color, dark: t.dark })),
    currentTeam: state.currentTeam,
    freeMatch: state.freeMatch,
    stopped: state.stopped,
    half: state.half,
    pausedBy: state.pausedTeam,
    halfMs: (settings.matchTimer && !state.freeMatch && (state.phase === 'turn' || state.phase === 'simulate')) ? Math.max(0, state.halfDeadline - Date.now()) : 0,
    turnMs: (settings.turnTimer && !state.freeMatch && state.phase === 'turn') ? Math.max(0, state.turnDeadline - Date.now()) : 0,
    setupMs: (state.phase === 'setup' && state.setupDeadline > 0) ? Math.max(0, state.setupDeadline - Date.now()) : 0,
    pauseMs: (state.phase === 'paused' && settings.pauseTimer) ? Math.max(0, state.pauseDeadline - Date.now()) : 0,
    halftimeMs: (settings.halftimeTimer && state.phase === 'halftime') ? Math.max(0, state.halftimeDeadline - Date.now()) : 0,
    turnTimer: settings.turnTimer, setupTimer: settings.setupTimer, kickoffTimer: settings.kickoffTimer,
    halftimeTimer: settings.halftimeTimer, matchTimer: settings.matchTimer, pauseTimer: settings.pauseTimer,
    halftimeReady: state.halftimeReady,
    kickoffTeam: state.kickoffTeam,
    kickoffReady: state.kickoffReady,
    kickoffMs: (state.phase === 'kickoff' && state.kickoffDeadline > 0) ? Math.max(0, state.kickoffDeadline - Date.now()) : 0,
    users: usersSnapshot(),
    botLog: (activeRoom ? activeRoom.botLog : []).slice(-60),
    waiting: state.phase === 'setup' && !allTeamsConnected(),
    isKickoff: state.isKickoff,
    ball: { x: state.ball.x, y: state.ball.y, angle: state.ball.angle, h: state.ball.h || 0 },
    players: [
      teams[0].players.map(p => ({ x: p.x, y: p.y, wobble: p.wobble, name: p.name, stats: p.stats })),
      teams[1].players.map(p => ({ x: p.x, y: p.y, wobble: p.wobble, name: p.name, stats: p.stats })),
    ],
    selected: [selOf(0, 0), selOf(1, 0)],
    selectedSlots: state.selectedBySlot.map(slots => slots.slice(0, maxPerTeam())),
    rerollsLeft: state.rerollsLeft,
    pausesLeft: state.pausesLeft,
    aim: aimNow,
    aims: state.aims,
    move: moveNow,
    connected: [teamRemoteCount(0) > 0, teamRemoteCount(1) > 0],
    activeSlot: state.activeSlot,
    remoteCount: [teamRemoteCount(0), teamRemoteCount(1)],
    maxPerTeam: maxPerTeam(),
    mode: settings.mode,
    ready: state.ready,
    settings: { ...settings },
    message: activeMessage(),
  };
}

function remoteStatus(team, slot) {
  const effTeam = effectiveTeam(team);
  const effSlot = slot === 1 ? 1 : 0;
  const idx = selOf(effTeam, effSlot);
  return {
    type: 'status',
    team,
    names: [teams[0].name, teams[1].name],
    teamColors: teams.map(t => ({ color: t.color, dark: t.dark })),
    color: teams[team].color,
    phase: state.phase,
    currentTeam: state.currentTeam,
    freeMatch: state.freeMatch,
    stopped: state.stopped,
    yourTurn: state.phase === 'turn' && (state.freeMatch || state.currentTeam === team),
    activeSlot: state.activeSlot,
    canMove: state.freeMatch || state.phase !== 'turn' || state.activeSlot === effSlot,
    canCancel: state.phase === 'turn' && (state.freeMatch || state.currentTeam === team) &&
      (!!state.moveStarts[effTeam][effSlot] || !!state.aims[effTeam][effSlot] || !!state.undoAvailable[effTeam][effSlot]),
    canUndo: state.phase === 'turn' && state.currentTeam === effTeam && !!state.undoAvailable[effTeam][effSlot] &&
      !state.moveStarts[effTeam][effSlot] && !state.aims[effTeam][effSlot],
    canRotateCam: state.freeMatch || (state.phase === 'turn' && state.currentTeam === team && (maxPerTeam() === 1 || state.activeSlot === effSlot)),
    half: state.half,
    pausedBy: state.pausedTeam,
    paused: state.phase === 'paused' && (state.freeMatch || state.pausedTeam === team),
    halfMs: (settings.matchTimer && !state.freeMatch && (state.phase === 'turn' || state.phase === 'simulate')) ? Math.max(0, state.halfDeadline - Date.now()) : 0,
    halfTotal: settings.halfDuration * 1000,
    turnMs: (settings.turnTimer && !state.freeMatch && state.phase === 'turn') ? Math.max(0, state.turnDeadline - Date.now()) : 0,
    turnTotal: settings.turnTime * 1000,
    setupMs: (state.phase === 'setup' && state.setupDeadline > 0) ? Math.max(0, state.setupDeadline - Date.now()) : 0,
    setupTotal: settings.setupTime * 1000,
    pauseMs: (state.phase === 'paused' && settings.pauseTimer) ? Math.max(0, state.pauseDeadline - Date.now()) : 0,
    pauseTotal: settings.pauseTime * 1000,
    halftimeMs: (settings.halftimeTimer && state.phase === 'halftime') ? Math.max(0, state.halftimeDeadline - Date.now()) : 0,
    turnTimer: settings.turnTimer, setupTimer: settings.setupTimer, kickoffTimer: settings.kickoffTimer,
    halftimeTimer: settings.halftimeTimer, matchTimer: settings.matchTimer, pauseTimer: settings.pauseTimer,
    halftimeReady: state.halftimeReady[team],
    kickoffTeam: state.kickoffTeam,
    kickoffReady: state.kickoffReady[team],
    kickoffMs: (state.phase === 'kickoff' && state.kickoffDeadline > 0) ? Math.max(0, state.kickoffDeadline - Date.now()) : 0,
    kickoffTotal: settings.kickoffTime * 1000,
    userName: slotNames[team][effSlot] || null,
    users: usersSnapshot(),
    selectedSlots: state.selectedBySlot.map(slots => slots.slice(0, maxPerTeam())),
    waiting: state.phase === 'setup' && !allTeamsConnected(),
    slot: effSlot,
    maxPerTeam: maxPerTeam(),
    mode: settings.mode,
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

let lastWallSoundAt = 0, lastBounceSoundAt = 0;
function sendSound(name, data = {}) {
  const m = { type: 'sound', name, ...data };
  for (const s of sockets) if (s.role === 'board' && s._room === activeRoom) send(s, m);
}
function wallBounceSound(speed) {
  const now = Date.now();
  if (now - lastWallSoundAt < 90 || speed < 70) return;
  lastWallSoundAt = now;
  sendSound('wall', { speed: Math.round(speed) });
}
function playerBounceSound(speed) {
  const now = Date.now();
  if (now - lastBounceSoundAt < 120 || speed < 60) return;
  lastBounceSoundAt = now;
  sendSound('bounce', { speed: Math.round(speed) });
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache, no-store' });
  res.end(JSON.stringify(obj));
}
async function createRoomFromApi(req, res) {
  let body = {};
  try {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks).toString();
    if (raw) body = JSON.parse(raw);
  } catch { sendJson(res, 400, { error: 'Bad JSON' }); return; }
  if (rooms.size >= 100) { sendJson(res, 429, { error: 'Too many rooms — try again later' }); return; }
  let code;
  do { code = randomCode(8); } while (rooms.has(code));
  const pinRaw = typeof body.masterPin === 'string' ? body.masterPin.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
  const pin = pinRaw.length >= 4 ? pinRaw : randomCode(6);
  const room = makeRoom(code, pin);
  rooms.set(code, room);
  await initRoom(room);
  sendJson(res, 201, {
    code, masterPin: pin,
    boardUrl: boardUrlFor(room),
    masterUrl: boardUrlFor(room) + '&master=' + pin,
    remoteUrl: roomUrl(room),
  });
}

function serveStatic(req, res) {
  let url = (req.url || '/').split('?')[0];
  if (req.method === 'POST' && url === '/api/rooms') { createRoomFromApi(req, res); return; }
  if (req.method === 'GET' && url.startsWith('/api/rooms/')) {
    const code = decodeURIComponent(url.slice('/api/rooms/'.length).split('/')[0]).toUpperCase();
    const room = rooms.get(code);
    if (!room) { sendJson(res, 404, { error: 'Room not found' }); return; }
    sendJson(res, 200, { code: room.code, exists: true });
    return;
  }
  let file;
  if (url === '/' || url === '/board.html') file = 'board.html';
  else if (url === '/lobby' || url === '/lobby.html') file = 'lobby.html';
  else if (url === '/remote' || url === '/remote.html') file = 'remote.html';
  else file = url.slice(1);
  const p = path.join(PUBLIC, file);
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    const ext = path.extname(p);
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache, no-store, must-revalidate' });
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

    let room = null;
    if (msg.type === 'hello' && msg.role === 'remote') {
      room = rooms.get(String(msg.room || '').toUpperCase()) || null;
      if (!room) { send(ws, { type: 'reject', reason: 'Invalid room code — join with the QR link' }); ws.close(); return; }
    } else if (msg.type === 'hello' && msg.role === 'board') {
      room = (msg.room && rooms.get(String(msg.room).toUpperCase())) || defaultRoom;
    } else {
      room = ws._room || null;
    }
    if (!room) return;
    activateRoom(room);
    ws._room = room;
    try {
    if (msg.type === 'hello') {
      ws.role = msg.role;
      if (msg.role === 'board') {
        const pinOk = typeof msg.pin === 'string' && msg.pin.trim().toUpperCase() === room.masterPin;
        const localOnly = !process.env.PUBLIC_BASE_URL;
        const fromLoopback = localOnly && ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes((ws._socket && ws._socket.remoteAddress) || '');
        const canClaim = pinOk || (fromLoopback && (!masterWs || masterWs.readyState !== 1));
        if (canClaim) {
          if (masterWs && masterWs !== ws) { masterWs.isMaster = false; send(masterWs, { type: 'master', master: false }); }
          masterWs = ws; ws.isMaster = true;
        } else {
          ws.isMaster = (ws === masterWs);
        }
        send(ws, { type: 'hello', roomUrl: roomUrl(room), boardUrl: boardUrlFor(room), roomCode: room.code, qr: room.qrDataUrl, master: !!ws.isMaster });
      } else if (msg.role === 'remote') {
        // room code already validated during room selection above
        let team = -1, slot = -1;
        for (let t = 0; t < 2 && team < 0; t++) {
          for (let s = 0; s < maxPerTeam(); s++) {
            if (!remoteSlots[t][s]) { team = t; slot = s; remoteSlots[t][s] = ws; break; }
          }
        }
        if (team === -1) { send(ws, { type: 'reject', reason: 'Room full' }); ws.close(); return; }
        ws.team = team; ws.slot = slot;
        send(ws, { type: 'welcome', team, slot, maxPerTeam: maxPerTeam(), mode: settings.mode, name: teams[team].name, userName: slotNames[team][slot] || null, color: teams[team].color, dark: teams[team].dark, teamColors: teams.map(t => ({ color: t.color, dark: t.dark })) });
      }
      return;
    }

    if (msg.type === 'reset' && ws.role === 'board') { if (ws === masterWs) { state = newState(); message('New match — place your players'); } return; }
    // Stop works from the Room Master board OR any connected player phone,
    // in bot and human matches alike (spectator boards stay view-only).
    if (msg.type === 'stopMatch' && ws.role === 'board') { if (ws === masterWs) stopMatch(); return; }
    if (msg.type === 'stopMatch' && ws.role === 'remote') { if (state.phase !== 'setup') stopMatch(); return; }
    if ((msg.type === 'setSettings' || msg.type === 'setTeamColor' || msg.type === 'freeMatch') && ws.role === 'board') {
      if (ws === masterWs) handleRemote(-1, 0, msg); // spectators are view-only
      return;
    }
    if (msg.type === 'camRotate' && ws.role === 'remote') {
      // Camera rotation is locked to the player whose turn it is
      // (in 2v2: the active teammate; free match: anyone driving).
      const isTurnPerson = state.freeMatch
        ? true
        : (state.phase === 'turn' && ws.team === state.currentTeam && (maxPerTeam() === 1 || ws.slot === state.activeSlot));
      if (isTurnPerson) {
        const dx = clamp(+msg.dx || 0, -2, 2), dy = clamp(+msg.dy || 0, -2, 2);
        if (dx || dy) for (const s of sockets) if (s.role === 'board' && s._room === activeRoom) send(s, { type: 'camRotate', dx, dy });
      }
      return;
    }
    if (ws.role === 'remote' && ws.team != null) handleRemote(ws.team, ws.slot, msg);
    } finally { syncActiveRoom(); }
  });
  ws.on('close', () => {
    const closeRoom = ws._room || defaultRoom;
    activateRoom(closeRoom);
    sockets.delete(ws);
    if (ws.role === 'remote' && ws.team != null && ws.slot != null) {
      remoteSlots[ws.team][ws.slot] = null;
      if (!state.freeMatch && state.phase === 'turn' && state.currentTeam === ws.team && state.activeSlot === ws.slot) {
        state.activeSlot = firstConnectedSlot(ws.team);
        state.subTurnUsed = false;
      }
    }
    if (ws === masterWs) {
      // No auto-promotion: spectators stay spectators until the host re-claims with the master PIN.
      ws.isMaster = false;
      masterWs = null;
    }
    syncActiveRoom();
  });
});

function broadcast() {
  const bs = boardState();
  for (const ws of sockets) {
    if (ws._room !== activeRoom) continue;
    if (ws.role === 'board') send(ws, bs);
    else if (ws.role === 'remote' && ws.team != null) {
      send(ws, bs);
      send(ws, remoteStatus(ws.team, ws.slot));
    }
  }
}

// ---------------- bots (server-side, same input pipeline as phones) ----------------
function botKey(t, s) { return t + '-' + s; }
function botRt(t, s) {
  const k = botKey(t, s);
  if (!botRuntime[k]) {
    botRuntime[k] = { stage: 'idle', nextAt: 0, thinkFor: -1, player: -1, target: null, targets: {}, sig: '', readySig: '', lastPhase: '', lastX: 0, lastY: 0, stallSince: 0, moveDeadline: 0, nextJoyAt: 0, aimAt: 0, moveStartX: 0, moveStartY: 0, failedThisTurn: {}, botMovedThisSub: false };
  }
  return botRuntime[k];
}
function botSend(t, s, msg) { handleRemote(t, s, msg); }
// botLog lives on the active room (room.botLog / room.botLogSeq)
function addBotLog(team, slot, kind, text) {
  if (!activeRoom) return;
  activeRoom.botLog.push({
    seq: ++activeRoom.botLogSeq,
    time: new Date().toLocaleTimeString('en-GB'),
    team, slot, diff: botDifficulty(team, slot) || 'bot', kind, text,
  });
  if (activeRoom.botLog.length > 80) activeRoom.botLog.shift();
}
function botRand(a, b) { return a + Math.random() * (b - a); }
function strikerScore(p) {
  return p.stats.power * 0.9 + p.stats.accuracy * 1.0 + p.stats.speed * 0.3;
}
function botThinkDelay(diff) {
  if (diff === 'easy') return botRand(900, 1600);
  if (diff === 'hard') return botRand(200, 600);
  return botRand(500, 1000);
}
function botBetweenDelay(diff) {
  if (diff === 'easy') return botRand(400, 700);
  if (diff === 'hard') return botRand(120, 300);
  return botRand(250, 500);
}
function defaultPos(team, i) {
  const A = [[130, 200], [130, 440], [260, 120], [260, 520], [400, 320]];
  const [x, y] = A[i];
  return { x: team === 0 ? x : W - x, y };
}
function avoidLane(p) {
  const q = { x: clamp(p.x, PLAYER_R, W - PLAYER_R), y: clamp(p.y, PLAYER_R, H - PLAYER_R) };
  if (inGoalLane(q.x, q.y)) q.x = q.x < W / 2 ? GOAL_LANE_DEPTH + 16 : W - GOAL_LANE_DEPTH - 16;
  return q;
}
function assignedPlayers(team, slot) {
  if (maxPerTeam() === 1) return [0, 1, 2, 3, 4];
  return slot === 0 ? [0, 1, 2] : [3, 4];
}
function positioningSig() {
  if (state.phase === 'setup') return 'setup';
  if (state.phase === 'kickoff') return 'kickoff-' + state.kickoffTeam + '-' + state.score[0] + '-' + state.score[1];
  if (state.phase === 'halftime') return 'halftime-' + state.half;
  return state.phase;
}
function genPositionTargets(team, slot, diff) {
  const targets = {};
  const assigned = assignedPlayers(team, slot);
  if (state.phase === 'kickoff') {
    let best = 0, bd = Infinity;
    teams[team].players.forEach((p, i) => {
      const d = Math.hypot(p.x - state.ball.x, p.y - state.ball.y);
      if (d < bd) { bd = d; best = i; }
    });
    const owner = maxPerTeam() === 1 ? 0 : (best < 3 ? 0 : 1);
    if (owner === slot) {
      targets[best] = { x: state.ball.x + (team === 0 ? -45 : 45), y: state.ball.y };
    }
    return targets;
  }
  if (state.phase === 'halftime') {
    const lead = team === 0 ? state.score[0] - state.score[1] : state.score[1] - state.score[0];
    const dir = team === 0 ? 1 : -1;
    assigned.forEach(i => {
      const p = teams[team].players[i];
      const t = { x: p.x, y: p.y };
      if (lead < 0) { if (i >= 2) t.x += dir * 70; }
      else if (lead > 0) { if (i <= 1) t.x -= dir * 60; else if (i === 4) t.x -= dir * 50; }
      if (team === 0) t.x = Math.min(t.x, W / 2); else t.x = Math.max(t.x, W / 2);
      targets[i] = avoidLane(t);
    });
    return targets;
  }
  // setup formation
  assigned.forEach(i => {
    let t = defaultPos(team, i);
    if (diff === 'easy') {
      t = { x: t.x + botRand(-28, 28), y: t.y + botRand(-28, 28) };
    } else {
      // Role by stats: best striker (power+accuracy) goes forward,
      // toughest two guard the keeper lane, everyone else keeps default spots.
      const goalX = team === 0 ? 120 : W - 120;
      const fwdX = team === 0 ? 430 : W - 430;
      const byStriker = [...assigned].sort((a, b) => strikerScore(teams[team].players[b]) - strikerScore(teams[team].players[a]));
      const byTough = [...assigned].sort((a, b) => teams[team].players[b].stats.toughness - teams[team].players[a].stats.toughness);
      const striker = byStriker[0];
      const guard1 = byTough[0], guard2 = byTough[1];
      if (i === striker) t = { x: fwdX, y: 320 };
      else if (i === guard1) t = { x: goalX, y: 270 };
      else if (i === guard2) t = { x: goalX, y: 370 };
      if (diff === 'hard') {
        if (i === guard1) t.y = 250;
        else if (i === guard2) t.y = 390;
        else if (i === striker) t.x = team === 0 ? 450 : W - 450;
        else if (i === 2) t.y = 150;
        else if (i === 3) t.y = 490;
      }
    }
    if (team === 0) t.x = Math.min(t.x, W / 2); else t.x = Math.max(t.x, W / 2);
    targets[i] = avoidLane(t);
  });
  return targets;
}
function botReadyOnce(t, s, rt) {
  if (rt.readySig !== rt.sig) {
    rt.readySig = rt.sig;
    addBotLog(t, s, 'ready', state.phase === 'kickoff' ? 'Kickoff ready — taker positioned' : 'Positioning done — ready');
    botSend(t, s, { type: 'ready' });
  }
}
function botPositioningTick(t, s, rt, now) {
  const sig = positioningSig();
  if (rt.sig !== sig) {
    rt.sig = sig;
    rt.targets = genPositionTargets(t, s, botDifficulty(t, s));
    rt.player = -1; rt.target = null; rt.stallSince = 0; rt.readySig = '';
    if (state.phase === 'setup' && s === 0 && !state.botRerollDone[t]) {
      state.botRerollDone[t] = true;
      const diffs = [0, 1].map(x => botDifficulty(t, x)).filter(Boolean);
      if (diffs.length && state.rerollsLeft[t] > 0) {
        const best = diffs.includes('hard') ? 'hard' : diffs.includes('normal') ? 'normal' : 'easy';
        const avgTotal = teams[t].players.reduce((a, p) => a + p.stats.power + p.stats.speed + p.stats.accuracy + p.stats.toughness, 0) / 5;
        const should = best === 'hard' ? avgTotal < 275 : best === 'normal' ? (avgTotal < 285 && Math.random() < 0.5) : false;
        addBotLog(t, s, 'reroll', should
          ? `Re-rolled stats (team avg ${avgTotal.toFixed(0)}, ${state.rerollsLeft[t] - 1} left)`
          : `Kept stats (team avg ${avgTotal.toFixed(0)})`);
        if (should) botSend(t, s, { type: 'reroll' });
      }
    }
  }
  const entries = Object.entries(rt.targets).map(([k, v]) => ({ idx: +k, x: v.x, y: v.y }));
  if (!entries.length) {
    // kickoff: another slot owns the closest player — wait for them instead of readying early
    if (state.phase !== 'kickoff') botReadyOnce(t, s, rt);
    return;
  }
  if (rt.player < 0) {
    const e = entries[0];
    rt.player = e.idx; rt.target = { x: e.x, y: e.y };
    rt.lastX = teams[t].players[e.idx].x; rt.lastY = teams[t].players[e.idx].y;
    rt.stallSince = 0; rt.nextJoyAt = 0;
    botSend(t, s, { type: 'select', n: e.idx });
    return;
  }
  const p = teams[t].players[rt.player];
  const tgt = rt.target;
  const dist = Math.hypot(tgt.x - p.x, tgt.y - p.y);
  const movedDist = Math.hypot(p.x - rt.lastX, p.y - rt.lastY);
  if (movedDist < 0.4) { if (!rt.stallSince) rt.stallSince = now; }
  else { rt.stallSince = 0; rt.lastX = p.x; rt.lastY = p.y; }
  const done = dist < 8 || (rt.stallSince && now - rt.stallSince > 400);
  if (done) {
    botSend(t, s, { type: 'joyRelease' });
    delete rt.targets[rt.player];
    rt.player = -1; rt.target = null; rt.stallSince = 0;
    if (!Object.keys(rt.targets).length) botReadyOnce(t, s, rt);
    return;
  }
  if (now >= rt.nextJoyAt) {
    const len = dist || 1;
    const mag = Math.min(1, dist / 28);
    botSend(t, s, { type: 'joy', dx: (tgt.x - p.x) / len * mag, dy: (tgt.y - p.y) / len * mag });
    rt.nextJoyAt = now + 90;
  }
}
function moveRadiusFor(team, idx) {
  if (state.isKickoff) return Infinity;
  const sp = teams[team].players[idx].stats.speed;
  return MOVE_RADIUS * (sp >= 90 ? 1.0 : Math.max(0.3, sp / 100));
}
function laneBlockers(team, from, to, targetTeam = 1 - team) {
  const vx = to.x - from.x, vy = to.y - from.y;
  const len2 = vx * vx + vy * vy || 1;
  let count = 0, nearest = Infinity;
  teams[targetTeam].players.forEach(p => {
    const tt = ((p.x - from.x) * vx + (p.y - from.y) * vy) / len2;
    if (tt < 0.03 || tt > 0.97) return;
    const px = from.x + vx * tt, py = from.y + vy * tt;
    const d = Math.hypot(p.x - px, p.y - py);
    if (d < 34) { count++; nearest = Math.min(nearest, tt); }
  });
  return { count, nearest };
}
function openness(team, pos) {
  let m = Infinity;
  teams[1 - team].players.forEach(p => { m = Math.min(m, Math.hypot(p.x - pos.x, p.y - pos.y)); });
  return m;
}
function goalTargetFor(team) {
  const gx = team === 0 ? W : 0;
  const opp = 1 - team;
  let bestY = H / 2, bestScore = -Infinity;
  [255, 295, 320, 345, 385].forEach(y => {
    let minD = Infinity;
    [0, 1].forEach(i => { const p = teams[opp].players[i]; minD = Math.min(minD, Math.hypot(p.x - gx, p.y - y)); });
    const score = minD - Math.abs(y - H / 2) * 0.25;
    if (score > bestScore) { bestScore = score; bestY = y; }
  });
  return { x: gx, y: bestY };
}
function kickPowerFor(dist, lob) {
  return lob ? clamp(0.45 + dist / 900, 0.35, 1) : clamp(dist * FRICTION * 1.12 / MAX_SPEED, 0.22, 1);
}
function rotateAim(dx, dy, deg) {
  const a = deg * Math.PI / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return { dx: dx * c - dy * s, dy: dx * s + dy * c };
}
function chooseKick(team, slot, cands, diff) {
  const ball = state.ball;
  const scored = cands.map(idx => {
    const p = teams[team].players[idx];
    const gt = goalTargetFor(team);
    const blk = laneBlockers(team, ball, gt);
    const ownBlk = laneBlockers(team, ball, gt, team);
    const distGoal = Math.hypot(gt.x - ball.x, gt.y - ball.y);
    const need = kickPowerFor(distGoal, false);
    const cap = p.stats.power >= 90 ? 1 : p.stats.power / 100;
    const statW = diff === 'hard' ? 1.3 : diff === 'normal' ? 0.8 : 0.35;
    const score = -distGoal * 0.4 - blk.count * 140 - ownBlk.count * 100 + (need <= cap + 0.05 ? 60 : -120) + openness(team, ball) * 0.15 + strikerScore(p) * statW;
    return { idx, p, gt, blk, ownBlk, distGoal, score };
  }).sort((a, b) => b.score - a.score);
  let chosen = scored[0];
  if (diff === 'easy' && Math.random() < 0.25) chosen = scored[Math.floor(Math.random() * scored.length)];
  else if (diff === 'normal' && scored.length > 1 && Math.random() < 0.10) chosen = scored[1];

  let action, lob = false, tx, ty, power, recvIdx = -1;
  if (diff === 'hard') {
    if (chosen.blk.count === 0) action = 'shoot';
    else if (chosen.blk.nearest < 0.25 && chosen.distGoal < 520) { action = 'shoot'; lob = true; }
    else action = 'pass';
  } else if (diff === 'normal') {
    if (chosen.blk.count === 0) action = 'shoot';
    else action = Math.random() < 0.45 ? 'shoot' : 'pass';
  } else {
    action = Math.random() < 0.5 ? 'shoot' : 'pass';
    lob = Math.random() < 0.15;
  }
  if (action === 'shoot' && !lob && chosen.ownBlk && chosen.ownBlk.count > 0) lob = true; // chip over own blocker
  if (action === 'shoot') {
    tx = chosen.gt.x; ty = chosen.gt.y;
    power = kickPowerFor(chosen.distGoal, lob);
  } else {
    const receivers = teams[team].players.map((p, i) => ({ p, i }))
      .filter(r => r.i !== chosen.idx)
      .map(r => {
        const dOwnGoal = Math.hypot(r.p.x - (team === 0 ? 0 : W), r.p.y - H / 2);
        const dangerPenalty = dOwnGoal < 200 ? (200 - dOwnGoal) * 1.5 : 0;
        return {
          ...r,
          score: openness(team, r.p) * 1.2 - Math.hypot(r.p.x - ball.x, r.p.y - ball.y) * 0.35 +
            (team === 0 ? r.p.x : W - r.p.x) * 0.15 + strikerScore(r.p) * (diff === 'hard' ? 0.8 : diff === 'normal' ? 0.5 : 0.2) - dangerPenalty,
        };
      }).sort((a, b) => b.score - a.score);
    let recv = receivers[0];
    if (diff === 'easy' && receivers.length > 1 && Math.random() < 0.3) recv = receivers[Math.floor(Math.random() * receivers.length)];
    if (!recv) return null;
    recvIdx = recv.i;
    tx = recv.p.x + (team === 0 ? 18 : -18); ty = recv.p.y;
    const pblk = laneBlockers(team, ball, { x: tx, y: ty });
    lob = pblk.count > 0 && diff !== 'easy';
    const distPass = Math.hypot(tx - ball.x, ty - ball.y);
    const backward = team === 0 ? tx < ball.x : tx > ball.x;
    if (backward) lob = false; // backward lobs overshoot toward our own goal
    if (lob) {
      power = kickPowerFor(distPass, true) * 1.05;
    } else {
      power = clamp(distPass * FRICTION * 1.05 / MAX_SPEED, 0.12, 1);
      const ownGoalX = team === 0 ? 0 : W;
      if (Math.hypot(tx - ownGoalX, ty - H / 2) < 200) {
        // near our own goal: cap carry so a missed control can't roll into the net
        power = Math.min(power, clamp((distPass + 25) * FRICTION / MAX_SPEED, 0.1, 1));
      }
    }
  }
  let dx = tx - ball.x, dy = ty - ball.y;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len; dy /= len;
  // difficulty mistakes on top of the Accuracy stat wobble
  const extraErr = diff === 'easy' ? botRand(-5, 5) : diff === 'normal' ? botRand(-2, 2) : 0;
  const jitter = diff === 'easy' ? botRand(0.75, 1.25) : diff === 'normal' ? botRand(0.88, 1.12) : 1;
  const rot = rotateAim(dx, dy, extraErr);
  const finalPower = clamp(power * jitter, 0.05, 1);
  const curlEst = computeCurl(team, chosen.idx, rot.dx, rot.dy, finalPower);
  if (diff === 'hard' && action === 'shoot' && curlEst) {
    // aim off-line opposite the expected bend so the curved path reaches the target
    const comp = rotateAim(rot.dx, rot.dy, -curlEst * 16);
    rot.dx = comp.dx; rot.dy = comp.dy;
  }
  return {
    player: chosen.idx, dx: rot.dx, dy: rot.dy, power: finalPower, lob, recvIdx,
    debug: `${action} P${chosen.idx + 1} -> (${Math.round(tx)},${Math.round(ty)}) blk${chosen.blk.count} dist${Math.round(chosen.distGoal)} pow${Math.round(finalPower * 100)}%${lob ? ' LOB' : ''} err${extraErr.toFixed(1)}° curl${curlEst.toFixed(2)}`,
  };
}
function chooseMove(team, slot) {
  const ball = state.ball;
  let best = null, bestScore = -Infinity;
  teams[team].players.forEach((p, i) => {
    if (state.movedPlayers.includes(i)) return;
    const owner = state.moveOwners[i];
    if (owner != null && owner !== slot) return;
    if ((botRt(team, slot).failedThisTurn || {})[i]) return; // failed to budge this turn — try someone else
    let desired;
    if (state.isKickoff) {
      desired = { x: ball.x + (team === 0 ? -41 : 41), y: ball.y };
    } else {
      const vx = p.x - ball.x, vy = p.y - ball.y;
      const vl = Math.hypot(vx, vy) || 1;
      desired = { x: ball.x + vx / vl * (KICK_RADIUS * 0.65), y: ball.y + vy / vl * (KICK_RADIUS * 0.65) };
    }
    const fullDist = Math.hypot(desired.x - p.x, desired.y - p.y);
    const reach = moveRadiusFor(team, i);
    const step = Math.min(fullDist, reach);
    const target = fullDist > 0.01
      ? { x: p.x + (desired.x - p.x) / fullDist * step, y: p.y + (desired.y - p.y) / fullDist * step }
      : { x: p.x, y: p.y };
    const dBall = Math.hypot(p.x - ball.x, p.y - ball.y);
    const diffW = botDifficulty(team, slot) === 'hard' ? 0.9 : botDifficulty(team, slot) === 'normal' ? 0.5 : 0.15;
    let duelBonus = 0;
    if (botDifficulty(team, slot) === 'hard') {
      let nd = Infinity, nt = 0;
      teams[1 - team].players.forEach(op => {
        const od = Math.hypot(op.x - target.x, op.y - target.y);
        if (od < nd) { nd = od; nt = op.stats.toughness; }
      });
      const wc = clamp(50 + (p.stats.toughness - nt) * 1.5, 15, 85);
      if (nd <= TACKLE_RANGE && wc > 55) duelBonus = 150;
    }
    const score = -dBall + (dBall - reach <= KICK_RADIUS ? 300 : 0) + strikerScore(p) * diffW + duelBonus;
    if (score > bestScore) { bestScore = score; best = { idx: i, target, duel: duelBonus > 0 }; }
  });
  return best;
}
function startBotMove(t, s, rt, mv, now) {
  botSend(t, s, { type: 'select', n: mv.idx });
  botSend(t, s, { type: 'joyStart' });
  if (!state.moveStarts[t][s]) { rt.nextAt = now + 350; return; } // rejected (token/owner) — re-decide shortly
  addBotLog(t, s, 'move', `Move P${mv.idx + 1} -> (${Math.round(mv.target.x)},${Math.round(mv.target.y)})${mv.duel ? ' duel-seeking' : ''}`);
  rt.stage = 'moving';
  rt.player = mv.idx;
  rt.target = mv.target;
  rt.lastX = teams[t].players[mv.idx].x; rt.lastY = teams[t].players[mv.idx].y;
  rt.moveStartX = rt.lastX; rt.moveStartY = rt.lastY;
  rt.stallSince = 0;
  rt.moveDeadline = now + 2600;
  rt.nextJoyAt = 0;
}
function finishBotMove(t, s, rt, nextDelay) {
  // if the drag made ~no progress it will revert without consuming the move;
  // remember the failure this turn so chooseMove picks a different player.
  // A committed move (>2px) marks this bot's one move for the sub-turn.
  if (rt.player >= 0 && rt.target) {
    const p = teams[t].players[rt.player];
    if (p) {
      const movedDist = Math.hypot(p.x - rt.moveStartX, p.y - rt.moveStartY);
      if (movedDist < 4) rt.failedThisTurn[rt.player] = (rt.failedThisTurn[rt.player] || 0) + 1;
      else if (movedDist > 2) rt.botMovedThisSub = true;
    }
  }
  botSend(t, s, { type: 'joyRelease' });
  rt.stage = 'idle'; rt.player = -1; rt.target = null;
  rt.nextAt = Date.now() + nextDelay;
}
function botDecide(t, s, rt, now) {
  const diff = botDifficulty(t, s);
  if (state.kicked) return;
  // Kickoff touch 1: designated passer passes to the best available teammate
  if (state.kickoffSeq && state.kickoffSeq.stage === 'pass' && state.kickoffSeq.team === t) {
    const passerIdx = state.kickoffSeq.passer;
    const ball = state.ball;
    let best = null, bestScore = -Infinity;
    teams[t].players.forEach((p, i) => {
      if (i === passerIdx) return;
      const dOwn = Math.hypot(p.x - (t === 0 ? 0 : W), p.y - H / 2);
      const sc = openness(t, p) * 0.3 - Math.hypot(p.x - ball.x, p.y - ball.y) * 1.2 - (dOwn < 200 ? (200 - dOwn) * 2 : 0);
      if (sc > bestScore) { bestScore = sc; best = { p, i }; }
    });
    if (best) {
      const blk = laneBlockers(t, ball, best.p);
      const lob = blk.count > 0;
      const dist = Math.hypot(best.p.x - ball.x, best.p.y - ball.y);
      const len = dist || 1;
      addBotLog(t, s, 'kickoff-pass', `Pass P${passerIdx + 1} -> P${best.i + 1}${lob ? ' (lob)' : ''} pow100%`);
      botSend(t, s, { type: 'select', n: passerIdx });
      botSend(t, s, { type: 'aim', dx: (best.p.x - ball.x) / len, dy: (best.p.y - ball.y) / len, lob });
      if (state.aims[t][s]) {
        rt.stage = 'aiming';
        rt.aimAt = now + (diff === 'hard' ? botRand(220, 380) : botRand(300, 550));
      }
      return;
    }
  }
  const inRange = teams[t].players.map((_, i) => i).filter(i => playerInRange(t, i));
  // Strategy: if only weak shooters are in range but the best striker can still
  // be moved into range with a move to spare, bring the striker in first.
  let preferStrikerMove = false;
  if (inRange.length && diff !== 'easy' && state.movesUsed < settings.maxMoves && !state.isKickoff) {
    let bestIdx = -1, bestScore = -Infinity;
    teams[t].players.forEach((p, i) => { const sc = strikerScore(p); if (sc > bestScore) { bestScore = sc; bestIdx = i; } });
    const bestInRangeScore = Math.max(...inRange.map(i => strikerScore(teams[t].players[i])));
    const bp = teams[t].players[bestIdx];
    const dBall = Math.hypot(bp.x - state.ball.x, bp.y - state.ball.y);
    const movable = !state.movedPlayers.includes(bestIdx) && (state.moveOwners[bestIdx] == null || state.moveOwners[bestIdx] === s);
    if (bestIdx >= 0 && !inRange.includes(bestIdx) && movable &&
        dBall - moveRadiusFor(t, bestIdx) <= KICK_RADIUS && bestScore - bestInRangeScore > 35) {
      preferStrikerMove = true;
    }
  }
  if (inRange.length && !preferStrikerMove) {
    const shot = chooseKick(t, s, inRange, diff);
    if (shot) {
      addBotLog(t, s, shot.lob ? 'lob' : (shot.debug && shot.debug.startsWith('pass') ? 'pass' : 'shoot'), shot.debug || 'Kick');
      botSend(t, s, { type: 'select', n: shot.player });
      botSend(t, s, { type: 'aim', dx: shot.dx, dy: shot.dy, lob: shot.lob });
      if (state.aims[t][s]) {
        rt.stage = 'aiming';
        rt.aimAt = now + (diff === 'hard' ? botRand(220, 380) : botRand(300, 550));
        return;
      }
    }
  }
  if (rt.botMovedThisSub) {
    // one move per sub-turn: shoot (handled above) or pass back to the partner
    const partnerSlotB = s === 0 ? 1 : 0;
    if (maxPerTeam() > 1 && slotFilled(t, partnerSlotB)) {
      addBotLog(t, s, 'end-turn', 'Passed turn to teammate');
      botSend(t, s, { type: 'endTurn' });
      rt.botMovedThisSub = false;
      rt.nextAt = now + botBetweenDelay(diff);
      return;
    }
    rt.botMovedThisSub = false; // solo slot (partner slot empty): carry on
  }
  if (state.movesUsed < settings.maxMoves) {
    const mv = chooseMove(t, s);
    if (mv) { startBotMove(t, s, rt, mv, now); return; }
  }
  rt.nextAt = now + botBetweenDelay(diff);
  addBotLog(t, s, 'skip', 'No shot available — skip turn');
  botSend(t, s, { type: 'skip' });
}
function botTurnTick(t, s, rt, now) {
  const diff = botDifficulty(t, s);
  const eligible = state.freeMatch || state.activeSlot === s;
  if (!eligible) { rt.stage = 'idle'; rt.player = -1; rt.botMovedThisSub = false; return; }
  if (rt.stage === 'idle') {
    if (rt.thinkFor !== state.turnSerial) { rt.thinkFor = state.turnSerial; rt.failedThisTurn = {}; rt.botMovedThisSub = false; rt.nextAt = now + botThinkDelay(diff); }
    if (now < rt.nextAt) return;
    botDecide(t, s, rt, now);
    return;
  }
  if (rt.stage === 'moving') {
    const p = teams[t].players[rt.player];
    if (!p || !rt.target) { rt.stage = 'idle'; return; }
    const dist = Math.hypot(rt.target.x - p.x, rt.target.y - p.y);
    const md = Math.hypot(p.x - rt.lastX, p.y - rt.lastY);
    if (md < 0.4) { if (!rt.stallSince) rt.stallSince = now; }
    else { rt.stallSince = 0; rt.lastX = p.x; rt.lastY = p.y; }
    if (dist < 7 || now > rt.moveDeadline || (rt.stallSince && now - rt.stallSince > 400)) {
      finishBotMove(t, s, rt, botBetweenDelay(diff));
      return;
    }
    if (now >= rt.nextJoyAt) {
      const len = dist || 1;
      const mag = Math.min(1, dist / 26);
      botSend(t, s, { type: 'joy', dx: (rt.target.x - p.x) / len * mag, dy: (rt.target.y - p.y) / len * mag });
      rt.nextJoyAt = now + 90;
    }
    return;
  }
  if (rt.stage === 'aiming') {
    if (now >= rt.aimAt) {
      botSend(t, s, { type: 'aimRelease' });
      rt.stage = 'idle';
      rt.nextAt = now + 300;
    }
  }
}
function botTick() {
  if (state.stopped) return; // latched stop: bots stay idle in the lobby
  const now = Date.now();
  for (let t = 0; t < 2; t++) {
    for (let s = 0; s < maxPerTeam(); s++) {
      const rt = botRt(t, s);
      if (!isBotSlot(t, s)) {
        if (rt.stage === 'moving') botSend(t, s, { type: 'joyRelease' });
        if (rt.stage === 'aiming') botSend(t, s, { type: 'aimRelease' });
        if (rt.stage !== 'idle') { rt.stage = 'idle'; rt.player = -1; }
        continue;
      }
      if (rt.lastPhase && rt.lastPhase !== state.phase) {
        if (rt.stage === 'moving') botSend(t, s, { type: 'joyRelease' });
        if (rt.stage === 'aiming') botSend(t, s, { type: 'aimRelease' });
        rt.stage = 'idle'; rt.player = -1; rt.target = null;
      }
      rt.lastPhase = state.phase;
      if (state.phase === 'setup' || state.phase === 'kickoff' || state.phase === 'halftime') {
        if (rt.stage === 'moving' || rt.stage === 'aiming') { rt.stage = 'idle'; rt.player = -1; }
        botPositioningTick(t, s, rt, now);
      } else if (state.phase === 'turn') {
        botTurnTick(t, s, rt, now);
      } else {
        rt.stage = 'idle';
      }
    }
  }
}

// ---------------- main loop (per room) ----------------
let last = Date.now();
let lastCleanupAt = 0;
setInterval(() => {
  const now = Date.now();
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  for (const room of rooms.values()) {
    activateRoom(room);
    update(dt);
    botTick();
    broadcast();
    syncActiveRoom();
    room.lastPlayAt = now;
  }
  if (now - lastCleanupAt > 60000) {
    lastCleanupAt = now;
    for (const [code, room] of [...rooms.entries()]) {
      if (room === defaultRoom) continue;
      const inUse = [...sockets].some(s => s._room === room);
      if (!inUse && now - (room.lastPlayAt || room.createdAt) > 30 * 60 * 1000) rooms.delete(code);
    }
  }
}, 16);

async function main() {
  defaultRoom.qrDataUrl = await QRCode.toDataURL(roomUrl(defaultRoom), { margin: 1, width: 240 });
  server.listen(PORT, () => {
    console.log('Paper Football 5v5 — server running');
    console.log('  Board : http://' + IP + ':' + PORT + '/');
    console.log('  Lobby : ' + BASE_URL + '/lobby');
    console.log('  Remote: ' + roomUrl(defaultRoom));
    console.log('  Code  : ' + defaultRoom.code);
    console.log('  Master: ' + boardUrlFor(defaultRoom) + '&master=' + defaultRoom.masterPin + '  (keep private — only open this yourself)');
    console.log('(phones must be on the same Wi-Fi network)');
  });
}
main();

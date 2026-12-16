/* Board 3D view: renders the authoritative server state as a paper diorama.
   Display only — reads state from board.js via the 'pf:state' event.
   Coordinates: 1 world unit = 10 server px; field centre at the origin,
   server x -> world x, server y -> world z, world y is up. */

import * as THREE from 'three';
import { CSS2DRenderer, CSS2DObject } from './vendor/CSS2DRenderer.js';

// ---------------- constants (mirror server.js) ----------------
const W = 1000, H = 640, S = 0.1;
const GOAL_HALF = 80, PLAYER_R = 20, BALL_R = 13, KICK_RADIUS = 72;
const FRICTION = 2.3, STOP_SPEED = 12, WALL_BOUNCE = 0.72, MAX_SPEED = 950;
const TEAMS = [
  { color: '#e4572e', dark: '#a83a1b' },
  { color: '#3b7dd8', dark: '#24518f' },
];
const wx = (x) => (x - W / 2) * S;
const wz = (y) => (y - H / 2) * S;
const FW = W * S, FH = H * S;          // 100 x 64
const GZ = GOAL_HALF * S;              // goal half width (8)
const GOAL_DEPTH = 4, GOAL_HEIGHT = 4;
const LANE_D = 9, LANE_W = 18; // keeper lane on the ground: 90px deep, goal mouth +10px pad each side

// player model dimensions (A-frame sign: height, foot offset along x, half width along z)
const P_H = 4.6, P_F = 1.9, P_W = 1.7;
const BALL_WR = BALL_R * S;

const container = document.getElementById('stage3d');
const banner = document.getElementById('banner3d');

// ---------------- renderer ----------------
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
} catch (err) {
  console.warn('WebGL unavailable, falling back to 2D', err);
  if (window.pfSetView) window.pfSetView('2d', true);
  throw err;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
container.appendChild(renderer.domElement);

const labelRenderer = new CSS2DRenderer();
labelRenderer.domElement.style.position = 'absolute';
labelRenderer.domElement.style.top = '0';
labelRenderer.domElement.style.left = '0';
labelRenderer.domElement.style.pointerEvents = 'none';
container.appendChild(labelRenderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#2a2118');
scene.fog = new THREE.Fog('#2a2118', 140, 300);

const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 600);
camera.position.set(0, 78, 52);

// ---------------- lights ----------------
scene.add(new THREE.HemisphereLight('#fff6e5', '#5a4630', 0.95));
const sun = new THREE.DirectionalLight('#ffe8c4', 1.7);
sun.position.set(-30, 80, 40);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 50, bottom: -50, near: 1, far: 220 });
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.02;
scene.add(sun);

// ---------------- helpers ----------------
function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat); }
  return t;
}

function pencilLine(ctx, x1, y1, x2, y2, passes = 2) {
  for (let k = 0; k < passes; k++) {
    const j = () => (Math.random() - 0.5) * 2.2;
    ctx.beginPath();
    ctx.moveTo(x1 + j(), y1 + j());
    const mx = (x1 + x2) / 2 + j() * 1.5, my = (y1 + y2) / 2 + j() * 1.5;
    ctx.quadraticCurveTo(mx, my, x2 + j(), y2 + j());
    ctx.stroke();
  }
}

function pencilCircle(ctx, cx, cy, r, passes = 2) {
  for (let k = 0; k < passes; k++) {
    ctx.beginPath();
    const n = 64;
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const rr = r + (Math.random() - 0.5) * 1.6;
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function easeAngle(cur, target, k) {
  let d = target - cur;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return cur + d * k;
}

// field direction (dx,dy) -> yaw so local +x points along it
const yawOf = (dx, dy) => Math.atan2(-dy, dx);

// ---------------- table ----------------
{
  const tex = canvasTex(1024, 1024, (ctx, w, h) => {
    ctx.fillStyle = '#7d5232';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 260; i++) {
      const y = Math.random() * h;
      ctx.strokeStyle = `rgba(${Math.random() < 0.5 ? '50,28,12' : '150,100,60'},${0.08 + Math.random() * 0.14})`;
      ctx.lineWidth = 1 + Math.random() * 4;
      ctx.beginPath();
      ctx.moveTo(0, y);
      for (let x = 0; x <= w; x += 64) ctx.lineTo(x, y + Math.sin(x * 0.01 + i) * 3);
      ctx.stroke();
    }
    for (let p = 0; p < 4; p++) { // planks
      ctx.fillStyle = 'rgba(30,15,5,0.35)';
      ctx.fillRect(0, (p * h) / 4, w, 3);
    }
  }, 3);
  const table = new THREE.Mesh(
    new THREE.PlaneGeometry(420, 420).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8 })
  );
  table.position.y = -0.05;
  table.receiveShadow = true;
  scene.add(table);
}

// ---------------- paper field ----------------
const SHEET_MX = 60, SHEET_MY = 50; // margin in server px
{
  const PX = 2; // canvas px per server px
  const cw = (W + SHEET_MX * 2) * PX, ch = (H + SHEET_MY * 2) * PX;
  const tex = canvasTex(cw, ch, (ctx) => {
    const X = (x) => (x + SHEET_MX) * PX, Y = (y) => (y + SHEET_MY) * PX;
    ctx.fillStyle = '#f4ecd8';
    ctx.fillRect(0, 0, cw, ch);
    for (let i = 0; i < 9000; i++) { // paper fibre speckle
      ctx.fillStyle = `rgba(120,100,70,${Math.random() * 0.05})`;
      ctx.fillRect(Math.random() * cw, Math.random() * ch, 2, 2);
    }
    ctx.strokeStyle = 'rgba(80,120,170,0.16)'; // graph paper
    ctx.lineWidth = 1.5;
    for (let x = -SHEET_MX + ((SHEET_MX) % 40); x <= W + SHEET_MX; x += 40) { ctx.beginPath(); ctx.moveTo(X(x), 0); ctx.lineTo(X(x), ch); ctx.stroke(); }
    for (let y = -SHEET_MY + ((SHEET_MY) % 40); y <= H + SHEET_MY; y += 40) { ctx.beginPath(); ctx.moveTo(0, Y(y)); ctx.lineTo(cw, Y(y)); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(60,45,30,0.6)';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    pencilLine(ctx, X(0), Y(0), X(W), Y(0));
    pencilLine(ctx, X(0), Y(H), X(W), Y(H));
    pencilLine(ctx, X(0), Y(0), X(0), Y(H));
    pencilLine(ctx, X(W), Y(0), X(W), Y(H));
    pencilLine(ctx, X(W / 2), Y(0), X(W / 2), Y(H));
    pencilCircle(ctx, X(W / 2), Y(H / 2), 70 * PX);
    ctx.fillStyle = 'rgba(60,45,30,0.6)';
    ctx.beginPath(); ctx.arc(X(W / 2), Y(H / 2), 6, 0, Math.PI * 2); ctx.fill();
    for (const side of [0, 1]) { // penalty boxes
      const x0 = side ? W : 0, d = side ? -1 : 1;
      const bx = x0 + d * 120, gy0 = H / 2 - 150, gy1 = H / 2 + 150;
      pencilLine(ctx, X(x0), Y(gy0), X(bx), Y(gy0));
      pencilLine(ctx, X(bx), Y(gy0), X(bx), Y(gy1));
      pencilLine(ctx, X(bx), Y(gy1), X(x0), Y(gy1));
      const sx = x0 + d * 50;
      pencilLine(ctx, X(x0), Y(H / 2 - 100), X(sx), Y(H / 2 - 100), 1);
      pencilLine(ctx, X(sx), Y(H / 2 - 100), X(sx), Y(H / 2 + 100), 1);
      pencilLine(ctx, X(sx), Y(H / 2 + 100), X(x0), Y(H / 2 + 100), 1);
    }
  });
  const sheet = new THREE.Mesh(
    new THREE.PlaneGeometry(FW + SHEET_MX * 2 * S, FH + SHEET_MY * 2 * S).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 })
  );
  sheet.receiveShadow = true;
  scene.add(sheet);
}

// ---------------- cardboard walls ----------------
{
  const mat = new THREE.MeshStandardMaterial({ color: '#c9a77a', roughness: 0.9 });
  const t = 0.6, h = 1.2;
  const add = (w, d, x, z) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, h / 2, z);
    m.castShadow = true; m.receiveShadow = true;
    scene.add(m);
  };
  add(FW + t * 2, t, 0, -FH / 2 - t / 2);
  add(FW + t * 2, t, 0, FH / 2 + t / 2);
  const segLen = FH / 2 - GZ;
  for (const s of [-1, 1]) {
    add(t, segLen, s * (FW / 2 + t / 2), -(GZ + segLen / 2));
    add(t, segLen, s * (FW / 2 + t / 2), GZ + segLen / 2);
  }
}

// ---------------- folded-paper goals ----------------
{
  const paper = new THREE.MeshStandardMaterial({ color: '#fbf7ee', roughness: 0.9 });
  const netTex = canvasTex(256, 128, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(90,75,55,0.75)';
    ctx.lineWidth = 2;
    for (let x = 0; x <= w; x += 16) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 0; y <= h; y += 16) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  });
  const net = new THREE.MeshStandardMaterial({ map: netTex, transparent: true, side: THREE.DoubleSide, depthWrite: false, roughness: 1 });
  for (const s of [-1, 1]) {
    const g = new THREE.Group();
    const x0 = s * FW / 2;
    const box = (w, h, d, x, y, z) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), paper);
      m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; g.add(m);
    };
    box(0.5, GOAL_HEIGHT, 0.5, x0, GOAL_HEIGHT / 2, -GZ);
    box(0.5, GOAL_HEIGHT, 0.5, x0, GOAL_HEIGHT / 2, GZ);
    box(0.5, 0.5, GZ * 2 + 0.5, x0, GOAL_HEIGHT, 0);
    const xb = x0 + s * GOAL_DEPTH;
    const back = new THREE.Mesh(new THREE.PlaneGeometry(GZ * 2, GOAL_HEIGHT), net);
    back.rotation.y = Math.PI / 2; back.position.set(xb, GOAL_HEIGHT / 2, 0); g.add(back);
    for (const z of [-GZ, GZ]) {
      const side = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_DEPTH, GOAL_HEIGHT), net);
      side.position.set(x0 + s * GOAL_DEPTH / 2, GOAL_HEIGHT / 2, z); g.add(side);
    }
    const top = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_DEPTH, GZ * 2), net);
    top.rotation.x = -Math.PI / 2; top.position.set(x0 + s * GOAL_DEPTH / 2, GOAL_HEIGHT, 0); g.add(top);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_DEPTH, GZ * 2).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: '#e9dfc6', roughness: 1 }));
    floor.position.set(x0 + s * GOAL_DEPTH / 2, 0.01, 0); floor.receiveShadow = true; g.add(floor);
    const lane = new THREE.Mesh(
      new THREE.PlaneGeometry(LANE_D, LANE_W).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#c83228', transparent: true, opacity: 0.20, depthWrite: false })
    );
    lane.position.set(x0 - s * LANE_D / 2, 0.02, 0);
    g.add(lane);
    scene.add(g);
  }
}

// ---------------- paper players (A-frame warning-sign boards) ----------------
function panelTexture(color, dark, num) {
  return canvasTex(256, 384, (ctx, w, h) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) {
      ctx.fillStyle = `rgba(0,0,0,${Math.random() * 0.05})`;
      ctx.fillRect(Math.random() * w, Math.random() * h, 2, 2);
    }
    ctx.strokeStyle = dark;
    ctx.lineWidth = 14;
    ctx.strokeRect(7, 7, w - 14, h - 14);
    ctx.font = 'bold 200px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 16; ctx.strokeStyle = dark;
    ctx.strokeText(String(num), w / 2, h * 0.56);
    ctx.fillStyle = '#fff';
    ctx.fillText(String(num), w / 2, h * 0.56);
  });
}

function wingGeometry(verts, uvs) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts.flat(), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs.flat(), 2));
  g.computeVertexNormals();
  return g;
}

// A-frame sign: ridge along z at the top, panels splay down to feet at x = ±P_F.
// Front panel faces +x (the player's facing), back panel faces -x.
// Winding keeps each panel's outside as the front face.
const RIDGE_L = [0, P_H, -P_W], RIDGE_R = [0, P_H, P_W];
const FRONT_FOOT_L = [P_F, 0, -P_W], FRONT_FOOT_R = [P_F, 0, P_W];
const BACK_FOOT_L = [-P_F, 0, -P_W], BACK_FOOT_R = [-P_F, 0, P_W];
const GEO_FRONT = wingGeometry(
  [RIDGE_L, RIDGE_R, FRONT_FOOT_R, RIDGE_L, FRONT_FOOT_R, FRONT_FOOT_L],
  [[1, 1], [0, 1], [0, 0], [1, 1], [0, 0], [1, 0]]);
const GEO_BACK = wingGeometry(
  [RIDGE_L, BACK_FOOT_R, RIDGE_R, RIDGE_L, BACK_FOOT_L, BACK_FOOT_R],
  [[0, 1], [1, 0], [1, 1], [0, 1], [0, 0], [1, 0]]);
const INSIDE_MAT = new THREE.MeshStandardMaterial({ color: '#fbf7ee', roughness: 0.95, side: THREE.BackSide });
const GLOW_GEO = new THREE.RingGeometry(2.5, 3.1, 40).rotateX(-Math.PI / 2);
const SHADOW_GEO = new THREE.CircleGeometry(1.0, 3);

function makePlayer(t, i) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const { color, dark } = TEAMS[t];
  const panelMat = new THREE.MeshStandardMaterial({ map: panelTexture(color, dark, i + 1), roughness: 0.8 });
  for (const geo of [GEO_FRONT, GEO_BACK]) {
    const outside = new THREE.Mesh(geo, panelMat);
    outside.castShadow = true; outside.receiveShadow = true;
    const inside = new THREE.Mesh(geo, INSIDE_MAT);
    inside.receiveShadow = true;
    body.add(outside, inside);
  }

  const glow = new THREE.Mesh(GLOW_GEO, new THREE.MeshBasicMaterial({ color: '#f4c430', transparent: true, opacity: 0.85, depthWrite: false }));
  glow.position.y = 0.04;
  glow.visible = false;
  root.add(glow);

  const el = document.createElement('div');
  el.className = 'lbl3d';
  el.style.setProperty('--c', color);
  const label = new CSS2DObject(el);
  label.position.set(0, P_H + 1.4, 0);
  root.add(label);

  scene.add(root);
  return {
    root, body, glow, el, label, panelMat,
    cur: null, target: null, prevTarget: null,
    vel: { x: 0, y: 0 }, yaw: t === 0 ? 0 : Math.PI,
    tumble: 0, tumbleAxis: new THREE.Vector3(1, 0, 0), wobble: 0,
  };
}
const players = [0, 1].map((t) => [0, 1, 2, 3, 4].map((i) => makePlayer(t, i)));

// ---------------- crumpled paper ball ----------------
const ball = (() => {
  const geo = new THREE.IcosahedronGeometry(BALL_WR, 2);
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  const hash = (x, y, z) => {
    const s = Math.sin(Math.round(x * 1000) * 12.9898 + Math.round(y * 1000) * 78.233 + Math.round(z * 1000) * 37.719) * 43758.5453;
    return s - Math.floor(s);
  };
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const k = 0.82 + hash(v.x, v.y, v.z) * 0.3; // same vertex -> same jitter, no cracks
    v.multiplyScalar(k);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#fbf7ee', roughness: 1, flatShading: true }));
  m.castShadow = true;
  m.position.set(0, BALL_WR, 0);
  scene.add(m);
  return { mesh: m, cur: null, target: null, prevTarget: null, vel: { x: 0, y: 0 } };
})();

// ---------------- indicators ----------------
function dashedRing(radius, width, color, opacity, dashes) {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
  const seg = (Math.PI * 2) / dashes;
  for (let k = 0; k < dashes; k++) {
    g.add(new THREE.Mesh(new THREE.RingGeometry(radius - width / 2, radius + width / 2, 4, 1, k * seg, seg * 0.55), mat));
  }
  g.rotation.x = -Math.PI / 2;
  g.position.y = 0.05;
  return g;
}
function disposeGroup(g) { g.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); }

const kickRing = dashedRing(KICK_RADIUS * S, 0.18, '#5b4528', 0.45, 36);
kickRing.visible = false;
scene.add(kickRing);

let moveRing = null, moveRingR = 0;

const aimMat = new THREE.MeshBasicMaterial({ color: '#5b4528', transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide });
const aimMesh = new THREE.Mesh(new THREE.BufferGeometry(), aimMat);
aimMesh.position.y = 0.07;
aimMesh.visible = false;
scene.add(aimMesh);
const pctEl = document.createElement('div');
pctEl.className = 'pct3d';
const pctLabel = new CSS2DObject(pctEl);
pctLabel.visible = false;
scene.add(pctLabel);

const MAX_DOTS = 140;
const dots = new THREE.InstancedMesh(
  new THREE.CircleGeometry(0.26, 10).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: '#3a2a18', transparent: true, opacity: 0.5, depthWrite: false }),
  MAX_DOTS
);
dots.count = 0;
dots.position.y = 0.06;
scene.add(dots);

function arrowGeometry(len) {
  const w = 0.22, hw = 0.85, hl = 1.6;
  const L = Math.max(len, hl + 0.2);
  const sh = new THREE.Shape();
  sh.moveTo(0, -w); sh.lineTo(L - hl, -w); sh.lineTo(L - hl, -hw); sh.lineTo(L, 0);
  sh.lineTo(L - hl, hw); sh.lineTo(L - hl, w); sh.lineTo(0, w); sh.closePath();
  return new THREE.ShapeGeometry(sh).rotateX(-Math.PI / 2);
}

// client-side copy of the server ball physics (ignores accuracy wobble + players)
function predictPath(p, dirx, diry, power, stats, lob = false, ballPos = null) {
  const maxPower = stats.power >= 90 ? 1 : stats.power / 100;
  const eff = Math.min(power, maxPower);
  const d = PLAYER_R + BALL_R + 2;
  let x = p.x + dirx * d, y = p.y + diry * d;
  let curl = 0;
  if (ballPos) {
    let dx0 = ballPos.x - p.x, dy0 = ballPos.y - p.y;
    const dl = Math.hypot(dx0, dy0);
    if (dl >= 1) {
      dx0 /= dl; dy0 /= dl;
      const sinTheta = dx0 * diry - dy0 * dirx;
      const accFactor = 0.35 + 0.65 * (stats.accuracy / 100);
      curl = Math.max(-1, Math.min(1, sinTheta * eff * accFactor));
    }
  }
  const speed = eff * MAX_SPEED * (lob ? 0.72 : 1) * (1 - 0.12 * Math.abs(curl));
  let vx = dirx * speed, vy = diry * speed;
  let h = 0, vh = lob ? eff * 520 : 0;
  const pts = [];
  const dt = 1 / 60, mTop = H / 2 - GOAL_HALF, mBot = H / 2 + GOAL_HALF;
  for (let step = 0; step < 600 && pts.length < MAX_DOTS; step++) {
    const damp = Math.exp(-((h > 0.01) ? 0.55 : FRICTION) * dt);
    vx *= damp; vy *= damp;
    if (curl) {
      let ax = curl * (-vy) * 1.1, ay = curl * vx * 1.1;
      const am = Math.hypot(ax, ay);
      if (am > 300) { ax *= 300 / am; ay *= 300 / am; }
      vx += ax * dt; vy += ay * dt;
      curl *= Math.exp(-0.9 * dt);
      if (Math.abs(curl) < 0.001) curl = 0;
    }
    x += vx * dt; y += vy * dt;
    if (h > 0 || vh > 0) {
      vh -= 900 * dt; h += vh * dt;
      if (h <= 0) { h = 0; vh = (Math.abs(vh) > 70) ? -vh * 0.42 : 0; }
    }
    let goal = false;
    if (x < BALL_R) {
      if (h <= 45 && y > mTop + BALL_R && y < mBot - BALL_R) goal = true;
      else { x = BALL_R; vx = -vx * WALL_BOUNCE; curl *= 0.6; }
    } else if (x > W - BALL_R) {
      if (h <= 45 && y > mTop + BALL_R && y < mBot - BALL_R) goal = true;
      else { x = W - BALL_R; vx = -vx * WALL_BOUNCE; curl *= 0.6; }
    }
    if (y < BALL_R) { y = BALL_R; vy = -vy * WALL_BOUNCE; curl *= 0.6; }
    else if (y > H - BALL_R) { y = H - BALL_R; vy = -vy * WALL_BOUNCE; curl *= 0.6; }
    if (step % 3 === 0 || goal) pts.push([x, y, h]);
    if (goal || (h <= 0.01 && Math.hypot(vx, vy) < STOP_SPEED)) break;
  }
  return pts;
}

// ---------------- confetti ----------------
const CONFETTI = 240;
const confetti = new THREE.InstancedMesh(
  new THREE.PlaneGeometry(0.55, 0.35),
  new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  CONFETTI
);
confetti.frustumCulled = false;
const confettiParts = [];
{
  const palette = ['#e4572e', '#3b7dd8', '#f4c430', '#fbf7ee', '#4caf72'];
  const col = new THREE.Color();
  for (let i = 0; i < CONFETTI; i++) {
    col.set(palette[i % palette.length]);
    confetti.setColorAt(i, col);
    confettiParts.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), rv: new THREE.Vector3(), life: 0 });
  }
  confetti.instanceColor.needsUpdate = true;
}
scene.add(confetti);
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _zero = new THREE.Vector3(0, 0, 0);

function burstConfetti(x, z, dirX) {
  for (const c of confettiParts) {
    c.p.set(x, 2 + Math.random() * 2, z + (Math.random() - 0.5) * GZ * 2);
    c.v.set(dirX * (4 + Math.random() * 10), 8 + Math.random() * 12, (Math.random() - 0.5) * 16);
    c.r.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    c.rv.set((Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12);
    c.life = 3 + Math.random() * 1.5;
  }
}

function updateConfetti(dt) {
  for (let i = 0; i < CONFETTI; i++) {
    const c = confettiParts[i];
    if (c.life > 0) {
      c.life -= dt;
      c.v.y -= 9.8 * dt * 0.6;
      c.v.multiplyScalar(Math.exp(-1.2 * dt));
      c.p.addScaledVector(c.v, dt);
      if (c.p.y < 0.05) { c.p.y = 0.05; c.v.set(0, 0, 0); c.rv.set(0, 0, 0); }
      c.r.x += c.rv.x * dt; c.r.y += c.rv.y * dt; c.r.z += c.rv.z * dt;
      _q.setFromEuler(c.r);
      _s.setScalar(Math.min(1, c.life));
      _m4.compose(c.p, _q, _s);
    } else {
      _m4.compose(_zero, _q.identity(), _s.setScalar(0));
    }
    confetti.setMatrixAt(i, _m4);
  }
  confetti.instanceMatrix.needsUpdate = true;
}

// ---------------- state intake ----------------
let latest = null, prev = null;
let lastStateAt = performance.now();
let goalCamUntil = 0, overheadHoldUntil = 0, goalSide = 1;
let bannerTimer = 0;
let cutCamera = false;
let appliedColorKey = '';

function applyTeamColors(colors) {
  if (!Array.isArray(colors) || colors.length < 2) return;
  const key = JSON.stringify(colors);
  if (key === appliedColorKey) return;
  appliedColorKey = key;
  colors.forEach((tc, t) => {
    if (!tc || !tc.color || !TEAMS[t]) return;
    TEAMS[t].color = tc.color;
    if (tc.dark) TEAMS[t].dark = tc.dark;
    players[t].forEach((pl, i) => {
      const old = pl.panelMat.map;
      pl.panelMat.map = panelTexture(tc.color, tc.dark || TEAMS[t].dark, i + 1);
      pl.panelMat.needsUpdate = true;
      if (old) old.dispose();
      pl.el.style.setProperty('--c', tc.color);
    });
  });
}

function onState(s) {
  const now = performance.now();
  const dtS = Math.max(0.001, (now - lastStateAt) / 1000);
  lastStateAt = now;
  prev = latest;
  latest = s;
  applyTeamColors(s.teamColors);

  for (let t = 0; t < 2; t++) {
    for (let i = 0; i < 5; i++) {
      const pl = players[t][i];
      const sp = s.players[t][i];
      pl.prevTarget = pl.target;
      pl.target = { x: sp.x, y: sp.y };
      pl.wobble = sp.wobble || 0;
      if (!pl.cur) pl.cur = { x: sp.x, y: sp.y };
      if (pl.prevTarget) {
        const dx = sp.x - pl.prevTarget.x, dy = sp.y - pl.prevTarget.y;
        const jump = Math.hypot(dx, dy);
        const wasMoving = prev && prev.move && prev.currentTeam === t && prev.selected[t] === i;
        if (prev && prev.phase === 'turn' && s.phase === 'turn' && jump > 25 && jump < 120 && !wasMoving) {
          pl.tumble = 1; // tackled: paper flick
          pl.tumbleAxis.set(dy, 0, -dx).normalize();
        }
        if (jump > 150) pl.cur = { x: sp.x, y: sp.y }; // teleport (reset)
        const k = 1 - Math.exp(-dtS * 8);
        pl.vel.x += ((dx / dtS) - pl.vel.x) * k;
        pl.vel.y += ((dy / dtS) - pl.vel.y) * k;
      }
      const name = sp.name || `#${i + 1}`;
      if (pl.el.textContent !== name) pl.el.textContent = name;
    }
  }

  ball.prevTarget = ball.target;
  ball.target = { x: s.ball.x, y: s.ball.y };
  if (!ball.cur) ball.cur = { ...ball.target };
  if (ball.prevTarget) {
    const dx = s.ball.x - ball.prevTarget.x, dy = s.ball.y - ball.prevTarget.y;
    if (Math.hypot(dx, dy) > 150) ball.cur = { ...ball.target };
    const k = 1 - Math.exp(-dtS * 10);
    ball.vel.x += ((dx / dtS) - ball.vel.x) * k;
    ball.vel.y += ((dy / dtS) - ball.vel.y) * k;
  }

  // goal moment
  if (prev && s.score[0] + s.score[1] > prev.score[0] + prev.score[1]) {
    goalSide = s.ball.x < W / 2 ? -1 : 1;
    goalCamUntil = now + 2000;
    cutCamera = true;
    burstConfetti(goalSide * FW / 2, wz(s.ball.y), -goalSide);
  }
  if (prev && prev.phase === 'goal' && s.phase !== 'goal') overheadHoldUntil = now + 1500;

  // banner
  let text = null, big = false;
  if (s.phase === 'goal') { text = 'GOAL!'; big = true; }
  else if (s.message) text = s.message;
  if (text) {
    if (banner.textContent !== text) banner.textContent = text;
    banner.classList.toggle('big', big);
    banner.classList.add('show');
    bannerTimer = now + 400;
  } else if (now > bannerTimer) {
    banner.classList.remove('show');
  }
}

window.addEventListener('pf:state', (e) => onState(e.detail));
if (window.pfLatest) onState(window.pfLatest);

// ---------------- camera director ----------------
const camPos = camera.position.clone();
const camLook = new THREE.Vector3(0, 0, 3);
const camDir = new THREE.Vector2(1, 0);
const chaseDir = new THREE.Vector2(1, 0);
const OVERHEAD_POS = new THREE.Vector3(0, 76, 54), OVERHEAD_LOOK = new THREE.Vector3(0, 0, 3);

let camMode = window.pfCameraMode || 'auto';
const orbit = { az: 0, el: 0.9, radius: 95 };
let camYawOffset = 0; // extra rotation applied to the 3rd-person/chase cams (Rotate cam button / phone CAM joystick)
let camLift = 0;      // extra camera height from the phone CAM joystick (vertical drag)

function rot2(v, a) {
  const c = Math.cos(a), s = Math.sin(a);
  return new THREE.Vector2(v.x * c - v.y * s, v.x * s + v.y * c);
}

function orbitTarget() {
  const s = latest;
  if (s && s.phase === 'turn') {
    const pl = players[s.currentTeam][s.selected[s.currentTeam]];
    if (pl && pl.cur) return new THREE.Vector3(wx(pl.cur.x), 0, wz(pl.cur.y));
  }
  if (ball.cur) return new THREE.Vector3(wx(ball.cur.x), 0, wz(ball.cur.y));
  return new THREE.Vector3(0, 0, 0);
}

function orbitPose() {
  const t = orbitTarget();
  const ce = Math.cos(orbit.el), se = Math.sin(orbit.el);
  const pos = new THREE.Vector3(
    t.x + orbit.radius * ce * Math.sin(orbit.az),
    orbit.radius * se,
    t.z + orbit.radius * ce * Math.cos(orbit.az)
  );
  return [pos, t, 3.5];
}

function isSelected(s, t, i) {
  const list = (s.selectedSlots && s.selectedSlots[t]) || [s.selected[t]];
  if (s.phase === 'setup' || s.phase === 'halftime' || s.phase === 'kickoff') return list.includes(i);
  if (s.phase === 'paused') return s.pausedBy === t && list.includes(i);
  if (s.phase === 'turn') return s.currentTeam === t && list.includes(i);
  return false;
}

function cameraTargets(now, dt) {
  if (camMode === 'overhead') {
    const p = rot2(new THREE.Vector2(OVERHEAD_POS.x, OVERHEAD_POS.z), camYawOffset);
    const l = rot2(new THREE.Vector2(OVERHEAD_LOOK.x, OVERHEAD_LOOK.z), camYawOffset);
    return [new THREE.Vector3(p.x, OVERHEAD_POS.y, p.y), new THREE.Vector3(l.x, OVERHEAD_LOOK.y, l.y), 2.2];
  }
  if (camMode === 'orbit') return orbitPose();
  const s = latest;
  if (!s) return [OVERHEAD_POS, OVERHEAD_LOOK, 2.5];
  if (now < goalCamUntil || s.phase === 'goal') {
    return [new THREE.Vector3(goalSide * 66, 7, 9), new THREE.Vector3(goalSide * 44, 1.5, 0), 3];
  }
  if (s.phase === 'simulate' && ball.cur) {
    const v = Math.hypot(ball.vel.x, ball.vel.y);
    if (v > 30) {
      chaseDir.lerp(new THREE.Vector2(ball.vel.x / v, ball.vel.y / v), 1 - Math.exp(-3 * dt)).normalize();
    }
    const bx = wx(ball.cur.x), bz = wz(ball.cur.y);
    const dir = rot2(chaseDir, camYawOffset);
    return [
      new THREE.Vector3(bx - dir.x * 12, 6 + camLift, bz - dir.y * 12),
      new THREE.Vector3(bx + dir.x * 8, 0.5 + camLift * 0.25, bz + dir.y * 8), 3.5,
    ];
  }
  if (s.phase === 'turn' && now >= overheadHoldUntil) {
    const t = s.currentTeam, i = (s.aim && s.aim.team === t) ? s.aim.player : s.selected[t];
    const pl = players[t][i];
    if (pl && pl.cur) {
      let tdx, tdy;
      if (s.aim && s.aim.team === t) {
        const m = Math.hypot(s.aim.dx, s.aim.dy) || 1;
        tdx = s.aim.dx / m; tdy = s.aim.dy / m;
      } else {
        const gx = t === 0 ? W : 0, gy = H / 2; // opponent goal
        tdx = gx - pl.cur.x; tdy = gy - pl.cur.y;
        const m = Math.hypot(tdx, tdy) || 1;
        tdx /= m; tdy /= m;
      }
      chaseDir.set(tdx, tdy);
      camDir.lerp(new THREE.Vector2(tdx, tdy), 1 - Math.exp(-5 * dt));
      if (camDir.lengthSq() < 1e-4) camDir.set(tdx, tdy);
      camDir.normalize();
      const dir = rot2(camDir, camYawOffset);
      const px = wx(pl.cur.x), pz = wz(pl.cur.y);
      const side = new THREE.Vector2(-dir.y, dir.x); // over-the-shoulder offset
      return [
        new THREE.Vector3(px - dir.x * 10 + side.x * 1.6, 5.5 + camLift, pz - dir.y * 10 + side.y * 1.6),
        new THREE.Vector3(px + dir.x * 12, 0.8 + camLift * 0.25, pz + dir.y * 12), 3,
      ];
    }
  }
  return [OVERHEAD_POS, OVERHEAD_LOOK, 2.2];
}

// ---------------- per-frame update ----------------
const _yawQ = new THREE.Quaternion(), _tumbleQ = new THREE.Quaternion(), _rollQ = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);
let active = window.pfView !== '2d';
let lastFrame = performance.now();

function updatePlayers(dt, time) {
  const s = latest;
  if (!s) return;
  const kPos = 1 - Math.exp(-25 * dt);
  const kYaw = 1 - Math.exp(-8 * dt);
  for (let t = 0; t < 2; t++) {
    for (let i = 0; i < 5; i++) {
      const pl = players[t][i];
      if (!pl.cur) continue;
      pl.cur.x += (pl.target.x - pl.cur.x) * kPos;
      pl.cur.y += (pl.target.y - pl.cur.y) * kPos;

      // facing
      let yawT;
      const sp = Math.hypot(pl.vel.x, pl.vel.y);
      if (s.aim && s.aim.team === t && s.aim.player === i) yawT = yawOf(s.aim.dx, s.aim.dy);
      else if (sp > 40 && pl.tumble <= 0) yawT = yawOf(pl.vel.x, pl.vel.y);
      else if (s.phase !== 'setup') yawT = yawOf(s.ball.x - pl.cur.x, s.ball.y - pl.cur.y);
      else yawT = t === 0 ? 0 : Math.PI;
      pl.yaw = easeAngle(pl.yaw, yawT, kYaw);

      const sel = isSelected(s, t, i);
      pl.glow.visible = sel;
      pl.el.classList.toggle('sel', sel);

      let y = sel ? Math.abs(Math.sin(time * 4)) * 0.35 : 0;
      _yawQ.setFromAxisAngle(UP, pl.yaw);
      if (pl.tumble > 0) {
        pl.tumble = Math.max(0, pl.tumble - dt / 0.65);
        const p = 1 - pl.tumble;
        y += Math.sin(Math.PI * p) * 2.6;
        _tumbleQ.setFromAxisAngle(pl.tumbleAxis, Math.PI * 2 * (1 - Math.pow(1 - p, 2)));
        pl.body.quaternion.copy(_tumbleQ).multiply(_yawQ);
      } else {
        pl.body.quaternion.copy(_yawQ);
      }
      pl.body.rotateX(pl.wobble); // little paper lean
      pl.root.position.set(wx(pl.cur.x), 0, wz(pl.cur.y));
      pl.body.position.y = y;
    }
  }
}

function updateBall(dt) {
  const s = latest;
  if (!s || !ball.cur) return;
  ball.mesh.visible = !(s.phase === 'setup' && !s.waiting);
  const k = 1 - Math.exp(-30 * dt);
  const ox = ball.cur.x, oy = ball.cur.y;
  ball.cur.x += (ball.target.x - ball.cur.x) * k;
  ball.cur.y += (ball.target.y - ball.cur.y) * k;
  const dx = (ball.cur.x - ox) * S, dz = (ball.cur.y - oy) * S;
  const dist = Math.hypot(dx, dz);
  if (dist > 1e-5 && dist < 5) {
    _rollQ.setFromAxisAngle(new THREE.Vector3(dz / dist, 0, -dx / dist), dist / BALL_WR);
    ball.mesh.quaternion.premultiply(_rollQ);
  }
  ball.mesh.position.set(wx(ball.cur.x), BALL_WR * 0.9 + (s.ball.h || 0) * S, wz(ball.cur.y));
}

function updateIndicators() {
  const s = latest;
  const inTurn = s && s.phase === 'turn';
  kickRing.visible = !!inTurn;
  if (inTurn && ball.cur) kickRing.position.set(wx(ball.cur.x), 0.05, wz(ball.cur.y));

  if (inTurn && s.move) {
    if (!moveRing || Math.abs(moveRingR - s.move.r) > 0.5) {
      if (moveRing) { scene.remove(moveRing); disposeGroup(moveRing); }
      moveRingR = s.move.r;
      moveRing = dashedRing(s.move.r * S, 0.16, '#3a2a18', 0.55, Math.max(16, Math.round(s.move.r / 4)));
      scene.add(moveRing);
    }
    moveRing.visible = true;
    moveRing.position.set(wx(s.move.x), 0.05, wz(s.move.y));
  } else if (moveRing) moveRing.visible = false;

  const a = inTurn ? s.aim : null;
  if (a) {
    const pl = players[a.team][a.player];
    const m = Math.hypot(a.dx, a.dy) || 1;
    const dx = a.dx / m, dy = a.dy / m;
    const len = (30 + a.power * 180) * S;
    const start = (PLAYER_R + 6) * S;
    aimMesh.geometry.dispose();
    aimMesh.geometry = arrowGeometry(len);
    aimMesh.position.set(wx(pl.cur.x) + dx * start, 0.07, wz(pl.cur.y) + dy * start);
    aimMesh.rotation.y = yawOf(dx, dy);
    aimMat.color.setHSL(0.33 * (1 - a.power), 0.75, 0.42);
    aimMesh.visible = true;
    pctEl.textContent = (a.lob ? 'LOB ' : '') + Math.round(a.power * 100) + '%';
    pctLabel.position.set(wx(pl.cur.x) + dx * (start + len), 1.2, wz(pl.cur.y) + dy * (start + len));
    pctLabel.visible = true;

    const pts = predictPath(pl.cur, dx, dy, a.power, s.players[a.team][a.player].stats, !!a.lob, s.ball);
    for (let k = 0; k < pts.length; k++) {
      _m4.makeTranslation(wx(pts[k][0]), (pts[k][2] || 0) * S, wz(pts[k][1]));
      dots.setMatrixAt(k, _m4);
    }
    dots.count = pts.length;
    dots.instanceMatrix.needsUpdate = true;
  } else {
    aimMesh.visible = false;
    pctLabel.visible = false;
    dots.count = 0;
  }
}

function updateCamera(now, dt) {
  const [pos, look, rate] = cameraTargets(now, dt);
  if (cutCamera) {
    camPos.copy(pos); camLook.copy(look); cutCamera = false;
  } else {
    camPos.lerp(pos, 1 - Math.exp(-rate * dt));
    camLook.lerp(look, 1 - Math.exp(-(rate + 1.5) * dt));
  }
  camera.position.copy(camPos);
  camera.lookAt(camLook);
}

function resize() {
  const w = container.clientWidth || window.innerWidth;
  const h = container.clientHeight || window.innerHeight;
  renderer.setSize(w, h, false);
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.style.display = 'block';
  labelRenderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(container);
window.addEventListener('resize', resize);

window.addEventListener('pf:view', (e) => {
  active = e.detail === '3d';
  labelRenderer.domElement.style.display = active ? '' : 'none';
  if (active) { resize(); cutCamera = true; }
});

// Rotate cam: board button steps 45°; the phone CAM joystick sends continuous deltas
window.addEventListener('pf:camrotate', (e) => {
  const d = e && e.detail;
  if (d && typeof d.dx === 'number') {
    const dx = d.dx || 0, dy = d.dy || 0;
    if (camMode === 'orbit') {
      orbit.az -= dx * 0.35;
      orbit.el = Math.max(0.12, Math.min(1.35, orbit.el - dy * 0.25));
    } else {
      camYawOffset += dx * 0.35;
      camLift = Math.max(-3, Math.min(9, camLift - dy * 2.5));
    }
  } else if (camMode === 'orbit') {
    orbit.az += Math.PI / 4;
  } else {
    camYawOffset += Math.PI / 4;
  }
});

// camera mode (Auto director / Overhead / Look orbit)
window.addEventListener('pf:camera', (e) => {
  camMode = e.detail || 'auto';
  if (camMode === 'orbit') {
    const t = orbitTarget();
    const d = camera.position.clone().sub(t);
    const len = d.length() || 95;
    orbit.radius = Math.max(35, Math.min(220, len));
    orbit.el = Math.max(0.12, Math.min(1.35, Math.asin(Math.max(-1, Math.min(1, d.y / len)))));
    orbit.az = Math.atan2(d.x, d.z);
  }
});

// drag to look around + wheel to zoom (only in Look/orbit mode)
renderer.domElement.style.touchAction = 'none';
let orbitDrag = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (camMode !== 'orbit') return;
  try { renderer.domElement.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointers */ }
  orbitDrag = { id: e.pointerId, x: e.clientX, y: e.clientY };
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (!orbitDrag || e.pointerId !== orbitDrag.id) return;
  const dx = e.clientX - orbitDrag.x, dy = e.clientY - orbitDrag.y;
  orbitDrag.x = e.clientX; orbitDrag.y = e.clientY;
  orbit.az -= dx * 0.005;
  orbit.el = Math.max(0.12, Math.min(1.35, orbit.el - dy * 0.005));
});
function endOrbitDrag(e) { if (orbitDrag && e.pointerId === orbitDrag.id) orbitDrag = null; }
renderer.domElement.addEventListener('pointerup', endOrbitDrag);
renderer.domElement.addEventListener('pointercancel', endOrbitDrag);
renderer.domElement.addEventListener('wheel', (e) => {
  if (camMode !== 'orbit') return;
  e.preventDefault();
  orbit.radius = Math.max(35, Math.min(220, orbit.radius * Math.exp(e.deltaY * 0.001)));
}, { passive: false });

function frame(nowMs) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (nowMs - lastFrame) / 1000);
  lastFrame = nowMs;
  if (!active) return;
  const now = performance.now();
  updatePlayers(dt, nowMs / 1000);
  updateBall(dt);
  updateIndicators();
  updateConfetti(dt);
  updateCamera(now, dt);
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
}
resize();
labelRenderer.domElement.style.display = active ? '' : 'none';
requestAnimationFrame(frame);

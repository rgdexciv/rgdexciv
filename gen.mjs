// Generates the animated profile banner (assets/banner.svg).
//
// Five things move, all on one 8 s loop:
//   - a 3D shape, raymarched and drawn in ASCII, morphing through four forms
//   - a wireframe cage counter-rotating around it
//   - the name, drawn as a node graph that sways in 3D while a red node traces it
//   - four small wireframe solids; the red one marks which form the shape is in
//   - a faint network of drifting nodes behind everything
//
// Every frame is pre-rendered here and packed into one SVG; CSS inside the
// SVG flips through the frames, so it animates on GitHub with no JavaScript.
//
//   node gen.mjs            write assets/banner.svg
//   node gen.mjs --ascii    also print a few frames to the terminal

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

// ---- content ---------------------------------------------------------------
const HANDLE = '@rgdexciv';

// ---- colour ----------------------------------------------------------------
const BG = '#0a0a0b';
const WHITE = '#f5f5f5';
const RED = '#e8262b';

// ---- layout ----------------------------------------------------------------
const W = 880, H = 360;            // SVG viewBox
const COLS = 64, ROWS = 30;        // ASCII grid
const CW = 6.6, CH = 11;           // one character cell, in px
const OX = 26, OY = 15;            // top-left of the grid
const CX = OX + (COLS * CW) / 2;   // centre of the 3D scene
const CY = OY + (ROWS * CH) / 2;
const SCALE = 110;                 // px per world unit
const CAM = 4.6;                   // camera distance
const PX = 500;                    // left edge of the name column

// ---- timing ----------------------------------------------------------------
const FRAMES = 100;
const DT = 0.08;                   // seconds per frame (12.5 fps)
const LOOP = FRAMES * DT;          // 8 s
const TAU = 2 * Math.PI;

const RAMP = ' .:-=+*#%@';

// ---- signed distance functions ---------------------------------------------
const torus = (x, y, z, R, r) => Math.hypot(Math.hypot(x, z) - R, y) - r;

const cornerLen = (a, b, c) =>
  Math.hypot(Math.max(a, 0), Math.max(b, 0), Math.max(c, 0)) + Math.min(Math.max(a, b, c), 0);

const boxFrame = (x, y, z, b, e) => {
  x = Math.abs(x) - b; y = Math.abs(y) - b; z = Math.abs(z) - b;
  const qx = Math.abs(x + e) - e, qy = Math.abs(y + e) - e, qz = Math.abs(z + e) - e;
  return Math.min(cornerLen(x, qy, qz), cornerLen(qx, y, qz), cornerLen(qx, qy, z));
};

const gyroid = (x, y, z) => {
  const s = 3.3;
  const g = Math.sin(x * s) * Math.cos(y * s) + Math.sin(y * s) * Math.cos(z * s) + Math.sin(z * s) * Math.cos(x * s);
  const wall = (Math.abs(g) / s) * 0.62 - 0.055;
  return Math.max(Math.hypot(x, y, z) - 1.22, wall);
};

const links = (x, y, z) =>
  Math.min(torus(x - 0.46, y, z, 0.76, 0.21), torus(x + 0.46, z, y, 0.76, 0.21));

// step = how far the raymarcher may trust the distance (lower for rough fields)
const SHAPES = [
  { step: 0.9,  f: (x, y, z) => torus(x, y, z, 0.9, 0.38) },
  { step: 0.9,  f: (x, y, z) => boxFrame(x, y, z, 0.8, 0.1) },
  { step: 0.55, f: gyroid },
  { step: 0.9,  f: links },
];

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// The scene at loop position t (0..1): which shapes, how blended, how rotated.
function scene(t) {
  const n = SHAPES.length;
  const seg = Math.floor(t * n) % n;
  const f = t * n - Math.floor(t * n);
  const mix = smooth(0.68, 1, f);
  const A = SHAPES[seg], B = SHAPES[(seg + 1) % n];

  const ay = TAU * t;
  const ax = 0.55 + 0.35 * Math.sin(TAU * t);
  const ca = Math.cos(ay), sa = Math.sin(ay), cb = Math.cos(ax), sb = Math.sin(ax);

  const sdf = (x, y, z) => {
    const x1 = ca * x + sa * z, z1 = -sa * x + ca * z;
    const y2 = cb * y - sb * z1, z2 = sb * y + cb * z1;
    const d = A.f(x1, y2, z2);
    return mix > 0 ? d + (B.f(x1, y2, z2) - d) * mix : d;
  };

  return { sdf, seg, step: mix > 0 ? Math.min(A.step, B.step) : A.step };
}

// ---- lighting --------------------------------------------------------------
const norm = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
const KEY = norm(-0.55, 0.7, 0.5);
const FILL = norm(0.7, -0.3, 0.4);
const BOUND = 1.6;                 // everything lives inside this sphere

// Shoot one ray. Returns null on a miss, else { lum, depth }.
function trace(sc, px, py) {
  const [dx, dy, dz] = norm(px, py, -CAM);
  const b = CAM * dz;                                  // dot(origin, dir)
  const disc = b * b - (CAM * CAM - BOUND * BOUND);
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  let tt = -b - sq;
  const tEnd = -b + sq;

  let x = 0, y = 0, z = 0, hit = false;
  for (let i = 0; i < 96; i++) {
    x = dx * tt; y = dy * tt; z = CAM + dz * tt;
    const d = sc.sdf(x, y, z);
    if (d < 0.003) { hit = true; break; }
    tt += d * sc.step;
    if (tt > tEnd) break;
  }
  if (!hit) return null;

  const e = 0.002;
  const [nx, ny, nz] = norm(
    sc.sdf(x + e, y, z) - sc.sdf(x - e, y, z),
    sc.sdf(x, y + e, z) - sc.sdf(x, y - e, z),
    sc.sdf(x, y, z + e) - sc.sdf(x, y, z - e),
  );

  const diff = Math.max(nx * KEY[0] + ny * KEY[1] + nz * KEY[2], 0);
  const fill = Math.max(nx * FILL[0] + ny * FILL[1] + nz * FILL[2], 0);
  const facing = Math.max(-(nx * dx + ny * dy + nz * dz), 0);
  const rim = Math.pow(1 - facing, 3);
  const [hx, hy, hz] = norm(KEY[0] - dx, KEY[1] - dy, KEY[2] - dz);
  const spec = Math.pow(Math.max(nx * hx + ny * hy + nz * hz, 0), 28);

  // ambient occlusion: how quickly the surface runs into more surface
  const occ =
    (0.1 - sc.sdf(x + nx * 0.1, y + ny * 0.1, z + nz * 0.1)) +
    0.5 * (0.25 - sc.sdf(x + nx * 0.25, y + ny * 0.25, z + nz * 0.25));
  const ao = Math.min(1, Math.max(0.25, 1 - 1.6 * occ));
  const fog = 1 - 0.3 * Math.min(1, Math.max(0, (tt - (CAM - 1.4)) / 2.8));

  const lum = (0.1 + 0.7 * diff + 0.16 * fill + 0.16 * rim) * ao * fog + 0.55 * spec;
  return { lum: Math.min(1, lum), depth: tt };
}

// ---- one frame of ASCII ----------------------------------------------------
// Returns three character grids: `main` (shaded fill), `hi` (outlines) and
// `sp` (the brightest highlights, drawn red).
function renderAscii(sc) {
  const N = COLS * ROWS;
  const cov = new Float32Array(N), lum = new Float32Array(N), dep = new Float32Array(N);
  const SX = 2, SY = 3;

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      let hits = 0, L = 0, Z = 0;
      for (let sy = 0; sy < SY; sy++) {
        for (let sx = 0; sx < SX; sx++) {
          const px = ((c + (sx + 0.5) / SX - COLS / 2) * CW) / SCALE;
          const py = (-(r + (sy + 0.5) / SY - ROWS / 2) * CH) / SCALE;
          const h = trace(sc, px, py);
          if (h) { hits++; L += h.lum; Z += h.depth; }
        }
      }
      const i = r * COLS + c;
      cov[i] = hits / (SX * SY);
      lum[i] = hits ? L / hits : 0;
      dep[i] = hits ? Z / hits : 0;
    }
  }

  const FAR = CAM + 3;
  const solid = (i) => cov[i] >= 0.5;
  const zAt = (c, r) => {
    if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return FAR;
    const i = r * COLS + c;
    return solid(i) ? dep[i] : FAR;
  };

  const main = [], hi = [], sp = [];
  for (let r = 0; r < ROWS; r++) {
    let mRow = '', hRow = '', sRow = '';
    for (let c = 0; c < COLS; c++) {
      const i = r * COLS + c;
      let m = ' ', h = ' ', s = ' ';
      if (solid(i)) {
        // An outline cell sits on the near side of a depth jump (a silhouette,
        // or one part of the shape passing in front of another).
        const z0 = dep[i];
        const jump = (dc, dr) => Math.min(zAt(c + dc, r + dr) - z0, 1);
        const l = jump(-1, 0), rt = jump(1, 0), u = jump(0, -1), d = jump(0, 1);
        const T = 0.3;
        if (l > T || rt > T || u > T || d > T) {
          // Sobel gradient of depth, in px space; the outline runs across it.
          const gx = (jump(1, -1) + 2 * rt + jump(1, 1) - jump(-1, -1) - 2 * l - jump(-1, 1)) / CW;
          const gy = (jump(-1, 1) + 2 * d + jump(1, 1) - jump(-1, -1) - 2 * u - jump(1, -1)) / CH;
          let a = Math.atan2(gy, gx);
          if (a < 0) a += Math.PI;
          const k = Math.PI / 8;
          if (a < k || a >= 7 * k) h = '|';
          else if (a < 3 * k) h = '/';
          else if (a < 5 * k) h = gy < 0 && cov[i] < 0.7 ? '_' : '-';
          else h = '\\';
        } else {
          const idx = Math.max(1, Math.min(RAMP.length - 1, Math.round(Math.pow(lum[i], 0.85) * (RAMP.length - 1))));
          if (lum[i] > 0.93) s = RAMP[idx]; else m = RAMP[idx];
        }
      }
      mRow += m; hRow += h; sRow += s;
    }
    main.push(mRow); hi.push(hRow); sp.push(sRow);
  }
  return { main, hi, sp };
}

// ---- wireframe helpers -----------------------------------------------------
const n1 = (v) => String(Math.round(v * 10) / 10);
const seg = (a, b) => `M${n1(a[0])} ${n1(a[1])}L${n1(b[0])} ${n1(b[1])}`;
const square = (x, y, s) => `M${n1(x - s / 2)} ${n1(y - s / 2)}h${s}v${s}h-${s}z`;

// A convex solid from its vertices: scaled to radius 1, edges = closest pairs.
function makeSolid(verts) {
  const v = verts.map(([x, y, z]) => norm(x, y, z));
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  let shortest = Infinity;
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) shortest = Math.min(shortest, dist(v[i], v[j]));
  const edges = [];
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) {
    if (dist(v[i], v[j]) < shortest * 1.01) edges.push([i, j]);
  }
  return { v, edges };
}

const PHI = (1 + Math.sqrt(5)) / 2;
const signs = [-1, 1];
const TETRA = makeSolid([[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]);
const CUBE = makeSolid(signs.flatMap((a) => signs.flatMap((b) => signs.map((c) => [a, b, c]))));
const OCTA = makeSolid(signs.flatMap((s) => [[s, 0, 0], [0, s, 0], [0, 0, s]]));
const DODECA = makeSolid([
  ...signs.flatMap((a) => signs.flatMap((b) => signs.map((c) => [a, b, c]))),
  ...signs.flatMap((a) => signs.flatMap((b) => [[0, a / PHI, b * PHI], [a / PHI, b * PHI, 0], [a * PHI, 0, b / PHI]])),
]);
const ICOSA = makeSolid(signs.flatMap((a) => signs.flatMap((b) => [[0, a, b * PHI], [a, b * PHI, 0], [b * PHI, 0, a]])));

// Rotate about Y then X.
const spin = ([x, y, z], ay, ax) => {
  const ca = Math.cos(ay), sa = Math.sin(ay), cb = Math.cos(ax), sb = Math.sin(ax);
  const x1 = ca * x + sa * z, z1 = -sa * x + ca * z;
  return [x1, cb * y - sb * z1, sb * y + cb * z1];
};

// ---- cage around the ASCII shape -------------------------------------------
// Edges are split into a far set (drawn faint) and a near set, which is what
// sells the depth.
function cagePaths(t) {
  const R = 1.42;
  const pts = ICOSA.v.map((p) => {
    const [x, y, z] = spin(p.map((c) => c * R), -TAU * t + 0.4, 0.42 + 0.2 * Math.cos(TAU * t));
    const k = CAM / (CAM - z);
    return [CX + x * k * SCALE, CY - y * k * SCALE, z];
  });
  let back = '', front = '', nodes = '';
  for (const [i, j] of ICOSA.edges) {
    if (pts[i][2] + pts[j][2] < 0) back += seg(pts[i], pts[j]); else front += seg(pts[i], pts[j]);
  }
  for (const [x, y, z] of pts) if (z >= 0) nodes += square(x, y, 3);
  return { back, front, nodes };
}

// ---- row of small solids ---------------------------------------------------
const ROW = [TETRA, CUBE, OCTA, DODECA];
const ROW_Y = 262, ROW_R = 20, ROW_GAP = 62;

// Each solid tumbles its own way. `active` is drawn red.
function solidPaths(t, active) {
  let back = '', front = '', red = '';
  ROW.forEach((s, k) => {
    const dirY = k % 2 ? -1 : 1, dirX = k === 2 ? -1 : 1;
    const cx = PX + ROW_R + k * ROW_GAP;
    const pts = s.v.map((p) => {
      const [x, y, z] = spin(p, dirY * TAU * t + k * 0.9, dirX * TAU * t + 0.5 + k * 0.7);
      const kk = 3.4 / (3.4 - z);
      return [cx + x * kk * ROW_R, ROW_Y - y * kk * ROW_R, z];
    });
    for (const [i, j] of s.edges) {
      const d = seg(pts[i], pts[j]);
      if (pts[i][2] + pts[j][2] < 0) back += d;
      else if (k === active) red += d;
      else front += d;
    }
  });
  return { back, front, red };
}

// ---- the name --------------------------------------------------------------
// Letters are plain strokes in a 204 x 64 box, so nothing depends on a font.
const arcD = Array.from({ length: 9 }, (_, i) => {
  const a = -Math.PI / 2 + (Math.PI * i) / 8;
  return [172 + 32 * Math.cos(a), 32 + 32 * Math.sin(a)];
});
const NAME_STROKES = [
  [[4, 0], [4, 64]], [[46, 0], [4, 38]], [[19, 25], [48, 64]],          // K
  [[66, 64], [90, 0], [114, 64]], [[74.25, 42], [105.75, 42]],          // A
  [[136, 0], [136, 64]],                                                // I
  [[158, 0], [158, 64]], [[158, 0], ...arcD, [158, 64]],                // D
];
const NAME_NODES = [
  [4, 0], [4, 64], [46, 0], [4, 38], [48, 64],
  [66, 64], [90, 0], [114, 64],
  [136, 0], [136, 64],
  [158, 0], [158, 64], [204, 32],
];
const NAME_SCALE = 1.45;
const NAME_CX = PX + 102 * NAME_SCALE, NAME_CY = 118;
const TRAIL = 34;                  // length of the red trace, in letter units

// Stroke lengths, for moving a point along the whole name at constant speed.
const ROUTE = NAME_STROKES.map((pts) => {
  const at = [0];
  for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, at, len: at[at.length - 1] };
});
const ROUTE_LEN = ROUTE.reduce((s, r) => s + r.len, 0);

function pointOn(route, s) {
  let i = 1;
  while (i < route.pts.length - 1 && route.at[i] < s) i++;
  const k = (s - route.at[i - 1]) / (route.at[i] - route.at[i - 1]);
  const a = route.pts[i - 1], b = route.pts[i];
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}

// The name sways as one rigid plate; a red node runs along its strokes.
function namePaths(t) {
  const ay = 0.42 * Math.sin(TAU * t), ax = 0.12 * Math.cos(TAU * t);
  const D = 620;
  const proj = ([u, v]) => {
    const [x, y, z] = spin([(u - 102) * NAME_SCALE, -(v - 32) * NAME_SCALE, 0], ay, ax);
    const k = D / (D - z);
    return [NAME_CX + x * k, NAME_CY - y * k];
  };
  const line = (pts) => pts.map(proj).map((p, i) => `${i ? 'L' : 'M'}${n1(p[0])} ${n1(p[1])}`).join('');

  const strokes = NAME_STROKES.map(line).join('');
  const nodes = NAME_NODES.map(proj).map(([x, y]) => square(x, y, 4.4)).join('');

  let s = t * ROUTE_LEN, r = 0;
  while (r < ROUTE.length - 1 && s > ROUTE[r].len) { s -= ROUTE[r].len; r++; }
  const route = ROUTE[r];
  const from = Math.max(0, s - TRAIL);
  const mid = route.pts.filter((_, i) => route.at[i] > from && route.at[i] < s);
  const trail = line([pointOn(route, from), ...mid, pointOn(route, s)]);
  const [hx, hy] = proj(pointOn(route, s));

  return { strokes, nodes, trail, head: square(hx, hy, 6) };
}

// ---- drifting node network -------------------------------------------------
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// One node per cell of a loose grid, each circling its own home position.
const NET = (() => {
  const rnd = rng(11);
  const gx = 7, gy = 3, nodes = [];
  for (let r = 0; r < gy; r++) for (let c = 0; c < gx; c++) {
    nodes.push({
      x: ((c + 0.2 + 0.6 * rnd()) * W) / gx,
      y: ((r + 0.2 + 0.6 * rnd()) * H) / gy,
      rx: 8 + 16 * rnd(), ry: 8 + 16 * rnd(),
      dir: rnd() < 0.5 ? 1 : -1, phase: TAU * rnd(),
      red: false,
    });
  }
  for (const i of [5, 13, 15]) nodes[i].red = true;
  return nodes;
})();

function networkPaths(t) {
  const pts = NET.map((n) => {
    const a = n.dir * TAU * t + n.phase;
    return [n.x + n.rx * Math.cos(a), n.y + n.ry * Math.sin(a)];
  });
  let near = '', far = '', dots = '', red = '';
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
    if (d < 105) near += seg(pts[i], pts[j]);
    else if (d < 150) far += seg(pts[i], pts[j]);
  }
  pts.forEach(([x, y], i) => {
    if (NET[i].red) red += square(x, y, 3.4); else dots += square(x, y, 2.4);
  });
  return { near, far, dots, red };
}

// ---- SVG assembly ----------------------------------------------------------
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// One row of characters as a <text>, trimmed, pinned to the grid by textLength
// so the layout is identical whatever monospace font the viewer has.
function rowText(row, r) {
  const lead = row.length - row.trimStart().length;
  const body = row.trim();
  if (!body) return '';
  const x = n1(OX + lead * CW);
  const y = n1(OY + r * CH + 8.6);
  const len = body.length > 1 ? ` textLength="${n1(body.length * CW)}"` : '';
  return `<text x="${x}" y="${y}"${len}>${esc(body)}</text>`;
}

const path = (cls, d) => (d ? `<path class="${cls}" d="${d}"/>` : '');
const rows = (cls, grid) => {
  const body = grid.map(rowText).join('');
  return body ? `<g class="${cls}">${body}</g>` : '';
};

function frameGroup(i) {
  const t = i / FRAMES;
  const sc = scene(t);
  const a = renderAscii(sc);
  const cage = cagePaths(t);
  const net = networkPaths(t);
  const name = namePaths(t);
  const row = solidPaths(t, sc.seg);

  const delay = i ? ` style="animation-delay:${+(i * DT).toFixed(2)}s"` : '';
  return (
    `<g class="f${i ? '' : ' f0'}"${delay}>` +
    path('n2', net.far) + path('n1', net.near) + path('nd', net.dots) + path('nr', net.red) +
    path('cb', cage.back) +
    rows('a', a.main) + rows('h', a.hi) + rows('s', a.sp) +
    path('cf', cage.front) + path('cn', cage.nodes) +
    path('nm', name.strokes) + path('nt', name.trail) + path('nn', name.nodes) + path('nh', name.head) +
    path('sb', row.back) + path('sf', row.front) + path('sr', row.red) +
    `</g>`
  );
}

function buildSvg(frames) {
  const gridH = ROWS * CH;
  const handleW = HANDLE.length * 7.8;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Kaid, ${HANDLE}. Animated ASCII render of a morphing 3D shape.">
<style>
text{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono","DejaVu Sans Mono",monospace;white-space:pre}
.a,.h,.s{font-size:11px;font-weight:700}
.a{fill:url(#g)}.h{fill:#fff}.s{fill:${RED}}
path{fill:none;stroke-linecap:round;stroke-linejoin:round}
.n1,.n2{stroke:#fff;stroke-width:.7}.n1{opacity:.15}.n2{opacity:.06}
.nd{fill:#666}.nr{fill:${RED}}
.cb,.cf{stroke:#a3a3a3;stroke-width:.8}.cb{opacity:.16}.cf{opacity:.5}
.cn{fill:#fff}
.nm{stroke:${WHITE};stroke-width:2}
.nt{stroke:${RED};stroke-width:2.6}
.nn{fill:${BG};stroke:${WHITE};stroke-width:1.2}
.nh{fill:${RED}}
.sb{stroke:#8c8c8c;opacity:.3}.sf{stroke:#d4d4d4}.sr{stroke:${RED};stroke-width:1.3}
.f{visibility:hidden;animation:k ${LOOP}s steps(1) infinite}
@keyframes k{0%{visibility:visible}${100 / FRAMES}%{visibility:hidden}100%{visibility:hidden}}
.bl{animation:b 1s steps(1) infinite}
@keyframes b{50%{opacity:0}}
@media (prefers-reduced-motion:reduce){.f,.bl{animation:none}.f0{visibility:visible}}
</style>
<defs>
<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="${OY}" x2="0" y2="${OY + gridH}"><stop offset="0" stop-color="#e8e8e8"/><stop offset="1" stop-color="#5a5a5a"/></linearGradient>
<clipPath id="c"><rect width="${W}" height="${H}" rx="10"/></clipPath>
</defs>
<g clip-path="url(#c)" xml:space="preserve">
<rect width="${W}" height="${H}" fill="${BG}"/>
<text x="${PX}" y="204" font-size="13" fill="#8a8a8a" textLength="${n1(handleW)}">${esc(HANDLE)}</text>
<rect class="bl" x="${n1(PX + handleW + 5)}" y="193" width="7" height="13" fill="${RED}"/>
${frames.join('\n')}
</g>
</svg>
`;
}

// ---- run -------------------------------------------------------------------
const started = Date.now();
const frames = [];
for (let i = 0; i < FRAMES; i++) frames.push(frameGroup(i));

const svg = buildSvg(frames);
const file = join(HERE, 'assets', 'banner.svg');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, svg);
console.log(`${file}  ${(svg.length / 1024).toFixed(0)} KB`);
console.log(`${FRAMES} frames, ${LOOP}s loop, rendered in ${((Date.now() - started) / 1000).toFixed(1)}s`);

if (process.argv.includes('--ascii')) {
  for (const i of [5, 30, 55, 80]) {
    const a = renderAscii(scene(i / FRAMES));
    console.log(`\n--- frame ${i} ---`);
    for (let r = 0; r < ROWS; r++) {
      let line = '';
      for (let c = 0; c < COLS; c++) line += [a.hi, a.sp, a.main].map((g) => g[r][c]).find((ch) => ch !== ' ') ?? ' ';
      console.log(line);
    }
  }
}

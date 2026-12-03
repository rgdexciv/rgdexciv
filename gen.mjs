// Generates the animated profile banner (assets/banner.svg).
//
// Five things move, all on one 8 s loop:
//   - the profile picture in ASCII, redrawn by a scan bar as digits, triangles and rings
//   - a wireframe cage rotating around it
//   - a tesseract (4D cube) turning itself inside out, one of its cells in red
//   - four small wireframe solids, taking turns in red
//   - a giant wireframe globe turning behind everything, with nodes on its grid
//
// Every frame is pre-rendered here and packed into one SVG; CSS inside the
// SVG flips through the frames, so it animates on GitHub with no JavaScript.
//
//   node gen.mjs            write assets/banner.svg
//   node gen.mjs --ascii    also print a few frames to the terminal

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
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
const COLS = 100, ROWS = 60;       // ASCII grid
// The portrait's type is tiny. It is set as 10px type and scaled down, because
// browsers can enforce a minimum font size that would wreck 5px type.
const CELL_W = 6, CELL_H = 10;     // one character cell, in the portrait's own units
const ZOOM = 0.5;                  // portrait units to px
const CW = CELL_W * ZOOM, CH = CELL_H * ZOOM;
const CX = 237, CY = 180;          // centre of the portrait and its cage
const OX = CX - (COLS * CW) / 2;   // top-left of the grid
const OY = CY - (ROWS * CH) / 2;
const SCALE = 110;                 // cage: px per world unit
const CAM = 4.6;                   // cage: camera distance
const COLX = 664;                  // centre line of the right-hand column

// ---- timing ----------------------------------------------------------------
const FRAMES = 100;
const DT = 0.08;                   // seconds per frame (12.5 fps)
const LOOP = FRAMES * DT;          // 8 s
const TAU = 2 * Math.PI;
const SLOT = 4;                    // seconds each form of the portrait gets
const SWEEP = 1.6;                 // seconds the bar takes to redraw it
const CYCLE = 4 * SLOT;            // digits, triangles, digits, rings

const RAMP = ' .:-~=+*x#%@';

// ---- portrait --------------------------------------------------------------
// assets/avatar.pgm is the GitHub profile picture as a small greyscale image.
// To refresh it after changing the picture:
//   curl -sL -o avatar.jpg https://github.com/rgdexciv.png
//   ffmpeg -i avatar.jpg -vf "scale=192:192:flags=lanczos,format=gray" -frames:v 1 assets/avatar.pgm
//
// The face is never a still picture. A bar sweeps down it every SLOT seconds
// and redraws it in another form: digits that keep changing, then a mosaic of
// triangles, then digits again, then rings that travel outwards.
function readPgm(file) {
  const buf = readFileSync(file);
  let p = 0;
  const token = () => {
    while (buf[p] === 0x23 || buf[p] <= 0x20) {          // '#' comment or whitespace
      if (buf[p] === 0x23) while (buf[p] !== 0x0a) p++;
      p++;
    }
    let s = '';
    while (buf[p] > 0x20) s += String.fromCharCode(buf[p++]);
    return s;
  };
  if (token() !== 'P5') throw new Error(`${file}: not a binary PGM`);
  const w = +token(), h = +token(), max = +token();
  p++;                                                   // one whitespace byte, then pixels
  const px = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) px[i] = buf[p + i] / max;
  return { w, h, px };
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

// Three box-blur passes, which is close to a gaussian.
function blur(src, w, h, radius) {
  const span = 2 * radius + 1;
  const edge = (i, n) => Math.min(n - 1, Math.max(0, i));
  let a = Float32Array.from(src), b = new Float32Array(w * h);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      let sum = 0;
      for (let x = -radius; x <= radius; x++) sum += a[y * w + edge(x, w)];
      for (let x = 0; x < w; x++) {
        b[y * w + x] = sum / span;
        sum += a[y * w + edge(x + radius + 1, w)] - a[y * w + edge(x - radius, w)];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -radius; y <= radius; y++) sum += b[edge(y, h) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = sum / span;
        sum += b[edge(y + radius + 1, h) * w + x] - b[edge(y - radius, h) * w + x];
      }
    }
  }
  return a;
}

const DISC = 150;                  // portrait radius, px
const TONES = [0.3, 0.52, 0.76];   // brightness steps between the four greys
const LOCAL = 0.35;                // how much local contrast to add
const CROP = { x: 0.54, y: 0.4, r: 0.38 };   // circle of the picture to draw: centre and radius, 0..1
const FACE = { x: 0.5, y: 0.36 };  // where the face is in the picture, 0..1
const SPOT = 0.85;                 // how far the background is dimmed away from the face
const EQUAL = 0.45;                // how strongly tones are spread out (0 = as shot, 1 = fully even)
const GRID = `translate(${OX} ${OY}) scale(${ZOOM})`;   // places the portrait's units on the banner
const FULL_W = COLS * CELL_W, FULL_H = ROWS * CELL_H;   // the portrait's size in its own units

// Brightness of the picture at every cell, 0..1; NaN outside the circle that
// GitHub crops profile pictures to.
const FACE_MAP = (() => {
  const { w, h, px } = readPgm(join(HERE, 'assets', 'avatar.pgm'));
  const sorted = Float32Array.from(px).sort();
  const lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)];
  const lum = px.map((v) => clamp01((v - lo) / (hi - lo)));
  // A little local contrast, then a spotlight on the face so the background
  // falls away, then spread the tones so no single grey dominates.
  const soft = blur(lum, w, h, 24);
  const lit = lum.map((v, i) => {
    const d = Math.hypot((i % w) / w - FACE.x, Math.floor(i / w) / h - FACE.y);
    const k = clamp01((d - 0.17) / 0.28);
    return clamp01(v + LOCAL * (v - soft[i])) * (1 - SPOT * k * k * (3 - 2 * k));
  });
  const inCrop = (i) => Math.hypot((i % w) / w - CROP.x, Math.floor(i / w) / h - CROP.y) <= CROP.r;
  const ranked = lit.filter((_, i) => inCrop(i)).sort();
  const rank = (v) => {
    let a = 0, b = ranked.length;
    while (a < b) { const m = (a + b) >> 1; if (ranked[m] < v) a = m + 1; else b = m; }
    return a / ranked.length;
  };
  const img = lit.map((v) => EQUAL * rank(v) + (1 - EQUAL) * v);

  const at = (x, y) => {
    const x0 = Math.max(0, Math.min(w - 2, Math.floor(x))), y0 = Math.max(0, Math.min(h - 2, Math.floor(y)));
    const fx = x - x0, fy = y - y0, i = y0 * w + x0;
    return (img[i] * (1 - fx) + img[i + 1] * fx) * (1 - fy) + (img[i + w] * (1 - fx) + img[i + w + 1] * fx) * fy;
  };

  const SX = 3, SY = 4;
  const map = new Float32Array(COLS * ROWS).fill(NaN);
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    let n = 0, sum = 0;
    for (let sy = 0; sy < SY; sy++) for (let sx = 0; sx < SX; sx++) {
      const dx = (c + (sx + 0.5) / SX - COLS / 2) * CW, dy = (r + (sy + 0.5) / SY - ROWS / 2) * CH;
      if (dx * dx + dy * dy > DISC * DISC) continue;
      sum += at((CROP.x + (dx / DISC) * CROP.r) * (w - 1), (CROP.y + (dy / DISC) * CROP.r) * (h - 1));
      n++;
    }
    if (n >= (SX * SY) / 2) map[r * COLS + c] = Math.pow(sum / n, 0.8);   // 0.8 lifts the mid-tones
  }
  return map;
})();

const toneOf = (v) => TONES.filter((step) => v > step).length;
const fromCentre = (c, r) => [(c + 0.5 - COLS / 2) * CW, (r + 0.5 - ROWS / 2) * CH];   // px

// Builds one picture. `cell(c, r, v)` is asked about every cell inside the
// circle and returns { ch, tone } or null to leave it empty.
function picture(cell) {
  const chars = [], tone = [];
  for (let r = 0; r < ROWS; r++) {
    let line = '';
    const tones = [];
    for (let c = 0; c < COLS; c++) {
      const v = FACE_MAP[r * COLS + c];
      const got = Number.isNaN(v) ? null : cell(c, r, v);
      line += got ? got.ch : ' ';
      tones.push(got ? got.tone : 0);
    }
    chars.push(line); tone.push(tones);
  }
  return { chars, tone };
}

// The face written in digits: brighter skin gets heavier digits. Each call
// picks different ones, so showing several in turn makes the numbers flicker.
const DIGITS = ['1:.', '714', '23569', '8069'];
function digitFace(rnd) {
  return picture((c, r, v) => {
    if (v < 0.07) return null;
    const tone = toneOf(v), set = DIGITS[tone];
    return { ch: set[Math.floor(rnd() * set.length)], tone };
  });
}

// The face as a mosaic: every triangle pulls the picture under it towards its
// average brightness, and the triangle edges are drawn one grey lighter.
const TRI_SIDE = 24;               // px
const TRI_EDGE = 0.09;             // edge thickness, as a fraction of a triangle
const TRI_FLAT = 0.45;             // 0 = the plain picture, 1 = every triangle one flat grey
function triangleFace() {
  const rise = (TRI_SIDE * Math.sqrt(3)) / 2;
  const locate = (c, r) => {
    const [x, y] = fromCentre(c, r);
    const v = y / rise, u = x / TRI_SIDE - v / 2;
    const fu = u - Math.floor(u), fv = v - Math.floor(v), upper = fu + fv > 1;
    // distance to each of the three edges; they run flat, down-right, down-left
    const d = upper ? [1 - fv, 1 - fu, fu + fv - 1] : [fv, fu, 1 - fu - fv];
    const near = d.indexOf(Math.min(...d));
    return { id: `${Math.floor(u)},${Math.floor(v)},${upper}`, edge: d[near] < TRI_EDGE ? '-\\/'[near] : '' };
  };
  const total = new Map();
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const v = FACE_MAP[r * COLS + c];
    if (Number.isNaN(v)) continue;
    const { id } = locate(c, r);
    const t = total.get(id) ?? { sum: 0, n: 0 };
    t.sum += v; t.n++;
    total.set(id, t);
  }
  return picture((c, r, v) => {
    const { id, edge } = locate(c, r);
    const t = total.get(id), tone = toneOf(TRI_FLAT * (t.sum / t.n) + (1 - TRI_FLAT) * v);
    if (edge) return { ch: edge, tone: Math.min(3, tone + 1) };
    return tone ? { ch: ' :+#'[tone], tone } : null;
  });
}

// The face engraved in rings around the centre: the brighter the picture, the
// thicker the ring. `phase` (0..1) moves every ring outwards by that share of
// the gap, so stepping it makes them travel.
const RING_GAP = 18;               // px between rings
const RING_MIN = 0.22;             // thinnest ring, as a share of the gap
function ringFace(phase) {
  const NX = 3, NY = 5;
  return picture((c, r, v) => {
    const [x, y] = fromCentre(c, r);
    let inked = 0;
    for (let sy = 0; sy < NY; sy++) for (let sx = 0; sx < NX; sx++) {
      const turn = Math.hypot(x + ((sx + 0.5) / NX - 0.5) * CW, y + ((sy + 0.5) / NY - 0.5) * CH) / RING_GAP - phase;
      if (Math.abs(2 * (turn - Math.floor(turn)) - 1) < RING_MIN + (1 - RING_MIN) * v) inked++;
    }
    if (inked < (NX * NY) / 2) return null;
    // draw each ring with the stroke that follows it at this angle
    let a = Math.atan2(y, x);
    if (a < 0) a += Math.PI;
    const k = Math.PI / 8;
    const ch = a < k || a >= 7 * k ? '|' : a < 3 * k ? '/' : a < 5 * k ? '-' : '\\';
    return { ch, tone: toneOf(v) };
  });
}

// A picture as SVG: one group of text rows per grey.
const pictureSvg = (pic) =>
  [0, 1, 2, 3]
    .map((level) => rows(`p${level}`, pic.chars.map((line, r) => [...line].map((ch, c) => (pic.tone[r][c] === level ? ch : ' ')).join(''))))
    .join('');

// Several versions of a picture shown in turn, `hold` seconds each.
const cycle = (cls, pics, hold) =>
  pics
    .map((pic, i) => `<g class="${cls}${i ? '' : ' v0'}"${i ? ` style="animation-delay:${+(i * hold).toFixed(2)}s"` : ''}>${pictureSvg(pic)}</g>`)
    .join('\n');

// The window a form of the portrait is seen through over one CYCLE: a list of
// [time 0..1, top, height]. Growing from the top is the bar drawing it in;
// shrinking towards the bottom is the bar drawing the next form over it.
function wipe(id, keys, startHeight) {
  const anim = (attr, col) =>
    `<animate attributeName="${attr}" dur="${CYCLE}s" repeatCount="indefinite" keyTimes="${keys.map((k) => +k[0].toFixed(4)).join(';')}" values="${keys.map((k) => k[col]).join(';')}"/>`;
  return `<clipPath id="${id}"><rect width="${FULL_W}" height="${startHeight}">${anim('y', 1)}${anim('height', 2)}</rect></clipPath>`;
}

const SWEPT = SWEEP / CYCLE;       // share of the cycle one sweep takes
const WIPES =
  wipe('w0', [[0, 0, 0], [SWEPT, 0, FULL_H], [0.25, 0, FULL_H], [0.25 + SWEPT, FULL_H, 0], [0.5, 0, 0], [0.5 + SWEPT, 0, FULL_H], [0.75, 0, FULL_H], [0.75 + SWEPT, FULL_H, 0], [1, 0, 0]], FULL_H) +
  wipe('w1', [[0, 0, 0], [0.25, 0, 0], [0.25 + SWEPT, 0, FULL_H], [0.5, 0, FULL_H], [0.5 + SWEPT, FULL_H, 0], [1, 0, 0]], 0) +
  wipe('w2', [[0, 0, FULL_H], [SWEPT, FULL_H, 0], [0.75, 0, 0], [0.75 + SWEPT, 0, FULL_H], [1, 0, FULL_H]], 0);

// While the bar is redrawing the portrait, the rows at its edge show random
// hex digits: three rows in red, with three white rows trailing above them.
// The bar is timed the same way as the wipes (SMIL, not the CSS frame loop),
// so the two share one clock and the bar always sits on the wipe's edge.
const HEX = '0123456789ABCDEF';
const BAR_STEP = 0.08;             // seconds the bar rests at each position
function scanBar() {
  const rnd = rng(5);
  const steps = Math.round(SWEEP / BAR_STEP);
  const noise = (r) => {
    const half = Math.sqrt(Math.max(0, DISC * DISC - ((r + 0.5 - ROWS / 2) * CH) ** 2)) / CW;
    let line = '';
    for (let c = 0; c < COLS; c++) line += Math.abs(c + 0.5 - COLS / 2) > half ? ' ' : HEX[Math.floor(rnd() * 16)];
    return line;
  };
  const band = (cls, from, to) => rows(cls, Array.from({ length: ROWS }, (_, r) => (r >= from && r <= to ? noise(r) : '')));
  const share = (k) => +((k * BAR_STEP) / SLOT).toFixed(4);
  let out = '';
  for (let k = 0; k < steps; k++) {
    const lead = Math.floor((k / steps) * ROWS);
    const when = k
      ? `keyTimes="0;${share(k)};${share(k + 1)}" values="hidden;visible;hidden"`
      : `keyTimes="0;${share(1)}" values="visible;hidden"`;
    out +=
      `<g visibility="hidden"><animate attributeName="visibility" dur="${SLOT}s" repeatCount="indefinite" calcMode="discrete" ${when}/>` +
      `${band('xw', lead - 3, lead - 1)}${band('xr', lead, lead + 2)}</g>\n`;
  }
  return out;
}

// ---- wireframe helpers -----------------------------------------------------
const norm = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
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

// ---- cage around the portrait ----------------------------------------------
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
const ROW_Y = 290, ROW_R = 20, ROW_GAP = 62;

// Each solid tumbles its own way. `active` is drawn red.
function solidPaths(t, active) {
  let back = '', front = '', red = '';
  ROW.forEach((s, k) => {
    const dirY = k % 2 ? -1 : 1, dirX = k === 2 ? -1 : 1;
    const cx = COLX + (k - (ROW.length - 1) / 2) * ROW_GAP;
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

// ---- tesseract -------------------------------------------------------------
// A 4D cube: 16 corners, 32 edges. Turning it in the x-w plane folds one cubic
// cell through the others, so the red cell swells from inner to outer and back.
const TESS = Array.from({ length: 16 }, (_, i) => [1, 2, 4, 8].map((b) => (i & b ? 1 : -1)));
const TESS_EDGES = [];
for (let i = 0; i < 16; i++) for (const b of [1, 2, 4, 8]) if (!(i & b)) TESS_EDGES.push([i, i | b]);
const TESS_CY = 126, TESS_R = 70, RING_R = 86;
const D4 = 2.8, D3 = 9;            // 4D and 3D camera distances

function tessPoints(t) {
  const a = TAU * t, ca = Math.cos(a), sa = Math.sin(a);
  return TESS.map(([x, y, z, w]) => {
    const x1 = ca * x - sa * w, w1 = sa * x + ca * w;
    const k4 = D4 / (D4 - w1);
    const [px, py, pz] = spin([x1 * k4, y * k4, z * k4], 0.55 + 0.25 * Math.sin(a), 0.42);
    const k3 = D3 / (D3 - pz);
    return [px * k3, py * k3, pz];
  });
}

// Scale by the largest reach over the whole loop, so it always fits its ring.
const TESS_FIT = (() => {
  let reach = 0;
  for (let i = 0; i < FRAMES; i++) for (const [x, y] of tessPoints(i / FRAMES)) reach = Math.max(reach, Math.hypot(x, y));
  return TESS_R / reach;
})();

function tessPaths(t) {
  const pts = tessPoints(t).map(([x, y, z]) => [COLX + x * TESS_FIT, TESS_CY - y * TESS_FIT, z]);
  const inRed = (i) => (i & 8) !== 0;
  let back = '', front = '', red = '', nodes = '', redNodes = '';
  for (const [i, j] of TESS_EDGES) {
    const d = seg(pts[i], pts[j]);
    if (inRed(i) && inRed(j)) red += d;
    else if (pts[i][2] + pts[j][2] < 0) back += d;
    else front += d;
  }
  pts.forEach(([x, y], i) => {
    if (inRed(i)) redNodes += square(x, y, 4); else nodes += square(x, y, 3.4);
  });
  return { back, front, red, nodes, redNodes };
}

// ---- background: a giant turning globe -------------------------------------
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Behind everything is a wireframe globe much larger than the banner, so only
// a band of it shows. It turns on a tilted axis by exactly one meridian per
// loop, which makes the loop seamless. The near side is drawn brighter and,
// seen in perspective, larger and faster than the far side, and the two slide
// in opposite directions: that is what gives the background its depth.
const GLOBE = {
  cx: 440, cy: 230, radius: 520,   // px
  camera: 2.4,                     // viewing distance, in radii
  tiltX: 0.4, tiltZ: 0.16,         // how the axis leans, in radians
  step: 12,                        // degrees between grid lines
};
const DEG = Math.PI / 180;

// A point on the globe as [x, y, depth] on the banner; depth > 0 is the near side.
function globePoint(lat, lon) {
  const ring = Math.cos(lat * DEG);
  const x = ring * Math.sin(lon * DEG), y = Math.sin(lat * DEG), z = ring * Math.cos(lon * DEG);
  const cx = Math.cos(GLOBE.tiltX), sx = Math.sin(GLOBE.tiltX), cz = Math.cos(GLOBE.tiltZ), sz = Math.sin(GLOBE.tiltZ);
  const y1 = cx * y - sx * z, z1 = sx * y + cx * z;      // lean the axis towards the viewer
  const x2 = cz * x - sz * y1, y2 = sz * x + cz * y1;    // then roll it sideways
  const k = GLOBE.camera / (GLOBE.camera - z1);
  return [GLOBE.cx + x2 * k * GLOBE.radius, GLOBE.cy - y2 * k * GLOBE.radius, z1];
}

const onBanner = ([x, y], margin) => x > -margin && x < W + margin && y > -margin && y < H + margin;

// Joins points into paths, keeping only the stretches that touch the banner
// and sorting them by side: [far, near].
function globeLine(points) {
  const inside = points.map((p) => onBanner(p, 0));
  const out = ['', ''];
  let open = -1;                   // the side of the stretch being drawn, or -1
  points.forEach((p, i) => {
    // keep a point if it, or a neighbour it is joined to, is on the banner
    if (!(inside[i] || inside[i - 1] || inside[i + 1])) { open = -1; return; }
    const side = p[2] > 0 ? 1 : 0;
    // the far side is faint, so whole pixels are precise enough there
    const xy = side ? `${n1(p[0])} ${n1(p[1])}` : `${Math.round(p[0])} ${Math.round(p[1])}`;
    out[side] += `${open === side ? 'L' : 'M'}${xy}`;
    open = side;
  });
  return out;
}

const range = (from, to, step) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
const LATITUDES = range(-84, 84, GLOBE.step);

// Circles of latitude do not change as the globe turns, so they are drawn once.
const GLOBE_PARALLELS = (() => {
  const out = ['', ''];
  for (const lat of LATITUDES) {
    const [far, near] = globeLine(range(0, 360, 4).map((lon) => globePoint(lat, lon)));
    out[0] += far; out[1] += near;
  }
  return out;
})();

// The meridians, and a node wherever one crosses a circle of latitude on the near side.
function globePaths(t) {
  const out = { far: '', near: '', dots: '' };
  for (let lon = t * GLOBE.step; lon < 360; lon += GLOBE.step) {
    const [far, near] = globeLine(range(-90, 90, 10).map((lat) => globePoint(lat, lon)));
    out.far += far; out.near += near;
    for (const lat of LATITUDES) {
      const p = globePoint(lat, lon);
      if (p[2] > 0.1 && onBanner(p, 3)) out.dots += `M${n1(p[0])} ${n1(p[1])}h0`;   // zero-length stroke: a round dot
    }
  }
  return out;
}

// ---- SVG assembly ----------------------------------------------------------
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// One row of characters as a <text>, trimmed, pinned to the grid by textLength
// so the layout is identical whatever monospace font the viewer has.
function rowText(row, r) {
  const lead = row.length - row.trimStart().length;
  const body = row.trim();
  if (!body) return '';
  const x = lead * CELL_W;
  const y = n1(r * CELL_H + CELL_H * 0.78);
  const len = body.length > 1 ? ` textLength="${body.length * CELL_W}"` : '';
  return `<text x="${x}" y="${y}"${len}>${esc(body)}</text>`;
}

const path = (cls, d) => (d ? `<path class="${cls}" d="${d}"/>` : '');
const rows = (cls, grid) => {
  const body = grid.map(rowText).join('');
  return body ? `<g class="${cls}">${body}</g>` : '';
};

// Everything that is redrawn each frame, in two layers: `back` goes behind
// the portrait and `front` over it.
function frameGroups(i) {
  const t = i / FRAMES;
  const cage = cagePaths(t);
  const globe = globePaths(t);
  const tess = tessPaths(t);
  const row = solidPaths(t, Math.floor(t * ROW.length) % ROW.length);

  const open = `<g class="f${i ? '' : ' f0'}"${i ? ` style="animation-delay:${+(i * DT).toFixed(2)}s"` : ''}>`;
  return {
    back:
      open +
      path('e0', globe.far) + path('e1', globe.near) + path('gd', globe.dots) +
      path('cb', cage.back) +
      `</g>`,
    front:
      open +
      path('cf', cage.front) + path('cn', cage.nodes) +
      path('tb', tess.back) + path('tf', tess.front) + path('tr', tess.red) + path('tn', tess.nodes) + path('tm', tess.redNodes) +
      path('sb', row.back) + path('sf', row.front) + path('sr', row.red) +
      `</g>`,
  };
}

function buildSvg(back, front) {
  const handleW = HANDLE.length * 7.8;
  const DIGIT_HOLD = 0.24, RING_HOLD = 0.16;       // seconds per version
  const rnd = rng(3);
  const digits = cycle('d', [digitFace(rnd), digitFace(rnd), digitFace(rnd)], DIGIT_HOLD);
  const rings = cycle('r', [0, 1, 2, 3].map((k) => ringFace(k / 4)), RING_HOLD);
  const handleX = COLX - (handleW + 12) / 2;       // handle and cursor, centred as one
  const dot = (TAU * RING_R) / 60;                 // 60 dots round the ring
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${HANDLE}. Animated ASCII portrait beside a rotating tesseract.">
<style>
text{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono","DejaVu Sans Mono",monospace;white-space:pre}
.p0,.p1,.p2,.p3,.xr,.xw{font-size:10px;font-weight:700}
.p0{fill:#565656}.p1{fill:#8a8a8a}.p2{fill:#c6c6c6}.p3{fill:#fff}
.xr{fill:${RED}}.xw{fill:#fff}
.d,.r{visibility:hidden}
.d{animation:d ${DIGIT_HOLD * 3}s steps(1) infinite}
@keyframes d{0%{visibility:visible}${100 / 3}%{visibility:hidden}100%{visibility:hidden}}
.r{animation:r4 ${RING_HOLD * 4}s steps(1) infinite}
@keyframes r4{0%{visibility:visible}25%{visibility:hidden}100%{visibility:hidden}}
path{fill:none;stroke-linecap:round;stroke-linejoin:round}
.e0,.e1{stroke:#fff;stroke-width:.8}.e0{opacity:.07}.e1{opacity:.2}
.gd{stroke:#fff;stroke-width:3;opacity:.75}
.cb,.cf{stroke:#a3a3a3;stroke-width:.8}.cb{opacity:.14}.cf{opacity:.3}
.cn{fill:#fff}
.tb,.tf{stroke:${WHITE};stroke-width:1.2}.tb{opacity:.32}
.tr{stroke:${RED};stroke-width:1.7}
.tn{fill:#fff}.tm{fill:${RED}}
.rg{fill:none;stroke:#fff;stroke-width:1.4;stroke-linecap:round;opacity:.3;transform-origin:${COLX}px ${TESS_CY}px;animation:r 60s linear infinite}
@keyframes r{to{transform:rotate(360deg)}}
.sb{stroke:#8c8c8c;opacity:.3}.sf{stroke:#d4d4d4}.sr{stroke:${RED};stroke-width:1.3}
.f{visibility:hidden;animation:k ${LOOP}s steps(1) infinite}
@keyframes k{0%{visibility:visible}${100 / FRAMES}%{visibility:hidden}100%{visibility:hidden}}
.bl{animation:b 1s steps(1) infinite}
@keyframes b{50%{opacity:0}}
@media (prefers-reduced-motion:reduce){.f,.bl,.rg,.d,.r{animation:none}.f0,.v0{visibility:visible}.q0{clip-path:none}.q1,.q2,.q3{display:none}}
</style>
<defs>
${WIPES}
<clipPath id="c"><rect width="${W}" height="${H}" rx="10"/></clipPath>
</defs>
<g clip-path="url(#c)" xml:space="preserve">
<rect width="${W}" height="${H}" fill="${BG}"/>
${path('e0', GLOBE_PARALLELS[0])}${path('e1', GLOBE_PARALLELS[1])}
${back.join('\n')}
<circle class="rg" cx="${COLX}" cy="${TESS_CY}" r="${RING_R}" stroke-dasharray=".1 ${(dot - 0.1).toFixed(4)}"/>
<text x="${n1(handleX)}" y="244" font-size="13" fill="#8a8a8a" textLength="${n1(handleW)}">${esc(HANDLE)}</text>
<rect class="bl" x="${n1(handleX + handleW + 5)}" y="233" width="7" height="13" fill="${RED}"/>
<circle cx="${CX}" cy="${CY}" r="${DISC + 3}" fill="${BG}"/>
<g transform="${GRID}">
<g class="q0" clip-path="url(#w0)">
${digits}
</g>
<g class="q1" clip-path="url(#w1)">${pictureSvg(triangleFace())}</g>
<g class="q2" clip-path="url(#w2)">
${rings}
</g>
<g class="q3">
${scanBar()}</g>
</g>
${front.join('\n')}
</g>
</svg>
`;
}

// ---- run -------------------------------------------------------------------
const started = Date.now();
const frames = Array.from({ length: FRAMES }, (_, i) => frameGroups(i));

const svg = buildSvg(frames.map((f) => f.back), frames.map((f) => f.front));
const file = join(HERE, 'assets', 'banner.svg');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, svg);
console.log(`${file}  ${(svg.length / 1024).toFixed(0)} KB`);
console.log(`${FRAMES} frames, ${LOOP}s loop, rendered in ${((Date.now() - started) / 1000).toFixed(1)}s`);

if (process.argv.includes('--ascii')) {
  console.log(triangleFace().chars.join('\n'));
}

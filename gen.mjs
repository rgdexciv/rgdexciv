// Generates the animated profile banner (assets/banner.svg).
//
// Five things move, all on one 8 s loop:
//   - a tesseract (4D cube) in the middle, turning itself inside out, with one
//     of its cells in lit red glass
//   - a row of three small solids that keep turning into one another: a red
//     playhead steps along the row, and the solid it lands on morphs
//   - a shard either side of the tesseract: an irregular solid of triangles
//     that turns and, on every beat, reshapes itself into a different form
//   - a field of slowly turning solids round them, at three distances: small
//     and faint far away, sharp in the middle, large and out of focus up close
//   - a giant wireframe globe turning behind everything, with nodes on its grid
//
// The loop has four beats, one per quarter turn of the tesseract. The playhead
// crosses the row once per beat, so the row and the tesseract keep time.
//
// Every frame is pre-rendered here and packed into one SVG; CSS inside the
// SVG flips through the frames, so it animates on GitHub with no JavaScript.
//
// It also writes the row of figures and the four "about" cards that sit under
// the banner, and the README that puts them all on the page.
//
//   node gen.mjs            write assets/*.svg and README.md
//   node gen.mjs --stats    also print what the bytes are spent on

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

// ---- content ---------------------------------------------------------------
const HANDLE = '@rgdexciv';

// ---- colour ----------------------------------------------------------------
const BG = '#0a0a0b';
const WHITE = '#f5f5f5';
const RED = '#d65c61';             // a soft red: the one accent
const RED_PALE = '#e9959a';        // the same red, lighter, for nodes and hidden edges

// ---- layout ----------------------------------------------------------------
const W = 880, H = 484;            // SVG viewBox
const MID = W / 2;                 // everything is centred on this line
const TESS_CY = 176, TESS_R = 142, RING_R = 160;
const HANDLE_Y = 366;              // baseline of the handle
const ROW_Y = 414, ROW_R = 30, ROW_GAP = 118;
const SLOTS = 3;                   // how many solids the row shows at once
const FLOOR = ROW_Y + 35;          // the row is mirrored in a floor at this height

// ---- timing ----------------------------------------------------------------
const FRAMES = 128;
const LOOP = 8;                    // seconds
const DT = LOOP / FRAMES;          // seconds per frame (16 fps)
const GLOBE_EVERY = 2;             // the globe is slow, so it is redrawn every 2nd frame
const BEAT = LOOP / 4;             // one quarter turn of the tesseract
const STEP = BEAT / SLOTS;         // how long the playhead rests on one solid
const TAU = 2 * Math.PI;

// ---- vectors ---------------------------------------------------------------
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const mix = (a, b, s) => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];
const norm = ([x, y, z]) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
const centre = (pts) => scale(pts.reduce((sum, p) => [sum[0] + p[0], sum[1] + p[1], sum[2] + p[2]], [0, 0, 0]), 1 / pts.length);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const mod = (a, n) => ((a % n) + n) % n;
const smooth = (u) => u * u * (3 - 2 * u);

// Rotate about Y then X.
const spin = ([x, y, z], ay, ax) => {
  const ca = Math.cos(ay), sa = Math.sin(ay), cb = Math.cos(ax), sb = Math.sin(ax);
  const x1 = ca * x + sa * z, z1 = -sa * x + ca * z;
  return [x1, cb * y - sb * z1, sb * y + cb * z1];
};

// Rotate about any axis (a unit vector).
const turn = (p, axis, angle) => {
  const c = Math.cos(angle), s = Math.sin(angle), along = dot(axis, p) * (1 - c), x = cross(axis, p);
  return [p[0] * c + x[0] * s + axis[0] * along, p[1] * c + x[1] * s + axis[1] * along, p[2] * c + x[2] * s + axis[2] * along];
};

// ---- drawing helpers -------------------------------------------------------
const n1 = (v) => String(Math.round(v * 10) / 10);

// A line from a to b, written as a start and an offset to keep the file small.
// `grid` is how many steps a pixel is cut into: 10 for sharp lines, 1 where the
// line is faint or blurred and whole pixels will do.
function seg(a, b, grid = 10) {
  const x = Math.round(a[0] * grid), y = Math.round(a[1] * grid);
  const dx = Math.round(b[0] * grid) - x, dy = Math.round(b[1] * grid) - y;
  return `M${x / grid} ${y / grid}l${dx / grid}${dy < 0 ? '' : ' '}${dy / grid}`;
}
const poly = (pts, grid = 10) => `M${pts.map((p) => `${Math.round(p[0] * grid) / grid} ${Math.round(p[1] * grid) / grid}`).join('L')}z`;
const square = (x, y, s) => `M${n1(x - s / 2)} ${n1(y - s / 2)}h${n1(s)}v${n1(s)}h-${n1(s)}z`;

// Light comes from the upper left, in front. A face is put in one of three
// shades by how squarely it faces the light.
const LIGHT = norm([-0.5, 0.75, 0.55]);
const shade = (normal) => { const l = dot(normal, LIGHT); return l < 0.3 ? 0 : l < 0.65 ? 1 : 2; };

// ---- solids ----------------------------------------------------------------
// A convex solid from its vertices: scaled to radius 1, edges = closest pairs.
function makeSolid(verts) {
  const v = verts.map(norm);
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

// ---- morphing --------------------------------------------------------------
// One solid turns into another through their Minkowski blend: every point of
// (1 - s) A + s B. At s = 0 that is A and at s = 1 it is B; in between it is a
// solid whose faces are A's faces shrinking, B's faces growing out of A's
// corners, and a strip of parallelograms joining them. Nothing pops in or out.
//
// The faces and edges of the blend are the same for every s strictly between
// 0 and 1, so they are worked out once per pair. Each corner of the blend is
// a corner of A plus a corner of B, and is stored as that pair of indices.

// Convex hull of 2D points, corners only (nothing lying along an edge).
function hull2d(points) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const turn = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list) => {
    const h = [];
    for (const p of list) {
      while (h.length >= 2 && turn(h[h.length - 2], h[h.length - 1], p) <= 1e-9) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

function topology(A, B) {
  // A face of the blend is square to two edges, each from A or from B, so the
  // cross products of all edge directions cover every face there can be.
  const dirs = [];
  for (const solid of A === B ? [A] : [A, B]) for (const [i, j] of solid.edges) {
    const d = norm(sub(solid.v[i], solid.v[j]));
    if (!dirs.some((e) => Math.abs(dot(e, d)) > 1 - 1e-9)) dirs.push(d);
  }
  const normals = new Map();
  for (let i = 0; i < dirs.length; i++) for (let j = i + 1; j < dirs.length; j++) {
    const c = cross(dirs[i], dirs[j]);
    if (Math.hypot(...c) < 1e-9) continue;
    for (const sign of [1, -1]) {
      const n = norm(scale(c, sign));
      normals.set(n.map((v) => Math.round(v * 1e6)).join(','), n);
    }
  }

  const ids = new Map(), verts = [], faces = [], edges = new Map();
  const furthest = (solid, n) => {
    const reach = solid.v.map((p) => dot(p, n)), most = Math.max(...reach);
    return reach.flatMap((r, i) => (r > most - 1e-9 ? [i] : []));
  };
  for (const n of normals.values()) {
    const fromA = furthest(A, n), fromB = furthest(B, n);
    if (fromA.length * fromB.length < 3) continue;
    const u = norm(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), v = cross(n, u);
    const flat = [];
    for (const i of fromA) for (const j of fromB) {
      const p = mix(A.v[i], B.v[j], 0.5);
      flat.push({ x: Math.round(dot(p, u) * 1e9) / 1e9, y: Math.round(dot(p, v) * 1e9) / 1e9, pair: [i, j] });
    }
    const corners = hull2d(flat);
    if (corners.length < 3) continue;
    const loop = corners.map(({ pair }) => {
      const key = pair.join(',');
      if (!ids.has(key)) { ids.set(key, verts.length); verts.push(pair); }
      return ids.get(key);
    });
    loop.forEach((a, k) => {
      const b = loop[(k + 1) % loop.length], key = a < b ? `${a},${b}` : `${b},${a}`;
      if (!edges.has(key)) edges.set(key, { a, b, faces: [] });
      edges.get(key).faces.push(faces.length);
    });
    faces.push({ n, loop });
  }
  for (const e of edges.values()) if (e.faces.length !== 2) throw new Error('blend: an edge does not join two faces');
  return { A, B, verts, faces, edges: [...edges.values()] };
}

// The row, in the order the solids hand their shapes along it.
const ROW = [TETRA, CUBE, OCTA, DODECA];
const PURE = ROW.map((s) => topology(s, s));
const BLEND = ROW.map((a) => ROW.map((b) => (a === b ? null : topology(a, b))));

// ---- drawing a solid -------------------------------------------------------
const CAM = 3.4;                   // camera distance for the small solids, in radii
const blank = () => ({ fill: ['', '', ''], back: '', front: '', outline: '' });

// A mesh is corners (`pts`), faces ({ n: outward normal, loop: corner indices })
// and edges ({ a, b, faces: the two faces it joins }).

// The blend of a pair of solids at s (0..1), kept the size of a solid.
function blendMesh(topo, s = 0) {
  const pts = topo.verts.map(([i, j]) => mix(topo.A.v[i], topo.B.v[j], s));
  const reach = Math.max(...pts.map((p) => Math.hypot(...p)));
  return { pts: pts.map((p) => scale(p, 1 / reach)), faces: topo.faces, edges: topo.edges };
}

// Adds one convex mesh to `to`: its lit faces in three shades, the edges
// hidden behind it, the edges in front, and its outline. `orient` turns it to
// face the way it should, and `size`, `cx` and `cy` place it on the banner.
// `faint` leaves out the faces and the hidden edges, for solids too small or
// too far away to show them. `creases` makes an edge fainter the flatter the
// fold it sits on, and leaves it out when the fold is all but flat.
const FLAT = Math.cos((4 * Math.PI) / 180), GENTLE = Math.cos((12 * Math.PI) / 180);
function drawMesh(to, mesh, { orient, size, cx, cy, grid = 10, faint = false, creases = false }) {
  const eye = [0, 0, CAM];
  const pts = mesh.pts.map(orient);
  const flat = pts.map(([x, y, z]) => { const k = CAM / (CAM - z); return [cx + x * k * size, cy - y * k * size]; });

  const facing = mesh.faces.map(({ n, loop }) => {
    const normal = orient(n);
    const seen = dot(normal, sub(eye, pts[loop[0]])) > 0;
    if (seen && !faint) {
      const corners = loop.map((i) => flat[i]);
      let area = 0;
      corners.forEach((p, i) => { const q = corners[(i + 1) % corners.length]; area += p[0] * q[1] - q[0] * p[1]; });
      if (Math.abs(area) > 1) to.fill[shade(normal)] += poly(corners, grid);
    }
    return seen;
  });
  for (const { a, b, faces } of mesh.edges) {
    if (Math.hypot(flat[a][0] - flat[b][0], flat[a][1] - flat[b][1]) < 0.4) continue;
    const fold = creases && faces.length === 2 ? dot(mesh.faces[faces[0]].n, mesh.faces[faces[1]].n) : 0;
    if (fold > FLAT) continue;
    const seen = faces.length === 2 ? facing[faces[0]] + facing[faces[1]] : 1;
    if (!seen && faint) continue;
    to[seen === 1 ? 'outline' : seen === 2 && fold <= GENTLE ? 'front' : 'back'] += seg(flat[a], flat[b], grid);
  }
}

// ---- row of small solids ---------------------------------------------------
// The row is a sequencer with SLOTS places. A red playhead rests on each
// place for STEP seconds and crosses the row once per beat. While it rests on
// a solid, that solid turns into the shape its left-hand neighbour had, with a
// quarter turn and a small swell. So the shapes travel along the row with the
// playhead, one place per beat.
//
// Four shapes take turns in the three places: the one not on show waits off
// the left-hand end and comes in there. After four beats every place has had
// all four and everything is back where it began.
//
// Between their turns the solids rotate as one.
const ROW_KICK = TAU / 4;          // extra turn a solid makes while it morphs
const ROW_SWELL = 0.12;            // how much it grows at the middle of the morph
const ROW_BOB = 2;                 // px the row floats up and down, as a travelling wave

// Everything about one solid at time `sec`.
function rowSolid(k, sec) {
  const local = sec - k * STEP;                  // time since this solid's first turn
  const beat = Math.floor(local / BEAT);
  const u = Math.min(1, (local - beat * BEAT) / STEP);     // 0..1 through the morph, then 1
  const s = smooth(u);
  const from = mod(k - beat, ROW.length), to = mod(k - beat - 1, ROW.length);
  const topo = s <= 0 ? PURE[from] : s >= 1 ? PURE[to] : BLEND[from][to];
  const t = sec / LOOP;
  return {
    topo,
    s: s >= 1 ? 0 : s,
    active: u < 1,
    yaw: TAU * t + ROW_KICK * (beat + s),
    pitch: 0.5 + 0.12 * Math.sin(2 * TAU * t),
    size: ROW_R * (1 + ROW_SWELL * Math.sin(Math.PI * u)),
    cx: MID + (k - (SLOTS - 1) / 2) * ROW_GAP,
    cy: ROW_Y + ROW_BOB * Math.sin(TAU * (2 * t - k / SLOTS)),
  };
}

// The row at time `sec`. `red` holds the solid under the playhead.
function rowPaths(sec) {
  const out = { white: blank(), red: blank() };
  for (let k = 0; k < SLOTS; k++) {
    const { topo, s, active, yaw, pitch, size, cx, cy } = rowSolid(k, sec);
    drawMesh(active ? out.red : out.white, blendMesh(topo, s), { orient: (p) => spin(p, yaw, pitch), size, cx, cy });
  }
  return out;
}

// ---- shards either side of the tesseract -----------------------------------
// Left and right of the tesseract floats a shard: an irregular solid, all
// triangles, with no symmetry at all. Each one has four forms, a long splinter,
// a flat slab, a blunt lump and a splinter leaning another way, and takes a new
// one every beat. The right-hand shard is a different solid and changes half a
// beat after the left, so the two answer each other.
//
// A shard is the convex hull of a handful of points. Each point keeps roughly
// its own direction in all four forms and slides from one form's position to
// the next, so the solid deforms instead of scrambling. The hull is found
// afresh for every frame; when that swaps one fold for another, the fold is
// flat at that moment and `creases` has already faded it out, so nothing pops.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Convex hull of a few points in space, as a mesh of triangles. Every three
// points with all the others on one side of them make a face.
function hullMesh(pts) {
  const faces = [], edges = new Map();
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) for (let k = j + 1; k < pts.length; k++) {
    let n = cross(sub(pts[j], pts[i]), sub(pts[k], pts[i]));
    if (Math.hypot(...n) < 1e-9) continue;
    n = norm(n);
    let above = 0, below = 0;
    for (let m = 0; m < pts.length; m++) {
      const d = m === i || m === j || m === k ? 0 : dot(n, sub(pts[m], pts[i]));
      if (d > 1e-10) above++; else if (d < -1e-10) below++;
    }
    if (above && below) continue;
    const loop = [i, j, k];
    loop.forEach((a, c) => {
      const b = loop[(c + 1) % 3], key = a < b ? `${a},${b}` : `${b},${a}`;
      if (!edges.has(key)) edges.set(key, { a, b, faces: [] });
      edges.get(key).faces.push(faces.length);
    });
    faces.push({ n: above ? scale(n, -1) : n, loop });
  }
  return { pts, faces, edges: [...edges.values()] };
}

const STRETCH = [2.3, 0.36, 1.05, 1.7];        // one form each: splinter, slab, lump, splinter
const SHARD_POINTS = 16;
const SHARD_SETTLE = 0.7;                      // share of a beat spent changing form; it holds for the rest

// The four forms of one shard, each a list of points. Every form is scaled to
// the same average radius, so a splinter reaches further than a lump does and
// the two look about as heavy.
const SHARD_MEAN = 0.74, SHARD_REACH = 1.45;
function shardForms(seed) {
  const rnd = random(seed);
  const between = (a, b) => a + (b - a) * rnd();
  // directions spread evenly round a sphere, then knocked about
  const dirs = Array.from({ length: SHARD_POINTS }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / SHARD_POINTS, ring = Math.sqrt(1 - y * y), a = i * 2.39996323;
    return norm([ring * Math.cos(a) + between(-0.35, 0.35), y + between(-0.35, 0.35), ring * Math.sin(a) + between(-0.35, 0.35)]);
  });
  return STRETCH.map((stretch) => {
    const axis = norm([between(-1, 1), between(-1, 1), between(-1, 1)]);
    const pts = dirs.map((d) => {
      const p = scale(d, between(0.5, 1));
      const along = dot(p, axis) * (stretch - 1);            // pull it out, or press it flat, along the axis
      return [p[0] + axis[0] * along, p[1] + axis[1] * along, p[2] + axis[2] * along];
    });
    const radii = pts.map((p) => Math.hypot(...p));
    const fit = Math.min(SHARD_MEAN / (radii.reduce((a, b) => a + b) / radii.length), SHARD_REACH / Math.max(...radii));
    return pts.map((p) => scale(p, fit));
  });
}

const SHARD_X = 146, SHARD_Y = 176, SHARD_R = 66;
const SHARDS = [
  { forms: shardForms(7), cx: SHARD_X, way: 1, lag: 0, yaw: 0.4, pitch: 0.38 },
  { forms: shardForms(23), cx: W - SHARD_X, way: -1, lag: 0.5, yaw: 2.2, pitch: 0.3 },
];

// Both shards at loop position t (0..1).
function shardPaths(t) {
  const out = blank();
  for (const { forms, cx, way, lag, yaw, pitch } of SHARDS) {
    const beats = t * forms.length - lag;
    const beat = Math.floor(beats), s = smooth(Math.min(1, (beats - beat) / SHARD_SETTLE));
    const from = forms[mod(beat, forms.length)], to = forms[mod(beat + 1, forms.length)];
    drawMesh(out, hullMesh(from.map((p, i) => mix(p, to[i], s))), {
      orient: (p) => spin(p, yaw + way * TAU * t, pitch + 0.12 * Math.sin(TAU * t)),
      size: SHARD_R,
      cx,
      cy: SHARD_Y + 4 * Math.sin(TAU * (t + lag / 2)),
      grid: 2,
      creases: true,
    });
  }
  return out;
}

// ---- field of solids either side --------------------------------------------
// Round the shards the space left and right holds a few more solids, at three
// distances. The far ones are small and faint, the middle ones sharp, and the
// near ones large, low in the corners and out of focus, like things too close
// to the lens. The right-hand side mirrors the left with different solids.
//
// Each turns slowly about its (1, 1, 1) axis. All of these solids look the
// same after a third of a turn about that axis, so a third of a turn per loop
// closes the loop while moving at a calm 15 degrees a second.
const AXIS = norm([1, 1, 1]);
const FIELD = [
  // layer, solid on the left, solid on the right, x, y, radius, [yaw, pitch] it is seen from
  ['mid', OCTA, CUBE, 62, 318, 22, [0.9, 0.5]],
  ['mid', TETRA, OCTA, 234, 330, 15, [1.7, 0.2]],
  ['far', CUBE, TETRA, 50, 58, 11, [0.5, 0.6]],
  ['far', OCTA, CUBE, 246, 44, 9, [2.1, 0.4]],
  ['near', OCTA, ICOSA, 26, 478, 120, [0.7, 0.45]],
].flatMap(([layer, left, right, x, y, r, [yaw, pitch]], k) => [
  { layer, topo: topology(left, left), x, y, r, yaw, pitch, way: 1, phase: k / 5 },
  { layer, topo: topology(right, right), x: W - x, y, r, yaw: -yaw, pitch, way: -1, phase: k / 5 + 0.5 },
]);

// The field at loop position t (0..1), one set of paths per layer.
function fieldPaths(t) {
  const out = { far: blank(), mid: blank(), near: [] };
  for (const { layer, topo, x, y, r, yaw, pitch, way, phase } of FIELD) {
    const to = layer === 'near' ? blank() : out[layer];
    drawMesh(to, blendMesh(topo), {
      orient: (p) => spin(turn(p, AXIS, way * (TAU / 3) * t), yaw, pitch),
      size: r,
      cx: x,
      cy: y + 0.07 * r * Math.sin(TAU * (t + phase)),       // each floats a little, the big ones further
      grid: layer === 'mid' ? 10 : 1,
      faint: layer === 'far',
    });
    if (layer === 'near') out.near.push(to);                // each near solid is blurred on its own
  }
  return out;
}

// ---- tesseract -------------------------------------------------------------
// A 4D cube: 16 corners, 32 edges. Turning it in the x-w plane folds one cubic
// cell through the others, so the red cell swells from inner to outer and back.
// It also drifts a quarter turn about the vertical each loop; a cube looks the
// same after a quarter turn, so the loop still closes.
const TESS = Array.from({ length: 16 }, (_, i) => [1, 2, 4, 8].map((b) => (i & b ? 1 : -1)));
const TESS_EDGES = [];
for (let i = 0; i < 16; i++) for (const b of [1, 2, 4, 8]) if (!(i & b)) TESS_EDGES.push([i, i | b]);
const D4 = 2.8, D3 = 7;            // 4D and 3D camera distances
const DEPTHS = 6;                  // how many steps of brightness the white edges get

// The 16 corners in 3D, before the last perspective step.
function tessSpace(t) {
  const a = TAU * t, ca = Math.cos(a), sa = Math.sin(a);
  return TESS.map(([x, y, z, w]) => {
    const x1 = ca * x - sa * w, w1 = sa * x + ca * w;
    const k4 = D4 / (D4 - w1);
    return spin([x1 * k4, y * k4, z * k4], 0.55 + (TAU / 4) * t, 0.42 + 0.1 * Math.sin(a));
  });
}

// Scale by the largest reach over the whole loop, so it always fits its ring;
// and find how far it reaches towards and away from the viewer.
const [TESS_FIT, TESS_DEEP] = (() => {
  let reach = 0, deep = 0;
  for (let i = 0; i < FRAMES; i++) for (const [x, y, z] of tessSpace(i / FRAMES)) {
    const k = D3 / (D3 - z);
    reach = Math.max(reach, Math.hypot(x * k, y * k));
    deep = Math.max(deep, Math.abs(z));
  }
  return [TESS_R / reach, deep];
})();

// The red cell is the eight corners with the 8 bit set. Its six faces, each as
// [axis held fixed, which end, the four corners in order round the face].
const RED_FACES = [0, 1, 2].flatMap((axis) => [0, 1].map((end) => {
  const p = (axis + 1) % 3, q = (axis + 2) % 3;
  return [axis, end, [[0, 0], [1, 0], [1, 1], [0, 1]].map(([a, b]) => 8 | (end << axis) | (a << p) | (b << q))];
}));

function tessPaths(t) {
  const space = tessSpace(t);
  const project = ([x, y, z]) => { const k = D3 / (D3 - z); return [MID + x * k * TESS_FIT, TESS_CY - y * k * TESS_FIT]; };
  const flat = space.map(project);
  const near = (z) => clamp01((z / TESS_DEEP + 1) / 2);              // 0 far .. 1 near
  const out = { line: Array(DEPTHS).fill(''), fill: ['', '', ''], back: '', front: '', farNodes: '', nodes: '', redNodes: '' };

  // the red cell is a solid block: light its faces, and tell its hidden edges from the rest
  const middle = centre(space.slice(8));
  const eye = [0, 0, D3];
  const facing = {};
  for (const [axis, end, corners] of RED_FACES) {
    const p = corners.map((i) => space[i]), c = centre(p);
    let normal = norm(cross(sub(p[1], p[0]), sub(p[3], p[0])));
    if (dot(normal, sub(c, middle)) < 0) normal = scale(normal, -1);
    const seen = dot(normal, sub(eye, c)) > 0;
    facing[axis * 2 + end] = seen;
    if (seen) out.fill[shade(normal)] += poly(corners.map((i) => flat[i]));
  }

  for (const [i, j] of TESS_EDGES) {
    if (i & j & 8) {
      const d = seg(flat[i], flat[j]);
      const along = Math.log2(i ^ j);
      const seen = [0, 1, 2].some((axis) => axis !== along && facing[axis * 2 + ((i >> axis) & 1)]);
      if (seen) out.front += d; else out.back += d;
    } else {
      // a white edge is cut wherever it passes from one step of brightness to
      // the next, so it thins and fades along its length as it goes away
      const from = near(space[i][2]) * DEPTHS, to = near(space[j][2]) * DEPTHS;
      const cuts = [0, 1];
      for (let step = Math.floor(Math.min(from, to)) + 1; step < Math.max(from, to); step++) cuts.push((step - from) / (to - from));
      cuts.sort((a, b) => a - b);
      for (let c = 1; c < cuts.length; c++) {
        const at = (u) => mix(space[i], space[j], u);
        const level = Math.min(DEPTHS - 1, Math.floor(near(at((cuts[c - 1] + cuts[c]) / 2)[2]) * DEPTHS));
        out.line[level] += seg(project(at(cuts[c - 1])), project(at(cuts[c])));
      }
    }
  }
  // nearer corners get bigger nodes
  flat.forEach(([x, y], i) => {
    const k = near(space[i][2]);
    if (i & 8) out.redNodes += square(x, y, 3.6 + 4 * k);
    else if (k < 0.4) out.farNodes += square(x, y, 2.8 + 3.6 * k);
    else out.nodes += square(x, y, 2.8 + 3.6 * k);
  });
  return out;
}

// ---- background: a giant turning globe -------------------------------------
// Behind everything is a wireframe globe much larger than the banner, so only
// a band of it shows. It turns on a tilted axis by exactly one meridian per
// loop, which makes the loop seamless. The near side is drawn brighter and,
// seen in perspective, larger and faster than the far side, and the two slide
// in opposite directions: that is what gives the background its depth.
const GLOBE = {
  cx: 440, cy: 296, radius: 520,   // px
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
const path = (cls, d) => (d ? `<path class="${cls}" d="${d}"/>` : '');
const delay = (sec) => (sec ? ` style="animation-delay:${+sec.toFixed(4)}s"` : '');

// The globe, redrawn every GLOBE_EVERY frames.
function globeFrame(i) {
  const globe = globePaths((i * GLOBE_EVERY) / FRAMES);
  return `<g class="g${i ? '' : ' g0'}"${delay(i * GLOBE_EVERY * DT)}>${path('e0', globe.far)}${path('e1', globe.near)}${path('gd', globe.dots)}</g>`;
}

// The field, on the same clock as the globe.
const solidParts = (p) => path('fa', p.fill[0]) + path('fb', p.fill[1]) + path('fc', p.fill[2]) + path('sb', p.back) + path('sf', p.front) + path('ss', p.outline);
function fieldFrame(i) {
  const field = fieldPaths((i * GLOBE_EVERY) / FRAMES);
  return (
    `<g class="g${i ? '' : ' g0'}"${delay(i * GLOBE_EVERY * DT)}>` +
    `<g class="m0">${solidParts(field.far)}</g><g class="m1">${solidParts(field.mid)}</g>` +
    field.near.map((p) => `<g class="m2" filter="url(#b3)">${solidParts(p)}</g>`).join('') +
    `</g>`
  );
}

// A red solid: lit faces, then its hidden edges, then the ones in front.
const redParts = (p, front) => path('qa', p.fill[0]) + path('qb', p.fill[1]) + path('qc', p.fill[2]) + path('qk', p.back) + path('qe', front);

// The shards, the tesseract and the row for one frame. Whatever is red is drawn twice:
// once blurred, as its glow, and once sharp. The row is drawn a second time
// upside down, as its reflection in the floor.
function shapeFrame(i) {
  const tess = tessPaths(i / FRAMES);
  const row = rowPaths(i * DT);
  const shards = shardPaths(i / FRAMES);
  const lines = tess.line.map((d, level) => path(`t${level}`, d));
  const half = Math.floor(DEPTHS / 2);
  return (
    `<g class="f${i ? '' : ' f0'}"${delay(i * DT)}>` +
    `<g class="m3">${solidParts(shards)}</g>` +
    lines.slice(0, half).join('') +
    `<use href="#q${i}" class="gl" filter="url(#b1)"/>` +
    `<g class="qw"><g id="q${i}">${redParts(tess, tess.front)}</g></g>` +
    lines.slice(half).join('') +
    path('tk', tess.farNodes) + path('tn', tess.nodes) + path('tm', tess.redNodes) +
    `<g class="rf" mask="url(#fade)"><use href="#r${i}" transform="matrix(1 0 0 -1 0 ${2 * FLOOR})"/></g>` +
    `<use href="#x${i}" class="gs" filter="url(#b2)"/>` +
    `<g id="r${i}">` +
    solidParts(row.white) +
    `<g class="xw"><g id="x${i}">${redParts(row.red, row.red.front + row.red.outline)}</g></g>` +
    `</g></g>`
  );
}

function buildSvg(globe, field, shapes) {
  const handleW = HANDLE.length * 7.8;
  const handleX = MID - (handleW + 12) / 2;        // handle and cursor, centred as one
  const ringDot = (TAU * RING_R) / 108;            // 108 dots round the ring
  const depth = (level) => level / (DEPTHS - 1);   // 0 far .. 1 near
  const tessLines = Array.from({ length: DEPTHS }, (_, level) =>
    `.t${level}{stroke-width:${n1(0.9 + 1.5 * depth(level))};opacity:${(0.13 + 0.87 * depth(level) ** 1.4).toFixed(2)}}`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${HANDLE}. A tesseract turning inside out above three solids that morph into one another.">
<style>
text{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono","DejaVu Sans Mono",monospace;white-space:pre}
path{fill:none;stroke-linecap:round;stroke-linejoin:round}
.e0,.e1{stroke:#fff;stroke-width:.8}.e0{opacity:.07}.e1{opacity:.2}
.gd{stroke:#fff;stroke-width:3;opacity:.7}
${Array.from({ length: DEPTHS }, (_, level) => `.t${level}`).join(',')}{stroke:${WHITE}}
${tessLines}
.qw{stroke-width:1.9}.xw{stroke-width:1.4}
.qa,.qb,.qc{fill:${RED}}.qa{fill-opacity:.06}.qb{fill-opacity:.13}.qc{fill-opacity:.22}
.qe{stroke:${RED}}.qk{stroke:${RED_PALE};opacity:.4}
.gl{stroke-width:7;opacity:.5}.gs{stroke-width:4;opacity:.5}
.tk,.tn{fill:#fff}.tk{opacity:.4}.tm{fill:${RED_PALE}}
.fa,.fb,.fc{fill:#fff}.fa{fill-opacity:.03}.fb{fill-opacity:.075}.fc{fill-opacity:.14}
.sb{stroke:#9a9a9a;stroke-width:.9;opacity:.28}.sf{stroke:#dcdcdc;stroke-width:1.1}.ss{stroke:#fff;stroke-width:1.6}
.rf{opacity:.24}
.m0{opacity:.42}.m0 .sf{stroke-width:.8}.m0 .ss{stroke-width:1}
.m1{opacity:.74}.m1 .ss{stroke-width:1.4}
.m3{opacity:.86}.m3 .ss{stroke-width:1.5}.m3 .fa{fill-opacity:.045}.m3 .fb{fill-opacity:.1}.m3 .fc{fill-opacity:.18}
.m2{opacity:.38}.m2 .sb{stroke-width:1.6}.m2 .sf{stroke-width:2.2}.m2 .ss{stroke-width:3.2}
.rg{fill:none;stroke:#fff;stroke-width:1.5;stroke-linecap:round;opacity:.32;transform-origin:${MID}px ${TESS_CY}px;animation:r 80s linear infinite}
@keyframes r{to{transform:rotate(360deg)}}
.pu{animation:p ${BEAT}s ease-in-out infinite}
@keyframes p{0%,100%{opacity:1}50%{opacity:.3}}
.f,.g{visibility:hidden}
.f{animation:k ${LOOP}s steps(1) infinite}
@keyframes k{0%{visibility:visible}${100 / FRAMES}%{visibility:hidden}100%{visibility:hidden}}
.g{animation:kg ${LOOP}s steps(1) infinite}
@keyframes kg{0%{visibility:visible}${(100 * GLOBE_EVERY) / FRAMES}%{visibility:hidden}100%{visibility:hidden}}
.bl{animation:b 1s steps(1) infinite}
@keyframes b{50%{opacity:0}}
@media (prefers-reduced-motion:reduce){.f,.g,.bl,.rg,.pu{animation:none}.f0,.g0{visibility:visible}}
</style>
<defs>
<clipPath id="c"><rect width="${W}" height="${H}" rx="10"/></clipPath>
<radialGradient id="dim" gradientUnits="userSpaceOnUse" cx="${MID}" cy="${TESS_CY}" r="${RING_R + 80}"><stop offset="0" stop-color="${BG}" stop-opacity=".9"/><stop offset=".6" stop-color="${BG}" stop-opacity=".72"/><stop offset="1" stop-color="${BG}" stop-opacity="0"/></radialGradient>
<radialGradient id="lit" gradientUnits="userSpaceOnUse" cx="${MID}" cy="${TESS_CY}" r="${RING_R + 100}"><stop offset="0" stop-color="#fff" stop-opacity=".085"/><stop offset=".5" stop-color="#fff" stop-opacity=".03"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<radialGradient id="hot" gradientUnits="userSpaceOnUse" cx="${MID}" cy="${TESS_CY}" r="${RING_R}"><stop offset="0" stop-color="${RED}" stop-opacity=".12"/><stop offset="1" stop-color="${RED}" stop-opacity="0"/></radialGradient>
<radialGradient id="edge" gradientUnits="userSpaceOnUse" cx="${MID}" cy="${H / 2}" r="${MID}" gradientTransform="translate(0 ${H / 2}) scale(1 ${(H / W) * 1.25}) translate(0 ${-H / 2})"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".6"/></radialGradient>
<linearGradient id="fall" gradientUnits="userSpaceOnUse" x1="0" y1="${FLOOR}" x2="0" y2="${H}"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>
<mask id="fade" maskUnits="userSpaceOnUse" x="0" y="${FLOOR}" width="${W}" height="${H - FLOOR}"><rect y="${FLOOR}" width="${W}" height="${H - FLOOR}" fill="url(#fall)"/></mask>
<filter id="b1" x="-40%" y="-40%" width="180%" height="180%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="10"/></filter>
<filter id="b2" x="-70%" y="-70%" width="240%" height="240%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="5"/></filter>
<filter id="b3" x="-15%" y="-15%" width="130%" height="130%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="5"/></filter>
</defs>
<g clip-path="url(#c)">
<rect width="${W}" height="${H}" fill="${BG}"/>
${path('e0', GLOBE_PARALLELS[0])}${path('e1', GLOBE_PARALLELS[1])}
${globe.join('\n')}
<rect width="${W}" height="${H}" fill="url(#edge)"/>
<rect width="${W}" height="${H}" fill="url(#dim)"/>
<rect width="${W}" height="${H}" fill="url(#lit)"/>
<rect class="pu" width="${W}" height="${H}" fill="url(#hot)"/>
${field.join('\n')}
<circle class="rg" cx="${MID}" cy="${TESS_CY}" r="${RING_R}" stroke-dasharray=".1 ${(ringDot - 0.1).toFixed(4)}"/>
<text x="${n1(handleX)}" y="${HANDLE_Y}" font-size="13" fill="#8a8a8a" textLength="${n1(handleW)}">${esc(HANDLE)}</text>
<rect class="bl" x="${n1(handleX + handleW + 5)}" y="${HANDLE_Y - 11}" width="7" height="13" fill="${RED}"/>
${shapes.join('\n')}
</g>
</svg>
`;
}

// ---- about cards -----------------------------------------------------------
// Under the banner sit a row of figures and then four cards: what I do, what
// I demonstrate, what I have accomplished and what I can do. Every figure and
// every card is its own small SVG, so they sit side by side on a desktop and
// wrap on a phone, where the words stay big enough to read. At the top right of
// each card is one small solid that acts out the heading, drawn the same way
// as the solids in the banner. No project is named anywhere: the cards speak
// of the work, not of where it was done.
const CARD_W = 420, CARD_GAP = 5;                  // the gap is left clear round the panel
const CARD_FRAMES = 96;                            // 12 fps over the same 8 s loop
const GLYPH_X = 346, GLYPH_Y = 72, GLYPH_R = 33, GLYPH_RING = 52;

// How a card's solid is seen at loop position t: turning once a loop, floating a little.
const glyphView = (t, extra = 0, size = GLYPH_R) => ({
  orient: (p) => spin(p, TAU * t + extra, 0.5 + 0.1 * Math.sin(TAU * t)),
  size,
  cx: GLYPH_X,
  cy: GLYPH_Y + 2 * Math.sin(TAU * t),
  grid: 2,
});
// Where a point of a solid lands on the card: [x, y, how near].
const place = (p, { orient, size, cx, cy }) => { const [x, y, z] = orient(p); const k = CAM / (CAM - z); return [cx + x * k * size, cy - y * k * size, z]; };
const glyphParts = () => ({ white: blank(), red: blank(), farNodes: '', nodes: '', redNodes: '' });

// A round trip that calls at every one of `count` places once, moving only
// between places that `joined` says are next to each other.
function tour(count, joined) {
  const walk = (trip) => {
    if (trip.length === count) return joined(trip[count - 1], trip[0]) ? trip : null;
    for (let next = 0; next < count; next++) {
      if (trip.includes(next) || !joined(trip[trip.length - 1], next)) continue;
      const done = walk([...trip, next]);
      if (done) return done;
    }
    return null;
  };
  return walk([0]);
}

// What I do: one solid built up from the plainest form to the most intricate,
// a step a beat, red while it is being worked on.
function glyphBuild(t) {
  const out = glyphParts();
  const beats = t * ROW.length, beat = Math.floor(beats), u = Math.min(1, (beats - beat) / 0.55), s = smooth(u);
  const from = mod(beat, ROW.length), to = mod(beat + 1, ROW.length);
  const topo = s <= 0 ? PURE[from] : s >= 1 ? PURE[to] : BLEND[from][to];
  drawMesh(u < 1 ? out.red : out.white, blendMesh(topo, s >= 1 ? 0 : s), glyphView(t, (TAU / 4) * (beat + s)));
  return out;
}

// What I demonstrate: a pointer goes round a solid from corner to corner,
// stopping to show each one.
const ICOSA_MESH = blendMesh(topology(ICOSA, ICOSA));
const CORNER_TOUR = tour(ICOSA_MESH.pts.length, (a, b) => ICOSA_MESH.edges.some((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a)));
function glyphTour(t) {
  const out = glyphParts();
  const view = glyphView(t);
  drawMesh(out.white, ICOSA_MESH, view);
  for (const p of ICOSA_MESH.pts) {
    const [x, y, z] = place(p, view), k = (z + 1) / 2;
    if (k < 0.4) out.farNodes += square(x, y, 2 + 2 * k); else out.nodes += square(x, y, 2 + 2 * k);
  }
  // the pointer sets off first and its tail follows, so it stretches along the
  // edge and gathers itself again at the next corner
  const hops = t * CORNER_TOUR.length, hop = Math.floor(hops), part = hops - hop;
  const head = smooth(Math.min(1, part / 0.7)), tail = smooth(clamp01((part - 0.3) / 0.7));
  const a = ICOSA_MESH.pts[CORNER_TOUR[hop % CORNER_TOUR.length]], b = ICOSA_MESH.pts[CORNER_TOUR[(hop + 1) % CORNER_TOUR.length]];
  const from = place(mix(a, b, tail), view), at = place(mix(a, b, head), view);
  out.red.front = seg(from, at, 2);
  out.redNodes = square(at[0], at[1], 4 + 1.6 * (at[2] + 1) / 2);
  return out;
}

// What I have accomplished: the faces of a solid light one after another, each
// one a thing finished, until the whole solid is lit; then it clears.
const DODECA_MESH = blendMesh(PURE[ROW.indexOf(DODECA)]);
const FACE_TOUR = tour(DODECA_MESH.faces.length, (a, b) => DODECA_MESH.edges.some((e) => e.faces.includes(a) && e.faces.includes(b)));
const FILL_UNTIL = 0.75, CLEAR_FROM = 0.86, CLEAR_UNTIL = 0.97;   // shares of the loop: lighting up, full, clearing, bare
function glyphFaces(t) {
  const out = glyphParts();
  const view = glyphView(t);
  drawMesh(out.white, DODECA_MESH, view);
  const count = FACE_TOUR.length;
  const lit = new Set(FACE_TOUR.filter((_, k) => t >= ((k + 0.5) / count) * FILL_UNTIL && t < CLEAR_FROM + ((k + 1) / count) * (CLEAR_UNTIL - CLEAR_FROM)));
  const eye = [0, 0, CAM];
  const facing = DODECA_MESH.faces.map(({ n, loop }, f) => {
    const normal = view.orient(n);
    const seen = dot(normal, sub(eye, view.orient(DODECA_MESH.pts[loop[0]]))) > 0;
    if (seen && lit.has(f)) out.red.fill[shade(normal)] += poly(loop.map((i) => place(DODECA_MESH.pts[i], view)), 2);
    return seen;
  });
  for (const { a, b, faces } of DODECA_MESH.edges) {
    if (!faces.some((f) => lit.has(f))) continue;
    out.red[faces.some((f) => facing[f]) ? 'front' : 'back'] += seg(place(DODECA_MESH.pts[a], view), place(DODECA_MESH.pts[b], view), 2);
  }
  return out;
}

// What I can do: one solid that takes whatever form is asked of it.
const CAN_FORMS = shardForms(41);
function glyphForms(t) {
  const out = glyphParts();
  const beats = t * CAN_FORMS.length, beat = Math.floor(beats), s = smooth(Math.min(1, (beats - beat) / SHARD_SETTLE));
  const from = CAN_FORMS[mod(beat, CAN_FORMS.length)], to = CAN_FORMS[mod(beat + 1, CAN_FORMS.length)];
  const mesh = hullMesh(from.map((p, i) => mix(p, to[i], s)));
  const view = { ...glyphView(t, 0, GLYPH_R * 0.86), creases: true };
  drawMesh(out.white, mesh, view);
  for (const i of new Set(mesh.edges.flatMap((e) => [e.a, e.b]))) {
    const [x, y, z] = place(mesh.pts[i], view);
    out.redNodes += square(x, y, 2.2 + 2.2 * clamp01((z / SHARD_REACH + 1) / 2));
  }
  return out;
}

// The words. Each card has a lead line, a few points and a row of chips.
// A line of a point is kept to 44 characters so it fits whatever font the
// viewer has; *stars* mark the words to pick out in white.
const CARDS = [
  {
    file: 'about-do',
    title: 'What I do',
    glyph: glyphBuild,
    lead: 'Full-stack and AI automation engineer.',
    points: [
      ['*Architect, build, deploy and operate*', 'production web platforms end to end.'],
      ['Own the entire stack: *database schemas*,', '*APIs*, interface systems, payments and', 'real-time services.'],
      ['Harden for production with authentication,', '*row-level security*, rate limiting and', 'automated release pipelines.'],
      ['Run *AI-assisted delivery* across planning,', 'implementation, review and testing, under', 'human review and quality controls.'],
      ['Lead with *phase-based roadmaps*, quality', 'gates, incident triage and documentation.'],
    ],
    chips: ['Next.js', 'React', 'TypeScript', 'Node.js', 'PostgreSQL', 'Supabase', 'Tailwind CSS', 'REST APIs'],
  },
  {
    file: 'about-demonstrate',
    title: 'What I demonstrate',
    glyph: glyphTour,
    lead: 'Engineering rigor, enforced by automation.',
    points: [
      ['*Quality gates in CI*: unit, integration,', 'end-to-end and accessibility suites,', 'enforced as release gates.'],
      ['*Release engineering*: semantic versioning,', 'containerized builds and automated', 'publishing to a container registry.'],
      ['*Root-cause debugging*: resolved a', 'release-blocking configuration defect and', 'locked it down with regression tests.'],
      ['*Security-minded engineering*: access', 'control, rate limiting, traffic inspection', 'and service discovery.'],
      ['*Accessible by default*: automated axe', 'audits with zero violations.'],
    ],
    chips: ['Vitest', 'Playwright', 'axe-core', 'Zod', 'Docker', 'GitHub Actions', 'Wireshark', 'Nmap'],
  },
  {
    file: 'about-accomplished',
    title: "What I've accomplished",
    glyph: glyphFaces,
    lead: 'Production systems, shipped and measured.',
    points: [
      ['Architected a *35-route enterprise trading*', '*platform*, delivered across a 15-phase', 'roadmap.'],
      ['Enforced *1,364 unit and integration tests*', 'and *100 end-to-end tests*, with zero', 'accessibility violations on 17 routes.'],
      ['Shipped, as *sole developer*, a ride-hailing', 'and delivery super-app with six service', 'lines, live GPS, chat and wallet payments.'],
      ['Localized a production application into', '*10 languages*.'],
      ['Delivered *e-commerce, travel booking and*', '*scheduling platforms* with integrated', 'online payments.'],
    ],
    chips: ['Fintech', 'Mobility', 'E-commerce', 'Travel', 'Marketplaces', 'PWA', 'Payments', 'Real-time'],
  },
  {
    file: 'about-can',
    title: 'What I can do',
    glyph: glyphForms,
    lead: 'Own the outcome, from brief to production.',
    points: [
      ['Take a product from *requirements to a*', '*tested production release*, then keep it', 'running.'],
      ['Integrate *payments, authentication,*', '*real-time data*, maps, push notifications', 'and multi-language support.'],
      ['Design *AI automations* that join LLMs, APIs,', 'webhooks and databases, with validation,', 'retries, monitoring and error handling.'],
      ['Build *RAG and evaluation workflows*:', 'datasets, prompt design, output review,', 'hosted or local models.'],
      ['Collaborate remotely in *Japanese, English*', '*and Filipino*, with clear documentation.'],
    ],
    chips: ['n8n', 'MCP', 'RAG', 'Claude', 'OpenAI', 'Gemini', 'Ollama', 'LM Studio', 'Webhooks'],
  },
];
const unstar = (text) => text.replace(/\*/g, '');
const plain = (card) => `${card.title}. ${card.lead} ${card.points.map((lines) => unstar(lines.join(' '))).join(' ')} ${card.chips.join(', ')}.`;
const quote = (text) => esc(text).replace(/"/g, '&quot;');

// Where everything below a card's heading goes. Chips are set in monospace
// with their width pinned, so a row breaks in the same place for everyone.
const CARD_LEFT = CARD_GAP + 26;                   // where the words start
const CARD_TEXT = CARD_W - 2 * CARD_LEFT;          // and how wide they may run
const LEAD_Y = 137, POINTS_Y = 169, LINE_GAP = 19.5, POINT_GAP = 9;
const CHIP_CHAR = 6.6, CHIP_PAD = 9, CHIP_H = 22, CHIP_GAP = 6;
function layCard(card) {
  let y = POINTS_Y;
  const points = card.points.map((lines) => { const at = y; y += lines.length * LINE_GAP + POINT_GAP; return { lines, y: at }; });
  const rule = y - POINT_GAP - LINE_GAP + 21;      // a little below the last line
  let x = 0, row = 0;
  const chips = card.chips.map((label) => {
    const w = Math.round(label.length * CHIP_CHAR + 2 * CHIP_PAD);
    if (x && x + w > CARD_TEXT) { x = 0; row++; }
    const chip = { label, x: CARD_LEFT + x, y: rule + 15 + row * (CHIP_H + CHIP_GAP), w };
    x += w + CHIP_GAP;
    return chip;
  });
  return { points, rule, chips, height: Math.ceil(rule + 15 + (row + 1) * (CHIP_H + CHIP_GAP) - CHIP_GAP + 22 + CARD_GAP) };
}
const CARD_H = Math.max(...CARDS.map((card) => layCard(card).height));   // all four the same height

function cardFrame(glyph, i) {
  const g = glyph(i / CARD_FRAMES);
  const red = redParts(g.red, g.red.front + g.red.outline);
  return (
    `<g class="f${i ? '' : ' f0'}"${delay((i * LOOP) / CARD_FRAMES)}>` +
    solidParts(g.white) +
    (red ? `<use href="#q${i}" class="gs" filter="url(#b)"/><g class="xw"><g id="q${i}">${red}</g></g>` : '') +
    path('tk', g.farNodes) + path('tn', g.nodes) + path('tm', g.redNodes) +
    `</g>`
  );
}

const MONO = 'ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono","DejaVu Sans Mono",monospace';
const SANS = '-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif';

function buildCard(card) {
  const frames = Array.from({ length: CARD_FRAMES }, (_, i) => cardFrame(card.glyph, i));
  const mark = (line) => esc(line).replace(/\*(.+?)\*/g, '<tspan class="w">$1</tspan>');
  const { points, rule, chips } = layCard(card);
  const left = CARD_LEFT;
  const later = (k) => ` style="animation-delay:${(0.1 + 0.08 * k).toFixed(2)}s"`;
  const ringDot = (TAU * GLYPH_RING) / 48;
  const inner = `x="${CARD_GAP}" y="${CARD_GAP}" width="${CARD_W - 2 * CARD_GAP}" height="${CARD_H - 2 * CARD_GAP}" rx="10"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CARD_W} ${CARD_H}" width="${CARD_W}" height="${CARD_H}" role="img" aria-label="${quote(plain(card))}">
<style>
text{font-family:${SANS}}
.h{font-size:17px;font-weight:600;fill:${WHITE}}
.l{font-size:15px;font-weight:500;fill:#f2f2f2}
.b{font-size:13.5px;fill:#a6a6a6}.w{fill:#f0f0f0}
.n{fill:${RED}}
.c{fill:#fff;fill-opacity:.035;stroke:#fff;stroke-opacity:.15}
.g{font-family:${MONO};font-size:11px;fill:#d8d8d8}
.u{stroke:#fff;stroke-opacity:.1}
.r{animation:in .7s cubic-bezier(.2,.7,.2,1) both}
@keyframes in{from{opacity:0;transform:translateY(6px)}}
path{fill:none;stroke-linecap:round;stroke-linejoin:round}
.fa,.fb,.fc{fill:#fff}.fa{fill-opacity:.04}.fb{fill-opacity:.09}.fc{fill-opacity:.16}
.sb{stroke:#9a9a9a;stroke-width:.9;opacity:.3}.sf{stroke:#dcdcdc;stroke-width:1.1}.ss{stroke:#fff;stroke-width:1.5}
.xw{stroke-width:1.5}
.qa,.qb,.qc{fill:${RED}}.qa{fill-opacity:.1}.qb{fill-opacity:.18}.qc{fill-opacity:.28}
.qe{stroke:${RED}}.qk{stroke:${RED_PALE};opacity:.4}
.gs{stroke-width:4;opacity:.5}
.tk,.tn{fill:#fff}.tk{opacity:.4}.tm{fill:${RED_PALE}}
.o{fill:none;stroke:#fff;opacity:.05}
.rg{fill:none;stroke:#fff;stroke-width:1.3;stroke-linecap:round;opacity:.3;transform-origin:${GLYPH_X}px ${GLYPH_Y}px;animation:t 60s linear infinite}
@keyframes t{to{transform:rotate(360deg)}}
.f{visibility:hidden;animation:k ${LOOP}s steps(1) infinite}
@keyframes k{0%{visibility:visible}${100 / CARD_FRAMES}%{visibility:hidden}100%{visibility:hidden}}
@media (prefers-reduced-motion:reduce){.f,.rg,.r{animation:none}.f0{visibility:visible}}
</style>
<defs>
<clipPath id="c"><rect ${inner}/></clipPath>
<radialGradient id="lit" gradientUnits="userSpaceOnUse" cx="${GLYPH_X}" cy="${GLYPH_Y}" r="190"><stop offset="0" stop-color="#fff" stop-opacity=".085"/><stop offset=".5" stop-color="#fff" stop-opacity=".025"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<filter id="b" x="-70%" y="-70%" width="240%" height="240%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="4"/></filter>
</defs>
<g clip-path="url(#c)">
<rect ${inner} fill="${BG}"/>
<rect ${inner} fill="url(#lit)"/>
<circle class="o" cx="${GLYPH_X}" cy="${GLYPH_Y}" r="104"/><circle class="o" cx="${GLYPH_X}" cy="${GLYPH_Y}" r="172"/><circle class="o" cx="${GLYPH_X}" cy="${GLYPH_Y}" r="258"/><circle class="o" cx="${GLYPH_X}" cy="${GLYPH_Y}" r="364"/>
<circle class="rg" cx="${GLYPH_X}" cy="${GLYPH_Y}" r="${GLYPH_RING}" stroke-dasharray=".1 ${(ringDot - 0.1).toFixed(4)}"/>
${frames.join('\n')}
<g class="r"><rect class="n" x="${left}" y="${GLYPH_Y - 3}" width="7" height="7"/><text class="h" x="${left + 17}" y="${GLYPH_Y + 6}">${esc(card.title)}</text></g>
<text class="l r" x="${left}" y="${LEAD_Y}"${later(1)}>${mark(card.lead)}</text>
${points.map(({ lines, y }, k) => `<g class="r"${later(2 + k)}><rect class="n" x="${left}" y="${n1(y - 8)}" width="4" height="4"/>${lines.map((line, i) => `<text class="b" x="${left + 14}" y="${n1(y + i * LINE_GAP)}">${mark(line)}</text>`).join('')}</g>`).join('\n')}
<g class="r"${later(2 + points.length)}><path class="u" d="M${left} ${n1(rule)}H${CARD_W - left}"/>${chips.map((c) => `<rect class="c" x="${c.x + 0.5}" y="${n1(c.y) }" width="${c.w - 1}" height="${CHIP_H}" rx="${CHIP_H / 2}"/><text class="g" x="${c.x + CHIP_PAD}" y="${n1(c.y + 15)}" textLength="${n1(c.label.length * CHIP_CHAR)}">${esc(c.label)}</text>`).join('')}</g>
</g>
<rect ${inner} fill="none" stroke="#fff" stroke-opacity=".08"/>
</svg>
`;
}

// ---- figures ---------------------------------------------------------------
// Between the banner and the cards runs a row of small tiles, one figure each.
// When a tile loads its digits roll into place like a counter: every digit is
// a column of ten numerals ending on the right one, seen through a window one
// numeral high, and the column slides up once. With motion turned off the
// column simply rests on its last numeral.
const STATS = [
  { file: 'stat-tests', value: '1,364', label: ['unit and integration', 'tests, one codebase'] },
  { file: 'stat-e2e', value: '100', label: ['end-to-end tests,', 'fully automated'] },
  { file: 'stat-a11y', value: '0', label: ['accessibility', 'violations in audit'] },
  { file: 'stat-routes', value: '35', label: ['routes in a single', 'production platform'] },
  { file: 'stat-languages', value: '10', label: ['languages shipped', 'in one application'] },
];
const TILE_W = 168, TILE_H = 114, DIGIT_W = 20, DIGIT_H = 40;
const DIGIT_TOP = 28, DIGIT_BASE = 31;            // the window's top edge, and the baseline within it

function buildTile(stat, index) {
  let x = CARD_GAP + 16, digits = 0;
  const cells = [...stat.value].map((ch) => {
    if (!/\d/.test(ch)) {
      const w = ch === ',' ? 9 : 18;
      const cell = `<text class="v" x="${x + w / 2}" y="${DIGIT_TOP + DIGIT_BASE}">${esc(ch)}</text>`;
      x += w;
      return cell;
    }
    const column = Array.from({ length: 10 }, (_, k) => `<text class="v" x="${DIGIT_W / 2}" y="${DIGIT_BASE + k * DIGIT_H}">${(Number(ch) + 1 + k) % 10}</text>`).join('');
    const cell = `<svg x="${x}" y="${DIGIT_TOP}" width="${DIGIT_W}" height="${DIGIT_H}"><g class="o" style="animation-delay:${(0.3 + 0.13 * digits++ + 0.12 * index).toFixed(2)}s">${column}</g></svg>`;
    x += DIGIT_W;
    return cell;
  });
  const inner = `x="${CARD_GAP}" y="${CARD_GAP}" width="${TILE_W - 2 * CARD_GAP}" height="${TILE_H - 2 * CARD_GAP}" rx="10"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${TILE_W} ${TILE_H}" width="${TILE_W}" height="${TILE_H}" role="img" aria-label="${quote(`${stat.value} ${stat.label.join(' ')}`)}">
<style>
text{font-family:${SANS}}
.v{font-size:32px;font-weight:600;fill:${WHITE};text-anchor:middle;font-variant-numeric:tabular-nums}
.t{font-size:11px;fill:#a0a0a0}
.o{transform:translateY(-${9 * DIGIT_H}px);animation:o 2s cubic-bezier(.16,.84,.24,1) both}
@keyframes o{from{transform:translateY(0)}}
.r{animation:in .7s cubic-bezier(.2,.7,.2,1) both}
@keyframes in{from{opacity:0;transform:translateY(6px)}}
@media (prefers-reduced-motion:reduce){.o,.r{animation:none}}
</style>
<defs>
<radialGradient id="lit" gradientUnits="userSpaceOnUse" cx="${TILE_W - 20}" cy="14" r="150"><stop offset="0" stop-color="#fff" stop-opacity=".08"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
</defs>
<rect ${inner} fill="${BG}"/>
<rect ${inner} fill="url(#lit)"/>
<rect x="${CARD_GAP + 16}" y="18" width="14" height="2" fill="${RED}"/>
${cells.join('')}
${stat.label.map((line, k) => `<text class="t r" x="${CARD_GAP + 16}" y="${86 + k * 14}" style="animation-delay:${(0.5 + 0.12 * index + 0.08 * k).toFixed(2)}s">${esc(line)}</text>`).join('')}
<rect ${inner} fill="none" stroke="#fff" stroke-opacity=".08"/>
</svg>
`;
}

// The README itself, so the words a screen reader gets always match the page.
const readme = () => `<img src="./assets/banner.svg" width="100%" alt="${HANDLE}. A tesseract turning inside out above three solids that morph into one another." />

<p align="center">${STATS.map((stat) => `<img src="./assets/${stat.file}.svg" alt="${quote(`${stat.value} ${stat.label.join(' ')}`)}" />`).join('')}</p>

<p align="center">${CARDS.map((card) => `<img src="./assets/${card.file}.svg" alt="${quote(plain(card))}" />`).join('')}</p>
`;

// ---- run -------------------------------------------------------------------
const started = Date.now();
const globe = Array.from({ length: FRAMES / GLOBE_EVERY }, (_, i) => globeFrame(i));
const field = Array.from({ length: FRAMES / GLOBE_EVERY }, (_, i) => fieldFrame(i));
const shapes = Array.from({ length: FRAMES }, (_, i) => shapeFrame(i));

const svg = buildSvg(globe, field, shapes);
const file = join(HERE, 'assets', 'banner.svg');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, svg);
console.log(`${file}  ${(svg.length / 1024).toFixed(0)} KB`);
console.log(`${FRAMES} frames, ${LOOP}s loop, rendered in ${((Date.now() - started) / 1000).toFixed(1)}s`);

for (const card of CARDS) {
  const out = buildCard(card);
  writeFileSync(join(HERE, 'assets', `${card.file}.svg`), out);
  console.log(`${card.file}.svg  ${(out.length / 1024).toFixed(0)} KB`);
}
STATS.forEach((stat, index) => writeFileSync(join(HERE, 'assets', `${stat.file}.svg`), buildTile(stat, index)));
console.log(`${STATS.length} figures, cards ${CARD_W} x ${CARD_H}`);
writeFileSync(join(HERE, 'README.md'), readme());

if (process.argv.includes('--stats')) {
  const kb = (list) => `${(list.join('').length / 1024).toFixed(0)} KB`;
  console.log(`globe ${kb(globe)}, field ${kb(field)}, shards, tesseract and row ${kb(shapes)}`);
  const names = ['tetra', 'cube', 'octa', 'dodeca'];
  ROW.forEach((_, from) => {
    const to = mod(from - 1, ROW.length), t = BLEND[from][to];
    console.log(`${names[from]} to ${names[to]}: ${t.verts.length} corners, ${t.edges.length} edges, ${t.faces.length} faces`);
  });
}

// Rubik's Cube solver — a two-phase (Kociemba-style) search, written from scratch.
//
// The cube: one program answers 10 scrambled 3x3x3 cubes (cube.txt, a 54-letter
// facelet string in Kociemba order U,R,F,D,L,B) with a move string as short as
// possible in the half-turn metric. Every scramble is 16-18 face turns, par is
// two under the scramble length. The whole set must be answered in 60 seconds,
// and two executions must write the same bytes, so the search is bounded by a
// fixed node count, never by the wall clock.
//
// How it works, in my own construction:
//  1. Each facelet is a 3D point with an outward normal; a face turn is a -90
//     degree rotation about the face's outward axis. That gives the six
//     quarter-turn facelet permutations, from which the 18 cubie moves are
//     derived (apply a perm to the solved cube, read the cubies back).
//  2. Coordinates: phase 1 (twist 3^7, flip 2^11, slice C(12,4)) and phase 2
//     (corner permutation 8!, UD-edge permutation 8!, slice permutation 4!).
//     Move tables and pruning tables are all computed at start-up by my own
//     breadth-first searches, nothing is copied in.
//  3. Phase 1 searches (iterative deepening) for the subgroup where every
//     corner and edge is oriented and the middle-slice edges sit in the middle
//     slice; phase 2 then finishes inside that subgroup with half turns on
//     the side faces. A fixed node budget bounds the work, so the output is
//     deterministic.
//
// Usage (as the kit's starter): MAKEFUN_INPUT_DIR=practice/input
// MAKEFUN_OUTPUT_DIR=out node main.ts — reads /input/<id>/cube.txt and writes
// /output/<id>/solution.txt for each instance.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U,R,F,D,L,B
const G1MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Work budgets, in search nodes (fixed counts, never the clock, so two runs
// of the program write the same bytes).
const CAP_FIRST = 3000000; // nodes per depth while finding a first solution
const CAP_FALLBACK = 12000000; // nodes per depth for the fallback any-solution search
const CAP_TARGET = 12000000; // nodes per improvement attempt
const SHALLOW_H1 = 6; // only deepen from the lower bound when it is this small
const SHALLOW_MAX = 12; // deepest total depth tried by the shallow deepening
const CAP_SHALLOW = 1000000; // nodes per depth while shallow-deepening
const FIRST_DEPTH = 22; // first total depth tried by the fallback
const MAX_DEPTH = 30; // deepest total depth tried by the fallback
const MIN_TARGET = 17; // shortest total length worth trying to improve to
// Phase 1 never needs more than 12 moves: every cube reaches the subgroup
// within 12. Capping it there leaves phase 2 room, and keeps the phase-1
// search from wandering to depths where no phase-2 completion fits.

// ---------------------------------------------------------------------------
// 1. Facelet geometry: each facelet is a 3D position with an outward normal.
//    The net orientation: U row 0 is the B side, row 2 the F side; D row 0 F,
//    row 2 B; F row 0 U, row 2 D; B row 0 U, row 2 D (seen from behind, so
//    left-right flips); R row 0 U, row 2 D, col 0 F, col 2 B; L row 0 U,
//    row 2 D, col 0 B, col 2 F.
// ---------------------------------------------------------------------------
function faceletGeom(face, row, col) {
  switch (face) {
    case 0: return { p: [col - 1, 1, row - 1], n: [0, 1, 0] }; // U
    case 1: return { p: [1, 1 - row, 1 - col], n: [1, 0, 0] }; // R
    case 2: return { p: [col - 1, 1 - row, 1], n: [0, 0, 1] }; // F
    case 3: return { p: [col - 1, -1, 1 - row], n: [0, -1, 0] }; // D
    case 4: return { p: [-1, 1 - row, col - 1], n: [-1, 0, 0] }; // L
    default: return { p: [1 - col, 1 - row, -1], n: [0, 0, -1] }; // B
  }
}
const GEOM = [];
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) GEOM.push(faceletGeom(f, r, c));
const keyOf = (v) => v.join(',');
const BY_PN = new Map();
GEOM.forEach((g, i) => BY_PN.set(keyOf(g.p) + '|' + keyOf(g.n), i));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
// Rotate vector v by -90 degrees about unit axis a: v' = -(a x v) + a (a.v).
function rotM90(a, v) {
  const axv = cross(a, v);
  const av = dot(a, v);
  return [-axv[0] + a[0] * av, -axv[1] + a[1] * av, -axv[2] + a[2] * av];
}
const AXIS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
// PERM[f][newIdx] = oldIdx for a clockwise quarter turn of face f, seen from outside.
const PERM = [];
for (let f = 0; f < 6; f++) {
  const a = AXIS[f];
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const g = GEOM[i];
    if (dot(g.p, a) === 1) {
      perm[BY_PN.get(keyOf(rotM90(a, g.p)) + '|' + keyOf(rotM90(a, g.n)))] = i;
    } else {
      perm[i] = i;
    }
  }
  PERM.push(perm);
}
const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';
function applyPerm(s, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = s[perm[i]];
  return out.join('');
}

// ---------------------------------------------------------------------------
// 2. Cubies. Corner and edge positions, and which facelets each one shows.
//    Corner order: URF UFL ULB UBR DFR DLF DBL DRB. Edge order: UR UF UL UB
//    DR DF DL DB FR FL BL BR. Facelet numbers are 0-based inside the string.
// ---------------------------------------------------------------------------
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cubie state a facelet string names: cp/co (8 corners), ep/eo (12 edges).
// A corner's orientation is the index of its U/D facelet in its triple; the
// cubie is the one whose colours read in that rotated order.
function fromFacelets(s) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const t = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[t[ori]] !== 'U' && s[t[ori]] !== 'D') ori++;
    const cols = s[t[ori]] + s[t[(ori + 1) % 3]] + s[t[(ori + 2) % 3]];
    cp[i] = CORNER_COLOR.indexOf(cols);
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.indexOf(b + a); o = 1; }
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply move m to state S (S times m): the cubie at position i after the move
// is the one that was at m's position, with m's orientation added.
function applyMove(S, m) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = S.cp[m.cp[i]]; co[i] = (S.co[m.cp[i]] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = S.ep[m.ep[i]]; eo[i] = (S.eo[m.ep[i]] + m.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
// Compose moves: apply a, then b.
function mulMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// The 18 moves (face x 3 powers), derived from the facelet permutations.
const QUARTER = [];
for (let f = 0; f < 6; f++) QUARTER.push(fromFacelets(applyPerm(SOLVED_FACELETS, PERM[f])));
const MOVES = [];
for (let f = 0; f < 6; f++) {
  MOVES.push(QUARTER[f]);
  MOVES.push(mulMove(QUARTER[f], QUARTER[f]));
  MOVES.push(mulMove(MOVES[MOVES.length - 1], QUARTER[f]));
}

// ---------------------------------------------------------------------------
// 3. Coordinates and their move tables.
//    twist: corner orientations (3^7, the 8th follows from the sum).
//    flip: edge orientations (2^11, the 12th follows from the sum).
//    slice: which 4 of the 12 edge slots hold middle-slice edges (C(12,4)),
//      ranked so the solved state is 0.
//    cp: corner permutation, Lehmer code (8!). ep: the 8 U/D edges, Lehmer (8!).
//    sp: the 4 middle-slice edges over their slots, Lehmer (4!).
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (n < k) BINOM[n][k] = 0;
    else if (k === 1) BINOM[n][k] = n;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}
const SLICE_N = 495;

function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function twistToCo(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function flipToEo(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f >>= 1; }
  eo[11] = (2 - (sum % 2)) % 2;
  return eo;
}
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  const rank = BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4];
  return (SLICE_N - 1) - rank;
}
function sliceToEp(s) {
  let rank = (SLICE_N - 1) - s;
  const pos = new Array(4);
  for (let j = 3; j >= 0; j--) {
    let c = j;
    while (BINOM[c + 1][j + 1] <= rank) c++;
    pos[j] = c;
    rank -= BINOM[c][j + 1];
  }
  const ep = new Array(12);
  let u = 0;
  for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? 8 + pos.indexOf(i) : u++;
  return ep;
}
function permIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    p[i] = avail.splice(d, 1)[0];
  }
  return p;
}
const cpOf = (cp) => permIndex(cp, 8);
function cpToCp(c) { return permFromIndex(c, 8); }
function epUdOf(ep) { return permIndex(ep.slice(0, 8), 8); }
function epUdToEp(e) {
  const p = permFromIndex(e, 8);
  return [...p, 8, 9, 10, 11];
}
function spOf(ep) { return permIndex(ep.slice(8).map((v) => v - 8), 4); }
function spToEp(s) {
  const p = permFromIndex(s, 4);
  return [0, 1, 2, 3, 4, 5, 6, 7, p[0] + 8, p[1] + 8, p[2] + 8, p[3] + 8];
}

// Move tables, built once at start-up.
const TW_N = 2187, FL_N = 2048;
const twMove = new Int32Array(TW_N * 18);
const flMove = new Int32Array(FL_N * 18);
const slMove = new Int32Array(SLICE_N * 18);
const CP_N = 40320;
const cpMove = new Int32Array(CP_N * 10);
const epMove = new Int32Array(CP_N * 10);
const spMove = new Int32Array(24 * 10);
function buildMoveTables() {
  for (let m = 0; m < 18; m++) {
    const mv = MOVES[m];
    for (let t = 0; t < TW_N; t++) {
      const co = twistToCo(t);
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      twMove[t * 18 + m] = twistOf(nc);
    }
    for (let f = 0; f < FL_N; f++) {
      const eo = flipToEo(f);
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      flMove[f * 18 + m] = flipOf(ne);
    }
    for (let s = 0; s < SLICE_N; s++) {
      const ep = sliceToEp(s);
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[mv.ep[i]];
      slMove[s * 18 + m] = sliceOf(ne);
    }
  }
  for (let g = 0; g < 10; g++) {
    const mv = MOVES[G1MOVES[g]];
    for (let c = 0; c < CP_N; c++) {
      const cp = cpToCp(c);
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = cp[mv.cp[i]];
      cpMove[c * 10 + g] = cpOf(nc);
    }
    for (let e = 0; e < CP_N; e++) {
      const ep = epUdToEp(e);
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[mv.ep[i]];
      epMove[e * 10 + g] = epUdOf(ne);
    }
    for (let s = 0; s < 24; s++) {
      const ep = spToEp(s);
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[mv.ep[i]];
      spMove[s * 10 + g] = spOf(ne);
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Pruning tables, by breadth-first search from the solved coordinate.
//    twFl: twist+flip together (2187 x 2048), the strong phase-1 table.
//    sl: slice alone. cpSl / epSl: corner / UD-edge permutation together with
//    the slice permutation, the phase-2 tables (40320 x 24 each).
// ---------------------------------------------------------------------------
function bfs(n, moves, next) {
  const dist = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    for (let m = 0; m < moves; m++) {
      const nxt = next(cur, m);
      if (dist[nxt] < 0) { dist[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
  return dist;
}
let twFlPrun, slPrun, cpSlPrun, epSlPrun, slFlPrun, slTwPrun;
function buildPruningTables() {
  twFlPrun = bfs(TW_N * FL_N, 18, (cur, m) => {
    const tw = (cur / FL_N) | 0;
    const fl = cur % FL_N;
    return twMove[tw * 18 + m] * FL_N + flMove[fl * 18 + m];
  });
  slPrun = bfs(SLICE_N, 18, (cur, m) => slMove[cur * 18 + m]);
  // Two more combined phase-1 tables: slice with flip, and slice with
  // twist. The max of the three combined tables is a far tighter lower
  // bound on the phase-1 depth than twist+flip alone, which is what keeps
  // the phase-1 search from exploding.
  slFlPrun = bfs(SLICE_N * FL_N, 18, (cur, m) => {
    const sl = (cur / FL_N) | 0;
    const fl = cur % FL_N;
    return slMove[sl * 18 + m] * FL_N + flMove[fl * 18 + m];
  });
  slTwPrun = bfs(SLICE_N * TW_N, 18, (cur, m) => {
    const sl = (cur / TW_N) | 0;
    const tw = cur % TW_N;
    return slMove[sl * 18 + m] * TW_N + twMove[tw * 18 + m];
  });
  cpSlPrun = bfs(CP_N * 24, 10, (cur, g) => {
    const cp = (cur / 24) | 0;
    const sp = cur % 24;
    return cpMove[cp * 10 + g] * 24 + spMove[sp * 10 + g];
  });
  epSlPrun = bfs(CP_N * 24, 10, (cur, g) => {
    const ep = (cur / 24) | 0;
    const sp = cur % 24;
    return epMove[ep * 10 + g] * 24 + spMove[sp * 10 + g];
  });
}
// The phase-1 heuristic: the strongest lower bound from the tables.
function h1(tw, fl, sl) {
  const a = twFlPrun[tw * FL_N + fl];
  const b = slFlPrun[sl * FL_N + fl];
  const c = slTwPrun[sl * TW_N + tw];
  const d = slPrun[sl];
  return a > b ? (a > c ? (a > d ? a : d) : (c > d ? c : d)) : (b > c ? (b > d ? b : d) : (c > d ? c : d));
}

// ---------------------------------------------------------------------------
// 5. The search. Phase 1 drives twist, flip and slice to the subgroup;
//    phase 2 finishes inside it. Both are depth-first with the pruning
//    tables as the heuristic, and a fixed node budget per attempt, so the
//    result never depends on timing. Moves on the same face never follow
//    each other, and opposite faces are only tried in one order (U before D,
//    R before L, F before B), since such moves commute.
// ---------------------------------------------------------------------------
const P1_MAX = 12;
let nodes = 0;
let nodeCap = 0;
let aborted = false;
let found2 = -1; // depth at which phase 2 solved the cube
const path1 = new Array(30);
const path2 = new Array(30);
let startState = null;

function search2(depth, maxDepth, cp, ep, sp, prevFace) {
  nodes++;
  if (nodes > nodeCap) { aborted = true; return false; }
  if (cp === 0 && ep === 0 && sp === 0) { found2 = depth; return true; }
  if (depth === maxDepth) return false;
  if (depth + Math.max(cpSlPrun[cp * 24 + sp], epSlPrun[ep * 24 + sp]) > maxDepth) return false;
  for (let g = 0; g < 10; g++) {
    const m = G1MOVES[g];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
    path2[depth] = m;
    if (search2(depth + 1, maxDepth, cpMove[cp * 10 + g], epMove[ep * 10 + g], spMove[sp * 10 + g], f)) return true;
    if (aborted) return false;
  }
  return false;
}

function search1(depth, maxDepth, tw, fl, sl, prevFace) {
  nodes++;
  if (nodes > nodeCap) { aborted = true; return null; }
  if (tw === 0 && fl === 0 && sl === 0) {
    // In the subgroup: replay the phase-1 path to get the phase-2 coordinates.
    let st = startState;
    for (let i = 0; i < depth; i++) st = applyMove(st, MOVES[path1[i]]);
    const cp = cpOf(st.cp);
    const ep = epUdOf(st.ep);
    const sp = spOf(st.ep);
    found2 = -1;
    if (search2(0, maxDepth - depth, cp, ep, sp, -1)) {
      return [...path1.slice(0, depth), ...path2.slice(0, found2)];
    }
    if (aborted) return null;
  }
  if (depth === maxDepth || depth === P1_MAX) return null;
  if (depth + h1(tw, fl, sl) > Math.min(maxDepth, P1_MAX)) return null;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
    path1[depth] = m;
    const r = search1(depth + 1, maxDepth, twMove[tw * 18 + m], flMove[fl * 18 + m], slMove[sl * 18 + m], f);
    if (r) return r;
    if (aborted) return null;
  }
  return null;
}

// One bounded attempt at a solution of total length at most maxDepth.
// Returns { sol, done }: done is false when the node budget ran out.
function attempt(maxDepth, cap, tw, fl, sl) {
  nodes = 0;
  nodeCap = cap;
  aborted = false;
  const r = search1(0, maxDepth, tw, fl, sl, -1);
  return { sol: r, done: !aborted };
}

function solveCube(state) {
  startState = state;
  const tw = twistOf(state.co);
  const fl = flipOf(state.eo);
  const sl = sliceOf(state.ep);
  // Shallow cubes first: when the phase-1 lower bound is small the cube
  // may have a short solution, and a dive at a generous depth would return
  // a long path instead (it returns the first solution the dive stumbles
  // on, e.g. 17 moves for a 1-move scramble). Iterative deepening from the
  // lower bound finds the shortest solution, and it is cheap while the
  // depth stays small. Deep cubes skip this entirely — their lower bound
  // is large, so deepening would only burn budget proving nothing.
  const lb = h1(tw, fl, sl);
  if (lb <= SHALLOW_H1) {
    for (let d = lb; d <= SHALLOW_MAX; d++) {
      const r = attempt(d, CAP_SHALLOW, tw, fl, sl);
      if (r.sol) return r.sol;
      if (!r.done) break; // budget ran out; fall through to the dive
    }
  }
  // A first solution at a generous depth: depth-first search dives and
  // finds one quickly, without proving anything about shorter ones.
  let best = null;
  for (let d = FIRST_DEPTH; d <= MAX_DEPTH && !best; d++) {
    const r = attempt(d, CAP_FIRST, tw, fl, sl);
    if (r.sol) best = r.sol;
    else if (!r.done) break; // budget ran out; deeper is no better use of it
  }
  if (!best) {
    // Fallback: any solution at all, with a bigger budget.
    for (let d = FIRST_DEPTH; d <= MAX_DEPTH && !best; d++) {
      const r = attempt(d, CAP_FALLBACK, tw, fl, sl);
      if (r.sol) best = r.sol;
      else if (!r.done) break;
    }
  }
  if (!best) return [];
  // Shorten it, one move at a time, while the budget allows. Each attempt
  // is a fixed-depth search: if a solution of that length exists the dive
  // finds one fast; if none exists the attempt either proves it (done) or
  // runs out of budget, and either way there is nothing shorter to find
  // within the budget.
  for (let target = best.length - 1; target >= MIN_TARGET; target--) {
    const r = attempt(target, CAP_TARGET, tw, fl, sl);
    if (r.sol) best = r.sol;
    else break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// 6. Input and output, in the kit's format.
// ---------------------------------------------------------------------------
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

const ids = readdirSync(INPUT_DIR).sort();
for (const id of ids) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const state = fromFacelets(facelets);
  const sol = solveCube(state);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), sol.map(moveName).join(' ') + '\n');
  process.stderr.write(id + ': ' + sol.length + ' moves\n');
}

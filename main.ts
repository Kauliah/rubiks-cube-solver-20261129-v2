// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, written from scratch
// in this session. Cubie model (corner/edge permutation + orientation), move tables
// built by composing the six face turns, pruning tables built by breadth-first
// search at startup, and an iterative-deepening two-phase search that hunts for
// the shortest solution it can find inside a fixed node budget. Phase 1 is pruned
// by the max of three combined tables (twist+flip, twist+slice, flip+slice) and
// reaches depth 13; phase 2 is guided by a pattern database of every G1 state
// within 7 moves of solved plus two combined permutation tables. The phase-1
// search carries the corner-perm coordinate and the edge permutation down the
// path, so a G1 state's phase-2 coordinates need no replay.
//
// Determinism: the search is cut off by node counts only. It never reads the wall
// clock, never uses Math.random, and never reads the environment as a source of
// variation, so two runs on the same set produce byte-identical outputs.
//
// Run: node main.ts  (reads /input/<id>/cube.txt, writes /output/<id>/solution.txt)
//   MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the two directories for local runs.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ tuning knobs
// Node budgets are the only thing that limits the search: fixed counts, so the
// run is deterministic and the wall time stays bounded on any machine like this one.
const PER_CUBE_NODES = 9000000; // total search nodes allowed per cube, all depths
const P2_CAP = 5000; // nodes allowed for one phase-2 search from one G1 state
const D1_MAX = 13; // deepest phase-1 depth the search reaches for

// ------------------------------------------------------------------ cube definition
// Faces U R F D L B, in that order. Move m = face * 3 + power, power 0 = quarter
// turn clockwise, 1 = half turn, 2 = quarter turn counter-clockwise.
const FACES = 'URFDLB';
const MOVE_NAME = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six clockwise quarter turns as cubie permutations and orientation deltas.
// Corner order: URF UFL ULB UBR DFR DLF DBL DRB. Edge order:
// UR UF UL UB DR DF DL DB FR FL BL BR. A turn sends the cubie now at position
// cp[i] to position i, twisting it by co[i] (corners, mod 3) / eo[i] (edges, mod 2).
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// All 18 moves, built by composing the quarter turn of each face 1, 2 and 3 times.
const MCP: number[][] = [];
const MCO: number[][] = [];
const MEP: number[][] = [];
const MEO: number[][] = [];
{
  const compose = (a: number[], b: number[]): number[] => {
    const out = new Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = a[b[i]];
    return out;
  };
  for (let f = 0; f < 6; f++) {
    const q = QUARTER[f];
    let cp = [0, 1, 2, 3, 4, 5, 6, 7];
    let co = [0, 0, 0, 0, 0, 0, 0, 0];
    let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let p = 0; p < 3; p++) {
      const ncp = new Array(8);
      const nco = new Array(8);
      const nep = new Array(12);
      const neo = new Array(12);
      for (let i = 0; i < 8; i++) {
        ncp[i] = cp[q.cp[i]];
        nco[i] = (co[q.cp[i]] + q.co[i]) % 3;
      }
      for (let i = 0; i < 12; i++) {
        nep[i] = ep[q.ep[i]];
        neo[i] = (eo[q.ep[i]] + q.eo[i]) % 2;
      }
      cp = ncp;
      co = nco;
      ep = nep;
      eo = neo;
      MCP.push(cp);
      MCO.push(co);
      MEP.push(ep);
      MEO.push(eo);
    }
  }
}

// Apply move m to cubie arrays in place. Allocation-free: the four scratch
// arrays below hold the old values, so a call allocates nothing — this matters
// because the search replays phase-1 paths (and verifies solutions) millions of
// times, and allocating four arrays per replay would drown the run in garbage.
const _ocp = new Array(8);
const _oco = new Array(8);
const _oep = new Array(12);
const _oeo = new Array(12);
function applyMove(cp: number[], co: number[], ep: number[], eo: number[], m: number): void {
  const a = MCP[m];
  const b = MCO[m];
  const c = MEP[m];
  const d = MEO[m];
  for (let i = 0; i < 8; i++) {
    _ocp[i] = cp[i];
    _oco[i] = co[i];
  }
  for (let i = 0; i < 12; i++) {
    _oep[i] = ep[i];
    _oeo[i] = eo[i];
  }
  for (let i = 0; i < 8; i++) {
    cp[i] = _ocp[a[i]];
    co[i] = (_oco[a[i]] + b[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = _oep[c[i]];
    eo[i] = (_oeo[c[i]] + d[i]) % 2;
  }
}

function solved(cp: number[], co: number[], ep: number[], eo: number[]): boolean {
  for (let i = 0; i < 8; i++) if (cp[i] !== i || co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (ep[i] !== i || eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------------------ facelets -> cubies
// Kociemba facelet order: faces U R F D L B, nine facelets each, row by row.
// Facelet indices of each corner (in U/D, then the other two faces) and each edge.
const FIDX = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [FIDX('U', 9), FIDX('R', 1), FIDX('F', 3)],
  [FIDX('U', 7), FIDX('F', 1), FIDX('L', 3)],
  [FIDX('U', 1), FIDX('L', 1), FIDX('B', 3)],
  [FIDX('U', 3), FIDX('B', 1), FIDX('R', 3)],
  [FIDX('D', 3), FIDX('F', 9), FIDX('R', 7)],
  [FIDX('D', 1), FIDX('L', 9), FIDX('F', 7)],
  [FIDX('D', 7), FIDX('B', 9), FIDX('L', 7)],
  [FIDX('D', 9), FIDX('R', 9), FIDX('B', 7)],
];
const EDGE_FACELET = [
  [FIDX('U', 6), FIDX('R', 2)],
  [FIDX('U', 8), FIDX('F', 2)],
  [FIDX('U', 4), FIDX('L', 2)],
  [FIDX('U', 2), FIDX('B', 2)],
  [FIDX('D', 6), FIDX('R', 8)],
  [FIDX('D', 2), FIDX('F', 8)],
  [FIDX('D', 4), FIDX('L', 8)],
  [FIDX('D', 8), FIDX('B', 8)],
  [FIDX('F', 6), FIDX('R', 4)],
  [FIDX('F', 4), FIDX('L', 6)],
  [FIDX('B', 6), FIDX('L', 4)],
  [FIDX('B', 4), FIDX('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): { cp: number[]; co: number[]; ep: number[]; eo: number[] } | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ------------------------------------------------------------------ coordinates
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = (n: number, k: number): number => {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495; // which 4 of the 12 edge slots hold a UD-slice edge
const N_CP = 40320;
const N_EPUD = 40320;
const N_SP = 24; // order of the 4 slice edges inside their slots
const SLICE0 = 494; // slice coordinate of the solved cube (slots 8,9,10,11)

// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2 (the only moves that keep
// a cube inside the phase-1 subgroup G1).
const MOVES2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const FACE_OF = (m: number): number => (m / 3) | 0;
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of each face
// Allowed next moves for each (lastFace, prevFace) pair, both shifted by +1 so
// -1 (no previous move) is a valid index. The two rules are the usual ones:
// never turn the same face twice running, and never sandwich a face between its
// opposite and itself (A B A with B opposite A is redundant). Precomputing the
// lists keeps the hot phase-1 loop free of the per-move face checks.
const MOVES_BY_PREV: number[][] = [];
{
  for (let last = -1; last < 6; last++) {
    for (let prev = -1; prev < 6; prev++) {
      const list: number[] = [];
      for (let m = 0; m < 18; m++) {
        const face = FACE_OF(m);
        if (face === last) continue;
        if (face === OPP[last] && face === prev) continue;
        list.push(m);
      }
      MOVES_BY_PREV[(last + 1) * 7 + (prev + 1)] = list;
    }
  }
}

function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[i];
  return t;
}
function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] << i;
  return f;
}
// Combination index of the slots holding a slice edge (ep value 8..11).
function sliceOf(ep: number[]): number {
  let idx = 0;
  let k = 0;
  for (let p = 0; p < 12; p++) {
    if (ep[p] >= 8) {
      idx += CNK(p, k + 1);
      k++;
    }
  }
  return idx;
}
// Lehmer code of a permutation of 0..n-1.
function permIndex(p: number[]): number {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function cpPermOf(cp: number[]): number {
  return permIndex(cp);
}
function epUDPermOf(ep: number[]): number {
  // Lehmer code of the first eight edge slots (the UD edges when in G1).
  let idx = 0;
  for (let i = 0; i < 8; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (ep[j] < ep[i]) c++;
    idx += c * FACT[7 - i];
  }
  return idx;
}
function slicePermOf(ep: number[]): number {
  // Lehmer code of the four slice slots, with the slice-edge values shifted to 0..3.
  let idx = 0;
  for (let i = 0; i < 4; i++) {
    const a = ep[8 + i] - 8;
    let c = 0;
    for (let j = i + 1; j < 4; j++) if (ep[8 + j] - 8 < a) c++;
    idx += c * FACT[3 - i];
  }
  return idx;
}
function decodePerm(idx: number, n: number): number[] {
  const items = [];
  for (let i = 0; i < n; i++) items.push(i);
  const out = new Array(n);
  let rest = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (rest / f) | 0;
    rest -= k * f;
    out[i] = items.splice(k, 1)[0];
  }
  return out;
}

// ------------------------------------------------------------------ move tables
// twistMove[t * 18 + m]: corner-twist coordinate after move m, and likewise for
// flip, slice (phase 1) and cp / UD-edge / slice-permutation (phase 2, 10 moves).
let twistMove: Int16Array;
let flipMove: Int16Array;
let sliceMove: Int16Array;
let cpMove: Int32Array;
let cpMove18: Int32Array; // corner-perm coordinate after any of the 18 moves
let epMove: Int32Array;
let spMove: Int8Array;

function buildMoveTables(): void {
  twistMove = new Int16Array(N_TWIST * 18);
  for (let t = 0; t < N_TWIST; t++) {
    const co = new Array(8).fill(0);
    let rest = t;
    let sum = 0;
    for (let i = 0; i < 7; i++) {
      co[i] = rest % 3;
      rest = (rest / 3) | 0;
      sum += co[i];
    }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const nco = new Array(8);
      for (let i = 0; i < 8; i++) nco[i] = (co[MCP[m][i]] + MCO[m][i]) % 3;
      twistMove[t * 18 + m] = twistOf(nco);
    }
  }
  flipMove = new Int16Array(N_FLIP * 18);
  for (let f = 0; f < N_FLIP; f++) {
    const eo = new Array(12).fill(0);
    let sum = 0;
    for (let i = 0; i < 11; i++) {
      eo[i] = (f >> i) & 1;
      sum += eo[i];
    }
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      const neo = new Array(12);
      for (let i = 0; i < 12; i++) neo[i] = (eo[MEP[m][i]] + MEO[m][i]) % 2;
      flipMove[f * 18 + m] = flipOf(neo);
    }
  }
  sliceMove = new Int16Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    // Decode the combination: the four slice slots, ascending.
    const slots: number[] = [];
    let rest = s;
    for (let k = 3; k >= 0; k--) {
      let p = k;
      while (CNK(p + 1, k + 1) <= rest) p++;
      slots.push(p);
      rest -= CNK(p, k + 1);
    }
    slots.reverse();
    const ep = new Array(12);
    let si = 0;
    let ui = 0;
    for (let p = 0; p < 12; p++) {
      if (si < 4 && slots[si] === p) {
        ep[p] = 8 + si;
        si++;
      } else {
        ep[p] = ui;
        ui++;
      }
    }
    for (let m = 0; m < 18; m++) {
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[MEP[m][i]];
      sliceMove[s * 18 + m] = sliceOf(nep);
    }
  }
  // Corner-perm coordinate after any of the 18 moves, built once and reused by
  // the phase-1 search to carry the corner permutation down the path (the
  // phase-2 corner coordinate of a G1 state then needs no replay). The 10-move
  // table is read straight out of it.
  cpMove18 = new Int32Array(N_CP * 18);
  {
    const cp = new Array(8);
    const ncp = new Array(8);
    for (let c = 0; c < N_CP; c++) {
      const dec = decodePerm(c, 8);
      for (let i = 0; i < 8; i++) cp[i] = dec[i];
      for (let m = 0; m < 18; m++) {
        for (let i = 0; i < 8; i++) ncp[i] = cp[MCP[m][i]];
        cpMove18[c * 18 + m] = permIndex(ncp);
      }
    }
  }
  cpMove = new Int32Array(N_CP * 10);
  for (let c = 0; c < N_CP; c++) {
    for (let j = 0; j < 10; j++) cpMove[c * 10 + j] = cpMove18[c * 18 + MOVES2[j]];
  }
  epMove = new Int32Array(N_EPUD * 10);
  for (let e = 0; e < N_EPUD; e++) {
    const ep = decodePerm(e, 8).concat([8, 9, 10, 11]);
    for (let j = 0; j < 10; j++) {
      const m = MOVES2[j];
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[MEP[m][i]];
      epMove[e * 10 + j] = epUDPermOf(nep);
    }
  }
  spMove = new Int8Array(N_SP * 10);
  for (let s = 0; s < N_SP; s++) {
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(decodePerm(s, 4).map((v) => v + 8));
    for (let j = 0; j < 10; j++) {
      const m = MOVES2[j];
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[MEP[m][i]];
      spMove[s * 10 + j] = slicePermOf(nep);
    }
  }
}

// ------------------------------------------------------------------ pruning tables
// Each table is a breadth-first distance from the solved coordinate pair:
//   p1TwistSlice[twist * 495 + slice], p1FlipSlice[flip * 495 + slice],
//   p1TwistFlip[twist * 2048 + flip],
//   p2CpSlice[cp * 24 + slicePerm], p2EpSlice[epUD * 24 + slicePerm].
// A search node is pruned when its depth plus the table value exceeds the limit.
// The twist+flip table is the strongest single phase-1 table: it sees how the
// corner twists and the edge flips interact, which neither slice table can, and
// it is what lets the phase-1 search reach depth 13-14 inside the node budget.
let p1TwistSlice: Uint8Array;
let p1FlipSlice: Uint8Array;
let p1TwistFlip: Uint8Array;
let p2CpSlice: Uint8Array;
let p2EpSlice: Uint8Array;

function buildPruning(
  size: number,
  start: number,
  moves: number,
  next: (state: number, move: number) => number,
): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = table[cur] + 1;
    for (let m = 0; m < moves; m++) {
      const nxt = next(cur, m);
      if (table[nxt] === 255) {
        table[nxt] = d;
        queue[tail++] = nxt;
      }
    }
  }
  return table;
}

function buildPruningTables(): void {
  p1TwistSlice = buildPruning(N_TWIST * N_SLICE, 0 * N_SLICE + SLICE0, 18, (i, m) => {
    const tw = (i / N_SLICE) | 0;
    const sl = i % N_SLICE;
    return twistMove[tw * 18 + m] * N_SLICE + sliceMove[sl * 18 + m];
  });
  p1FlipSlice = buildPruning(N_FLIP * N_SLICE, 0 * N_SLICE + SLICE0, 18, (i, m) => {
    const fl = (i / N_SLICE) | 0;
    const sl = i % N_SLICE;
    return flipMove[fl * 18 + m] * N_SLICE + sliceMove[sl * 18 + m];
  });
  // Combined twist+flip table, 2187 x 2048 = 4,479,744 states. Built by its own
  // breadth-first search written out directly (no per-step closure): the state
  // index is twist * 2048 + flip, so the twist coordinate is the top 11 bits
  // and the flip coordinate the bottom 11, which keeps the inner loop to a few
  // typed-array reads per move.
  p1TwistFlip = new Uint8Array(N_TWIST * N_FLIP).fill(255);
  {
    const queue = new Int32Array(N_TWIST * N_FLIP);
    let head = 0;
    let tail = 0;
    p1TwistFlip[0] = 0;
    queue[tail++] = 0;
    while (head < tail) {
      const cur = queue[head++];
      const tw = cur >> 11;
      const fl = cur & 2047;
      const d = p1TwistFlip[cur] + 1;
      const tb = tw * 18;
      const fb = fl * 18;
      for (let m = 0; m < 18; m++) {
        const nxt = (twistMove[tb + m] << 11) + flipMove[fb + m];
        if (p1TwistFlip[nxt] === 255) {
          p1TwistFlip[nxt] = d;
          queue[tail++] = nxt;
        }
      }
    }
  }
  p2CpSlice = buildPruning(N_CP * N_SP, 0, 10, (i, j) => {
    const cp = (i / N_SP) | 0;
    const sp = i % N_SP;
    return cpMove[cp * 10 + j] * N_SP + spMove[sp * 10 + j];
  });
  p2EpSlice = buildPruning(N_EPUD * N_SP, 0, 10, (i, j) => {
    const ep = (i / N_SP) | 0;
    const sp = i % N_SP;
    return epMove[ep * 10 + j] * N_SP + spMove[sp * 10 + j];
  });
}

// ------------------------------------------------------------------ phase-2 pattern database
// Every G1 state within 7 phase-2 moves of solved, with its exact distance: a
// state is encoded as (cp * 40320 + epUD) * 24 + slicePerm, a number under 2^53,
// and the codes are kept sorted with a parallel distance byte, so a lookup is a
// binary search. A state in the table has its true phase-2 distance known at
// once, which makes testing a G1 state for a short finish nearly free, and lets
// a deeper phase-2 search stop as soon as it comes within 7 moves of solved.
let pdbCodes: Float64Array = new Float64Array(0);
let pdbDist: Uint8Array = new Uint8Array(0);

function buildPDB(): void {
  const keys: number[] = [];
  const walk = (depth: number, lastFace: number, prevFace: number, cp: number, epu: number, sp: number): void => {
    keys.push(((cp * N_CP + epu) * N_SP + sp) * 8 + depth);
    if (depth === 7) return;
    for (let j = 0; j < 10; j++) {
      const face = FACE_OF(MOVES2[j]);
      if (face === lastFace) continue;
      if (face === OPP[lastFace] && face === prevFace) continue;
      walk(depth + 1, face, lastFace, cpMove[cp * 10 + j], epMove[epu * 10 + j], spMove[sp * 10 + j]);
    }
  };
  walk(0, -1, -1, 0, 0, 0);
  const sorted = Float64Array.from(keys).sort();
  const codes: number[] = [];
  const dists: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const key = sorted[i];
    const code = Math.floor(key / 8); // NOTE: not |0 — codes exceed 32 bits
    const d = key % 8;
    if (codes.length > 0 && codes[codes.length - 1] === code) {
      if (d < dists[dists.length - 1]) dists[dists.length - 1] = d;
    } else {
      codes.push(code);
      dists.push(d);
    }
  }
  pdbCodes = Float64Array.from(codes);
  pdbDist = Uint8Array.from(dists);
}

// Exact phase-2 distance of a G1 state when it is 7 or less, else -1.
function pdbLookup(cp: number, epu: number, sp: number): number {
  const code = (cp * N_CP + epu) * N_SP + sp;
  let lo = 0;
  let hi = pdbCodes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = pdbCodes[mid];
    if (v === code) return pdbDist[mid];
    if (v < code) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

// The phase-2 moves that solve a state the table knows, by greedy descent on
// its exact distances. Fills path2 from slot `from`, returns the move count.
function pdbTail(from: number, cp: number, epu: number, sp: number, r: number): number {
  let n = 0;
  let c = cp;
  let e = epu;
  let s = sp;
  let rem = r;
  while (rem > 0) {
    let done = false;
    for (let j = 0; j < 10; j++) {
      const nc = cpMove[c * 10 + j];
      const ne = epMove[e * 10 + j];
      const ns = spMove[s * 10 + j];
      if (pdbLookup(nc, ne, ns) === rem - 1) {
        path2[from + n] = MOVES2[j];
        n++;
        c = nc;
        e = ne;
        s = ns;
        rem--;
        done = true;
        break;
      }
    }
    if (!done) return -1; // cannot happen for a table state
  }
  return n;
}

// ------------------------------------------------------------------ search state
let nodes = 0; // nodes spent in the current round
let nodeCap = 0; // node cap of the current round
let aborted = false; // true once the round's node cap is spent
let localAborted = false; // true once one phase-2 search spent its own cap
let p2FoundLen = -1; // length of the phase-2 solution dfs2Exact just found
let bestLen = 0; // length of the best solution found so far for this cube
let bestMoves: number[] = [];
const path1: number[] = new Array(16).fill(0); // phase-1 moves of the current path
const path2: number[] = new Array(19).fill(0); // phase-2 moves of the current path
let cube0cp: number[] = [];
let cube0co: number[] = [];
let cube0ep: number[] = [];
let cube0eo: number[] = [];
// The edge permutation at each depth of the current phase-1 path, one slot per
// depth: the search carries the corner-perm coordinate (a plain number) and
// this edge array down the path, so a G1 node's phase-2 coordinates are read
// off directly instead of replaying the whole path to rebuild the cube.
const pathEp: number[][] = [];
for (let i = 0; i < 16; i++) pathEp.push(new Array(12).fill(0));

// Phase-2 iterative deepening from a G1 state. Returns the phase-2 length found
// (and fills path2), or -1 when nothing within d2limit and the local node cap.
function dfs2Exact(
  depth: number,
  limit: number,
  lastFace: number,
  prevFace: number,
  cp: number,
  epu: number,
  sp: number,
  localCap: number,
): boolean {
  if (cp === 0 && epu === 0 && sp === 0) {
    p2FoundLen = depth;
    return true;
  }
  // The table knows this state's exact remaining distance when it is 7 or less:
  // finish at once, or prune when even the shortest finish is too long.
  const r = pdbLookup(cp, epu, sp);
  if (r >= 0) {
    if (depth + r > limit) return false;
    if (pdbTail(depth, cp, epu, sp, r) < 0) return false;
    p2FoundLen = depth + r;
    return true;
  }
  const h = Math.max(p2CpSlice[cp * N_SP + sp], p2EpSlice[epu * N_SP + sp]);
  if (depth + h > limit) return false;
  if (depth === limit) return false;
  for (let j = 0; j < 10; j++) {
    const m = MOVES2[j];
    const face = FACE_OF(m);
    if (face === lastFace) continue;
    if (face === OPP[lastFace] && face === prevFace) continue;
    nodes++;
    if (nodes > nodeCap) {
      aborted = true;
      return false;
    }
    if (nodes > localCap) {
      localAborted = true;
      return false;
    }
    path2[depth] = m;
    if (
      dfs2Exact(
        depth + 1,
        limit,
        face,
        lastFace,
        cpMove[cp * 10 + j],
        epMove[epu * 10 + j],
        spMove[sp * 10 + j],
        localCap,
      )
    ) {
      return true;
    }
    if (aborted || localAborted) return false;
  }
  return false;
}

function phase2(d1: number, cp: number, epu: number, sp: number): number {
  const h = Math.max(p2CpSlice[cp * N_SP + sp], p2EpSlice[epu * N_SP + sp]);
  const limit = Math.min(bestLen - 1 - d1, 18);
  if (d1 + h >= bestLen || limit < h) return -1;
  // Fast path: the table knows this state's exact distance when it is 7 or less.
  const r = pdbLookup(cp, epu, sp);
  if (r >= 0) {
    if (d1 + r >= bestLen) return -1; // exact: no shorter finish exists here
    if (pdbTail(0, cp, epu, sp, r) < 0) return -1;
    return r;
  }
  // The table holds every G1 state within 7 moves of solved, so a state it does
  // not know needs at least 8 phase-2 moves. When the limit is 7 or less no
  // finish inside it exists, and running the deeper search here would only burn
  // nodes proving what the table already says.
  if (limit <= 7) return -1;
  const localCap = nodes + P2_CAP;
  for (let lim = h; lim <= limit; lim++) {
    aborted = false;
    localAborted = false;
    p2FoundLen = -1;
    if (dfs2Exact(0, lim, -1, -1, cp, epu, sp, localCap)) return p2FoundLen;
    if (aborted) return -1; // round cap spent: stop the whole round
    // localAborted only abandons this one G1 state; the round goes on.
  }
  return -1;
}

// Phase-1 depth-first search, iterative-deepening style: d1limit is the phase-1
// depth this round hunts for. A child is only entered when its own pruning
// value still leaves room inside the limit, so the check happens in the parent's
// move loop and a pruned child costs no call at all; the entry of dfs1 therefore
// never re-checks the bound. The strongest table (twist+flip) is checked first,
// and the slice coordinate is only computed for the children that pass it, since
// most children fail on twist+flip alone. The corner-perm coordinate cp and the
// edge permutation ep are carried down the path, so a G1 node's phase-2
// coordinates need no replay. At every G1 node it tries a phase-2 search; the
// round's bestLen tightens the bound as shorter solutions are found. Moves are
// tried in the fixed U,R,F,D,L,B order: ordering them by h1 was measured to cost
// far more nodes per second than the extra G1 states it found were worth.
function dfs1(
  depth: number,
  d1limit: number,
  lastFace: number,
  prevFace: number,
  tw: number,
  fl: number,
  sl: number,
  cp: number,
  ep: number[],
): void {
  nodes++;
  if (nodes > nodeCap) {
    aborted = true;
    return;
  }
  if (tw === 0 && fl === 0 && sl === SLICE0) {
    // In G1: the phase-2 coordinates are read off the carried state directly.
    const epu = epUDPermOf(ep);
    const sp = slicePermOf(ep);
    const d2 = phase2(depth, cp, epu, sp);
    if (d2 >= 0 && depth + d2 < bestLen) {
      bestLen = depth + d2;
      bestMoves = path1.slice(0, depth).concat(path2.slice(0, d2));
    }
    if (aborted) return;
  }
  if (depth === d1limit) return;
  const nextMoves = MOVES_BY_PREV[(lastFace + 1) * 7 + (prevFace + 1)];
  const nep = pathEp[depth + 1];
  // The move-table row bases do not depend on the child move, so they are
  // computed once here instead of once per child.
  const tb = tw * 18;
  const fb = fl * 18;
  const sb = sl * 18;
  const nd = depth + 1;
  for (let k = 0; k < nextMoves.length; k++) {
    const m = nextMoves[k];
    const face = FACE_OF(m);
    const ntw = twistMove[tb + m];
    const nfl = flipMove[fb + m];
    let h1 = p1TwistFlip[(ntw << 11) + nfl];
    if (nd + h1 > d1limit || nd + h1 >= bestLen) continue;
    const nsl = sliceMove[sb + m];
    const h1b = p1TwistSlice[ntw * N_SLICE + nsl];
    if (h1b > h1) h1 = h1b;
    const h1c = p1FlipSlice[nfl * N_SLICE + nsl];
    if (h1c > h1) h1 = h1c;
    if (nd + h1 > d1limit || nd + h1 >= bestLen) continue;
    const ncp = cpMove18[cp * 18 + m];
    const mep = MEP[m];
    for (let i = 0; i < 12; i++) nep[i] = ep[mep[i]];
    path1[depth] = m;
    dfs1(depth + 1, d1limit, face, lastFace, ntw, nfl, nsl, ncp, nep);
    if (aborted) return;
  }
}

// Rescue path: first G1 state at any depth up to 12 (greedy, no total limit),
// then a phase-2 search up to depth 18, which always succeeds. Used only if the
// shortening rounds found nothing at all.
function rescue(): number[] {
  const savedCap = nodeCap;
  const savedBest = bestLen;
  const savedMoves = bestMoves;
  bestLen = 31;
  bestMoves = [];
  nodeCap = nodes + 2000000;
  aborted = false;
  // Hunt for any G1 state at depth up to 12; the phase-2 call inside dfs1 then
  // solves it within 18 moves.
  for (let d1 = 0; d1 <= 12; d1++) {
    nodes = 0;
    nodeCap = 2000000;
    aborted = false;
    dfs1(
      0,
      d1,
      -1,
      -1,
      twistOf(cube0co),
      flipOf(cube0eo),
      sliceOf(cube0ep),
      cpPermOf(cube0cp),
      pathEp[0],
    );
    if (bestMoves.length > 0) break;
    if (aborted) break;
  }
  const foundLen = bestLen;
  const foundMoves = bestMoves;
  nodeCap = savedCap;
  bestLen = savedBest;
  bestMoves = savedMoves;
  if (foundMoves.length > 0 && foundLen <= 30) return foundMoves;
  return [];
}

// ------------------------------------------------------------------ solve one cube
function solveCube(cube: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): number[] {
  cube0cp = cube.cp;
  cube0co = cube.co;
  cube0ep = cube.ep;
  cube0eo = cube.eo;
  if (solved(cube.cp, cube.co, cube.ep, cube.eo)) return [];
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  const cp0 = cpPermOf(cube.cp);
  for (let i = 0; i < 12; i++) pathEp[0][i] = cube.ep[i];
  bestLen = Infinity;
  bestMoves = [];
  let totalUsed = 0;
  // A cube already inside G1 needs no phase-1 moves at all.
  if (tw0 === 0 && fl0 === 0 && sl0 === SLICE0) {
    nodes = 0;
    nodeCap = P2_CAP;
    aborted = false;
    const d2 = phase2(0, cpPermOf(cube.cp), epUDPermOf(cube.ep), slicePermOf(cube.ep));
    totalUsed += nodes;
    if (d2 >= 0) {
      bestLen = d2;
      bestMoves = path2.slice(0, d2);
    }
  }
  // Phase-1 depth limits, ascending: for each d1, enumerate the G1 states at
  // that depth (iterative deepening, tightly pruned) and solve each within G1.
  // Shorter phase-1 depths are tried first because they leave more room for a
  // short total; later depths find more G1 states to choose from.
  // The budget is split across the 18 first-move subtrees of each depth: a
  // plain depth-first walk would spend it all in the first subtree it meets,
  // and the G1 states it finds there share long prefixes, so their phase-2
  // distances are correlated; spreading over subtrees samples the cube's
  // G1 states far more independently. Unused budget flows forward to the
  // cells still to come, so cheap depths do not starve the deep ones.
  const h1root = Math.max(
    p1TwistFlip[(tw0 << 11) + fl0],
    p1TwistSlice[tw0 * N_SLICE + sl0],
    p1FlipSlice[fl0 * N_SLICE + sl0],
  );
  const d1values: number[] = [];
  for (let d = h1root; d <= D1_MAX; d++) d1values.push(d);
  const totalCells = d1values.length * 18;
  let cellsDone = 0;
  for (const d1 of d1values) {
    if (totalUsed >= PER_CUBE_NODES) break;
    if (d1 >= bestLen) break; // even a zero-move phase 2 could not beat the best
    for (let m = 0; m < 18; m++) {
      if (totalUsed >= PER_CUBE_NODES) break;
      const cellsLeft = totalCells - cellsDone;
      const share = Math.max(1, Math.ceil((PER_CUBE_NODES - totalUsed) / cellsLeft));
      nodes = 0;
      nodeCap = Math.min(share, PER_CUBE_NODES - totalUsed);
      aborted = false;
      path1[0] = m;
      // The depth-1 state is checked here, since dfs1 no longer re-checks the
      // bound on entry: a first move that cannot stay inside the round is skipped.
      const ntw = twistMove[tw0 * 18 + m];
      const nfl = flipMove[fl0 * 18 + m];
      const nsl = sliceMove[sl0 * 18 + m];
      const h1 = Math.max(
        p1TwistFlip[(ntw << 11) + nfl],
        p1TwistSlice[ntw * N_SLICE + nsl],
        p1FlipSlice[nfl * N_SLICE + nsl],
      );
      if (1 + h1 <= d1 && 1 + h1 < bestLen) {
        // Carry the corner-perm coordinate and the edge permutation into depth 1.
        const ncp = cpMove18[cp0 * 18 + m];
        const nep = pathEp[1];
        const mep = MEP[m];
        for (let i = 0; i < 12; i++) nep[i] = pathEp[0][mep[i]];
        dfs1(1, d1, FACE_OF(m), -1, ntw, nfl, nsl, ncp, nep);
      }
      totalUsed += nodes;
      cellsDone++;
    }
  }
  let moves = bestMoves;
  if (moves.length === 0) moves = rescue();
  // Verify by replaying on the cube before trusting the search.
  const vcp = cube.cp.slice();
  const vco = cube.co.slice();
  const vep = cube.ep.slice();
  const veo = cube.eo.slice();
  for (const m of moves) applyMove(vcp, vco, vep, veo, m);
  if (!solved(vcp, vco, vep, veo)) {
    const r = rescue();
    const rcp = cube.cp.slice();
    const rco = cube.co.slice();
    const rep = cube.ep.slice();
    const reo = cube.eo.slice();
    for (const m of r) applyMove(rcp, rco, rep, reo, m);
    if (r.length > 0 && solved(rcp, rco, rep, reo)) moves = r;
  }
  return moves;
}

// ------------------------------------------------------------------ main
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();
buildPDB();

for (const id of readdirSync(INPUT_DIR).sort()) {
  const cube = fromFacelets(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(MOVE_NAME).join(' ') + '\n');
}

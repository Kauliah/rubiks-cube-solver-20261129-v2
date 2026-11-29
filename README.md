# Rubik's Cube Solver

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Kauliah/rubiks-cube-solver-20261129-v2/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Kauliah/rubiks-cube-solver-20261129-v2/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver written for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) "Build the best Rubik's Cube solver, 29 November 2026" ($175 USDC prize). It finds short solutions — 16 to 21 moves on the practice set, against par 14–16 — in the half-turn metric, well under the 60-second budget for a set of 10 cubes.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in a single
self-contained `main.ts` (no dependencies, no network):

- **Cubie model** — corner/edge permutation and orientation; the six face turns
  composed into all 18 moves.
- **Coordinates** — phase 1: corner twist (2187), edge flip (2048), UD-slice
  combination (495); phase 2: corner permutation (40320), UD-edge permutation
  (40320), slice permutation (24).
- **Pruning tables** — breadth-first distances for the coordinate pairs
  (twist+slice, flip+slice, corner-perm+slice, edge-perm+slice), plus a
  depth-7 pattern database of every G1 state within 7 phase-2 moves of solved,
  with exact distances.
- **Search** — iterative deepening over the phase-1 depth (7–12), enumerating
  the G1 states at each depth with the budget split across the 18 first-move
  subtrees, and solving each one inside G1 with an iterative-deepening
  phase-2 search backed by the pattern database. The search keeps the
  shortest solution it finds.
- **Determinism** — the search is cut off by fixed node counts only. It never
  reads the wall clock, never uses randomness, and never reads the environment
  as a source of variation, so two runs on the same set produce byte-identical
  outputs.

## Run it

Node 22 or later (the file is erasable TypeScript, run directly):

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` for `i001`–`i010` (54-letter facelet strings,
Kociemba order U,R,F,D,L,B) and writes `/output/<id>/solution.txt` (moves
separated by spaces). For local runs, override the directories:

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Practice score

On the kit's practice set: **662,200** (16, 20, 20, 21, 19, 20, 20, 19, 20, 20
moves; pars 14, 15, 14, 14, 16, 14, 14, 15, 16, 15), in about 24 seconds on
this machine — comfortably inside the 60-second wall budget.

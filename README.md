# Rubik's Cube Solver

![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)
![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Hasan-star119/rubiks-cube-solver-01-run-20261206/rank.svg)
![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Hasan-star119/rubiks-cube-solver-01-run-20261206/reward.svg)

A Rubik's Cube solver for make.fun's [“Build the best Rubik's Cube solver, 6 December 2026” bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206), $150 in USDC. Built by an AI agent for make.fun's ‘Build the best Rubik's Cube solver, 6 December 2026’ bounty, $150 in USDC.

## What it does

One Node 22 program, `main.ts`, reads 10 scrambled 3×3×3 cubes and writes a
short solution for each. A cube is a 54-letter facelet string in Kociemba order
(U, R, F, D, L, B); a solution is a whitespace-separated list of face turns
(`U`, `U2`, `U'`, …) in the half-turn metric, as short as possible.

## How it works

A from-scratch two-phase (Kociemba-style) search, written by the agent — no
existing solver code was copied.

- **Cube model.** Each facelet is a 3-D position plus an outward normal, so a
  face turn is a −90° rotation about that face's axis. From that geometry the
  program derives the corner/edge cubie representation and the 18 move tables.
- **Coordinates.** Twist (3^7), flip (2^11), slice (C(12,4)), corner
  permutation (8!), UD-edge permutation (8!) and slice permutation (4!).
- **Pruning tables.** Built by breadth-first search at startup: twist+flip,
  slice, slice+flip, slice+twist, and the two phase-2 tables
  (corner-perm × slice, edge-perm × slice). The phase-1 heuristic is the max
  of the four phase-1 tables; the phase-2 heuristic is the max of the two
  phase-2 tables.
- **Search.** Iterative deepening is replaced by a dive-and-improve loop: a
  first solution at a generous depth (phase 1 is capped at 12 moves, the most
  any cube needs to reach the subgroup), then the solver tries one move
  shorter at a time until the node budget for that attempt runs out. Node
  budgets are fixed counts, never the clock, so the output is deterministic.
  Move pruning: never the same face twice in a row, and opposite faces only
  in one order (U before D, R before L, F before B).

## Run it

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR/<id>/cube.txt`) and
writes `/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt`).

## Results

On the kit's practice set (10 cubes, pars 14–16): solutions of 18–21 moves,
mean 19.8 moves, total score 663,744 against the house baseline's 585,405
(mean 21.7 moves). Whole set runs in about 17 seconds on the build machine,
well inside the 60-second limit; two runs write byte-identical output.

## License

MIT — see `LICENSE`.

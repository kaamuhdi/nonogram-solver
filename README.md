# Nonogram Solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/kaamuhdi/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/kaamuhdi/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A nonogram solver for make.fun's "Build the best nonogram solver, 2 December
2026" (program/v1, Node 22). One program answers all 10 instances of a set
in a single run.

## How it works

- **Exact line solving** (`solveLine`): forward/backward dynamic programming
  over block placements. For every row and column it finds all cells that are
  the same in every placement consistent with the clue and the known cells.
- **Propagation** to a fixed point over a dirty-line worklist.
- **Full probing**: every unknown cell is tried both ways with propagation; a
  value that contradicts is ruled out. Repeats until a full pass forces
  nothing.
- **Depth-first search** with propagation at every node, branching on a whole
  line's placements when a line is tight enough (fewest placements first),
  falling back to single-cell branching on the most constrained line.
- **Work budgets, never the clock**: each puzzle gets a budget in line solves
  (by size, big puzzles capped hard), so two runs always write the same bytes.

## Files

- `main.ts` — entrypoint: reads `/input/<id>/puzzle.txt`, writes
  `/output/<id>/solution.txt` (`#` filled, `.` empty).
- `solver.ts` — the solver (parsing, line DP, propagation, probing, search).
- `LICENSE` — MIT (the kit starter's license).

## Verification (practice set, Node 22.23.4)

- **Score 600.000** (6/10 solved: i001–i006), `passed: 1`, `answered: 10`.
  House baseline line-guess 1.0.0 scores 200.000 on the same set — and 200.000 /
  300.000 on two freshly drawn sets, where this solver scores 600.000 on both.
- **Wall 15.5 s / 15.4 s** of the 60 s budget (26%), peak RSS ~119 MB of 512 MB.
- **Deterministic**: two grade-local executions byte-identical (L1 regrade
  reproduced), plus a 3× grader-style reproduction (read-only copy, `cwd=/`,
  `TZ=UTC PYTHONHASHSEED=0 LANG=C.UTF-8`) byte-identical.
- The 60–70 tier (i007–i010) is not solved: those puzzles need far more search
  than the wall allows, and the kit's own reference search does not finish
  them either. Every instance is still answered in valid format, so the entry
  passes the gate.

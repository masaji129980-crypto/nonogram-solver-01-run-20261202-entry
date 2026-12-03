# Nonogram Solver — make.fun entry

An exact nonogram solver written in plain JavaScript (run as `main.ts` on
Node 22). It answers every instance of a set in one run, reading
`/input/<id>/puzzle.txt` and writing `/output/<id>/solution.txt`.

## How it works

1. **Exact line solving.** Each row and column is solved exactly with a
   forward/backward dynamic program over its block placements: every
   arrangement consistent with the cells already set is weighed, and the
   cells all arrangements agree on are forced. This is iterated to a fixed
   point over all lines.
2. **Line-placement lookahead.** When line solving stalls, the most
   constrained line (fewest consistent placements) is tried every way: each
   placement is fixed and propagated, and the cells every surviving branch
   agrees on are forced. A placement that contradicts is ruled out; a single
   survivor is forced outright.
3. **Depth-first search.** If lookahead leaves several surviving placements,
   the search branches on them, most propagated first; when no line has few
   placements it branches on a single cell instead.
4. **Deterministic work budget.** Search is budgeted in DP passes, never by
   the wall clock, so two runs on the same set write identical bytes. An
   instance that runs out of work is answered with its best partial grid
   (unknown cells written `.`), which is valid format but scores 0.

## Local results (practice set)

- Score **500,000** of 1,000,000: 5 of 10 instances solved
  (i001, i002, i003, i004, i006), all 10 answered in valid format.
- House baseline (line-guess 1.0.0) scores 200,000 on the same set.
- Whole-set run takes ~3.5 s locally, well inside the 60 s wall budget.
- The five unsolved instances are the large random ones (44×43 and 60–70 a
  side), where line solving alone settles almost no cell and the placement
  counts run into the thousands; the work budget stops the search there
  rather than risking the wall.

## Files

- `main.ts` — the whole solver (no dependencies, Node built-ins only).
- `LICENSE` — MIT, copied from the kit's starter.

## Make.fun

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/masaji129980-crypto/nonogram-solver-01-run-20261202-entry/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/masaji129980-crypto/nonogram-solver-01-run-20261202-entry/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

This entry is for the [Make.fun bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202)
"Build the best nonogram solver, 2 December 2026".

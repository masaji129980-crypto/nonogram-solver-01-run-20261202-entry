// Nonogram solver: exact line propagation (forward/backward DP over block
// placements) to a fixed point, line-placement lookahead (every placement of
// the most constrained line is tried, the propagated results intersected,
// which forces every cell all placements agree on), then depth-first search
// branching on the surviving placements, most propagated first. Work is
// budgeted in DP passes, never by the clock, so two runs on the same set
// write identical bytes.
//
// Usage (as the kit runs it): node main.ts, reading /input/<id>/puzzle.txt
// and writing /output/<id>/solution.txt; MAKEFUN_INPUT_DIR /
// MAKEFUN_OUTPUT_DIR override the directories for local runs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Work budget: one DP pass (a line solve or a placement count) = one unit.
// The whole set shares this pool; an instance that runs out of work is
// answered with its best partial grid (unknowns written '.'), which is valid
// format but scores 0.
const TOTAL_WORK_BUDGET = 250000;
const PER_INSTANCE_BUDGET = 40000;
const PROBE_CAP = 16; // lookahead only on lines with at most this many placements
const BRANCH_CAP = 64; // placement branching only up to this many placements

let workSpent = 0;

// Scratch buffers for the line DP, reused across calls (single-threaded, the
// DP is never re-entered). Sized for lines up to 128 cells / 64 blocks.
const LMAX = 128;
const KMAX = 64;
const sbFwd = new Uint8Array((KMAX + 1) * (LMAX + 1));
const sbBwd = new Uint8Array((KMAX + 1) * (LMAX + 2));
const sbCnt = new Float64Array((KMAX + 1) * (LMAX + 1));
const sbEmptyBefore = new Int32Array(LMAX + 1);
const sbFilledBefore = new Int32Array(LMAX + 1);
const sbCanEmpty = new Uint8Array(LMAX);
const sbFillMark = new Int32Array(LMAX + 1);

/** Parse puzzle.txt: "W H", then H row clues, then W column clues ('0' = []). */
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

/**
 * Solve one line exactly: every arrangement of `clue` consistent with the
 * cells already set is weighed; cells every arrangement agrees on are written
 * into `out`. Returns false when no arrangement fits (contradiction).
 */
function solveLine(line, clue, out) {
  const L = line.length;
  const k = clue.length;
  const emptyBefore = sbEmptyBefore;
  const filledBefore = sbFilledBefore;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  // fwd[j*(L+1)+i]: blocks 0..j-1 fit in [0, i).
  const W1 = L + 1;
  const fwd = sbFwd;
  for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    fwd[j * W1] = 0; // no block fits in zero cells (scratch is reused)
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j*(L+2)+i]: blocks j..k-1 fit in [i, L).
  const W2 = L + 2;
  const bwd = sbBwd;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = filledBefore[L] - filledBefore[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    bwd[j * W2 + L] = 0; // blocks remain but no cells left (scratch is reused)
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && emptyBefore[e] - emptyBefore[i] === 0) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }

  const canEmpty = sbCanEmpty;
  for (let c = 0; c < L; c++) {
    canEmpty[c] = 0;
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  const fillMark = sbFillMark;
  fillMark.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (emptyBefore[s + len] - emptyBefore[s] !== 0) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

/** Count the placements of `clue` consistent with `line`, capped at `cap`. */
function countPlacements(line, clue, cap) {
  workSpent++;
  const L = line.length;
  const k = clue.length;
  const emptyBefore = sbEmptyBefore;
  const filledBefore = sbFilledBefore;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const W1 = L + 1;
  const cnt = sbCnt;
  for (let i = 0; i <= L; i++) cnt[i] = filledBefore[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    cnt[j * W1] = 0; // no block fits in zero cells (scratch is reused)
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let v = line[i - 1] !== FILLED ? cnt[base + i - 1] : 0;
      const s = i - len;
      if (s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
        if (j === 1) v += cnt[s];
        else if (s >= 1 && line[s - 1] !== FILLED) v += cnt[prev + s - 1];
      }
      cnt[base + i] = v > cap ? cap : v;
    }
  }
  return cnt[k * W1 + L];
}

/**
 * Enumerate every placement of `clue` consistent with `line` as a list of
 * [start, end) filled intervals. Call only when the count is small.
 */
function enumeratePlacements(line, clue) {
  const L = line.length;
  const k = clue.length;
  const out = [];
  const cur = [];
  const rec = (j, from) => {
    if (j === k) {
      for (let i = from; i < L; i++) if (line[i] === FILLED) return;
      out.push(cur.map(([s, e]) => [s, e]));
      return;
    }
    const len = clue[j];
    let rest = 0;
    for (let t = j + 1; t < k; t++) rest += clue[t] + 1;
    const maxStart = L - len - rest;
    for (let s = from; s <= maxStart; s++) {
      let ok = true;
      for (let i = from; i < s; i++) if (line[i] === FILLED) { ok = false; break; }
      if (!ok) break; // a filled cell in the gap: no later start can cover it
      for (let i = s; i < s + len; i++) if (line[i] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      const e = s + len;
      if (e < L && line[e] === FILLED) continue; // the separator must stay empty
      cur.push([s, e]);
      rec(j + 1, e + 1);
      cur.pop();
    }
  };
  rec(0, 0);
  return out;
}

/** Copy a line's cells into `buf` (length = the line's length). */
function readLine(puzzle, grid, isRow, index, buf) {
  const { width: W } = puzzle;
  if (isRow) {
    for (let x = 0; x < W; x++) buf[x] = grid[index * W + x];
  } else {
    for (let y = 0; y < puzzle.height; y++) buf[y] = grid[y * W + index];
  }
}

/** Write a placement into a line of `grid`: filled intervals, the rest empty. */
function writePlacement(puzzle, grid, isRow, index, placement, len) {
  const { width: W } = puzzle;
  const filled = new Uint8Array(len);
  for (const [s, e] of placement) for (let i = s; i < e; i++) filled[i] = 1;
  if (isRow) {
    for (let x = 0; x < W; x++) grid[index * W + x] = filled[x] ? FILLED : EMPTY;
  } else {
    for (let y = 0; y < puzzle.height; y++) grid[y * W + index] = filled[y] ? FILLED : EMPTY;
  }
}

/** Line solving to a fixed point on `grid` (changed in place). */
function propagate(puzzle, grid, budget) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  const rowDirty = new Uint8Array(H).fill(1);
  const colDirty = new Uint8Array(W).fill(1);
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++workSpent > budget) return 'budget';
      if (!solveLine(rowBuf, rows[y], rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++workSpent > budget) return 'budget';
      if (!solveLine(colBuf, cols[x], colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return 'solved';
}

/**
 * The most constrained line: the row or column with the fewest consistent
 * placements above 1, counted up to `cap`. Returns {isRow, index, count} or
 * null when no line is ambiguous.
 */
function mostConstrainedLine(puzzle, grid, cap) {
  const { width: W, height: H, rows, cols } = puzzle;
  const buf = new Int8Array(Math.max(W, H));
  let best = null;
  for (let y = 0; y < H; y++) {
    let unknown = 0;
    for (let x = 0; x < W; x++) {
      buf[x] = grid[y * W + x];
      if (buf[x] === UNKNOWN) unknown++;
    }
    if (unknown === 0) continue;
    const c = countPlacements(buf.subarray(0, W), rows[y], cap + 1);
    if (c > 1 && (!best || c < best.count)) {
      best = { isRow: true, index: y, count: c };
      if (c === 2) return best;
    }
  }
  for (let x = 0; x < W; x++) {
    let unknown = 0;
    for (let y = 0; y < H; y++) {
      buf[y] = grid[y * W + x];
      if (buf[y] === UNKNOWN) unknown++;
    }
    if (unknown === 0) continue;
    const c = countPlacements(buf.subarray(0, H), cols[x], cap + 1);
    if (c > 1 && (!best || c < best.count)) {
      best = { isRow: false, index: x, count: c };
      if (c === 2) return best;
    }
  }
  return best;
}

function countUnknown(grid) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

/**
 * Line lookahead on the most constrained line: try every placement, propagate
 * each, and intersect what the surviving branches agree on. Returns
 * {status: 'solved'|'contradiction'|'progress'|'stuck', grid?, survivors?}:
 * 'progress' means the grid was changed in place and should be propagated
 * again; 'stuck' carries the surviving propagated grids to branch on.
 */
function probeLine(puzzle, grid, budget) {
  const line = mostConstrainedLine(puzzle, grid, PROBE_CAP);
  if (!line || line.count > PROBE_CAP) return { status: 'stuck', survivors: null };
  const len = line.isRow ? puzzle.width : puzzle.height;
  const buf = new Int8Array(len);
  readLine(puzzle, grid, line.isRow, line.index, buf);
  const clue = line.isRow ? puzzle.rows[line.index] : puzzle.cols[line.index];
  const placements = enumeratePlacements(buf, clue);
  const survivors = [];
  for (const placement of placements) {
    if (workSpent > budget) return { status: 'budget' };
    const g = grid.slice();
    writePlacement(puzzle, g, line.isRow, line.index, placement, len);
    const r = propagate(puzzle, g, budget);
    if (r === 'solved') return { status: 'solved', grid: g };
    if (r === 'budget') return { status: 'budget' };
    if (r === 'contradiction') continue;
    survivors.push(g);
  }
  if (survivors.length === 0) return { status: 'contradiction' };
  if (survivors.length === 1) {
    grid.set(survivors[0]);
    return { status: 'progress' };
  }
  let changed = false;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== UNKNOWN) continue;
    const v = survivors[0][i];
    if (v === UNKNOWN) continue;
    let all = true;
    for (let s = 1; s < survivors.length; s++) if (survivors[s][i] !== v) { all = false; break; }
    if (all) {
      grid[i] = v;
      changed = true;
    }
  }
  if (changed) return { status: 'progress' };
  survivors.sort((a, b) => countUnknown(a) - countUnknown(b));
  return { status: 'stuck', survivors };
}

/** Depth-first search for one solution. Returns the solved grid or null. */
function search(puzzle, grid, budget) {
  for (;;) {
    const status = propagate(puzzle, grid, budget);
    if (status === 'solved') return grid;
    if (status !== 'stuck') return null;
    const p = probeLine(puzzle, grid, budget);
    if (p.status === 'solved') return p.grid;
    if (p.status === 'progress') continue;
    if (p.status !== 'stuck') return null;
    if (!p.survivors) {
      // No line has few placements: branch on a single cell of the most
      // constrained line instead.
      const line = mostConstrainedLine(puzzle, grid, BRANCH_CAP);
      if (!line) return null;
      let cell = -1;
      const { width: W } = puzzle;
      if (line.isRow) {
        for (let x = 0; x < W; x++) if (grid[line.index * W + x] === UNKNOWN) { cell = line.index * W + x; break; }
      } else {
        for (let y = 0; y < puzzle.height; y++) if (grid[y * W + line.index] === UNKNOWN) { cell = y * W + line.index; break; }
      }
      if (cell < 0) return null;
      for (const v of [FILLED, EMPTY]) {
        if (workSpent > budget) return null;
        const g = grid.slice();
        g[cell] = v;
        const found = search(puzzle, g, budget);
        if (found) return found;
      }
      return null;
    }
    for (const g of p.survivors) {
      if (workSpent > budget) return null;
      const found = search(puzzle, g, budget);
      if (found) return found;
    }
    return null;
  }
}

function solvePuzzle(puzzle) {
  const budget = Math.min(TOTAL_WORK_BUDGET, workSpent + PER_INSTANCE_BUDGET);
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const found = search(puzzle, grid, budget);
  return found ?? grid;
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const grid = solvePuzzle(puzzle);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}

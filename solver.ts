// A nonogram solver: exact line solving (dynamic programming over block
// placements), propagation to a fixed point, full probing (each unknown cell
// tried both ways; a value that contradicts is ruled out), and depth-first
// search with propagation at every node. Work is budgeted in line solves,
// never in wall clock time, so two runs on the same input always write the
// same bytes.
//
// A grid is an Int8Array, row-major: 0 unknown, 1 filled, 2 empty.
// Clues are one array of block lengths per row (top to bottom) and per
// column (left to right); an empty line's clue is [].

export const UNKNOWN = 0;
export const FILLED = 1;
export const EMPTY = 2;

export interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

export type SolveStatus = 'solved' | 'stuck' | 'contradiction' | 'budget';

export interface SolveResult {
  grid: Int8Array;
  status: SolveStatus;
  lineSolves: number;
  nodes: number;
  probes: number;
}

/** Parse puzzle.txt: "<width> <height>", then one clue line per row, then one per column. */
export function parsePuzzle(text: string): Puzzle {
  const lines = text.split('\n').map((l) => l.trim());
  const [width, height] = lines[0]!.split(/\s+/).map(Number);
  const clueOf = (line: string | undefined): number[] => {
    if (line === undefined || line === '' || line === '0') return [];
    return line.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let y = 0; y < height; y++) rows.push(clueOf(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clueOf(lines[1 + height + x]));
  return { width, height, rows, cols };
}

/** Check a full grid against every clue (used by tests and as a self-check). */
export function gridMatches(puzzle: Puzzle, grid: Int8Array): boolean {
  const { width, height, rows, cols } = puzzle;
  const clueOfLine = (cells: number[]): number[] => {
    const out: number[] = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) { out.push(run); run = 0; }
    }
    if (run > 0) out.push(run);
    return out;
  };
  const same = (a: number[], b: number[]) =>
    a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < height; y++) {
    const cells: number[] = [];
    for (let x = 0; x < width; x++) cells.push(grid[y * width + x]!);
    if (!same(clueOfLine(cells), rows[y]!)) return false;
  }
  for (let x = 0; x < width; x++) {
    const cells: number[] = [];
    for (let y = 0; y < height; y++) cells.push(grid[y * width + x]!);
    if (!same(clueOfLine(cells), cols[x]!)) return false;
  }
  return true;
}

/** Scratch buffers reused by every line solve of one puzzle (single-threaded). */
export interface Scratch {
  fwd: Uint8Array;
  bwd: Uint8Array;
  cnt: Int32Array;
  filledBefore: Int32Array;
  emptyBefore: Int32Array;
  canEmpty: Uint8Array;
  fillMark: Int32Array;
  line: Int8Array;
  place: Int8Array;
}

export function makeScratch(maxLen: number, maxBlocks: number): Scratch {
  return {
    fwd: new Uint8Array((maxBlocks + 1) * (maxLen + 1)),
    bwd: new Uint8Array((maxBlocks + 1) * (maxLen + 2)),
    cnt: new Int32Array((maxBlocks + 1) * (maxLen + 1)),
    filledBefore: new Int32Array(maxLen + 1),
    emptyBefore: new Int32Array(maxLen + 1),
    canEmpty: new Uint8Array(maxLen),
    fillMark: new Int32Array(maxLen + 1),
    line: new Int8Array(maxLen),
    place: new Int8Array(maxLen),
  };
}

/**
 * Forward/backward placement tables for one line. fwd[j][i] says the first j
 * blocks fit inside cells [0, i); bwd[j][i] says blocks j.. fit inside
 * [i, n). Returns false when no placement fits the clue and known cells.
 */
export function computeDP(line: Int8Array, clue: number[], s: Scratch): boolean {
  const n = line.length;
  const k = clue.length;
  const W1 = n + 1;
  const W2 = n + 2;
  const fwd = s.fwd;
  const bwd = s.bwd;
  // The tables are reused across calls: clear them, including the boundary
  // entries (fwd[j][0], bwd[j][n]) the recurrences below never write but the
  // solvers read — stale values there corrupt the result.
  fwd.fill(0);
  bwd.fill(0);
  const filledBefore = s.filledBefore;
  const emptyBefore = s.emptyBefore;
  for (let i = 0; i < n; i++) {
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! === 0;
  const noEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! === 0;

  // fwd[j * W1 + i]: blocks 0..j-1 fit in [0, i).
  for (let i = 0; i <= n; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= n; i++) {
      let ok = 0;
      if (fwd[base + i - 1] === 1 && line[i - 1] !== FILLED) ok = 1;
      else {
        const st = i - len;
        if (st >= 0 && noEmpty(st, i)) {
          if (j === 1) { if (fwd[st] === 1) ok = 1; }
          else if (st >= 1 && line[st - 1] !== FILLED && fwd[prev + st - 1] === 1) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W1 + n] !== 1) return false;

  // bwd[j * W2 + i]: blocks j..k-1 fit in [i, n).
  for (let i = 0; i <= n; i++) bwd[k * W2 + i] = noFilled(i, n) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = n - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1] === 1) ok = 1;
      else {
        const e = i + len;
        if (e <= n && noEmpty(i, e)) {
          if (j === k - 1) { if (bwd[k * W2 + e] === 1) ok = 1; }
          else if (e < n && line[e] !== FILLED && bwd[next + e + 1] === 1) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }
  return true;
}

/** Count consistent placements of one line, capped at cap + 1 (cap + 1 means "more than cap"). */
export function countPlacements(line: Int8Array, clue: number[], cap: number, s: Scratch): number {
  const n = line.length;
  const k = clue.length;
  const W1 = n + 1;
  const cnt = s.cnt;
  cnt.fill(0);
  const filledBefore = s.filledBefore;
  const emptyBefore = s.emptyBefore;
  for (let i = 0; i < n; i++) {
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! === 0;
  const noEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! === 0;
  const CAP = cap + 1;
  // cnt[j * W1 + i]: ways to place the first j blocks inside [0, i).
  for (let i = 0; i <= n; i++) cnt[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= n; i++) {
      let v = 0;
      if (line[i - 1] !== FILLED) v += cnt[base + i - 1]!;
      const st = i - len;
      if (st >= 0 && noEmpty(st, i)) {
        if (j === 1) v += cnt[st]!;
        else if (st >= 1 && line[st - 1] !== FILLED) v += cnt[prev + st - 1]!;
      }
      cnt[base + i] = v > CAP ? CAP : v;
    }
  }
  return cnt[k * W1 + n]!;
}

/**
 * Enumerate up to `cap` consistent placements of one line (each a fully
 * decided copy of the line). Returns the list and whether more placements
 * exist beyond the cap.
 */
export function enumeratePlacements(line: Int8Array, clue: number[], cap: number, s: Scratch): { list: Int8Array[]; truncated: boolean } {
  const n = line.length;
  const k = clue.length;
  if (!computeDP(line, clue, s)) return { list: [], truncated: false };
  const W1 = n + 1;
  const W2 = n + 2;
  const fwd = s.fwd;
  const bwd = s.bwd;
  const filledBefore = s.filledBefore;
  const emptyBefore = s.emptyBefore;
  const noFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! === 0;
  const noEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! === 0;
  const cur = s.place;
  for (let i = 0; i < n; i++) cur[i] = EMPTY;
  const list: Int8Array[] = [];
  let truncated = false;
  const rec = (j: number, pos: number): void => {
    if (list.length >= cap) { truncated = true; return; }
    if (j === k) {
      // pos can pass n when the last block ends on the final cell: the
      // remaining range is then empty and trivially holds no FILLED cell.
      if (pos <= n && !noFilled(pos, n)) return;
      const out = new Int8Array(n);
      out.set(cur.subarray(0, n));
      list.push(out);
      return;
    }
    const len = clue[j]!;
    for (let p = pos; p + len <= n; p++) {
      if (list.length >= cap) { truncated = true; return; }
      let ok = noEmpty(p, p + len);
      if (ok) {
        const left = j === 0
          ? fwd[p] === 1
          : p >= 1 && line[p - 1] !== FILLED && fwd[j * W1 + p - 1] === 1;
        const e = p + len;
        const right = j === k - 1
          ? bwd[k * W2 + e] === 1
          : e < n && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        ok = left && right;
      }
      if (ok) {
        const e = p + len;
        for (let c = p; c < e; c++) cur[c] = FILLED;
        rec(j + 1, e + 1);
        for (let c = p; c < e; c++) cur[c] = EMPTY;
      }
      // A known FILLED cell here can only be covered by this block: any
      // later start leaves it uncovered, so stop scanning starts.
      if (line[p] === FILLED) break;
    }
  };
  rec(0, 0);
  return { list, truncated };
}

/**
 * Solve one line exactly, in place: `line` holds UNKNOWN/FILLED/EMPTY cells,
 * `clue` its block lengths. Writes every cell that is the same in all
 * placements consistent with the clue and the known cells.
 * Returns false on contradiction, true otherwise (changed cells are in `line`).
 *
 * Method: forward/backward dynamic programming. fwd[j][i] says the first j
 * blocks fit inside cells [0, i); bwd[j][i] says blocks j.. fit inside
 * [i, n). A cell can be empty when some split of the blocks leaves it out;
 * a cell can be filled when some block placement covers it. A cell that can
 * be only one of the two is forced; a cell that can be neither means the
 * line has no consistent placement at all.
 */
export function solveLine(line: Int8Array, clue: number[], s: Scratch): boolean {
  const n = line.length;
  const k = clue.length;
  if (!computeDP(line, clue, s)) return false;
  const W1 = n + 1;
  const W2 = n + 2;
  const fwd = s.fwd;
  const bwd = s.bwd;
  const filledBefore = s.filledBefore;
  const emptyBefore = s.emptyBefore;
  const noFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! === 0;
  const noEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! === 0;

  // A cell can be empty when some split of the blocks leaves it out.
  const canEmpty = s.canEmpty;
  for (let c = 0; c < n; c++) {
    canEmpty[c] = 0;
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) { canEmpty[c] = 1; break; }
    }
  }

  // A cell can be filled when some block placement covers it; mark covered
  // ranges with a difference array, then sweep once.
  const mark = s.fillMark;
  for (let i = 0; i <= n; i++) mark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    const prev = j * W1;
    const next = (j + 1) * W2;
    for (let st = 0; st + len <= n; st++) {
      if (!noEmpty(st, st + len)) continue;
      const left = j === 0
        ? fwd[st] === 1
        : st >= 1 && line[st - 1] !== FILLED && fwd[prev + st - 1] === 1;
      if (!left) continue;
      const e = st + len;
      const right = j === k - 1
        ? bwd[k * W2 + e] === 1
        : e < n && line[e] !== FILLED && bwd[next + e + 1] === 1;
      if (!right) continue;
      mark[st] = mark[st]! + 1;
      mark[e] = mark[e]! - 1;
    }
  }

  let run = 0;
  for (let c = 0; c < n; c++) {
    run += mark[c]!;
    if (line[c] !== UNKNOWN) continue;
    const canFill = run > 0;
    const ce = canEmpty[c] === 1;
    if (canFill && !ce) line[c] = FILLED;
    else if (ce && !canFill) line[c] = EMPTY;
    else if (!canFill && !ce) return false;
  }
  return true;
}

export class PuzzleSolver {
  private puzzle: Puzzle;
  private budget: number;
  private probeBudget: number;
  private scratch: Scratch;
  private rowDirty: Uint8Array;
  private colDirty: Uint8Array;
  private rowStack: number[] = [];
  private colStack: number[] = [];
  private changedCols: number[] = [];
  private changedRows: number[] = [];
  lineSolves = 0;
  nodes = 0;
  probes = 0;

  constructor(puzzle: Puzzle, budget: number) {
    this.puzzle = puzzle;
    this.budget = budget;
    // Probing may take at most half the work: on puzzles where it finds
    // nothing it must not starve the search that follows it.
    this.probeBudget = Math.floor(budget / 2);
    const maxLen = Math.max(puzzle.width, puzzle.height);
    const maxBlocks = Math.max(
      0,
      ...puzzle.rows.map((r) => r.length),
      ...puzzle.cols.map((c) => c.length),
    );
    this.scratch = makeScratch(maxLen, maxBlocks);
    this.rowDirty = new Uint8Array(puzzle.height);
    this.colDirty = new Uint8Array(puzzle.width);
  }

  private pushRow(y: number): void {
    if (this.rowDirty[y] !== 1) { this.rowDirty[y] = 1; this.rowStack.push(y); }
  }

  private pushCol(x: number): void {
    if (this.colDirty[x] !== 1) { this.colDirty[x] = 1; this.colStack.push(x); }
  }

  private countUnknown(grid: Int8Array): number {
    let n = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
    return n;
  }

  /**
   * Propagate one grid to a fixed point. `seedRows`/`seedCols` are the lines
   * known dirty on entry (all of them for a fresh grid, or just the two lines
   * of a branched cell for a child grid whose parent was already settled).
   */
  private propagate(grid: Int8Array, seedRows: number[], seedCols: number[]): SolveStatus {
    const { width, height, rows, cols } = this.puzzle;
    const s = this.scratch;
    this.rowStack.length = 0;
    this.colStack.length = 0;
    this.rowDirty.fill(0);
    this.colDirty.fill(0);
    for (const y of seedRows) this.pushRow(y);
    for (const x of seedCols) this.pushCol(x);
    while (this.rowStack.length > 0 || this.colStack.length > 0) {
      if (this.lineSolves >= this.budget) return 'budget';
      if (this.rowStack.length > 0) {
        const y = this.rowStack.pop()!;
        this.rowDirty[y] = 0;
        const line = s.line;
        for (let x = 0; x < width; x++) line[x] = grid[y * width + x]!;
        this.lineSolves++;
        if (!solveLine(line.subarray(0, width), rows[y]!, s)) return 'contradiction';
        this.changedCols.length = 0;
        for (let x = 0; x < width; x++) {
          if (grid[y * width + x] !== line[x]) {
            grid[y * width + x] = line[x]!;
            this.changedCols.push(x);
          }
        }
        for (const x of this.changedCols) this.pushCol(x);
      } else {
        const x = this.colStack.pop()!;
        this.colDirty[x] = 0;
        const line = s.line;
        for (let y = 0; y < height; y++) line[y] = grid[y * width + x]!;
        this.lineSolves++;
        if (!solveLine(line.subarray(0, height), cols[x]!, s)) return 'contradiction';
        this.changedRows.length = 0;
        for (let y = 0; y < height; y++) {
          if (grid[y * width + x] !== line[y]) {
            grid[y * width + x] = line[y]!;
            this.changedRows.push(y);
          }
        }
        for (const y of this.changedRows) this.pushRow(y);
      }
    }
    return this.countUnknown(grid) === 0 ? 'solved' : 'stuck';
  }

  /**
   * Full probing: try both values of every unknown cell (most constrained
   * lines first); a value that contradicts rules the cell to the other value.
   * A probe that completes the grid returns it at once. Repeats passes until
   * a full pass forces nothing. Returns the solved grid when probing
   * completes it, else null (grid holds the probed partial grid).
   */
  private probe(grid: Int8Array): Int8Array | null {
    const { width, height } = this.puzzle;
    for (;;) {
      if (this.lineSolves >= this.probeBudget) return null;
      const st = this.propagate(grid, this.allRows(), this.allCols());
      if (st === 'solved') return grid;
      if (st === 'contradiction' || st === 'budget') return null;
      // Order unknown cells by the tightest line holding them, then position.
      const order = this.probeOrder(grid);
      let progress = false;
      for (const cell of order) {
        if (grid[cell] !== UNKNOWN) continue;
        if (this.lineSolves >= this.probeBudget) return null;
        const y = Math.floor(cell / width);
        const x = cell % width;
        let forced = 0;
        for (const v of [FILLED, EMPTY]) {
          this.probes++;
          const child = grid.slice();
          child[cell] = v;
          const cst = this.propagate(child, [y], [x]);
          if (cst === 'budget') return null;
          if (cst === 'solved') return child;
          if (cst === 'contradiction') { forced = v === FILLED ? EMPTY : FILLED; break; }
        }
        if (forced !== 0) {
          grid[cell] = forced;
          progress = true;
          // Re-propagate the forced cell before probing on: its row and
          // column may settle more cells right away.
          const pst = this.propagate(grid, [y], [x]);
          if (pst === 'solved') return grid;
          if (pst === 'contradiction' || pst === 'budget') return null;
        }
      }
      if (!progress) return null;
    }
  }

  /** Unknown cells ordered by (tightest line unknown-count, row, column). */
  private probeOrder(grid: Int8Array): number[] {
    const { width, height } = this.puzzle;
    const rowCount = new Int32Array(height);
    const colCount = new Int32Array(width);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (grid[y * width + x] === UNKNOWN) { rowCount[y]++; colCount[x]++; }
      }
    }
    const cells: number[] = [];
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) cells.push(i);
    cells.sort((a, b) => {
      const ya = Math.floor(a / width);
      const xa = a % width;
      const yb = Math.floor(b / width);
      const xb = b % width;
      const ta = Math.min(rowCount[ya]!, colCount[xa]!);
      const tb = Math.min(rowCount[yb]!, colCount[xb]!);
      if (ta !== tb) return ta - tb;
      if (ya !== yb) return ya - yb;
      return xa - xb;
    });
    return cells;
  }

  /**
   * Pick the branching cell: the first unknown cell of the row or column
   * holding the fewest unknown cells. Ties go to rows, then to the lowest
   * index — fully deterministic.
   */
  private pickCell(grid: Int8Array): number {
    const { width, height } = this.puzzle;
    let bestLine = -1;
    let bestIsRow = true;
    let bestCount = Infinity;
    for (let y = 0; y < height; y++) {
      let c = 0;
      for (let x = 0; x < width; x++) if (grid[y * width + x] === UNKNOWN) c++;
      if (c > 0 && c < bestCount) { bestCount = c; bestLine = y; bestIsRow = true; }
    }
    for (let x = 0; x < width; x++) {
      let c = 0;
      for (let y = 0; y < height; y++) if (grid[y * width + x] === UNKNOWN) c++;
      if (c > 0 && c < bestCount) { bestCount = c; bestLine = x; bestIsRow = false; }
    }
    if (bestIsRow) {
      for (let x = 0; x < width; x++) if (grid[bestLine * width + x] === UNKNOWN) return bestLine * width + x;
    } else {
      for (let y = 0; y < height; y++) if (grid[y * width + bestLine] === UNKNOWN) return y * width + bestLine;
    }
    return -1;
  }

  private allRows(): number[] {
    const out: number[] = [];
    for (let y = 0; y < this.puzzle.height; y++) out.push(y);
    return out;
  }

  private allCols(): number[] {
    const out: number[] = [];
    for (let x = 0; x < this.puzzle.width; x++) out.push(x);
    return out;
  }

  /**
   * Pick the branching line: among the rows/columns holding the fewest
   * unknown cells, the one with the fewest consistent placements (at most
   * PLACEMENT_CAP). Returns the line with its enumerated placements, or null
   * when no line is tight enough to branch on whole.
   */
  private pickLineBranch(grid: Int8Array): { isRow: boolean; index: number; placements: Int8Array[] } | null {
    const { width, height, rows, cols } = this.puzzle;
    const s = this.scratch;
    const cands: { isRow: boolean; index: number; unknown: number }[] = [];
    for (let y = 0; y < height; y++) {
      let c = 0;
      for (let x = 0; x < width; x++) if (grid[y * width + x] === UNKNOWN) c++;
      if (c > 0) cands.push({ isRow: true, index: y, unknown: c });
    }
    for (let x = 0; x < width; x++) {
      let c = 0;
      for (let y = 0; y < height; y++) if (grid[y * width + x] === UNKNOWN) c++;
      if (c > 0) cands.push({ isRow: false, index: x, unknown: c });
    }
    cands.sort((a, b) => a.unknown - b.unknown || (a.isRow === b.isRow ? a.index - b.index : a.isRow ? -1 : 1));
    const CAP = 64;
    let best: { isRow: boolean; index: number; count: number } | null = null;
    const limit = Math.min(cands.length, 12);
    for (let i = 0; i < limit; i++) {
      const cand = cands[i]!;
      const line = s.line;
      let count: number;
      if (cand.isRow) {
        for (let x = 0; x < width; x++) line[x] = grid[cand.index * width + x]!;
        count = countPlacements(line.subarray(0, width), rows[cand.index]!, CAP, s);
      } else {
        for (let y = 0; y < height; y++) line[y] = grid[y * width + cand.index]!;
        count = countPlacements(line.subarray(0, height), cols[cand.index]!, CAP, s);
      }
      if (count >= 2 && count <= CAP && (best === null || count < best.count)) {
        best = { isRow: cand.isRow, index: cand.index, count };
        if (count === 2) break;
      }
    }
    if (best === null) return null;
    const line = s.line;
    if (best.isRow) {
      for (let x = 0; x < width; x++) line[x] = grid[best.index * width + x]!;
      const { list } = enumeratePlacements(line.subarray(0, width), rows[best.index]!, CAP, s);
      if (list.length < 2) return null;
      return { isRow: true, index: best.index, placements: list };
    }
    for (let y = 0; y < height; y++) line[y] = grid[y * width + best.index]!;
    const { list } = enumeratePlacements(line.subarray(0, height), cols[best.index]!, CAP, s);
    if (list.length < 2) return null;
    return { isRow: false, index: best.index, placements: list };
  }

  private dfs(grid: Int8Array, seedRows: number[], seedCols: number[]): Int8Array | null {
    const st = this.propagate(grid, seedRows, seedCols);
    if (st === 'contradiction' || st === 'budget') return null;
    if (st === 'solved') return grid;
    this.nodes++;
    // Branch on a whole line's placements when a line is tight enough.
    const branch = this.pickLineBranch(grid);
    if (branch !== null) {
      const { width, height } = this.puzzle;
      for (const placement of branch.placements) {
        if (this.lineSolves >= this.budget) return null;
        const child = grid.slice();
        if (branch.isRow) {
          const y = branch.index;
          const seedC: number[] = [];
          for (let x = 0; x < width; x++) {
            if (child[y * width + x] === UNKNOWN) { child[y * width + x] = placement[x]!; seedC.push(x); }
          }
          const found = this.dfs(child, [], seedC);
          if (found) return found;
        } else {
          const x = branch.index;
          const seedR: number[] = [];
          for (let y = 0; y < height; y++) {
            if (child[y * width + x] === UNKNOWN) { child[y * width + x] = placement[y]!; seedR.push(y); }
          }
          const found = this.dfs(child, seedR, []);
          if (found) return found;
        }
      }
      return null;
    }
    // Fall back to single-cell branching.
    const cell = this.pickCell(grid);
    if (cell < 0) return grid;
    const y = Math.floor(cell / this.puzzle.width);
    const x = cell % this.puzzle.width;
    for (const v of [FILLED, EMPTY]) {
      if (this.lineSolves >= this.budget) return null;
      const child = grid.slice();
      child[cell] = v;
      const found = this.dfs(child, [y], [x]);
      if (found) return found;
    }
    return null;
  }

  solve(): SolveResult {
    const { width, height } = this.puzzle;
    const grid = new Int8Array(width * height);
    const probed = this.probe(grid);
    if (probed) return { grid: probed, status: 'solved', lineSolves: this.lineSolves, nodes: this.nodes, probes: this.probes };
    if (this.lineSolves >= this.budget) {
      return { grid, status: 'budget', lineSolves: this.lineSolves, nodes: this.nodes, probes: this.probes };
    }
    const found = this.dfs(grid, this.allRows(), this.allCols());
    if (found) return { grid: found, status: 'solved', lineSolves: this.lineSolves, nodes: this.nodes, probes: this.probes };
    const status: SolveStatus = this.lineSolves >= this.budget ? 'budget' : 'stuck';
    return { grid, status, lineSolves: this.lineSolves, nodes: this.nodes, probes: this.probes };
  }
}

/**
 * Work budget for one puzzle, in line solves. Small and medium puzzles get a
 * generous budget (they solve far inside it); the 60-70 tier is capped hard:
 * those puzzles need far more work than the 60 s wall allows, so a big budget
 * there only burns wall time the rest of the set cannot spare.
 */
export function budgetFor(width: number, height: number): number {
  const cells = width * height;
  if (cells > 2500) return 100_000;
  return 20_000 + 120 * cells;
}

export function solvePuzzle(puzzle: Puzzle): SolveResult {
  return new PuzzleSolver(puzzle, budgetFor(puzzle.width, puzzle.height)).solve();
}

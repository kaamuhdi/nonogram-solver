// Nonogram solver entry: reads /input/<id>/puzzle.txt, writes
// /output/<id>/solution.txt ('#' filled, '.' empty, one line per row).
// Deterministic: no clock, no randomness, no environment reads except the
// input/output directory overrides the kit's own starter uses (identical
// across both executions).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FILLED, parsePuzzle, solvePuzzle } from './solver.ts';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(I).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const { grid } = solvePuzzle(puzzle);
  const rows: string[] = [];
  for (let y = 0; y < puzzle.height; y++) {
    let line = '';
    for (let x = 0; x < puzzle.width; x++) {
      const c = grid[y * puzzle.width + x]!;
      line += c === FILLED ? '#' : '.';
    }
    rows.push(line);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), rows.join('\n') + '\n');
}

// Unit tests for the pure board logic in src/ccrush-bot.user.js.
// Run: node tests/board-scorer.test.mjs
//
// The userscript exports its DOM-free core when `module.exports` exists, so the
// test loads the real file (not a copy) in a sandbox.

import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcPath = path.join(here, '..', 'src', 'ccrush-bot.user.js');
const code = readFileSync(srcPath, 'utf8');

const sandbox = { module: { exports: {} }, exports: {}, console, setTimeout, clearTimeout };
new Script(code, { filename: srcPath }).runInNewContext(sandbox);
const CORE = sandbox.module.exports;

if (!CORE || typeof CORE.findMatches !== 'function') {
  console.error('cannot load the core from ' + srcPath);
  process.exit(1);
}

let pass = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ok   ' + name);
  } catch (err) {
    failures.push({ name, err });
    console.log('  FAIL ' + name + '\n       ' + err.message);
  }
}

const g = CORE.mkGrid;
const sig = CORE.boardSignature;

// A 5x5 board with no matches, used as a starting point.
const quiet = g([
  'red orange green blue yellow',
  'orange green blue yellow red',
  'green blue yellow red orange',
  'blue yellow red orange green',
  'yellow red orange green blue'
]);

console.log('match detection');

test('finds a horizontal run of three', () => {
  const grid = g([
    'red red red orange green',
    'orange green blue yellow orange',
    'green blue yellow orange blue',
    'blue yellow orange green yellow',
    'yellow orange green blue orange'
  ]);
  const groups = CORE.findMatches(grid);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].color, 'red');
  assert.equal(groups[0].size, 3);
  assert.equal(groups[0].creates, 'match');
});

test('finds a vertical run of three', () => {
  const grid = g([
    'red orange green blue yellow',
    'red green blue yellow orange',
    'red blue yellow orange green',
    'orange yellow orange green blue',
    'green blue yellow orange red'
  ]);
  const groups = CORE.findMatches(grid);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].color, 'red');
  assert.equal(groups[0].size, 3);
});

test('a quiet board has no matches', () => {
  assert.equal(CORE.findMatches(quiet).length, 0);
});

test('different colours do not match', () => {
  const grid = g([
    'red red blue blue yellow',
    'orange green blue yellow red',
    'green blue yellow red orange',
    'blue yellow red orange green',
    'yellow red orange green blue'
  ]);
  assert.equal(CORE.findMatches(grid).length, 0);
});

console.log('special candy creation');

test('four in a row creates a striped candy', () => {
  const grid = g([
    'red red red red orange',
    'green blue yellow orange blue',
    'blue yellow orange green yellow',
    'yellow orange green blue orange',
    'orange green blue yellow red'
  ]);
  const group = CORE.findMatches(grid)[0];
  assert.equal(group.size, 4);
  assert.equal(group.creates, 'striped');
  assert.equal(group.striped, 'vstripe');
});

test('four in a column creates a horizontal stripe', () => {
  const grid = g([
    'red blue green yellow orange',
    'red yellow orange green blue',
    'red orange blue yellow green',
    'red green yellow blue red',
    'yellow blue orange red green'
  ]);
  const group = CORE.findMatches(grid)[0];
  assert.equal(group.size, 4);
  assert.equal(group.striped, 'hstripe');
});

test('five in a row creates a colour bomb', () => {
  const grid = g([
    'red red red red red',
    'green blue yellow orange blue',
    'blue yellow orange green yellow',
    'yellow orange green blue orange',
    'orange green blue yellow red'
  ]);
  const group = CORE.findMatches(grid)[0];
  assert.equal(group.size, 5);
  assert.equal(group.creates, 'bomb');
});

test('an L shape creates a wrapped candy', () => {
  const grid = g([
    'red red red orange green',
    'red green blue yellow orange',
    'red blue yellow orange blue',
    'blue yellow orange green yellow',
    'yellow orange green blue orange'
  ]);
  const groups = CORE.findMatches(grid);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].shape, 'wrapped');
  assert.equal(groups[0].creates, 'wrapped');
});

test('a T shape creates a wrapped candy', () => {
  const grid = g([
    'red red red orange green',
    'green red blue yellow orange',
    'blue red yellow orange green',
    'yellow orange green blue yellow',
    'orange green blue yellow red'
  ]);
  const groups = CORE.findMatches(grid);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].creates, 'wrapped');
});

console.log('move evaluation');

test('a swap that makes a match is valid and scored', () => {
  const grid = g([
    'red orange red blue yellow',
    'green red blue yellow orange',
    'blue yellow orange green red',
    'yellow blue green red orange',
    'orange green yellow orange blue'
  ]);
  const move = CORE.evaluateMove(grid, { r: 0, c: 1 }, { r: 1, c: 1 });
  assert.ok(move, 'move should exist');
  assert.equal(move.valid, true);
  assert.ok(move.score > 0);
  assert.equal(move.clears, 3);
});

test('a swap that makes no match is invalid', () => {
  const move = CORE.evaluateMove(quiet, { r: 0, c: 0 }, { r: 0, c: 1 });
  assert.ok(move);
  assert.equal(move.valid, false);
  assert.equal(move.score, 0);
});

test('evaluateMove does not change the grid', () => {
  const before = sig(quiet);
  CORE.evaluateMove(quiet, { r: 2, c: 2 }, { r: 2, c: 3 });
  assert.equal(sig(quiet), before);
});

test('a swap must be adjacent', () => {
  assert.equal(CORE.evaluateMove(quiet, { r: 0, c: 0 }, { r: 0, c: 2 }), null);
});

test('enumerateMoves returns only adjacent swaps', () => {
  const grid = g([
    'red orange red blue yellow',
    'green red blue yellow orange',
    'blue yellow orange green red',
    'yellow blue green red orange',
    'orange green yellow orange blue'
  ]);
  const moves = CORE.enumerateMoves(grid);
  assert.ok(moves.length > 0);
  for (const m of moves) {
    const d = Math.abs(m.a.r - m.b.r) + Math.abs(m.a.c - m.b.c);
    assert.equal(d, 1, 'move is not adjacent: ' + JSON.stringify(m));
  }
  for (let i = 1; i < moves.length; i++) {
    assert.ok(moves[i - 1].score >= moves[i].score, 'moves are not sorted by score');
  }
  assert.deepEqual(CORE.bestMove(grid), moves[0]);
});

console.log('special combos');

const bombGrid = g([
  'B V:red green blue yellow',
  'orange green blue yellow red',
  'green blue yellow red orange',
  'blue yellow red orange green',
  'yellow red orange green blue'
]);

test('colour bomb + striped candy is a high value combo', () => {
  const combo = CORE.evaluateMove(bombGrid, { r: 0, c: 0 }, { r: 0, c: 1 });
  assert.equal(combo.valid, true);
  assert.equal(combo.kind, 'color bomb + vstripe');
  assert.equal(combo.score, CORE.SCORE.bombSpecial);

  const plain = CORE.evaluateMove(quiet, { r: 0, c: 0 }, { r: 1, c: 0 });
  assert.ok(combo.score > (plain ? plain.score : 0), 'combo must beat a plain match');
});

test('two special candies combine with no match', () => {
  const grid = g([
    'V:red H:blue green yellow orange',
    'green blue yellow orange red',
    'blue yellow orange red green',
    'yellow orange red green blue',
    'orange red green blue yellow'
  ]);
  const combo = CORE.evaluateMove(grid, { r: 0, c: 0 }, { r: 0, c: 1 });
  assert.equal(combo.valid, true, 'a special + special swap is always legal');
  assert.equal(combo.kind, 'striped + striped');
  assert.equal(combo.score, CORE.SCORE.stripedStriped);
});

test('striped + wrapped and wrapped + wrapped are found', () => {
  const base = [
    'X X green yellow orange',
    'green blue yellow orange red',
    'blue yellow orange red green',
    'yellow orange red green blue',
    'orange red green blue yellow'
  ];
  const sw = g(base.map((row) => row.replace('X X', 'H:red W:blue')));
  const ww = g(base.map((row) => row.replace('X X', 'W:red W:blue')));
  const a = CORE.evaluateMove(sw, { r: 0, c: 0 }, { r: 0, c: 1 });
  const b = CORE.evaluateMove(ww, { r: 0, c: 0 }, { r: 0, c: 1 });
  assert.equal(a.kind, 'striped + wrapped');
  assert.equal(a.score, CORE.SCORE.stripedWrapped);
  assert.equal(b.kind, 'wrapped + wrapped');
  assert.equal(b.score, CORE.SCORE.wrappedWrapped);
});

test('combo scores keep a sane order', () => {
  const S = CORE.SCORE;
  assert.ok(S.bombBomb > S.bombSpecial);
  assert.ok(S.bombSpecial > S.wrappedWrapped);
  assert.ok(S.wrappedWrapped > S.stripedWrapped);
  assert.ok(S.stripedWrapped > S.stripedStriped);
  assert.ok(S.stripedStriped > S.bombCandy);
});

test('a special candy in the clear adds its activation value', () => {
  const plain = g([
    'red orange red blue yellow',
    'green red blue yellow orange',
    'blue yellow orange green red',
    'yellow blue green red orange',
    'orange green yellow orange blue'
  ]);
  const striped = CORE.cloneGrid(plain);
  striped[0][2] = CORE.cell('red', { special: 'vstripe' }); // inside the 3-match
  const a = CORE.evaluateMove(plain, { r: 0, c: 1 }, { r: 1, c: 1 });
  const b = CORE.evaluateMove(striped, { r: 0, c: 1 }, { r: 1, c: 1 });
  assert.ok(a.valid && b.valid);
  assert.ok(b.score >= a.score + 220, 'a lit striped candy must score more: ' + a.score + ' -> ' + b.score);
});

test('colour bomb + candy clears the whole colour', () => {
  const grid = g([
    'B green blue yellow red',
    'orange green blue yellow red',
    'green blue yellow red orange',
    'blue yellow red orange green',
    'yellow red orange green blue'
  ]);
  const move = CORE.evaluateMove(grid, { r: 0, c: 0 }, { r: 1, c: 0 });
  assert.equal(move.valid, true);
  assert.equal(move.kind, 'color bomb + candy');
  assert.ok(move.score >= CORE.SCORE.bombCandy);
});

test('two colour bombs score the most', () => {
  const grid = g([
    'B B green blue yellow',
    'orange green blue yellow red',
    'green blue yellow red orange',
    'blue yellow red orange green',
    'yellow red orange green blue'
  ]);
  const combo = CORE.evaluateMove(grid, { r: 0, c: 0 }, { r: 0, c: 1 });
  assert.equal(combo.kind, 'color bomb + color bomb');
  assert.equal(combo.score, CORE.SCORE.bombBomb);
});

test('blockers add score when cleared', () => {
  const plain = g([
    'red orange red blue yellow',
    'green red blue yellow orange',
    'blue yellow orange green red',
    'yellow blue green red orange',
    'orange green yellow orange blue'
  ]);
  const withJelly = g([
    'red orange J:red blue yellow',
    'green J:red blue yellow orange',
    'blue yellow orange green red',
    'yellow blue green red orange',
    'orange green yellow orange blue'
  ]);
  const a = CORE.evaluateMove(plain, { r: 0, c: 1 }, { r: 1, c: 1 });
  const b = CORE.evaluateMove(withJelly, { r: 0, c: 1 }, { r: 1, c: 1 });
  assert.ok(b.score > a.score, 'jelly cells should add score');
  assert.ok(b.blockers >= 1);
});

console.log('board safety checks');

test('accepts a normal board', () => {
  const check = CORE.validateBoard(quiet);
  assert.equal(check.ok, true);
  assert.equal(check.rows, 5);
  assert.equal(check.cols, 5);
});

test('rejects a grid that is too small', () => {
  const small = g(['red green blue', 'green blue red', 'blue red green']);
  const check = CORE.validateBoard(small);
  assert.equal(check.ok, false);
  assert.match(check.reasons.join(' '), /too small/);
});

test('rejects a board with too many unread cells', () => {
  const grid = CORE.mkGrid(['red orange green blue yellow']).map((row) =>
    row.map((c) => (c.color === 'red' ? c : CORE.cell(null, { unknown: true })))
  );
  const check = CORE.validateBoard(grid);
  assert.equal(check.ok, false);
  assert.match(check.reasons.join(' '), /unread/);
});

test('rejects a board with no candy', () => {
  const grid = CORE.mkGrid([
    '. . . . .',
    '. . . . .',
    '. . . . .',
    '. . . . .',
    '. . . . .'
  ]);
  const check = CORE.validateBoard(grid);
  assert.equal(check.ok, false);
  assert.match(check.reasons.join(' '), /no candy/);
});

test('a board with no legal move is detected', () => {
  // A Latin square has no match and no swap can make three in a row.
  assert.equal(CORE.hasAnyMove(quiet), false);
  assert.equal(CORE.bestMove(quiet), null);
});

test('signature is stable and changes with the board', () => {
  assert.equal(sig(quiet), sig(CORE.cloneGrid(quiet)));
  const other = CORE.cloneGrid(quiet);
  other[2][2] = CORE.cell('red');
  assert.notEqual(sig(other), sig(quiet));
});

console.log('');
if (failures.length) {
  console.log(pass + ' passed, ' + failures.length + ' failed');
  process.exit(1);
}
console.log(pass + ' passed, 0 failed');

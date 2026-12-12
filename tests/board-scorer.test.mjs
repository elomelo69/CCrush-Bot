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

console.log('move plan');

// A board with one ready move: swap (0,2) with (1,2) makes red red red.
const planBoard = g([
  'red red orange green blue',
  'orange green red blue yellow',
  'green blue yellow orange purple',
  'blue yellow orange purple green',
  'yellow orange purple green red'
]);

// The same board with jelly under the match and icing next to it.
const planBoardBlocked = g([
  'J:red J:red orange green blue',
  'I green red blue yellow',
  'green blue yellow orange purple',
  'blue yellow orange purple green',
  'yellow orange purple green red'
]);

test('counts blocked cells', () => {
  assert.equal(CORE.countBlockers(quiet), 0);
  assert.equal(CORE.countBlockers(planBoardBlocked), 3);
});

test('simulateMove clears jelly and damages icing next to a clear', () => {
  const before = CORE.countBlockers(planBoardBlocked);
  const after = CORE.simulateMove(planBoardBlocked, { a: { r: 0, c: 2 }, b: { r: 1, c: 2 } }, CORE.makeRng(1));
  assert.equal(after.length, 5);
  assert.equal(after[0].length, 5);
  assert.ok(CORE.countBlockers(after) < before, 'the move should clear blocked cells');
  assert.equal(CORE.countBlockers(after), 0);
});

test('simulateMove refills every empty cell', () => {
  const after = CORE.simulateMove(planBoard, { a: { r: 0, c: 2 }, b: { r: 1, c: 2 } }, CORE.makeRng(3));
  after.forEach((row) => row.forEach((c) => {
    assert.ok(c.color || c.special === 'bomb', 'every cell needs a candy after the refill');
  }));
});

test('simulateMove without a match keeps the same candies', () => {
  const after = CORE.simulateMove(planBoard, { a: { r: 4, c: 0 }, b: { r: 4, c: 1 } }, CORE.makeRng(1));
  // Only the two swapped candies move; no clear and no refill happens.
  assert.equal(after[4][0].color, 'orange');
  assert.equal(after[4][1].color, 'yellow');
  assert.equal(after[0][0].color, 'red');
});

test('planMoves lists the next moves and a rough move count', () => {
  const plan = CORE.planMoves(planBoardBlocked, { plies: 4 });
  assert.ok(plan.moves.length >= 1);
  assert.equal(plan.moves.length, plan.plies);
  assert.equal(plan.moves[0].a.r, 0);
  assert.equal(plan.moves[0].a.c, 2);
  assert.equal(plan.blockersLeft, 3);
  assert.ok(plan.blockersClearedPerMove > 0);
  assert.ok(plan.estimate >= 1 && plan.estimate <= 10, 'estimate should be a small number, got ' + plan.estimate);
  assert.equal(plan.rough, true);
});

test('planMoves gives no goal count when no blockers are left', () => {
  const plan = CORE.planMoves(planBoard, { plies: 2 });
  assert.equal(plan.blockersLeft, 0);
  assert.equal(plan.estimate, null);
});

test('a colour bomb move is used up in the plan', () => {
  const grid = g([
    'B red orange green blue',
    'orange green red blue yellow',
    'green blue yellow orange purple',
    'blue yellow orange purple green',
    'yellow orange purple green red'
  ]);
  // The first move is the colour bomb, and it is used up by the swap.
  const after = CORE.simulateMove(grid, { a: { r: 0, c: 0 }, b: { r: 0, c: 1 } }, CORE.makeRng(2));
  let bombs = 0;
  after.forEach((row) => row.forEach((c) => { if (c.special === 'bomb') bombs++; }));
  assert.equal(bombs, 0, 'the colour bomb is still on the board after its move');

  // No bomb is left, so a colour bomb move cannot appear twice.
  const plan = CORE.planMoves(grid, { plies: 5 });
  const bombMoves = plan.moves.filter((m) => /bomb/i.test(m.kind));
  assert.equal(bombMoves.length, 1, 'the plan played the colour bomb ' + bombMoves.length + ' times');
});

test('hueStep handles the wrap at 0 and 360', () => {
  assert.equal(CORE.hueStep(350, 10), 20);
  assert.equal(CORE.hueStep(10, 350), -20);
  assert.equal(CORE.hueStep(0, 180), 180);
});

test('a level tint keeps the colour names apart', () => {
  // Every candy shifted 18 degrees to the cold side, as a night level does.
  const tinted = CORE.COLORS.map((name) => CORE.normHue(CORE.HUE_REF[name] + 18));
  const palette = CORE.buildPalette(tinted);
  assert.equal(palette.length, 6);
  CORE.COLORS.forEach((name) => {
    const hue = CORE.normHue(CORE.HUE_REF[name] + 18);
    assert.equal(CORE.pickColor(hue, palette), name, 'a tinted ' + name + ' was named wrong');
  });
});

test('an untilted board names every colour right', () => {
  const palette = CORE.buildPalette(CORE.COLORS.map((n) => CORE.HUE_REF[n]));
  CORE.COLORS.forEach((name) => {
    assert.equal(CORE.pickColor(CORE.HUE_REF[name] + 3, palette), name);
  });
});

test('planMoves is the same on every run for one seed', () => {
  const a = CORE.planMoves(planBoard, { plies: 3, seed: 99 });
  const b = CORE.planMoves(planBoard, { plies: 3, seed: 99 });
  assert.deepEqual(a, b);
});

console.log('universal board model');

// A swap that makes red red red in row 0. (0,2) is swapped with (1,2).
const swapBoard = g([
  'red red orange green blue',
  'orange green red blue yellow',
  'green blue yellow orange purple',
  'blue yellow orange purple green',
  'yellow orange purple green red'
]);

// The same board with a chocolate tile under (0,0).
const chocoBoard = g([
  'red red orange green blue',
  'C green red blue yellow',
  'green blue yellow orange purple',
  'blue yellow orange purple green',
  'yellow orange purple green red'
]);

test('void cells are not playable and take no swap', () => {
  const grid = g([
    'red red orange V blue',
    'orange green red V yellow',
    'green blue yellow V purple',
    'blue yellow orange V green',
    'yellow orange purple V red'
  ]);
  assert.equal(CORE.isVoid(grid[0][3]), true);
  assert.equal(CORE.isSwappable(grid[2][3]), false);
  assert.equal(CORE.evaluateMove(grid, { r: 2, c: 2 }, { r: 2, c: 3 }), null);
  const goals = CORE.boardGoals(grid);
  assert.equal(goals.void, 5);
  assert.equal(goals.playable, 20);
});

test('gravity does not drop candies through a void cell', () => {
  const grid = g([
    'red . . . .',
    'orange . . . .',
    'V . . . .',
    '. . . . .',
    '. . . . .'
  ]);
  CORE.gravity(grid);
  // red and orange stop above the hole in row 2.
  assert.equal(grid[0][0].color, 'red');
  assert.equal(grid[1][0].color, 'orange');
  assert.equal(grid[2][0].void, true);
});

test('a fence stops a swap that would otherwise be legal', () => {
  const free = CORE.evaluateMove(swapBoard, { r: 0, c: 2 }, { r: 1, c: 2 });
  assert.ok(free && free.valid);
  const fenced = CORE.cloneGrid(swapBoard);
  CORE.setBars(fenced, [{ r: 0, c: 2, dir: 'down' }]);
  assert.equal(CORE.barred(fenced, { r: 0, c: 2 }, { r: 1, c: 2 }), true);
  assert.equal(CORE.evaluateMove(fenced, { r: 0, c: 2 }, { r: 1, c: 2 }), null);
  // The same fence also stops the swap from the other side.
  assert.equal(CORE.evaluateMove(fenced, { r: 1, c: 2 }, { r: 0, c: 2 }), null);
});

test('a locked candy does not match and cannot be swapped', () => {
  const grid = g([
    'F:red red red green blue',
    'orange green blue yellow purple',
    'green blue yellow orange red',
    'blue yellow orange purple green',
    'yellow orange purple green red'
  ]);
  assert.equal(CORE.isLocked(grid[0][0]), true);
  assert.equal(CORE.isSwappable(grid[0][0]), false);
  assert.equal(CORE.findMatches(grid).some((m) => m.color === 'red' && m.cells.some((rc) => rc[1] === 0)), false);
});

test('an ingredient drops with gravity and pays when it reaches the bottom', () => {
  const grid = g([
    'G red orange green blue',
    'red green blue yellow purple',
    'orange red green blue yellow',
    'blue yellow orange red green',
    'yellow red orange green red'
  ]);
  const goals = CORE.boardGoals(grid);
  assert.equal(goals.ingredient, 1);
  assert.equal(CORE.isSwappable(grid[0][0]), false);
  // A clear under the ingredient lets it fall, so it is worth a lot.
  assert.ok(CORE.SCORE.drop > CORE.BLOCKER_SCORE.jelly);
});

test('chocolate next to a clear is flagged as urgent', () => {
  const plain = CORE.evaluateMove(swapBoard, { r: 0, c: 2 }, { r: 1, c: 2 });
  const withChoco = CORE.evaluateMove(chocoBoard, { r: 0, c: 2 }, { r: 1, c: 2 });
  assert.ok(withChoco && withChoco.valid);
  assert.equal(withChoco.hazard, true, 'the chocolate next to the clear was not flagged');
  assert.ok(withChoco.score > plain.score);
  assert.ok(CORE.BLOCKER_SCORE.chocolate > CORE.BLOCKER_SCORE.jelly);
});

// A 7 wide board with jelly, frosting, chocolate, a lock and a void cutout.
const level53 = g([
  'J:red orange green blue yellow purple red',
  'orange J:red green blue yellow purple red',
  'green blue J:red orange purple red yellow',
  'blue yellow I orange green red purple',
  'yellow purple I green red blue orange',
  'F:red red blue yellow orange green blue',
  'red green purple orange blue yellow green'
]);

test('a 7 wide multi-blocker board gives goals and a plan', () => {
  const goals = CORE.boardGoals(level53);
  assert.equal(goals.rows, 7);
  assert.equal(goals.cols, 7);
  assert.equal(goals.jelly, 3);
  assert.equal(goals.immobile, 2);
  assert.equal(goals.locked, 1);
  assert.ok(/jelly/.test(CORE.goalSummary(goals)));

  const plan = CORE.planMoves(level53, { plies: 4 });
  assert.equal(plan.plies, plan.moves.length);
  assert.ok(plan.blockersLeft >= 6);
});

test('the level 53 board is treated like any other shape', () => {
  // Nothing in the core may depend on a fixed width or height.
  [level53, swapBoard].forEach((grid) => {
    const goals = CORE.boardGoals(grid);
    assert.equal(goals.rows, grid.length);
    assert.equal(goals.cols, grid[0].length);
    assert.ok(Array.isArray(CORE.enumerateMoves(grid)));
  });
});

test('pace compares the estimate with the moves left', () => {
  assert.equal(CORE.paceOf({ estimate: 5 }, null), 'unknown');
  assert.equal(CORE.paceOf({ estimate: 5 }, 20), 'safe');
  assert.equal(CORE.paceOf({ estimate: 8 }, 10), 'tight');
  assert.equal(CORE.paceOf({ estimate: 14 }, 10), 'short');
});

console.log('special rules and HUD');

test('a 2x2 square of one colour creates a fish', () => {
  const grid = g([
    'orange green blue yellow purple',
    'green blue yellow purple orange',
    'blue yellow red red green',
    'yellow purple red red blue',
    'purple orange green blue yellow'
  ]);
  const groups = CORE.findMatches(grid);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].shape, 'square');
  assert.equal(groups[0].creates, 'fish');
  assert.equal(groups[0].size, 4);
});

test('a horizontal 4 in a row creates a vertical striped candy', () => {
  const grid = g([
    'red red red red yellow',
    'orange green blue yellow purple',
    'green blue yellow purple orange',
    'blue yellow purple orange green',
    'yellow purple orange green blue'
  ]);
  const groups = CORE.findMatches(grid);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].creates, 'striped');
  assert.equal(groups[0].striped, 'vstripe');
});

test('fish combines with striped, wrapped and bomb', () => {
  const grid = g([
    'S:red H:blue orange green yellow',
    'V:red W:blue purple yellow green',
    'orange purple green yellow blue',
    'green yellow blue purple orange',
    'yellow blue purple orange green'
  ]);
  const a = CORE.evaluateMove(grid, { r: 0, c: 0 }, { r: 0, c: 1 });
  assert.equal(a.kind, 'fish + striped');
  assert.ok(CORE.SCORE.fishFish > CORE.SCORE.stripedStriped);
  assert.ok(CORE.SCORE.bombFish > CORE.SCORE.wrappedWrapped);
  const two = g([
    'S:red S:red orange green yellow',
    'orange green blue yellow purple',
    'green blue yellow purple orange',
    'blue yellow purple orange green',
    'yellow purple orange green blue'
  ]);
  const b = CORE.evaluateMove(two, { r: 0, c: 0 }, { r: 0, c: 1 });
  assert.equal(b.kind, 'fish + fish');
  assert.ok(CORE.SCORE.stripedFish > CORE.SCORE.stripedWrapped * 0.7);
});

test('every digit of the built-in font reads back', () => {
  Object.keys(CORE.FONT).forEach((digit) => {
    const hit = CORE.matchDigit(CORE.FONT[digit]);
    assert.ok(hit, 'digit ' + digit + ' did not match');
    assert.equal(hit.digit, digit);
  });
});

test('a two digit number reads as one value', () => {
  assert.equal(CORE.readNumber([CORE.FONT['2'], CORE.FONT['1']]), 21);
  assert.equal(CORE.readNumber([CORE.FONT['0']]), 0);
  assert.equal(CORE.readNumber([CORE.FONT['9'], CORE.FONT['9']]), 99);
});

test('a blurry glyph still matches', () => {
  const blurry = CORE.FONT['8'].slice();
  blurry[0] = '01111';
  const hit = CORE.matchDigit(blurry);
  assert.ok(hit);
  assert.equal(hit.digit, '8');
});

test('a tight level pushes a useless match down the list', () => {
  const loose = CORE.rankMoves(planBoardBlocked, { movesLeft: null });
  const tight = CORE.rankMoves(planBoardBlocked, { movesLeft: 2 });
  assert.equal(tight.length, loose.length);
  // Only 3 goal cells against 2 moves, so urgency is on and the jelly move leads.
  assert.equal(tight[0].blockers >= 1 || tight[0].unlocked > 0, true);
  assert.ok(tight[0].score >= loose[0].score - 220);
});

console.log('lookahead search');

const comboBoard = g([
  'B H:red orange green yellow blue',
  'red green blue yellow purple red',
  'orange blue green red yellow purple',
  'green yellow purple blue orange red',
  'blue red yellow purple green orange',
  'yellow purple orange red blue green'
]);

test('the search returns ranked moves with a goal delta', () => {
  const res = CORE.searchMoves(level53, { beam: 5, samples: 4 });
  assert.ok(res.length >= 1);
  assert.ok(res.length <= 5);
  res.forEach((r) => {
    assert.ok(r.move && r.move.a && r.move.b);
    assert.equal(typeof r.expected, 'number');
    assert.equal(typeof r.goalDelta, 'number');
    assert.ok(r.samples >= 1);
  });
});

test('a bomb and a striped candy next to each other come first', () => {
  const res = CORE.searchMoves(comboBoard, { beam: 6, samples: 4 });
  assert.ok(res.length >= 1);
  assert.match(res[0].move.kind, /color bomb/);
});

test('the search is deterministic for the same board', () => {
  const a = CORE.searchMoves(level53, { beam: 4, samples: 3 });
  const b = CORE.searchMoves(level53, { beam: 4, samples: 3 });
  assert.equal(a.length, b.length);
  a.forEach((r, i) => {
    assert.equal(r.expected, b[i].expected);
    assert.equal(r.move.a.r, b[i].move.a.r);
    assert.equal(r.move.a.c, b[i].move.a.c);
  });
});

test('the search stops inside its time budget', () => {
  const start = Date.now();
  const res = CORE.searchMoves(level53, { beam: 8, samples: 12, budgetMs: 1 });
  const ms = Date.now() - start;
  assert.ok(res.length >= 1, 'a budget search still returns the first move');
  assert.ok(ms < 1500, 'the budget was not respected: ' + ms + 'ms');
});

test('the search is fast enough for the panel', () => {
  const start = Date.now();
  CORE.searchMoves(level53, { beam: 6, samples: 6 });
  const ms = Date.now() - start;
  console.log('       (6 beam x 6 samples on a 7x7 board: ' + ms + 'ms)');
  assert.ok(ms < 3000, 'the search is too slow: ' + ms + 'ms');
});

console.log('');
if (failures.length) {
  console.log(pass + ' passed, ' + failures.length + ' failed');
  process.exit(1);
}
console.log(pass + ' passed, 0 failed');

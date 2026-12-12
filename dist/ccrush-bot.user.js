// ==UserScript==
// @name         ccrush bot
// @namespace    https://github.com/elomelo69/CCrush-Bot
// @version      1.6.0
// @description  Learn-first Candy Crush Saga bot for Facebook. Learn the board, preview the best move, then execute safely.
// @author       elomelo69
// @homepageURL  https://github.com/elomelo69/CCrush-Bot
// @supportURL   https://github.com/elomelo69/CCrush-Bot/issues
// @updateURL    https://raw.githubusercontent.com/elomelo69/CCrush-Bot/main/dist/ccrush-bot.meta.js
// @downloadURL  https://raw.githubusercontent.com/elomelo69/CCrush-Bot/main/dist/ccrush-bot.user.js
// @match        *://*.facebook.com/*
// @match        *://facebook.com/*
// @match        *://*.king.com/*
// @match        *://*.candycrush.com/*
// @match        *://*.candycrushsaga.com/*
// @match        *://*.candycrushsodasaga.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==
// Build: 1.6.0 on 2026-12-12 05:21:54 UTC (sha256:9eb4c2a3d9a0ed8f)


'use strict';

/* ccrush bot - learn first, then execute.
 *
 * Two phases:
 *   1. Learn  - read the board from the game canvas, rebuild the grid, score
 *               every legal swap, show the best move in a small preview.
 *   2. Execute - swap one candy with a real pointer drag, wait for the board
 *               to settle, learn again, and repeat. Stops on any bad state.
 *
 * The board logic in the "pure core" block below has no DOM dependency and is
 * exported when the file runs under Node (see tests/board-scorer.test.mjs).
 */
(function () {
  // ---------------------------------------------------------------------
  // Pure core: no DOM, no timers. Unit tested.
  // ---------------------------------------------------------------------

  var COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'];

  // Reference hues (degrees) used to name a colour cluster.
  var HUE_REF = { red: 355, orange: 25, yellow: 52, green: 110, blue: 215, purple: 285 };

  var SCORE = {
    match: 60,        // base for any swap that clears something
    perCell: 45,      // each cleared candy
    blocker: 90,      // each cleared blocker (jelly, icing, chocolate, licorice)
    groupExtra: 40,   // each extra match group in the same swap
    striped: 140,     // creates a striped candy
    wrapped: 240,     // creates a wrapped candy
    bomb: 420,        // creates a colour bomb
    specialClear: 80, // clears an existing special candy
    bombCandy: 900,   // colour bomb + normal candy
    bombSpecial: 2600,// colour bomb + striped or wrapped
    bombBomb: 6000,    // colour bomb + colour bomb
    stripedStriped: 1200, // striped + striped, a cross clear
    stripedWrapped: 1900, // striped + wrapped, three rows and three columns
    wrappedWrapped: 2300, // wrapped + wrapped, a wide double blast
    unlock: 200,      // a locked candy of the cleared colour
    drop: 380,        // an ingredient that reaches the bottom row
    lowRow: 12,       // pays for a clear in the lower half of the board
    fish: 300,        // creates a Swedish Fish (2x2 square)
    fishHit: 160,     // each goal tile a fish swims to
    bombFish: 2400,
    stripedFish: 1500,
    wrappedFish: 1700,
    fishFish: 1400
  };

  // A 5x7 bitmap of each digit, used to read the moves counter and the goal
  // numbers on the HUD. '1' is ink.
  var FONT = {
    '0': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
    '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
    '3': ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
    '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
    '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
    '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
    '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
    '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
    '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100']
  };

  // Compare a sampled 5x7 mask with the font. `bits` is 7 strings of 5 '0'/'1'.
  function matchDigit(bits) {
    var best = null, bestD = Infinity;
    Object.keys(FONT).forEach(function (digit) {
      var d = 0;
      for (var r = 0; r < 7; r++) {
        for (var c = 0; c < 5; c++) {
          if (bits[r][c] !== FONT[digit][r][c]) d++;
        }
      }
      if (d < bestD) { bestD = d; best = digit; }
    });
    return bestD <= 9 ? { digit: best, distance: bestD } : null;
  }

  // Read a number from a block of square cells: `cols` glyphs, each a 7x5
  // mask. Returns null when a glyph does not match any digit.
  function readNumber(masks) {
    var text = '';
    for (var i = 0; i < masks.length; i++) {
      var hit = matchDigit(masks[i]);
      if (!hit) return null;
      text += hit.digit;
    }
    return text === '' ? null : Number(text);
  };

  // What each blocker is worth when a move clears it. A spreading hazard goes
  // first, because it multiplies on the next turn.
  var BLOCKER_SCORE = {
    chocolate: 340,
    icing: 130,
    frosting: 130,
    licorice: 150,
    jelly: 90
  };

  // A special candy that takes part in a clear lights up and clears more.
  function activationValue(special) {
    if (special === 'hstripe' || special === 'vstripe') return 220;
    if (special === 'wrapped') return 320;
    if (special === 'fish') return SCORE.fishHit;
    return 0;
  }

  function normHue(h) {
    var x = h % 360;
    return x < 0 ? x + 360 : x;
  }

  function hueDist(a, b) {
    if (a == null || b == null) return 180;
    var d = Math.abs(normHue(a) - normHue(b)) % 360;
    return d > 180 ? 360 - d : d;
  }

  function nearestColor(hue) {
    var best = COLORS[0], bestD = 999;
    for (var i = 0; i < COLORS.length; i++) {
      var d = hueDist(hue, HUE_REF[COLORS[i]]);
      if (d < bestD) { bestD = d; best = COLORS[i]; }
    }
    return best;
  }

  function cell(color, opts) {
    var o = opts || {};
    return {
      color: color || null,
      special: o.special || 'none',
      blocker: o.blocker || 'none',
      void: !!o.void,
      lock: !!o.lock,
      ingredient: !!o.ingredient,
      unknown: !!o.unknown,
      hue: o.hue == null ? null : o.hue,
      bars: o.bars || null
    };
  }

  // Every blocker in the game fits one of these four jobs.
  var BLOCKER_KIND = {
    jelly: 'underlay',     // playable cell with jelly underneath
    icing: 'immobile',     // frosting, meringue, waffle, toffee, honey
    frosting: 'immobile',
    licorice: 'mobile',    // licorice swirl, drops with gravity
    chocolate: 'hazard'    // spreads every turn if it is not hit
  };

  function blockerKind(c) { return (c && c.blocker && BLOCKER_KIND[c.blocker]) || null; }
  function isUnderlay(c) { return blockerKind(c) === 'underlay'; }
  function isImmobile(c) { return blockerKind(c) === 'immobile'; }
  function isMobile(c) { return blockerKind(c) === 'mobile'; }
  function isHazard(c) { return blockerKind(c) === 'hazard'; }
  function isLocked(c) { return !!(c && c.lock); }
  function isIngredient(c) { return !!(c && c.ingredient); }
  function isVoid(c) { return !!(c && c.void); }

  // A candy can be dragged only when it sits on a real cell, is not held by a
  // lock, and has a colour or is a colour bomb.
  function isSwappable(c) {
    return !!c && !c.void && !c.lock && !c.ingredient && !isImmobile(c) && !isHazard(c)
      && (!!c.color || c.special === 'bomb');
  }

  // A candy takes part in a match only when it is free on a real cell.
  function matchable(c) { return !!c && !!c.color && !c.void && !c.lock && !c.ingredient; }

  function isCandy(c) { return !!(c && c.color); }

  // A fence between two cells stops the swap: the bar is stored on the upper
  // or the left cell of the pair.
  function barred(grid, a, b) {
    if (!inBounds(grid, a) || !inBounds(grid, b)) return true;
    var pr = Math.min(a.r, b.r), pc = Math.min(a.c, b.c);
    var C = grid[pr] && grid[pr][pc];
    if (!C || !C.bars) return false;
    if (a.r === b.r) return !!C.bars.right;
    if (a.c === b.c) return !!C.bars.down;
    return false;
  }

  function cloneGrid(grid) {
    return grid.map(function (row) {
      return row.map(function (c) {
        return {
          color: c.color, special: c.special, blocker: c.blocker, void: c.void,
          lock: c.lock, ingredient: c.ingredient, unknown: c.unknown, hue: c.hue,
          bars: c.bars ? { right: !!c.bars.right, down: !!c.bars.down } : null
        };
      });
    });
  }

  // Build a grid from shorthand tokens (used by tests and by the manual grid).
  //   'red'  normal candy       'H:red' horizontal striped
  //   'V:red' vertical striped  'W:red' wrapped
  //   'B'    colour bomb        'J:red' jelly under a red candy
  //   'F:red' locked red candy  'G' ingredient    'V' void cell
  //   '.'    empty              'I' icing   'C' chocolate   'L' licorice
  function mkGrid(spec) {
    return spec.map(function (line) {
      return line.trim().split(/\s+/).map(function (token) {
        if (token === '.' || token === '_') return cell(null);
        if (token === 'V') return cell(null, { void: true });
        if (token === 'I') return cell(null, { blocker: 'icing' });
        if (token === 'C') return cell(null, { blocker: 'chocolate' });
        if (token === 'L') return cell(null, { blocker: 'licorice' });
        if (token === 'G') return cell(null, { ingredient: true });
        if (token === 'B') return cell(null, { special: 'bomb' });
        var parts = token.split(':');
        if (parts.length === 1) return cell(parts[0]);
        var kind = parts[0], color = parts[1];
        if (kind === 'H') return cell(color, { special: 'hstripe' });
        if (kind === 'V') return cell(color, { special: 'vstripe' });
        if (kind === 'W') return cell(color, { special: 'wrapped' });
        if (kind === 'J') return cell(color, { blocker: 'jelly' });
        if (kind === 'F') return cell(color, { lock: true });
        if (kind === 'S') return cell(color, { special: 'fish' });
        return cell(color);
      });
    });
  }

  // Fences (candy cane, icing bars) are stored on the upper or left cell.
  function setBars(grid, list) {
    (list || []).forEach(function (bar) {
      var c0 = grid[bar.r] && grid[bar.r][bar.c];
      if (!c0) return;
      c0.bars = c0.bars || { right: false, down: false };
      if (bar.dir === 'right' || bar.dir === 'h') c0.bars.right = true;
      if (bar.dir === 'down' || bar.dir === 'v') c0.bars.down = true;
    });
    return grid;
  }

  function findRuns(grid) {
    var rows = grid.length, cols = grid[0].length, runs = [];
    var r, c;
    for (r = 0; r < rows; r++) {
      c = 0;
      while (c < cols) {
        var start = grid[r][c];
        if (!matchable(start)) { c++; continue; }
        var e = c;
        while (e + 1 < cols && matchable(grid[r][e + 1]) && grid[r][e + 1].color === start.color) e++;
        if (e - c + 1 >= 3) {
          var hCells = [];
          for (var i = c; i <= e; i++) hCells.push([r, i]);
          runs.push({ dir: 'h', color: start.color, cells: hCells });
        }
        c = e + 1;
      }
    }
    for (c = 0; c < cols; c++) {
      r = 0;
      while (r < rows) {
        var top = grid[r][c];
        if (!matchable(top)) { r++; continue; }
        var b = r;
        while (b + 1 < rows && matchable(grid[b + 1][c]) && grid[b + 1][c].color === top.color) b++;
        if (b - r + 1 >= 3) {
          var vCells = [];
          for (var j = r; j <= b; j++) vCells.push([j, c]);
          runs.push({ dir: 'v', color: top.color, cells: vCells });
        }
        r = b + 1;
      }
    }
    return runs;
  }

  // Merge runs that share a cell into one match group, then name its shape.
  function groupRuns(runs) {
    var parent = runs.map(function (_, i) { return i; });
    function find(i) { return parent[i] === i ? i : (parent[i] = find(parent[i])); }
    function union(i, j) { var a = find(i), b = find(j); if (a !== b) parent[b] = a; }

    var owners = new Map();
    runs.forEach(function (run, i) {
      run.cells.forEach(function (rc) {
        var k = rc[0] + ',' + rc[1];
        if (owners.has(k)) {
          var j = owners.get(k);
          if (runs[j].color === run.color) union(i, j);
        } else {
          owners.set(k, i);
        }
      });
    });

    var buckets = new Map();
    runs.forEach(function (run, i) {
      var root = find(i);
      if (!buckets.has(root)) buckets.set(root, []);
      buckets.get(root).push(run);
    });
    return Array.from(buckets.values());
  }

  function makeGroup(color, runs) {
    var seen = new Set(), cells = [];
    var hasH = false, hasV = false, longest = null, maxLen = 0;
    runs.forEach(function (run) {
      if (run.dir === 'h' && run.cells.length >= 3) hasH = true;
      if (run.dir === 'v' && run.cells.length >= 3) hasV = true;
      if (run.cells.length > maxLen) { maxLen = run.cells.length; longest = run; }
      run.cells.forEach(function (rc) {
        var k = rc[0] + ',' + rc[1];
        if (seen.has(k)) return;
        seen.add(k);
        cells.push([rc[0], rc[1]]);
      });
    });

    var shape = 'line', creates = 'match', striped = null;
    if (hasH && hasV) { shape = 'wrapped'; creates = 'wrapped'; }
    else if (maxLen >= 5) { shape = 'line5'; creates = 'bomb'; }
    else if (maxLen === 4) {
      shape = 'line4';
      creates = 'striped';
      striped = longest && longest.dir === 'h' ? 'vstripe' : 'hstripe';
    }

    var at = { r: cells[0][0], c: cells[0][1] };
    if (longest) {
      var mid = longest.cells[Math.floor(longest.cells.length / 2)];
      at = { r: mid[0], c: mid[1] };
    }

    return {
      color: color,
      cells: cells,
      size: cells.length,
      shape: shape,
      creates: creates,
      striped: striped,
      at: at
    };
  }

  // A 2x2 block of one colour makes a Swedish Fish.
  function findSquares(grid, taken) {
    var rows = grid.length, cols = grid[0].length, out = [];
    for (var r = 0; r + 1 < rows; r++) {
      for (var c = 0; c + 1 < cols; c++) {
        var a = grid[r][c], b = grid[r][c + 1], d = grid[r + 1][c], e = grid[r + 1][c + 1];
        if (!matchable(a) || !matchable(b) || !matchable(d) || !matchable(e)) continue;
        if (!(a.color === b.color && a.color === d.color && a.color === e.color)) continue;
        var cells = [[r, c], [r, c + 1], [r + 1, c], [r + 1, c + 1]];
        if (taken && cells.some(function (rc) { return taken.has(rc[0] + ',' + rc[1]); })) continue;
        out.push({
          color: a.color, cells: cells, size: 4, shape: 'square',
          creates: 'fish', striped: null, at: { r: r, c: c }
        });
      }
    }
    return out;
  }

  function findMatches(grid) {
    var groups = groupRuns(findRuns(grid)).map(function (runs) {
      return makeGroup(runs[0].color, runs);
    });
    var taken = new Set();
    groups.forEach(function (g) {
      g.cells.forEach(function (rc) { taken.add(rc[0] + ',' + rc[1]); });
    });
    return groups.concat(findSquares(grid, taken));
  }

  function inBounds(grid, p) {
    return !!p && p.r >= 0 && p.c >= 0 && p.r < grid.length && p.c < grid[0].length;
  }

  function evaluateMove(grid, a, b) {
    if (!inBounds(grid, a) || !inBounds(grid, b)) return null;
    if (Math.abs(a.r - b.r) + Math.abs(a.c - b.c) !== 1) return null;
    var A = grid[a.r][a.c], B = grid[b.r][b.c];
    if (!A || !B) return null;
    // A void cell, a lock, an immobile blocker or a fence makes the swap illegal.
    if (!isSwappable(A) || !isSwappable(B)) return null;
    if (barred(grid, a, b)) return null;

    var dir = b.c - a.c === 1 ? 'right' : b.c - a.c === -1 ? 'left' : b.r - a.r === 1 ? 'down' : 'up';
    var base = { a: { r: a.r, c: a.c }, b: { r: b.r, c: b.c }, dir: dir };

    var work = cloneGrid(grid);
    work[a.r][a.c] = B;
    work[b.r][b.c] = A;

    var aBomb = A.special === 'bomb', bBomb = B.special === 'bomb';
    if (aBomb || bBomb) {
      if (aBomb && bBomb) {
        var all = 0;
        work.forEach(function (row) { row.forEach(function (c) { if (c && c.color) all++; }); });
        return merge(base, { valid: true, score: SCORE.bombBomb, clears: all + 2, blockers: 0,
          kind: 'color bomb + color bomb', creates: ['bomb'] });
      }
      var other = aBomb ? B : A;
      if (!other.color) return merge(base, { valid: false, score: 0, clears: 0, blockers: 0, kind: 'no match', creates: [] });
      if (other.special !== 'none') {
        var bombScore = other.special === 'fish' ? SCORE.bombFish : SCORE.bombSpecial;
        return merge(base, { valid: true, score: bombScore, clears: 12, blockers: 0,
          kind: 'color bomb + ' + other.special, creates: ['bomb'] });
      }
      var n = 0;
      work.forEach(function (row) { row.forEach(function (c) { if (c && c.color === other.color) n++; }); });
      return merge(base, { valid: true, score: SCORE.bombCandy + SCORE.perCell * n, clears: n + 1, blockers: 0,
        kind: 'color bomb + candy', creates: ['bomb'] });
    }

    // Two special candies combine with no match needed.
    if (A.special !== 'none' && B.special !== 'none') {
      var pair = [A.special, B.special].sort().join('+');
      var combo = null;
      if (pair === 'hstripe+hstripe' || pair === 'hstripe+vstripe' || pair === 'vstripe+vstripe') {
        combo = { score: SCORE.stripedStriped, clears: 27, kind: 'striped + striped' };
      } else if (pair === 'hstripe+wrapped' || pair === 'vstripe+wrapped') {
        combo = { score: SCORE.stripedWrapped, clears: 40, kind: 'striped + wrapped' };
      } else if (pair === 'wrapped+wrapped') {
        combo = { score: SCORE.wrappedWrapped, clears: 49, kind: 'wrapped + wrapped' };
      } else if (pair === 'fish+fish') {
        combo = { score: SCORE.fishFish, clears: 12, kind: 'fish + fish' };
      } else if (pair === 'fish+hstripe' || pair === 'fish+vstripe') {
        combo = { score: SCORE.stripedFish, clears: 18, kind: 'fish + striped' };
      } else if (pair === 'fish+wrapped') {
        combo = { score: SCORE.wrappedFish, clears: 22, kind: 'fish + wrapped' };
      }
      if (combo) {
        return merge(base, { valid: true, score: combo.score, clears: combo.clears, blockers: 0,
          kind: combo.kind, creates: [] });
      }
    }

    // Only matches that touch a swapped cell count as a move.
    var groups = findMatches(work).filter(function (g) {
      return g.cells.some(function (rc) {
        return (rc[0] === a.r && rc[1] === a.c) || (rc[0] === b.r && rc[1] === b.c);
      });
    });
    if (!groups.length) return merge(base, { valid: false, score: 0, clears: 0, blockers: 0, kind: 'no match', creates: [] });

    var cleared = new Set();
    groups.forEach(function (g) {
      g.cells.forEach(function (rc) { cleared.add(rc[0] + ',' + rc[1]); });
    });

    var blockers = 0, specials = 0, activation = 0, blockerValue = 0, unlocked = 0, dropped = 0;
    var hazardHit = false, low = 0;
    cleared.forEach(function (k) {
      var p = k.split(',').map(Number);
      var c = work[p[0]][p[1]];
      if (c.blocker && c.blocker !== 'none') {
        blockers++;
        blockerValue += BLOCKER_SCORE[c.blocker] || SCORE.blocker;
        if (c.blocker === 'chocolate') hazardHit = true;
      }
      if (c.special && c.special !== 'none') {
        specials++;
        activation += activationValue(c.special);
      }
      if (p[0] >= work.length / 2) low++;
    });

    // A clear next to a lock of the same colour opens the lock. A clear under
    // an ingredient lets it fall closer to the exit.
    var clearColor = groups[0] ? groups[0].color : (A.color || B.color);
    cleared.forEach(function (k) {
      var p = k.split(',').map(Number);
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
        var nr = p[0] + d[0], nc = p[1] + d[1];
        if (!inBounds(work, { r: nr, c: nc })) return;
        var n = work[nr][nc];
        if (n && n.lock && n.color === clearColor) unlocked++;
        if (n && n.ingredient && nr === work.length - 1) dropped++;
        if (n && isHazard(n)) hazardHit = true;
      });
    });

    var score = SCORE.match + SCORE.perCell * cleared.size + blockerValue
      + SCORE.specialClear * specials + activation + SCORE.groupExtra * (groups.length - 1)
      + SCORE.unlock * unlocked + SCORE.drop * dropped + SCORE.lowRow * low;
    if (hazardHit) score += 120;

    var creates = groups.map(function (g) {
      if (g.creates === 'striped') score += SCORE.striped;
      else if (g.creates === 'wrapped') score += SCORE.wrapped;
      else if (g.creates === 'bomb') score += SCORE.bomb;
      else if (g.creates === 'fish') score += SCORE.fish;
      return g.creates;
    });

    var kind = groups.map(function (g) {
      return g.creates === 'match' ? 'match ' + g.size : g.creates;
    }).join(' + ');

    return merge(base, {
      valid: true,
      score: Math.round(score),
      clears: cleared.size,
      blockers: blockers,
      kind: kind,
      creates: creates,
      unlocked: unlocked,
      dropped: dropped,
      hazard: hazardHit,
      groups: groups.length
    });
  }

  function merge(base, extra) {
    return Object.assign({}, base, extra);
  }

  function enumerateMoves(grid) {
    var rows = grid.length, cols = grid[0].length, out = [];
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        if (c + 1 < cols) {
          var m1 = evaluateMove(grid, { r: r, c: c }, { r: r, c: c + 1 });
          if (m1 && m1.valid) out.push(m1);
        }
        if (r + 1 < rows) {
          var m2 = evaluateMove(grid, { r: r, c: c }, { r: r + 1, c: c });
          if (m2 && m2.valid) out.push(m2);
        }
      }
    }
    out.sort(function (x, y) { return y.score - x.score || y.clears - x.clears; });
    return out;
  }

  function bestMove(grid) {
    var moves = enumerateMoves(grid);
    return moves.length ? moves[0] : null;
  }

  function hasAnyMove(grid) {
    return enumerateMoves(grid).length > 0;
  }

  // Rank moves for a level with a limited number of moves. When the goals
  // outpace the moves, a swap that clears nothing and opens nothing is worth
  // less, because every move costs one from the counter.
  function rankMoves(grid, opts) {
    var o = opts || {};
    var moves = enumerateMoves(grid);
    if (o.movesLeft == null) return moves;
    var goals = boardGoals(grid);
    if (!goals.total || goals.total / Math.max(1, o.movesLeft) <= 1.5) return moves;
    var scored = moves.map(function (m) {
      var useful = !!(m.hazard || m.unlocked || m.dropped || m.blockers
        || (m.creates && m.creates.length));
      return { move: m, weight: m.score + (useful ? 120 : -220) };
    });
    scored.sort(function (x, y) { return y.weight - x.weight || y.move.clears - x.move.clears; });
    return scored.map(function (x) { return x.move; });
  }

  function boardSignature(grid) {
    return grid.map(function (row) {
      return row.map(function (c) {
        if (!c) return '.';
        if (c.special === 'bomb') return '*';
        if (!c.color) return c.blocker && c.blocker !== 'none' ? '#' : '.';
        var t = { none: '', hstripe: 'h', vstripe: 'v', wrapped: 'w' }[c.special] || '';
        return c.color[0] + t;
      }).join('');
    }).join('/');
  }

  function validateBoard(grid, opts) {
    var o = opts || {};
    var reasons = [];
    if (!Array.isArray(grid) || !grid.length || !Array.isArray(grid[0])) {
      return { ok: false, reasons: ['no grid read'], rows: 0, cols: 0, unknown: 0, candy: 0 };
    }
    var rows = grid.length, cols = grid[0].length;
    if (rows < 5 || cols < 5) reasons.push('grid too small: ' + rows + 'x' + cols);

    var total = 0, unknown = 0, candy = 0;
    grid.forEach(function (row) {
      row.forEach(function (c) {
        total++;
        if (!c || c.unknown) unknown++;
        if (c && c.color) candy++;
      });
    });

    var maxUnknown = o.maxUnknown == null ? 0.35 : o.maxUnknown;
    if (total && unknown / total > maxUnknown) {
      reasons.push('too many unread cells: ' + Math.round((100 * unknown) / total) + '%');
    }
    if (!candy) reasons.push('no candy cells read');

    return {
      ok: reasons.length === 0,
      reasons: reasons,
      rows: rows,
      cols: cols,
      unknown: unknown,
      candy: candy
    };
  }

  // ---- move plan -------------------------------------------------------

  // Small seeded random source, so a plan is the same on every reload.
  function makeRng(seed) {
    var s = (seed == null ? 12345 : seed) >>> 0;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function countBlockers(grid) {
    var n = 0;
    grid.forEach(function (row) {
      row.forEach(function (c) { if (c && c.blocker && c.blocker !== 'none') n++; });
    });
    return n;
  }

  function refillColor(rng) {
    var i = Math.floor(rng() * COLORS.length);
    return COLORS[i >= COLORS.length ? COLORS.length - 1 : i];
  }

  // Drop the free items down a column. A void cell is a hole and nothing falls
  // through it. Mobile blockers and ingredients fall with the candies.
  function gravity(grid) {
    var rows = grid.length, cols = grid[0].length;
    for (var c = 0; c < cols; c++) {
      var write = rows - 1;
      for (var r = rows - 1; r >= 0; r--) {
        var c0 = grid[r][c];
        if (c0 && c0.void) { write = Math.min(write, r - 1); continue; }
        if (c0 && (c0.color || c0.special === 'bomb' || c0.ingredient || isMobile(c0))) {
          if (write !== r) { grid[write][c] = c0; grid[r][c] = cell(null); }
          write--;
        }
      }
    }
    return grid;
  }

  // One swap, then the clear, the blocker damage, the drop and a new fill.
  // New candies are a guess, so the result is only a rough preview.
  function simulateMove(grid, move, rng) {
    var rand = rng || makeRng(1);
    var work = cloneGrid(grid);
    var a = move.a, b = move.b;
    if (!inBounds(work, a) || !inBounds(work, b)) return work;
    var A = work[a.r][a.c], B = work[b.r][b.c];
    work[a.r][a.c] = B;
    work[b.r][b.c] = A;

    var rows = work.length, cols = work[0].length;
    var cleared = new Set();
    function clearAt(r, c) {
      if (r >= 0 && c >= 0 && r < rows && c < cols) cleared.add(r + ',' + c);
    }
    function clearNear(p, radius) {
      for (var dr = -radius; dr <= radius; dr++) {
        for (var dc = -radius; dc <= radius; dc++) {
          if (Math.abs(dr) + Math.abs(dc) <= radius) clearAt(p.r + dr, p.c + dc);
        }
      }
    }
    function clearColor(color) {
      work.forEach(function (row, r) {
        row.forEach(function (c0, c) { if (c0 && c0.color === color) clearAt(r, c); });
      });
    }

    var groups = [];
    var aBomb = A.special === 'bomb', bBomb = B.special === 'bomb';
    if (aBomb || bBomb) {
      // A colour bomb is used up on the swap, so the plan does not repeat it.
      if (aBomb && bBomb) {
        work.forEach(function (row, r) { row.forEach(function (c0, c) { if (c0 && c0.color) clearAt(r, c); }); });
      } else {
        var other = aBomb ? B : A;
        if (other.color) clearColor(other.color);
        clearNear({ r: aBomb ? a.r : b.r, c: aBomb ? a.c : b.c }, 1);
      }
      clearAt(a.r, a.c);
      clearAt(b.r, b.c);
    } else if (A.special !== 'none' && B.special !== 'none') {
      // Two specials clear a wide area and both are used up.
      clearNear(a, 2);
      clearNear(b, 2);
    } else {
      groups = findMatches(work).filter(function (g) {
        return g.cells.some(function (rc) {
          return (rc[0] === a.r && rc[1] === a.c) || (rc[0] === b.r && rc[1] === b.c);
        });
      });
      if (!groups.length) return work;
      groups.forEach(function (g) {
        g.cells.forEach(function (rc) { clearAt(rc[0], rc[1]); });
      });
    }
    // Jelly sits under a candy and goes with the clear. Icing, chocolate and
    // licorice take damage when a cleared candy touches them.
    cleared.forEach(function (k) {
      var p = k.split(',').map(Number);
      var c = work[p[0]][p[1]];
      if (c && c.blocker && c.blocker !== 'none') c.blocker = 'none';
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
        var nr = p[0] + d[0], nc = p[1] + d[1];
        if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) return;
        var n = work[nr][nc];
        if (n && n.blocker && n.blocker !== 'none' && !n.color) n.blocker = 'none';
      });
    });

    cleared.forEach(function (k) {
      var p = k.split(',').map(Number);
      var c = work[p[0]][p[1]];
      if (c && c.blocker && c.blocker !== 'none' && c.color) { c.color = null; c.special = 'none'; return; }
      work[p[0]][p[1]] = cell(null);
    });

    gravity(work);

    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var w0 = work[r][c];
        if (!w0.void && !w0.color && w0.special !== 'bomb' && !w0.ingredient
          && w0.blocker === 'none' && !w0.lock) {
          work[r][c] = cell(refillColor(rand));
        }
      }
    }

    groups.forEach(function (g) {
      if (g.creates === 'match') return;
      var at = work[g.at.r] && work[g.at.r][g.at.c];
      if (at && at.color) {
        at.color = g.color || at.color;
        at.special = g.creates === 'striped' ? (g.striped || 'hstripe') : g.creates;
      }
    });

    // Cascades: the refilled candies can fall into a new match. Clear up to
    // six steps, the same limit the game uses before it gives the board back.
    for (var step = 0; step < 6; step++) {
      var next = findMatches(work);
      if (!next.length) break;
      var set2 = new Set();
      next.forEach(function (g) {
        g.cells.forEach(function (rc) { set2.add(rc[0] + ',' + rc[1]); });
      });
      set2.forEach(function (k) {
        var p = k.split(',').map(Number);
        var c0 = work[p[0]][p[1]];
        if (c0 && c0.blocker && c0.blocker !== 'none') c0.blocker = 'none';
        work[p[0]][p[1]] = cell(null);
      });
      gravity(work);
      for (var rr = 0; rr < rows; rr++) {
        for (var cc = 0; cc < cols; cc++) {
          var w1 = work[rr][cc];
          if (!w1.void && !w1.color && w1.special !== 'bomb' && !w1.ingredient
            && w1.blocker === 'none' && !w1.lock) work[rr][cc] = cell(refillColor(rand));
        }
      }
    }

    return work;
  }

  // Everything on the board that a level can ask the player to clear.
  function boardGoals(grid) {
    var g = {
      rows: grid.length, cols: grid[0].length, playable: 0, void: 0,
      jelly: 0, immobile: 0, mobile: 0, hazard: 0, locked: 0, ingredient: 0,
      colors: {}
    };
    COLORS.forEach(function (n) { g.colors[n] = 0; });
    grid.forEach(function (row) {
      row.forEach(function (c) {
        if (!c || c.void) { g.void++; return; }
        g.playable++;
        if (isUnderlay(c)) g.jelly++;
        if (isImmobile(c)) g.immobile++;
        if (isMobile(c)) g.mobile++;
        if (isHazard(c)) g.hazard++;
        if (c.lock) g.locked++;
        if (c.ingredient) g.ingredient++;
        if (c.color) g.colors[c.color]++;
      });
    });
    g.total = g.jelly + g.immobile + g.mobile + g.hazard + g.locked + g.ingredient;
    return g;
  }

  function goalSummary(g) {
    var parts = [];
    if (g.jelly) parts.push(g.jelly + ' jelly');
    if (g.immobile) parts.push(g.immobile + ' blocker');
    if (g.mobile) parts.push(g.mobile + ' licorice');
    if (g.hazard) parts.push(g.hazard + ' chocolate');
    if (g.locked) parts.push(g.locked + ' locked');
    if (g.ingredient) parts.push(g.ingredient + ' ingredient');
    return parts.length ? parts.join(' | ') : 'no clearable goal on the board';
  }

  // Play the best move forward a few steps. `estimate` is the rough number of
  // moves that clear the goals on the board now.
  function planMoves(grid, opts) {
    var o = opts || {};
    var plies = o.plies == null ? 5 : o.plies;
    var rand = makeRng(o.seed == null ? 20261212 : o.seed);
    var work = cloneGrid(grid);
    var goals = boardGoals(work);
    var startBlockers = goals.total;
    var left = startBlockers, applied = 0, clearedBlockers = 0;
    var out = [];

    for (var i = 0; i < plies; i++) {
      var moves = enumerateMoves(work);
      if (!moves.length) break;
      var m = moves[0];
      out.push({ a: { r: m.a.r, c: m.a.c }, b: { r: m.b.r, c: m.b.c }, kind: m.kind, score: m.score, clears: m.clears });
      work = simulateMove(work, m, rand);
      applied++;
      var now = boardGoals(work).total;
      clearedBlockers += Math.max(0, left - now);
      left = now;
    }

    var perMove = applied ? clearedBlockers / applied : 0;
    var estimate = startBlockers > 0
      ? Math.max(1, Math.ceil(startBlockers / Math.max(0.75, perMove)))
      : null;

    return {
      moves: out,
      blockersLeft: startBlockers,
      goals: goals,
      summary: goalSummary(goals),
      blockersClearedPerMove: Math.round(perMove * 100) / 100,
      estimate: estimate,
      plies: applied,
      rough: true
    };
  }

  // ---- lookahead search -------------------------------------------------

  // Beam search with random refill samples. The new candies from the
  // dispensers are unknown, so each candidate swap is played forward with a
  // seeded random refill, and the best move on that new board is counted too.
  // That finds setups: two colour bombs next to each other, a striped candy
  // under a wrapped one, and so on.
  function searchMoves(grid, opts) {
    var o = opts || {};
    var beam = o.beam == null ? 6 : o.beam;
    var samples = o.samples == null ? 6 : o.samples;
    var budget = o.budgetMs == null ? 900 : o.budgetMs;
    var deadline = Date.now() + budget;
    var weight = o.lookWeight == null ? 0.55 : o.lookWeight;

    var moves = rankMoves(grid, { movesLeft: o.movesLeft });
    if (!moves.length) return [];
    var before = boardGoals(grid);
    var out = [];
    var limit = Math.min(moves.length, beam);

    for (var i = 0; i < limit; i++) {
      var move = moves[i];
      // The goal delta of the move itself, on a fixed seed so the panel text
      // does not change between two reads of the same board.
      var base = simulateMove(grid, move, makeRng(4242));
      var goalDelta = before.total - boardGoals(base).total;

      var sum = 0, n = 0;
      for (var s = 0; s < samples; s++) {
        if (Date.now() > deadline) break;
        var rand = makeRng(1000 + i * 97 + s * 13);
        var next = s === 0 ? base : simulateMove(grid, move, rand);
        var after = boardGoals(next).total;
        var gain = Math.max(0, before.total - after);
        var reply = enumerateMoves(next);
        var look = reply.length ? reply[0].score : 0;
        sum += move.score + 45 * gain + weight * look;
        n++;
      }

      out.push({
        move: move,
        goalDelta: goalDelta,
        expected: Math.round(n ? sum / n : move.score),
        samples: n
      });
    }

    out.sort(function (a, b) {
      return b.expected - a.expected || b.move.score - a.move.score;
    });
    return out;
  }

  // Compare the rough move count with the moves the level still gives.
  function paceOf(plan, movesLeft) {
    if (!plan || plan.estimate == null || movesLeft == null || !isFinite(movesLeft)) return 'unknown';
    if (plan.estimate <= movesLeft * 0.7) return 'safe';
    if (plan.estimate <= movesLeft) return 'tight';
    return 'short';
  }

  // A signed hue step, -180..180, so 355 and 5 are 10 apart, not 350.
  function hueStep(from, to) {
    var d = normHue(to) - normHue(from);
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d;
  }

  // A level can tint the whole board (a blue night level, a yellow level).
  // Measure one hue shift for every candy, so the six colour names stay
  // apart. Clustering the hues can merge orange into yellow, which names a
  // candy with the wrong colour.
  function buildPalette(hues) {
    var steps = [];
    (hues || []).forEach(function (h) {
      var best = null;
      COLORS.forEach(function (name) {
        var d = hueStep(HUE_REF[name], h);
        if (best == null || Math.abs(d) < Math.abs(best)) best = d;
      });
      if (best != null && Math.abs(best) <= 70) steps.push(best);
    });

    var shift = 0;
    if (steps.length) {
      steps.sort(function (a, b) { return a - b; });
      shift = steps[Math.floor(steps.length / 2)];
    }

    return COLORS.map(function (name) {
      return { hue: normHue(HUE_REF[name] + shift), color: name, count: 0, shift: Math.round(shift * 10) / 10 };
    });
  }

  function pickColor(hue, palette) {
    if (hue == null) return null;
    if (!palette || !palette.length) return nearestColor(hue);
    var best = palette[0], bd = 999;
    palette.forEach(function (p) {
      var d = hueDist(hue, p.hue);
      if (d < bd) { bd = d; best = p; }
    });
    return bd <= 70 ? best.color : nearestColor(hue);
  }

  var CORE = {
    version: '1.0.0',
    COLORS: COLORS,
    HUE_REF: HUE_REF,
    SCORE: SCORE,
    normHue: normHue,
    hueDist: hueDist,
    hueStep: hueStep,
    nearestColor: nearestColor,
    cell: cell,
    mkGrid: mkGrid,
    cloneGrid: cloneGrid,
    findRuns: findRuns,
    findMatches: findMatches,
    evaluateMove: evaluateMove,
    enumerateMoves: enumerateMoves,
    rankMoves: rankMoves,
    bestMove: bestMove,
    hasAnyMove: hasAnyMove,
    FONT: FONT,
    matchDigit: matchDigit,
    readNumber: readNumber,
    findSquares: findSquares,
    boardSignature: boardSignature,
    validateBoard: validateBoard,
    BLOCKER_KIND: BLOCKER_KIND,
    BLOCKER_SCORE: BLOCKER_SCORE,
    blockerKind: blockerKind,
    isUnderlay: isUnderlay,
    isImmobile: isImmobile,
    isMobile: isMobile,
    isHazard: isHazard,
    isLocked: isLocked,
    isIngredient: isIngredient,
    isVoid: isVoid,
    isSwappable: isSwappable,
    matchable: matchable,
    barred: barred,
    setBars: setBars,
    boardGoals: boardGoals,
    goalSummary: goalSummary,
    paceOf: paceOf,
    searchMoves: searchMoves,
    makeRng: makeRng,
    gravity: gravity,
    countBlockers: countBlockers,
    simulateMove: simulateMove,
    planMoves: planMoves,
    buildPalette: buildPalette,
    pickColor: pickColor
  };

  if (typeof module === 'object' && module && module.exports) {
    module.exports = CORE;
    return;
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  // ---------------------------------------------------------------------
  // Browser part
  // ---------------------------------------------------------------------

  var API_KEY = '__CCRUSH_BOT__';
  if (window[API_KEY]) return;

  var CONFIG = {
    speed: 'normal',
    speeds: {
      fast: { settleMs: 4000, pollMs: 90, dragSteps: 3, moveDelayMs: 60, maxMisses: 3 },
      normal: { settleMs: 8000, pollMs: 130, dragSteps: 6, moveDelayMs: 140, maxMisses: 3 },
      safe: { settleMs: 12000, pollMs: 200, dragSteps: 10, moveDelayMs: 300, maxMisses: 2 }
    },
    maxMoves: 300,
    minSide: 18,
    readHud: true,
    searchBeam: 6,
    searchSamples: 6,
    searchBudgetMs: 900,
    manual: null
  };

  var STATE = {
    running: false,
    busy: false,
    learned: null,
    lastRead: null,
    moves: 0,
    lastStop: '',
    lastError: '',
    plan: null,
    goals: null,
    movesLeft: null,
    hudGoals: null,
    outOfMoves: false,
    status: 'ready',
    keysBound: false,
    calibration: false,
    overlayEl: null,
    overlayDoc: null,
    panel: null,
    panelDoc: null,
    hostDoc: null,
    crossOrigin: 0,
    url: location.href,
    canvasEl: null,
    timer: null,
    tickCount: 0
  };

  var OVERLAY_ID = 'ccrush-overlay';

  var COLOR_CSS = {
    red: '#e33b3b', orange: '#f08a2a', yellow: '#f2d22e',
    green: '#4cc44c', blue: '#3a7bf0', purple: '#a259d6'
  };
  var BLOCKER_CSS = { jelly: '#7fd9ff', icing: '#dfe9ff', chocolate: '#6b4326', licorice: '#2b2b2b' };

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function speedCfg() { return CONFIG.speeds[CONFIG.speed] || CONFIG.speeds.normal; }

  function note(text) { console.log('[ccrush] ' + text); }

  // ---- canvas discovery ------------------------------------------------

  function absoluteRect(el, win) {
    var r = el.getBoundingClientRect();
    var x = r.left, y = r.top;
    var w = win;
    var guard = 0;
    while (w && w !== w.parent && guard++ < 8) {
      var fe = null;
      try { fe = w.frameElement; } catch (e) { fe = null; }
      if (!fe) break;
      var fr = fe.getBoundingClientRect();
      x += fr.left;
      y += fr.top;
      w = w.parent;
    }
    return { left: x, top: y, width: r.width, height: r.height };
  }

  function collect(win, out, depth) {
    if (!win || depth > 6) return out;
    var doc;
    try { doc = win.document; } catch (e) { return out; }
    if (!doc) return out;

    var nodes = [];
    try { nodes = doc.querySelectorAll('canvas'); } catch (e) { nodes = []; }
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.id === 'ccrush-mini' || el.id === OVERLAY_ID) continue;
      try { if (el.closest && el.closest('#ccrush-panel')) continue; } catch (e) { /* no closest() */ }
      var r;
      try { r = el.getBoundingClientRect(); } catch (e) { continue; }
      if (r.width < 160 || r.height < 160) continue;
      if (r.bottom < 0 || r.right < 0) continue;
      out.push({ el: el, doc: doc, win: win, own: { left: r.left, top: r.top, width: r.width, height: r.height }, abs: absoluteRect(el, win) });
    }

    var frames = [];
    try { frames = doc.querySelectorAll('iframe, frame'); } catch (e) { frames = []; }
    for (var j = 0; j < frames.length; j++) {
      var fw = null;
      try { fw = frames[j].contentWindow; } catch (e) { fw = null; }
      if (!fw) { STATE.crossOrigin++; continue; }
      try {
        if (!fw.document) { STATE.crossOrigin++; continue; }
      } catch (e) {
        STATE.crossOrigin++;
        continue;
      }
      collect(fw, out, depth + 1);
    }
    return out;
  }

  function discover() {
    STATE.crossOrigin = 0;
    var list = collect(window, [], 0);
    list.sort(function (a, b) {
      return b.abs.width * b.abs.height - a.abs.width * a.abs.height;
    });
    return list;
  }

  // ---- compositing -----------------------------------------------------

  function composite(list) {
    var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    list.forEach(function (c) {
      left = Math.min(left, c.abs.left);
      top = Math.min(top, c.abs.top);
      right = Math.max(right, c.abs.left + c.abs.width);
      bottom = Math.max(bottom, c.abs.top + c.abs.height);
    });

    var w = Math.ceil(right - left), h = Math.ceil(bottom - top);
    if (!isFinite(w) || !isFinite(h) || w < 80 || h < 80) throw new Error('canvas area is too small');
    if (w * h > 12e6) throw new Error('canvas area is too large: ' + w + 'x' + h);

    var doc = list[0].doc;
    var cv = doc.createElement('canvas');
    cv.width = w;
    cv.height = h;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('cannot create a 2D context');

    list.forEach(function (c) {
      try {
        ctx.drawImage(c.el, Math.round(c.abs.left - left), Math.round(c.abs.top - top),
          Math.max(1, Math.round(c.abs.width)), Math.max(1, Math.round(c.abs.height)));
      } catch (e) { /* a layer refused the draw; the others still count */ }
    });
    return { canvas: cv, ctx: ctx, left: left, top: top, width: w, height: h, doc: doc };
  }

  function readPixels(comp) {
    var data;
    try {
      data = comp.ctx.getImageData(0, 0, comp.width, comp.height).data;
    } catch (e) {
      throw new Error('cannot read canvas pixels (tainted by a cross-origin image)');
    }
    if (!data || data.length < comp.width * comp.height * 4) throw new Error('canvas pixels are empty');
    return data;
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2, h = 0, s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h: normHue(h), s: s, l: l };
  }

  function saturation(r, g, b) {
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx === 0) return 0;
    return (mx - mn) / mx;
  }

  // Playfield box: the rows and columns that hold colourful pixels.
  function detectBox(data, W, H) {
    var colHit = new Float32Array(W), rowHit = new Float32Array(H);
    var step = 2, x, y;
    for (y = 0; y < H; y += step) {
      for (x = 0; x < W; x += step) {
        var i = (y * W + x) * 4;
        if (saturation(data[i], data[i + 1], data[i + 2]) > 0.32) {
          colHit[x]++;
          rowHit[y]++;
        }
      }
    }
    var colTotal = Math.ceil(H / step), rowTotal = Math.ceil(W / step);
    // The biggest run of colourful rows and columns is the board. A HUD bar
    // above the board is a shorter run, so it is left out.
    function bigRun(hit, total) {
      var bestStart = -1, bestLen = 0, start = -1, len = 0;
      for (var i = 0; i < hit.length; i++) {
        if (hit[i] / total > 0.18) {
          if (start < 0) { start = i; len = 0; }
          len++;
          if (len > bestLen) { bestLen = len; bestStart = start; }
        } else {
          start = -1;
        }
      }
      return bestLen ? { start: bestStart, end: bestStart + bestLen - 1 } : null;
    }
    var runX = bigRun(colHit, colTotal), runY = bigRun(rowHit, rowTotal);
    var left = runX ? runX.start : -1, right = runX ? runX.end : -1;
    var top = runY ? runY.start : -1, bottom = runY ? runY.end : -1;
    if (left < 0 || top < 0 || right - left < 80 || bottom - top < 80) {
      return { left: 0, top: 0, width: W, height: H, auto: false };
    }
    return { left: left, top: top, width: right - left + 1, height: bottom - top + 1, auto: true };
  }

  var OFFS = [0.15, 0.325, 0.5, 0.675, 0.85];

  function sampleCell(data, W, H, box, rows, cols, r, c, bg) {
    var cw = box.width / cols, ch = box.height / rows;
    var x0 = box.left + c * cw, y0 = box.top + r * ch;
    var n = 0, colorful = 0, white = 0, rowWhite = 0, colWhite = 0, borderWhite = 0, centerWhite = 0;
    var bgHits = 0, darkCross = 0, crossN = 0, lightSum = 0, ringBlue = 0;
    var sx = 0, sy = 0, chromaSum = 0, hues = [], strong = [];

    for (var i = 0; i < 5; i++) {
      for (var j = 0; j < 5; j++) {
        var px = Math.round(x0 + OFFS[j] * cw);
        var py = Math.round(y0 + OFFS[i] * ch);
        if (px < 0 || py < 0 || px >= W || py >= H) continue;
        var k = (py * W + px) * 4;
        var r0 = data[k], g0 = data[k + 1], b0 = data[k + 2];
        var hsl = rgbToHsl(r0, g0, b0);
        // Colour depth, 0..1, from brightest to darkest channel. White icing
        // and cream blockers have a high HSL saturation, but almost no depth,
        // so depth is the test that keeps them apart from candy.
        var chroma = (Math.max(r0, g0, b0) - Math.min(r0, g0, b0)) / 255;
        var light = (Math.max(r0, g0, b0) + Math.min(r0, g0, b0)) / 510;
        n++;
        chromaSum += chroma;
        if (chroma > 0.22 && light > 0.12 && light < 0.96) {
          colorful++;
          var rad = (hsl.h * Math.PI) / 180;
          sx += Math.cos(rad) * chroma;
          sy += Math.sin(rad) * chroma;
          hues.push(hsl.h);
          // A soft edge pixel is a blend of the candy and the board, so only a
          // strong colour counts when the hues are checked for a rainbow.
          if (chroma > 0.32) strong.push(hsl.h);
        }
        lightSum += light;
        var isWhite = chroma <= 0.13 && light > 0.68;
        if (isWhite) white++;
        if (isWhite && i === 2) rowWhite++;
        if (isWhite && j === 2) colWhite++;
        if (i === 0 || i === 4 || j === 0 || j === 4) {
          if (isWhite) borderWhite++;
          // Jelly sits under the candy and shows as a pale blue rim. The test
          // needs a pale rim, so a blue candy does not count as jelly.
          if (chroma > 0.08 && light > 0.66 && light < 0.94 && hsl.h > 175 && hsl.h < 235) ringBlue++;
        }
        if (isWhite && i === 2 && j === 2) centerWhite++;
        // A lock draws a dark X over the candy.
        if (i === j || i + j === 4) {
          crossN++;
          if (light < 0.34 && chroma < 0.3) darkCross++;
        }
        if (bg) {
          // A tight match: dark chocolate is near the page colour, so a loose
          // test would call every dark blocker a hole.
          var d0 = Math.abs(r0 - bg[0]) + Math.abs(g0 - bg[1]) + Math.abs(b0 - bg[2]);
          if (d0 < 45) bgHits++;
        }
      }
    }

    var denom = Math.max(n, 1);
    var hue = hues.length ? normHue((Math.atan2(sy, sx) * 180) / Math.PI) : null;
    var far = 0;
    if (hue != null) {
      strong.forEach(function (h) { if (hueDist(h, hue) > 45) far++; });
    }
    var spread = strong.length ? far / strong.length : 0;

    return {
      colorful: colorful / denom,
      whiteRatio: white / denom,
      rowWhite: rowWhite / 5,
      colWhite: colWhite / 5,
      borderWhite: borderWhite / 16,
      centerWhite: centerWhite ? 1 : 0,
      hue: hue,
      chroma: chromaSum / Math.max(n, 1),
      light: lightSum / Math.max(n, 1),
      bgRatio: bgHits / Math.max(n, 1),
      ringBlue: ringBlue / 16,
      crossDark: crossN ? darkCross / crossN : 0,
      spread: spread
    };
  }

  // Edge strength per column and per row. Candy borders give strong edges, so
  // the true cell boundaries stand out from the inside of a candy.
  function edgeProfiles(data, W, H) {
    var cols = new Float32Array(W), rows = new Float32Array(H);
    var x, y, i, j;
    for (y = 0; y < H; y += 2) {
      for (x = 1; x < W; x++) {
        i = (y * W + x) * 4;
        j = (y * W + x - 1) * 4;
        cols[x] += Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) + Math.abs(data[i + 2] - data[j + 2]);
      }
    }
    for (x = 0; x < W; x += 2) {
      for (y = 1; y < H; y++) {
        i = (y * W + x) * 4;
        j = ((y - 1) * W + x) * 4;
        rows[y] += Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) + Math.abs(data[i + 2] - data[j + 2]);
      }
    }
    return { cols: cols, rows: rows };
  }

  function axisScore(profile, start, end, count) {
    var sum = 0;
    for (var k = start; k <= end; k++) sum += profile[k];
    var mean = sum / Math.max(1, end - start + 1);
    if (mean <= 0.0001) return 0;

    var span = end - start;
    var hits = 0, n = 0;
    for (var b = 1; b < count; b++) {
      var at = Math.round(start + (span * b) / count);
      var best = 0;
      for (var d = -7; d <= 7; d++) {
        var p = at + d;
        if (p >= start && p <= end && profile[p] > best) best = profile[p];
      }
      hits += best / mean;
      n++;
    }
    return n ? hits / n : 0;
  }

  function bestAxis(profile, start, end) {
    var best = null;
    for (var count = 6; count <= 10; count++) {
      if ((end - start) / count < CONFIG.minSide) continue;
      var score = axisScore(profile, start, end, count);
      if (!best || score > best.score) best = { count: count, score: score };
    }
    return best;
  }

  // The board background, taken from the canvas corners. It is the reference
  // for a cell with no tray.
  // The colour that fills the most pixels: the tray on a full board, the page
  // background on a board with cutouts. A hole matches this colour.
  function readBackground(data, W, H) {
    var bins = {}, best = null, bestN = 0;
    for (var y = 0; y < H; y += 4) {
      for (var x = 0; x < W; x += 4) {
        var k = (y * W + x) * 4;
        var key = (data[k] >> 5) + ',' + (data[k + 1] >> 5) + ',' + (data[k + 2] >> 5);
        var b = bins[key] || (bins[key] = { n: 0, r: 0, g: 0, b: 0 });
        b.n++; b.r += data[k]; b.g += data[k + 1]; b.b += data[k + 2];
        if (b.n > bestN) { bestN = b.n; best = b; }
      }
    }
    if (!best) return null;
    return [best.r / best.n, best.g / best.n, best.b / best.n];
  }

  function pickGrid(data, W, H, box, bg) {
    var profiles = edgeProfiles(data, W, H);
    var left = Math.round(box.left), right = Math.round(box.left + box.width) - 1;
    var top = Math.round(box.top), bottom = Math.round(box.top + box.height) - 1;
    var rows = bestAxis(profiles.rows, top, bottom);
    var cols = bestAxis(profiles.cols, left, right);

    var manual = CONFIG.manual && CONFIG.manual.rows && CONFIG.manual.cols;
    var useRows = rows && rows.score > 1.15 ? rows.count : manual ? CONFIG.manual.rows : 0;
    var useCols = cols && cols.score > 1.15 ? cols.count : manual ? CONFIG.manual.cols : 0;
    if (!useRows || !useCols) throw new Error('cannot find a candy grid on this canvas');

    var stats = [];
    for (var r = 0; r < useRows; r++) {
      for (var c = 0; c < useCols; c++) stats.push(sampleCell(data, W, H, box, useRows, useCols, r, c, bg));
    }

    return {
      rows: useRows,
      cols: useCols,
      stats: stats,
      score: Math.round(((rows ? rows.score : 0) + (cols ? cols.score : 0)) * 100) / 100
    };
  }

  // ---- HUD digits ------------------------------------------------------

  // Find the glyphs of a bright text line inside a band of the composite and
  // read each line as a number with the built-in 5x7 digit font.
  function readDigits(data, W, H, x0, x1, y0, y1) {
    var w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (w < 8 || h < 8) return [];
    var mask = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var k = ((y + y0) * W + (x + x0)) * 4;
        var r = data[k], g = data[k + 1], b = data[k + 2];
        var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if (mx > 195 && mx - mn < 70) mask[y * w + x] = 1;
      }
    }

    var seen = new Uint8Array(w * h), boxes = [];
    var stack = [];
    for (var sy = 0; sy < h; sy++) {
      for (var sx = 0; sx < w; sx++) {
        var idx = sy * w + sx;
        if (!mask[idx] || seen[idx]) continue;
        var bx0 = sx, bx1 = sx, by0 = sy, by1 = sy, n = 0;
        stack.length = 0;
        stack.push(idx);
        seen[idx] = 1;
        while (stack.length) {
          var cur = stack.pop();
          var cy = (cur / w) | 0, cx = cur % w;
          n++;
          if (cx < bx0) bx0 = cx;
          if (cx > bx1) bx1 = cx;
          if (cy < by0) by0 = cy;
          if (cy > by1) by1 = cy;
          var nb = [cur - 1, cur + 1, cur - w, cur + w];
          for (var i = 0; i < 4; i++) {
            var nx = nb[i];
            if (nx < 0 || nx >= mask.length) continue;
            if (Math.abs(((nx % w) - cx)) > 1) continue;
            if (mask[nx] && !seen[nx]) { seen[nx] = 1; stack.push(nx); }
          }
        }
        var bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
        if (bh < 9 || bh > 44 || bw < 3 || bw > 44 || n < 12) continue;
        boxes.push({ x: bx0, y: by0, w: bw, h: bh });
      }
    }
    if (!boxes.length) return [];

    // Group the boxes into lines by vertical overlap.
    boxes.sort(function (a, b) { return a.y - b.y || a.x - b.x; });
    var lines = [];
    boxes.forEach(function (box) {
      var line = null;
      for (var i = 0; i < lines.length; i++) {
        var l = lines[i];
        var overlap = Math.min(l.y + l.h, box.y + box.h) - Math.max(l.y, box.y);
        if (overlap > Math.min(l.h, box.h) * 0.5) { line = l; break; }
      }
      if (!line) { line = { x: box.x, y: box.y, w: box.w, h: box.h, items: [] }; lines.push(line); }
      line.items.push(box);
    });

    var out = [];
    lines.forEach(function (line) {
      line.items.sort(function (a, b) { return a.x - b.x; });
      var masks = line.items.map(function (box) {
        var rows = [];
        for (var ry = 0; ry < 7; ry++) {
          var bits = '';
          for (var rx = 0; rx < 5; rx++) {
            var ink = 0, total = 0;
            var yStart = box.y + Math.floor((ry * box.h) / 7);
            var yEnd = box.y + Math.floor(((ry + 1) * box.h) / 7);
            var xStart = box.x + Math.floor((rx * box.w) / 5);
            var xEnd = box.x + Math.floor(((rx + 1) * box.w) / 5);
            for (var yy = yStart; yy < Math.max(yEnd, yStart + 1); yy++) {
              for (var xx = xStart; xx < Math.max(xEnd, xStart + 1); xx++) {
                total++;
                if (yy >= 0 && yy < h && xx >= 0 && xx < w && mask[yy * w + xx]) ink++;
              }
            }
            bits += total && ink / total > 0.45 ? '1' : '0';
          }
          rows.push(bits);
        }
        return rows;
      });
      var value = readNumber(masks);
      if (value != null) {
        out.push({ x: line.x + x0, y: line.y + y0, w: line.w, h: line.h, value: value, digits: masks.length });
      }
    });
    out.sort(function (a, b) { return a.x - b.x; });
    return out;
  }

  // The moves counter sits at the top left of the HUD, the goal numbers to its
  // right.
  function readHudBand(data, W, H, box) {
    var top = Math.max(0, Math.round(box.top) - 120);
    var bottom = Math.round(box.top) - 2;
    if (bottom - top < 12) return null;
    var lines = readDigits(data, W, H, 0, W - 1, top, bottom);
    if (!lines.length) return null;
    var moves = lines[0].value;
    return {
      moves: moves != null && moves <= 999 ? moves : null,
      goals: lines.slice(1).map(function (l) { return l.value; }),
      count: lines.length
    };
  }

  function classifyStats(st, palette) {
    // A hole in the board: a flat, very dark patch with no candy.
    if (st.colorful < 0.2 && st.light < 0.2 && st.chroma < 0.12) return cell(null, { void: true });
    // Blockers first: chocolate and licorice are flat and dark, and must not
    // reach the candy tests.
    if (st.light < 0.22 && st.chroma < 0.2) return cell(null, { blocker: 'licorice' });
    if (st.light < 0.55 && st.chroma < 0.55 && st.hue != null && hueDist(st.hue, 25) < 20) {
      return cell(null, { blocker: 'chocolate' });
    }
    // A pale cell with almost no colour depth is a blocker, not a light candy.
    if (st.whiteRatio > 0.6 && st.colorful < 0.14) return cell(null, { blocker: 'icing' });
    if (st.colorful < 0.3) {
      if (st.whiteRatio > 0.45) return cell(null, { blocker: 'icing' });
      return cell(null);
    }

    // A dark X over a bright candy is a lock.
    if (st.crossDark > 0.55 && st.colorful > 0.35 && st.light > 0.3 && st.hue != null) {
      return cell(pickColor(st.hue, palette), { lock: true, hue: st.hue });
    }
    if (st.spread > 0.6 && st.colorful > 0.5 && st.centerWhite < 0.6) {
      return cell(null, { special: 'bomb' });
    }
    var color = pickColor(st.hue, palette);
    if (st.borderWhite > 0.32 && st.centerWhite < 0.4 && st.colorful > 0.5 && color) {
      return cell(color, { special: 'wrapped', hue: st.hue });
    }
    if (st.rowWhite > 0.5 && st.rowWhite >= st.colWhite && color) {
      return cell(color, { special: 'hstripe', hue: st.hue });
    }
    if (st.colWhite > 0.5 && color) {
      return cell(color, { special: 'vstripe', hue: st.hue });
    }
    var unknown = st.colorful < 0.42 || !color;
    // A pale blue rim under the candy is jelly.
    if (st.ringBlue >= 0.2) return cell(color, { blocker: 'jelly', unknown: unknown, hue: st.hue });
    return cell(color, { unknown: unknown, hue: st.hue });
  }

  function readBoard() {
    STATE.lastRead = null;
    var list = discover();
    if (!list.length) {
      var why = STATE.crossOrigin
        ? 'no canvas in this page. The game is in a cross-origin frame (' + STATE.crossOrigin + '). Open the game in its own tab.'
        : 'no game canvas found yet. Start a level.';
      throw new Error(why);
    }

    var comp = composite(list);
    var data = readPixels(comp);
    var box = CONFIG.manual && CONFIG.manual.box
      ? CONFIG.manual.box
      : detectBox(data, comp.width, comp.height);
    if (box.width < 60 || box.height < 60) throw new Error('playfield is too small: ' + Math.round(box.width) + 'x' + Math.round(box.height));

    var bg = readBackground(data, comp.width, comp.height);
    var pick = pickGrid(data, comp.width, comp.height, box, bg);

    function buildFrom(p) {
      var palette = buildPalette(
        p.stats.filter(function (s) { return s.hue != null && s.colorful > 0.35; }).map(function (s) { return s.hue; })
      );
      var out = [];
      for (var r = 0; r < p.rows; r++) {
        var row = [];
        for (var c = 0; c < p.cols; c++) row.push(classifyStats(p.stats[r * p.cols + c], palette));
        out.push(row);
      }
      return { grid: out, palette: palette };
    }

    var built = buildFrom(pick);
    // If most cells look like a hole, the tray and the page look the same.
    // Keep the rectangular grid rather than a board with no playable cell.
    var voidCount = 0;
    built.grid.forEach(function (row) { row.forEach(function (c) { if (c && c.void) voidCount++; }); });
    if (voidCount > pick.rows * pick.cols * 0.6) {
      pick = pickGrid(data, comp.width, comp.height, box, null);
      built = buildFrom(pick);
      bg = null;
    }
    var grid = built.grid;
    var palette = built.palette;
    STATE.lastStats = pick.stats;
    STATE.lastDims = { rows: pick.rows, cols: pick.cols, bg: bg };

    var goals = boardGoals(grid);
    var hud = readHudBand(data, comp.width, comp.height, box);
    var out = {
      grid: grid,
      goals: goals,
      board: {
        rows: pick.rows,
        cols: pick.cols,
        box: box,
        hud: hud,
        bg: bg,
        palette: palette,
        primary: list[0],
        comp: comp,
        crossOrigin: STATE.crossOrigin,
        signature: boardSignature(grid)
      }
    };
    STATE.lastRead = out;
    return out;
  }

  // ---- execution -------------------------------------------------------

  function cellCenterAbs(board, rc) {
    var cw = board.box.width / board.cols;
    var ch = board.box.height / board.rows;
    return {
      x: board.comp.left + board.box.left + (rc.c + 0.5) * cw,
      y: board.comp.top + board.box.top + (rc.r + 0.5) * ch
    };
  }

  function toDocPoint(abs, layer) {
    var offX = layer.abs.left - layer.own.left;
    var offY = layer.abs.top - layer.own.top;
    return { x: abs.x - offX, y: abs.y - offY };
  }

  function makeEvent(doc, type, x, y, buttons) {
    var view = doc.defaultView || window;
    var base = {
      bubbles: true, cancelable: true, composed: true,
      clientX: x, clientY: y, screenX: x, screenY: y,
      button: 0, buttons: buttons, relatedTarget: null
    };
    try {
      if (type.indexOf('pointer') === 0) {
        var PC = view.PointerEvent || (typeof PointerEvent === 'function' ? PointerEvent : null);
        if (PC) {
          return new PC(type, {
            bubbles: true, cancelable: true, composed: true,
            clientX: x, clientY: y, screenX: x, screenY: y,
            button: 0, buttons: buttons, pointerId: 1, pointerType: 'mouse',
            isPrimary: true, width: 1, height: 1, pressure: buttons ? 0.5 : 0
          });
        }
        type = type.replace('pointer', 'mouse');
      }
      var MC = view.MouseEvent || MouseEvent;
      return new MC(type, base);
    } catch (e) {
      return null;
    }
  }

  function fire(doc, x, y, type, buttons) {
    var el = null;
    try { el = doc.elementFromPoint(x, y); } catch (e) { el = null; }
    if (!el) el = doc.body || doc.documentElement;
    if (!el) return;
    var ev = makeEvent(doc, type, x, y, buttons);
    if (!ev) return;
    try { el.dispatchEvent(ev); } catch (e) { /* a listener blocked the event */ }
  }

  async function dragSwap(board, a, b) {
    var cfg = speedCfg();
    var doc = board.primary.doc;
    var p1 = toDocPoint(cellCenterAbs(board, a), board.primary);
    var p2 = toDocPoint(cellCenterAbs(board, b), board.primary);
    if (!isFinite(p1.x) || !isFinite(p1.y) || !isFinite(p2.x) || !isFinite(p2.y)) {
      throw new Error('bad cell coordinates');
    }

    fire(doc, p1.x, p1.y, 'pointerover', 0);
    fire(doc, p1.x, p1.y, 'pointermove', 0);
    fire(doc, p1.x, p1.y, 'pointerdown', 1);
    fire(doc, p1.x, p1.y, 'mousedown', 1);

    for (var i = 1; i <= cfg.dragSteps; i++) {
      var t = i / cfg.dragSteps;
      var x = p1.x + (p2.x - p1.x) * t;
      var y = p1.y + (p2.y - p1.y) * t;
      fire(doc, x, y, 'pointermove', 1);
      fire(doc, x, y, 'mousemove', 1);
      await sleep(12);
    }

    fire(doc, p2.x, p2.y, 'pointerup', 0);
    fire(doc, p2.x, p2.y, 'mouseup', 0);
    fire(doc, p2.x, p2.y, 'click', 0);
    await sleep(30);
  }

  // Read the board until the pixels stop changing.
  async function waitSettle(board, cfg) {
    var start = Date.now();
    var last = board.signature;
    var stable = 0;
    var current = board;

    while (Date.now() - start < cfg.settleMs) {
      if (!STATE.running && !STATE.busy) throw new Error('stopped');
      await sleep(cfg.pollMs);
      var next;
      try {
        next = readBoard();
      } catch (e) {
        throw new Error('board lost while settling: ' + e.message);
      }
      current = next.board;
      if (next.board.signature === last) stable++;
      else { stable = 0; last = next.board.signature; }
      if (stable >= 2 && Date.now() - start > cfg.pollMs * 3) return next;
    }
    throw new Error('board did not settle in ' + Math.round(cfg.settleMs / 1000) + 's');
  }

  function learn() {
    try {
      var read = readBoard();
      var check = validateBoard(read.grid);
      if (!check.ok) throw new Error(check.reasons.join('; '));

      // The HUD gives the moves left and the goal numbers, when its text can
      // be read. A miss keeps the value the user typed with setMoves().
      var hud = read.board.hud;
      if (CONFIG.readHud && hud && hud.moves != null) {
        STATE.movesLeft = hud.moves;
        STATE.hudGoals = hud.goals;
      }

      var moves = rankMoves(read.grid, { movesLeft: STATE.movesLeft });
      // Look one move ahead with random refills, so a swap that sets up a big
      // play next turn beats a bigger swap that leaves nothing.
      var t0 = Date.now();
      var search = searchMoves(read.grid, {
        movesLeft: STATE.movesLeft,
        beam: CONFIG.searchBeam,
        samples: CONFIG.searchSamples,
        budgetMs: CONFIG.searchBudgetMs
      });
      STATE.searchMs = Date.now() - t0;
      if (search.length) moves = search.map(function (x) { return x.move; });
      STATE.learned = {
        grid: read.grid,
        board: read.board,
        moves: moves,
        search: search,
        goals: read.goals,
        plan: planMoves(read.grid, { plies: 5 }),
        signature: read.board.signature,
        at: Date.now()
      };
      STATE.plan = STATE.learned.plan;
      STATE.goals = read.goals;
      STATE.canvasEl = read.board.primary.el;
      STATE.lastError = '';
      STATE.lastStop = moves.length ? '' : 'no valid move on this board';
      STATE.status = 'learned ' + read.board.rows + 'x' + read.board.cols
        + ' - ' + moves.length + ' moves' + (moves.length ? '' : ' found')
        + ' - ' + goalSummary(read.goals);
      note(STATE.status);
      render();
      return STATE.learned;
    } catch (e) {
      STATE.lastError = String((e && e.message) || e);
      STATE.learned = null;
      STATE.plan = null;
      STATE.goals = null;
      STATE.status = 'learn failed: ' + STATE.lastError;
      note(STATE.status);
      render();
      return null;
    }
  }

  async function executeMove(move, learned) {
    var cfg = speedCfg();
    var before = learned.signature;

    await dragSwap(learned.board, move.a, move.b);
    await sleep(cfg.moveDelayMs);

    var settled;
    try {
      settled = await waitSettle(learned.board, cfg);
    } catch (e) {
      if (String(e.message) === 'stopped') throw e;
      // One retry: a miss can come from a popup or a dropped pointer event.
      // But never re-swap if the first swap did change the board: the retry
      // would swap the two candies back.
      var after;
      try { after = readBoard(); } catch (e2) { after = null; }
      if (after && after.board.signature !== before) {
        settled = after;
      } else {
        await sleep(400);
        await dragSwap(learned.board, move.a, move.b);
        await sleep(cfg.moveDelayMs + 120);
        settled = await waitSettle(learned.board, cfg);
      }
    }

    if (settled.board.signature === before) {
      throw new Error('the board did not change after the swap');
    }

    // The level is over when the counter reaches zero, or when the HUD is not
    // seen at all and the bot was told the level has no moves left.
    var hudAfter = settled.board && settled.board.hud;
    if (hudAfter && hudAfter.moves != null) {
      if (STATE.movesLeft != null && hudAfter.moves > STATE.movesLeft) {
        STATE.lastError = 'moves counter went up (' + STATE.movesLeft + ' to ' + hudAfter.moves + ')';
      }
      STATE.movesLeft = hudAfter.moves;
      if (hudAfter.moves === 0) STATE.outOfMoves = true;
    } else if (STATE.movesLeft != null && STATE.movesLeft > 0) {
      STATE.movesLeft -= 1;
    }

    STATE.moves++;
    if (STATE.movesLeft != null) STATE.movesLeft = Math.max(0, STATE.movesLeft - 1);
    STATE.learned = null;
    STATE.lastRead = null;
    STATE.status = 'move ' + STATE.moves + ' done';
    render();
    return settled;
  }

  function stop(reason) {
    STATE.running = false;
    STATE.busy = false;
    STATE.lastStop = reason || 'stopped';
    STATE.status = 'stopped: ' + STATE.lastStop;
    note(STATE.status);
    render();
  }

  async function oneMove() {
    if (STATE.running || STATE.busy) return;
    STATE.busy = true;
    STATE.lastStop = '';
    STATE.lastError = '';
    try {
      var learned = learn();
      if (!learned) return;
      var move = learned.moves[0];
      if (!move) { stop('no valid move'); return; }
      STATE.status = 'one move: ' + move.kind;
      render();
      await executeMove(move, learned);
      STATE.status = 'one move done';
    } catch (e) {
      var msg = String((e && e.message) || e);
      // A failed move leaves the learned board stale. Drop it, so Execute
      // and the next Learn start from a fresh read.
      STATE.learned = null;
      STATE.lastRead = null;
      if (msg === 'stopped') {
        STATE.status = 'stopped';
        note('one move stopped');
      } else {
        STATE.lastError = msg;
        STATE.status = 'one move failed: ' + msg;
        note(STATE.status);
      }
    } finally {
      STATE.busy = false;
      render();
    }
  }

  async function run() {
    if (STATE.running) return;
    STATE.running = true;
    STATE.busy = true;
    STATE.moves = 0;
    STATE.lastStop = '';
    STATE.lastError = '';
    STATE.url = location.href;
    note('execute started');
    var cfg = speedCfg();
    var misses = 0;

    try {
      while (STATE.running) {
        if (STATE.outOfMoves || STATE.movesLeft === 0) { stop('no moves left'); return; }
        if (STATE.moves >= CONFIG.maxMoves) { stop('move limit reached (' + CONFIG.maxMoves + ')'); return; }

        var learned = STATE.learned;
        if (!learned) {
          learned = learn();
          if (!learned) {
            misses++;
            if (misses >= cfg.maxMisses) { stop('cannot read the board: ' + STATE.lastError); return; }
            await sleep(700);
            continue;
          }
        }

        var move = learned.moves[0];
        if (!move) { stop('no valid move'); return; }

        STATE.status = 'executing - best ' + move.score + ' (' + move.kind + ')';
        render();
        try {
          await executeMove(move, learned);
          misses = 0;
        } catch (e) {
          if (!STATE.running) return;
          misses++;
          // Drop the stale board: the next loop must learn again, not
          // repeat the same failed swap on an old grid.
          STATE.learned = null;
          STATE.lastRead = null;
          STATE.lastError = String((e && e.message) || e);
          if (misses >= cfg.maxMisses) { stop(STATE.lastError); return; }
          await sleep(500);
        }

        if (location.href !== STATE.url) { stop('page changed'); return; }
      }
    } finally {
      STATE.running = false;
      STATE.busy = false;
      render();
    }
  }

  // ---- panel -----------------------------------------------------------

  var CSS = [
    '#ccrush-panel{position:fixed;right:12px;bottom:12px;z-index:2147483647;width:280px;',
    'box-sizing:border-box;display:flex;flex-direction:column;gap:8px;overflow:hidden;',
    'font:11px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;color:#eef4ff;',
    'background:rgba(14,17,24,.96);border:1px solid #28d7ff;border-radius:10px;',
    'padding:9px 10px;box-shadow:0 8px 26px rgba(0,0,0,.55);text-align:left}',
    '#ccrush-panel *{box-sizing:border-box}',
    '#ccrush-panel .ccr-head{display:flex;align-items:center;gap:6px}',
    '#ccrush-panel .ccr-title{color:#28d7ff;font-weight:700;font-size:12px;flex:1}',
    '#ccrush-panel .ccr-hud{font-size:10px;padding:4px 6px;border-radius:6px;background:#182030;',
    'white-space:normal;word-break:break-word}',
    '#ccrush-panel .ccr-hud[data-pace=tight]{background:#3a2c12;color:#ffd76b}',
    '#ccrush-panel .ccr-hud[data-pace=short]{background:#3a1717;color:#ff8f8f}',
    '#ccrush-panel .ccr-status{opacity:.9;min-height:26px;word-break:break-word}',
    '#ccrush-panel .ccr-row{display:flex;gap:6px;min-width:0}',
    '#ccrush-panel button{font:11px/1 system-ui,sans-serif;padding:7px 6px;border:1px solid #4a5568;',
    'border-radius:6px;background:#1f2733;color:#fff;cursor:pointer;flex:1 1 0;min-width:0;',
    'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#ccrush-panel button:hover{background:#2b3646;border-color:#28d7ff}',
    '#ccrush-panel button[data-act=stop]{background:#7a1f1f;border-color:#ff6b6b}',
    '#ccrush-panel button[data-act=cal].on{background:#0d2a33;border-color:#28d7ff;color:#28d7ff}',
    '#ccrush-panel .ccr-min{flex:0 0 auto!important;padding:6px 9px!important}',
    '#ccrush-panel select{flex:1 1 0;min-width:0;font:11px/1 system-ui,sans-serif;background:#1f2733;color:#fff;',
    'border:1px solid #4a5568;border-radius:6px;padding:6px}',
    '#ccrush-panel .ccr-mini{display:block;width:100%;height:auto;border:1px solid #35405252;',
    'border-radius:6px;background:#0b0e13}',
    '#ccrush-panel .ccr-moves{font-size:10px;line-height:1.55;white-space:pre-line;word-break:break-word}',
    '#ccrush-panel .ccr-plan{font-size:10px;line-height:1.5;white-space:pre-line;word-break:break-word;',
    'border-top:1px solid #2a3547;padding-top:6px;opacity:.95}',
    '#ccrush-badge{position:fixed;right:12px;bottom:12px;z-index:2147483647;display:none;',
    'font:700 11px/1 system-ui,sans-serif;padding:7px 9px;border:1px solid #28d7ff;border-radius:8px;',
    'background:rgba(14,17,24,.96);color:#28d7ff;cursor:pointer}'
  ].join('');

  function planText() {
    var plan = STATE.plan;
    if (!plan) return 'plan: learn first';
    var lines = [];
    if (plan.estimate) {
      lines.push('about ' + plan.estimate + ' moves to clear ' + plan.blockersLeft + ' goal cells');
    } else {
      lines.push('no clearable goal on the board - score goal only');
    }
    if (STATE.movesLeft != null) lines.push('moves left: ' + STATE.movesLeft + ' (set by hand)');
    return 'plan (rough)\n' + lines.join('\n');
  }

  // The three best swaps, labelled Best, Alt and Safe. Each line shows the
  // goal change and the look-ahead value of the swap.
  function movesText() {
    var learned = STATE.learned;
    if (!learned) return 'no board learned';
    var moves = learned.moves || [];
    if (!moves.length) return 'no legal move on this board';
    var search = learned.search || [];
    var label = ['1. Best', '2. Alt ', '3. Safe'];
    return moves.slice(0, 3).map(function (m, i) {
      var hit = search[i];
      var tag = m.hazard ? ' [!chocolate]' : m.dropped ? ' [!drop]' : m.unlocked ? ' [!unlock]' : '';
      var extra = '';
      if (hit) {
        extra = ' - goals ' + hit.goalDelta + ' - look ' + hit.expected;
      }
      return label[i] + ': (' + m.a.r + ',' + m.a.c + ') <-> (' + m.b.r + ',' + m.b.c + ')\n'
        + '   ' + m.kind + ' - score ' + m.score + extra + tag;
    }).join('\n');
  }

  function hudText() {
    var goals = STATE.goals ? goalSummary(STATE.goals) : '-';
    var moves = STATE.movesLeft == null ? '?' : STATE.movesLeft;
    var paceName = paceOf(STATE.plan, STATE.movesLeft);
    var goalCount = STATE.goals ? STATE.goals.total : '-',
      hudGoal = STATE.hudGoals && STATE.hudGoals.length ? STATE.hudGoals.join('/') : null;
    var goalText = hudGoal ? goalCount + ' (HUD ' + hudGoal + ')' : goalCount;
    return 'Moves: ' + moves + ' | Goal: ' + goalText + ' | Pace: ' + paceName;
  }

  function panelDoc() { return STATE.hostDoc || document; }

  function buildPanel() {
    var doc = panelDoc();
    if (doc.getElementById('ccrush-panel')) { STATE.panel = doc.getElementById('ccrush-panel'); return true; }
    if (!doc.body) return false;

    var style = doc.getElementById('ccrush-style');
    if (!style) {
      style = doc.createElement('style');
      style.id = 'ccrush-style';
      style.textContent = CSS;
      (doc.head || doc.documentElement).appendChild(style);
    }

    var wrap = doc.createElement('div');
    wrap.id = 'ccrush-panel';
    wrap.innerHTML = [
      '<div class="ccr-head"><span class="ccr-title">ccrush bot</span>',
      '<button class="ccr-min" data-act="min" title="Hide panel">-</button></div>',
      '<div class="ccr-hud" data-role="hud">Moves: ? | Goals: - | Pace: ?</div>',
      '<div class="ccr-status" data-role="status">ready</div>',
      '<div class="ccr-row"><button data-act="learn">🔍 1. Learn</button></div>',
      '<div class="ccr-row"><button data-act="one">💡 1 Move</button>',
      '<button data-act="exec" data-role="exec">▶️ Auto Win</button></div>',
      '<div class="ccr-row"><select data-role="speed">',
      '<option value="fast">Fast</option>',
      '<option value="normal" selected>Normal</option>',
      '<option value="safe">Safe</option></select>',
      '<button data-act="stop">⏹ Stop</button>',
      '<button class="ccr-min" data-act="cal" title="Show the read on the game canvas">🎯</button></div>',
      '<canvas class="ccr-mini" id="ccrush-mini" width="260" height="260"></canvas>',
      '<div class="ccr-moves" data-role="move">no board learned</div>',
      '<div class="ccr-plan" data-role="plan">no plan yet</div>'
    ].join('');
    doc.body.appendChild(wrap);

    var badge = doc.createElement('button');
    badge.id = 'ccrush-badge';
    badge.textContent = 'ccrush';
    badge.title = 'Show ccrush bot';
    badge.addEventListener('click', function (ev) {
      ev.preventDefault();
      badge.style.display = 'none';
      wrap.style.display = 'block';
    });
    doc.body.appendChild(badge);
    STATE.panel = wrap;
    STATE.panelDoc = doc;

    wrap.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-act]') : null;
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();
      var act = btn.getAttribute('data-act');
      if (act === 'min') {
        wrap.style.display = 'none';
        badge.style.display = 'block';
        return;
      }
      if (act === 'learn') { if (STATE.running) return; learn(); }
      if (act === 'exec') { if (STATE.running) stop('stop button'); else run(); }
      if (act === 'stop') { if (STATE.running || STATE.busy) stop('stop button'); }
      if (act === 'one') { oneMove(); }
      if (act === 'cal') { setCalibration(!STATE.calibration); }
    }, true);

    var sel = wrap.querySelector('[data-role=speed]');
    sel.value = CONFIG.speed;
    sel.addEventListener('change', function () {
      CONFIG.speed = sel.value;
      note('speed: ' + CONFIG.speed);
    });

    bindKeys(doc);
    render();
    return true;
  }

  // Bound once. A rebuilt panel must not add a second handler, or Alt+S
  // would start and stop in the same key press.
  function bindKeys(doc) {
    if (STATE.keysBound) return;
    STATE.keysBound = true;
    doc.addEventListener('keydown', function (ev) {
      if (ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.key === 'l' || ev.key === 'L')) {
        ev.preventDefault();
        if (!STATE.running) learn();
      } else if (ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.key === 's' || ev.key === 'S')) {
        ev.preventDefault();
        if (STATE.running) stop('hotkey'); else run();
      } else if (ev.key === 'Escape') {
        if (!STATE.running && !STATE.busy) return;
        ev.preventDefault();
        stop('Escape');
      }
    }, true);
  }

  function drawMini() {
    var doc = panelDoc();
    var cv = doc.getElementById('ccrush-panel');
    if (!cv) return;
    var mini = cv.querySelector('canvas');
    if (!mini) return;
    var ctx = mini.getContext('2d');
    if (!ctx) return;

    var learned = STATE.learned;
    ctx.clearRect(0, 0, mini.width, mini.height);
    ctx.fillStyle = '#0b0e13';
    ctx.fillRect(0, 0, mini.width, mini.height);

    if (!learned) {
      ctx.fillStyle = 'rgba(238,244,255,.45)';
      ctx.font = '11px system-ui,sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('press 1. Learn', mini.width / 2, mini.height / 2);
      return;
    }

    var grid = learned.grid;
    var rows = grid.length, cols = grid[0].length;
    var size = Math.floor(Math.min((mini.width - 8) / cols, (mini.height - 8) / rows));
    var ox = Math.floor((mini.width - size * cols) / 2);
    var oy = Math.floor((mini.height - size * rows) / 2);
    var move = learned.moves && learned.moves[0];

    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var cellv = grid[r][c];
        var x = ox + c * size, y = oy + r * size;
        ctx.fillStyle = '#1a2130';
        ctx.fillRect(x, y, size - 1, size - 1);
        if (cellv && cellv.void) {
          ctx.strokeStyle = 'rgba(120,140,170,.35)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x + 2, y + 2);
          ctx.lineTo(x + size - 3, y + size - 3);
          ctx.stroke();
        } else if (cellv && cellv.ingredient) {
          ctx.beginPath();
          ctx.arc(x + size / 2, y + size / 2, size / 2 - 3, 0, Math.PI * 2);
          ctx.fillStyle = '#e0483d';
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,.7)';
          ctx.lineWidth = 1;
          ctx.stroke();
        } else if (cellv && cellv.color) {
          ctx.fillStyle = COLOR_CSS[cellv.color] || '#888';
          ctx.globalAlpha = cellv.unknown ? 0.4 : 1;
          ctx.fillRect(x + 1, y + 1, size - 3, size - 3);
          ctx.globalAlpha = 1;
          if (cellv.special === 'hstripe' || cellv.special === 'vstripe') {
            ctx.fillStyle = 'rgba(255,255,255,.85)';
            if (cellv.special === 'hstripe') ctx.fillRect(x + 1, y + Math.floor(size / 2) - 1, size - 3, 2);
            else ctx.fillRect(x + Math.floor(size / 2) - 1, y + 1, 2, size - 3);
          } else if (cellv.special === 'wrapped') {
            ctx.strokeStyle = 'rgba(255,255,255,.85)';
            ctx.lineWidth = 2;
            ctx.strokeRect(x + 3, y + 3, size - 7, size - 7);
          } else if (cellv.special === 'fish') {
            ctx.fillStyle = 'rgba(255,255,255,.9)';
            ctx.beginPath();
            ctx.arc(x + size * 0.55, y + size * 0.5, size * 0.16, 0, Math.PI * 2);
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(x + size * 0.4, y + size * 0.5);
            ctx.lineTo(x + size * 0.22, y + size * 0.36);
            ctx.lineTo(x + size * 0.22, y + size * 0.64);
            ctx.closePath();
            ctx.fill();
          }
          if (cellv.lock) {
            ctx.strokeStyle = 'rgba(20,20,24,.9)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x + 3, y + 3);
            ctx.lineTo(x + size - 3, y + size - 3);
            ctx.moveTo(x + size - 3, y + 3);
            ctx.lineTo(x + 3, y + size - 3);
            ctx.stroke();
          }
          if (cellv.blocker === 'jelly') {
            ctx.strokeStyle = '#7fd9ff';
            ctx.lineWidth = 2;
            ctx.strokeRect(x + 1.5, y + 1.5, size - 4, size - 4);
          }
        } else if (cellv && cellv.special === 'bomb') {
          ctx.fillStyle = '#111';
          ctx.fillRect(x + 1, y + 1, size - 3, size - 3);
          var g = ctx.createRadialGradient(x + size / 2, y + size / 2, 1, x + size / 2, y + size / 2, size / 2);
          g.addColorStop(0, '#fff');
          g.addColorStop(1, '#7b2cff');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x + size / 2, y + size / 2, size / 2 - 3, 0, Math.PI * 2);
          ctx.fill();
        } else if (cellv && cellv.blocker && cellv.blocker !== 'none') {
          ctx.fillStyle = BLOCKER_CSS[cellv.blocker] || '#555';
          ctx.globalAlpha = 0.75;
          ctx.fillRect(x + 1, y + 1, size - 3, size - 3);
          ctx.globalAlpha = 1;
          if (cellv.blocker === 'chocolate') {
            ctx.strokeStyle = '#ff9c5a';
            ctx.lineWidth = 2;
            ctx.strokeRect(x + 2, y + 2, size - 5, size - 5);
          }
        }
      }
    }

    if (move) {
      ctx.strokeStyle = '#ffe95c';
      ctx.lineWidth = 2;
      [move.a, move.b].forEach(function (p) {
        ctx.strokeRect(ox + p.c * size + 1, oy + p.r * size + 1, size - 3, size - 3);
      });
      ctx.beginPath();
      ctx.moveTo(ox + (move.a.c + 0.5) * size, oy + (move.a.r + 0.5) * size);
      ctx.lineTo(ox + (move.b.c + 0.5) * size, oy + (move.b.r + 0.5) * size);
      ctx.strokeStyle = 'rgba(255,233,92,.85)';
      ctx.stroke();
    }
  }

  // ---- calibration overlay -------------------------------------------

  function removeOverlay() {
    var el = STATE.overlayEl;
    if (el && el.parentNode) el.parentNode.removeChild(el);
    STATE.overlayEl = null;
    STATE.overlayDoc = null;
  }

  // One canvas fixed on top of the real game canvas. It shows the detected
  // box, the grid, the colour read for each cell and the top move, so you can
  // check the read against the real candies. It takes no mouse input.
  function drawCalibration() {
    // A failed Learn still keeps its read, so you can see what went wrong.
    var view = STATE.learned || STATE.lastRead;
    if (!STATE.calibration || !view) { removeOverlay(); return; }

    var board = view.board;
    var layer = board.primary;
    if (STATE.overlayEl && STATE.overlayDoc !== layer.doc) removeOverlay();

    var el = STATE.overlayEl;
    if (!el) {
      var stale = layer.doc.getElementById(OVERLAY_ID);
      if (stale) stale.remove();
      el = layer.doc.createElement('canvas');
      el.id = OVERLAY_ID;
      (layer.doc.body || layer.doc.documentElement).appendChild(el);
      STATE.overlayEl = el;
      STATE.overlayDoc = layer.doc;
    }

    var w = Math.max(1, Math.round(layer.own.width));
    var h = Math.max(1, Math.round(layer.own.height));
    var dpr = Math.min(2, (layer.win && layer.win.devicePixelRatio) || 1);
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
    }
    var s = el.style;
    s.position = 'fixed';
    s.left = layer.own.left + 'px';
    s.top = layer.own.top + 'px';
    s.width = w + 'px';
    s.height = h + 'px';
    s.zIndex = '2147483646';
    s.pointerEvents = 'none';
    s.display = 'block';

    var ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // The composite and this canvas both use CSS pixels, so only the frame
    // offset separates them.
    var ox = board.comp.left - layer.abs.left;
    var oy = board.comp.top - layer.abs.top;
    var bx = ox + board.box.left, by = oy + board.box.top;
    var bw = board.box.width, bh = board.box.height;
    var cw = bw / board.cols, ch = bh / board.rows;
    var r, c;

    for (r = 0; r < board.rows; r++) {
      for (c = 0; c < board.cols; c++) {
        var cellv = view.grid[r][c];
        var x = bx + c * cw, y = by + r * ch;
        if (cellv && cellv.color) {
          ctx.globalAlpha = cellv.unknown ? 0.1 : 0.22;
          ctx.fillStyle = COLOR_CSS[cellv.color] || '#888';
          ctx.fillRect(x, y, cw, ch);
        } else if (cellv && cellv.special === 'bomb') {
          ctx.globalAlpha = 0.35;
          ctx.fillStyle = '#7b2cff';
          ctx.fillRect(x, y, cw, ch);
        } else if (cellv && cellv.blocker && cellv.blocker !== 'none') {
          ctx.globalAlpha = 0.35;
          ctx.fillStyle = BLOCKER_CSS[cellv.blocker] || '#666';
          ctx.fillRect(x, y, cw, ch);
        }
      }
    }
    ctx.globalAlpha = 1;

    ctx.strokeStyle = 'rgba(40,215,255,.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (r = 0; r <= board.rows; r++) {
      ctx.moveTo(bx, by + r * ch);
      ctx.lineTo(bx + bw, by + r * ch);
    }
    for (c = 0; c <= board.cols; c++) {
      ctx.moveTo(bx + c * cw, by);
      ctx.lineTo(bx + c * cw, by + bh);
    }
    ctx.stroke();

    if (cw >= 26 && ch >= 22) {
      ctx.font = '10px system-ui,sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,.6)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      for (r = 0; r < board.rows; r++) {
        for (c = 0; c < board.cols; c++) {
          ctx.fillText(r + ',' + c, bx + c * cw + 3, by + r * ch + 2);
        }
      }
    }

    ctx.strokeStyle = '#39ff88';
    ctx.lineWidth = 2;
    ctx.strokeRect(bx + 1, by + 1, bw - 2, bh - 2);

    var move = view.moves && view.moves[0];
    if (move) {
      var ax = bx + (move.a.c + 0.5) * cw, ay = by + (move.a.r + 0.5) * ch;
      var ex = bx + (move.b.c + 0.5) * cw, ey = by + (move.b.r + 0.5) * ch;
      [move.a, move.b].forEach(function (p) {
        ctx.fillStyle = 'rgba(255,233,92,.18)';
        ctx.fillRect(bx + p.c * cw, by + p.r * ch, cw, ch);
        ctx.strokeStyle = '#ffe95c';
        ctx.lineWidth = 2;
        ctx.strokeRect(bx + p.c * cw + 1, by + p.r * ch + 1, cw - 2, ch - 2);
      });
      ctx.strokeStyle = '#ffe95c';
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      var ang = Math.atan2(ey - ay, ex - ax);
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - 11 * Math.cos(ang - 0.45), ey - 11 * Math.sin(ang - 0.45));
      ctx.lineTo(ex - 11 * Math.cos(ang + 0.45), ey - 11 * Math.sin(ang + 0.45));
      ctx.closePath();
      ctx.fillStyle = '#ffe95c';
      ctx.fill();
    }

    var unread = 0;
    view.grid.forEach(function (row) {
      row.forEach(function (c) { if (!c || !c.color) unread++; });
    });
    var text = 'ccrush read ' + board.rows + 'x' + board.cols + ' - cell ' + Math.round(cw) + 'x' + Math.round(ch)
      + ' - ' + Math.round((100 * (board.rows * board.cols - unread)) / (board.rows * board.cols)) + '% colour'
      + (move ? ' - top score ' + move.score : '');
    ctx.font = '11px system-ui,sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(8,12,20,.85)';
    ctx.fillRect(2, 2, ctx.measureText(text).width + 10, 17);
    ctx.fillStyle = '#28d7ff';
    ctx.fillText(text, 7, 6);
  }

  function setCalibration(on) {
    STATE.calibration = !!on;
    note('calibration ' + (STATE.calibration ? 'on' : 'off'));
    render();
  }

  function render() {
    var doc = panelDoc();
    var panel = doc.getElementById('ccrush-panel');
    if (!panel) return;

    var status = panel.querySelector('[data-role=status]');
    var moveEl = panel.querySelector('[data-role=move]');
    var execBtn = panel.querySelector('[data-role=exec]');
    var hudEl = panel.querySelector('[data-role=hud]');
    if (hudEl) {
      hudEl.textContent = hudText();
      hudEl.setAttribute('data-pace', paceOf(STATE.plan, STATE.movesLeft));
    }

    var text = STATE.status;
    if (STATE.running) text = 'running - ' + STATE.moves + ' moves';
    else if (STATE.lastError) text = 'error: ' + STATE.lastError;
    else if (STATE.lastStop) text = 'stopped: ' + STATE.lastStop;
    if (status) status.textContent = text;

    if (execBtn) {
      execBtn.textContent = STATE.running ? '⏹ Stop' : '▶️ Auto Win';
      execBtn.setAttribute('data-act', STATE.running ? 'stop' : 'exec');
    }

    var calBtn = panel.querySelector('[data-act=cal]');
    if (calBtn) calBtn.classList.toggle('on', STATE.calibration);

    if (moveEl) moveEl.textContent = movesText();

    var planEl = panel.querySelector('[data-role=plan]');
    if (planEl) planEl.textContent = planText();

    drawMini();
    drawCalibration();
  }

  // Auto reset when the page or the canvas changes (new level, restart).
  function tick() {
    STATE.tickCount++;
    if (location.href !== STATE.url) {
      STATE.url = location.href;
      STATE.learned = null;
      STATE.lastRead = null;
      STATE.lastStop = '';
      STATE.status = 'page changed - learn again';
      render();
    }
    if (STATE.tickCount % 3 === 0 && !STATE.running) {
      var list = discover();
      var el = list.length ? list[0].el : null;
      if (STATE.canvasEl && el && el !== STATE.canvasEl) {
        STATE.learned = null;
        STATE.lastRead = null;
        STATE.canvasEl = el;
        STATE.status = 'new board - learn again';
        render();
      }
      if (!panelDoc().getElementById('ccrush-panel')) {
        STATE.panel = null;
        buildPanel();
      }
    }
    if (STATE.panel && !STATE.panel.isConnected) {
      STATE.learned = null;
      STATE.panel = null;
      buildPanel();
    }
    if (STATE.calibration) drawCalibration(); // follows the canvas on scroll
  }

  function frameRole() {
    if (window.top === window) return 'top';
    try {
      void window.top.document;
      return 'child';
    } catch (e) {
      return 'isolated';
    }
  }

  // The panel is shown at once, even before a canvas is found, so a silent
  // failure is impossible. Its status line says what the bot is waiting for.
  function boot() {
    if (STATE.booted) return;
    var role = frameRole();
    if (role === 'child') {
      // The top frame usually owns the panel. If it has none after a few
      // seconds, it cannot read this frame, so build one here instead.
      setTimeout(function () {
        var topPanel = null;
        try { topPanel = window.top.document.getElementById('ccrush-panel'); } catch (e) { topPanel = null; }
        if (topPanel || STATE.booted) return;
        startPanel();
      }, 5000);
      return;
    }
    startPanel();
  }

  function startPanel() {
    if (STATE.booted) return;
    STATE.booted = true;
    STATE.hostDoc = document;

    var buildTries = 0;
    (function build() {
      STATE.status = 'looking for the game canvas';
      if (!buildPanel()) {
        if (++buildTries > 600) return note('ccrush: the page body is not ready, no panel');
        return setTimeout(build, 250);
      }
      note('panel is up. Looking for the game canvas...');
      watch();
    })();
  }

  function watch() {
    var tries = 0;
    (function look() {
      var list = [];
      try { list = discover(); } catch (e) { list = []; }

      if (list.length) {
        STATE.canvasEl = list[0].el;
        if (!STATE.timer) STATE.timer = setInterval(tick, 800);
        if (STATE.status.indexOf('looking') === 0) { STATE.status = 'ready - press Learn'; render(); }
        note('panel ready. Learn first, then Execute. The target button shows the read on the game canvas. Hotkeys: Alt+L, Alt+S, Escape.');
        return;
      }

      if (STATE.crossOrigin) {
        STATE.status = 'the game is in a cross-origin frame (' + STATE.crossOrigin + ') - open the game in its own tab';
        render();
        note('ccrush: the game is in a cross-origin frame (' + STATE.crossOrigin + '). Open the game in its own tab so the panel can read the canvas.');
        return;
      }

      if (++tries > 300) {
        STATE.status = 'no game canvas found - start a level, then reload';
        render();
        return note('ccrush: no game canvas found. Start a level and reload.');
      }
      setTimeout(look, 1000);
    })();
  }

  var api = {
    version: CORE.version,
    learn: learn,
    execute: run,
    stop: stop,
    oneMove: oneMove,
    readBoard: readBoard,
    getState: function () { return STATE; },
    getMoves: function () { return (STATE.learned && STATE.learned.moves) || []; },
    setSpeed: function (name) { if (CONFIG.speeds[name]) CONFIG.speed = name; return CONFIG.speed; },
    calibrate: function (on) { setCalibration(on == null ? !STATE.calibration : on); return STATE.calibration; },
    goals: function () { return STATE.goals; },
    search: function (opts) {
      if (!STATE.learned) return [];
      return searchMoves(STATE.learned.grid, opts || { movesLeft: STATE.movesLeft });
    },
    // Raw per-cell features of the last read. Used to tune the classifier.
    stats: function () { return { cells: STATE.lastStats, dims: STATE.lastDims }; },
    // The moves counter is drawn on the game canvas, so the bot cannot read it.
    // Set it by hand after Learn: CCRush.setMoves(21).
    setMoves: function (n) {
      STATE.movesLeft = n == null || !isFinite(n) ? null : Math.max(0, Math.round(n));
      render();
      return STATE.movesLeft;
    },
    plan: function (plies) {
      if (STATE.plan && plies == null) return STATE.plan;
      if (!STATE.learned) return null;
      return planMoves(STATE.learned.grid, { plies: plies == null ? 5 : plies });
    },
    setGrid: function (rows, cols) {
      CONFIG.manual = CONFIG.manual || {};
      CONFIG.manual.rows = rows;
      CONFIG.manual.cols = cols;
      STATE.learned = null;
      return CONFIG.manual;
    },
    setBox: function (x, y, w, h) {
      CONFIG.manual = CONFIG.manual || {};
      CONFIG.manual.box = x == null ? null : { left: x, top: y, width: w, height: h, auto: false };
      STATE.learned = null;
      return CONFIG.manual;
    },
    core: CORE
  };
  window[API_KEY] = api;
  window.CCRush = api;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
    setTimeout(function () { if (!STATE.panel) boot(); }, 3000);
  } else {
    boot();
  }
})();

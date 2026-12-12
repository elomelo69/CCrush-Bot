# ccrush bot

A Tampermonkey userscript that plays Candy Crush Saga on Facebook.
It learns the board first, shows the best move, and only then executes.

The bot never swaps blindly. It reads the grid, scores every legal move, and
stops when the board is not clear or not safe.

---

## 1. What it does

The bot has no level table. It learns the number of rows and columns, the
holes, the blockers and the goals from the pixels on every scan, so the same
code runs on a plain board, a cut-out board or a jelly level.

**Phase 1 - Learn** (`🔍 1. Learn`)

- Finds the game `<canvas>` on the page, also inside same-origin iframes.
- Composites the canvas layers in paint order and reads the pixels.
- Finds the playfield and the grid size (rows, columns, cell size).
- Reads each cell with cell-relative sampling, so shadows, highlights and
  level tints do not break the colour names.
- Names standard candies, striped candies, wrapped candies, colour bombs and
  the blockers on the board, grouped by job:
  - `underlay` - jelly under a candy
  - `immobile` - frosting, meringue, waffle (holds its cell)
  - `mobile` - licorice swirl (drops with gravity)
  - `hazard` - chocolate (spreads if it is not hit)
- Marks a hole in the board as `VOID`, and drops nothing through it. A swap
  into or out of a void cell is never scored or attempted.
- Reads a lock as a candy with a dark X, and an ingredient as a collectible
  that must reach the bottom row.
- Measures the colour depth of each cell, so a pale white icing or cream
  blocker is a blocker, not a light candy.
- Measures one hue shift for the whole level, so a tinted level keeps all six
  colour names apart (orange does not become yellow).
- Builds the 2D grid, finds every legal swap, simulates the result, and ranks
  the moves:
  1. special combos (bomb + bomb, bomb + special, wrapped + wrapped,
     striped + wrapped, striped + striped)
  2. creating a colour bomb, then a wrapped, then a striped candy
  3. clearing blockers, and bigger clears
- Draws a small board preview in the panel and highlights the top swap with
  its score and match type. Nothing is clicked yet.
- Plays the best move forward a few steps and shows the next 3 moves plus a
  rough count of the moves that clear the blocked cells (see Plan).

### Special candy rules in the simulator

| Shape | Creates | Note |
| --- | --- | --- |
| 3 in a row or column | nothing | clears and damages neighbours |
| 4 in a row | vertical striped | clears its column |
| 4 in a column | horizontal striped | clears its row |
| 2x2 square | Swedish Fish | swims to goal tiles |
| 5 in a straight line | colour bomb | clears one colour |
| L or T shape | wrapped | two 3x3 blasts |

Combos: bomb+bomb, bomb+striped, bomb+wrapped, bomb+fish, striped+wrapped,
striped+striped, wrapped+wrapped, fish+fish, fish+striped, fish+wrapped. Each
one has its own score, so the planner picks the strongest legal swap first.

After every swap the simulator runs the clear, the blocker damage, the drop
and a refill, then repeats the new matches as a cascade for up to 6 steps, the
same limit the game uses. A tight level (`goals / moves > 1.5`) pushes a swap
that clears nothing and opens nothing down the list.

### Look-ahead search

Learn does more than score the swaps it can see.

- The best 6 swaps are each played forward with 6 random refill samples, so the
  unknown candies from the dispensers become part of the decision.
- Each sample also scores the best move on the new board. This finds setups:
  a colour bomb that can reach a striped candy next turn, a wrapped candy that
  lands next to another one.
- The result is a look-ahead value per swap. The panel shows it as `look 1080`,
  next to the goals the swap is expected to clear.
- All random samples are seeded, so the same board gives the same answer.

Measured in Node on a random 9x9 board: 14 ms to list the legal moves, 106 ms
for a 6 swap x 6 sample search. In the browser on the 7x8 test board Learn took
61 ms in total, with 32 ms in the search.

### Goals and pace

The HUD line in the panel shows `Moves`, `Goals` and `Pace`.

- `Goals` is the count of jelly, blockers, chocolate, locks and ingredients on
  the board right now. The bot reads them from the pixels, so it needs no
  level table.
- `Pace` compares the rough move count with the moves left: `safe`, `tight` or
  `short`.
- The bot reads the moves counter and the goal numbers on the HUD band above
  the board with a built-in 5x7 digit font. White text on the pink bar becomes
a number, and the leftmost number is the moves counter.
- If the HUD text cannot be read, the line shows `Moves: ?`. Type it once with
  `CCRush.setMoves(21)`; the bot lowers it by one after each move.
- After every move the bot reads the counter again. `Auto Win` stops at 0
  moves instead of wasting a heart.

### Plan

The plan block in the panel answers "how many moves does this level need?"
as a rough count:

```
plan (rough)
1. (1,1) -> (1,2) match 4
2. (4,3) -> (4,4) striped
3. (0,0) -> (1,0) match 3
about 12 moves to clear 9 blocked cells
```

![Panel with the plan block](docs/panel-plan.png)

The bot simulates the best move, drops the candies, and refills the top with
guessed colours. The new candies are a guess, so line 2 and 3 are a plan, not
a promise. Line 1 is the real best move on the board you learned.

The move count comes from the blocked cells on the board (jelly, icing,
chocolate, licorice). The bot cannot read a goal like "collect 128 blue" from
the canvas, so for a collect goal it says `no blocked cells seen - the goal
count is not readable` and you count that goal yourself.

**Phase 2 - Execute** (`▶️ 2. Execute` / `💡 1 Move`)

- Runs Learn first if the current board was not learned.
- Sends a real pointer drag (`pointerdown` -> `pointermove` -> `pointerup`,
  plus mouse and click fallback) on the top element at the two cell centres.
- Waits until the canvas pixels stop changing, so cascades finish.
- Learns again, then plays the next move.
- Stops immediately when a guard trips.

**Guards**

| Guard | Result |
| --- | --- |
| No learned board | Learn runs first |
| No legal move | Stops with `no valid move` |
| Board did not change after a swap | One retry, then stops |
| Swap did not register | Retry only if the pixels did **not** change |
| Board does not settle in time | Stops |
| Board cannot be read (popup, level end, tainted canvas) | Stops after N misses |
| `Escape` or `⏹ Stop` | Stops at once |
| Move limit (300) | Stops |
| Page or canvas changed (new level, restart) | Learned state resets |

---

## 2. Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) in Chrome, Edge, Firefox
   or Safari.
2. Open the raw build:
   `https://raw.githubusercontent.com/elomelo69/CCrush-Bot/main/dist/ccrush-bot.user.js`
   Tampermonkey shows an install page. Click **Install**.
   You can also open `dist/ccrush-bot.user.js` from a clone or a release asset.
3. Open `https://www.facebook.com/` and start a Candy Crush Saga level.
4. Reload the page once after install. The `ccrush bot` panel appears at the
   bottom right of the window.

`dist/ccrush-bot.meta.js` holds only the metadata block. Tampermonkey uses it
for automatic updates, so leave `@updateURL` and `@downloadURL` pointing at the
raw `dist/` files on the `main` branch.

The header matches `*.facebook.com`, `*.king.com`, `*.candycrush.com`,
`*.candycrushsaga.com` and `*.candycrushsodasaga.com`. The script runs in
frames (there is no `@noframes` tag), so it also starts inside the game frame
when that frame is on one of these hosts.

---

## 3. Workflow

1. Open a level and wait until the board is visible and animations stopped.
2. Click `🔍 1. Learn`.
   The status line shows `learned 9x9 - 14 moves` and the preview shows the
   top swap. Check that the preview looks like the real board.
3. Click `🎯` to show the read on the real game canvas: the detected box in
   green, the grid lines, each cell index and the top move in yellow. Use it
   to check the read. Click `🎯` again to hide it.
4. Click `💡 1 Move` to play only that move, or `▶️ 2. Execute` to keep playing.
5. Click `⏹ Stop` or press `Escape` to abort at any time.
6. Read the plan block under the preview for the next moves and a rough move
   count. Learn again after each move to refresh it.
7. If the preview looks wrong, press `1. Learn` again on a still board.
   If it is still wrong, see Troubleshooting.

![Calibration overlay on a test board](docs/calibration-overlay.png)

The image above is a test board, not Facebook. The green box is the detected
playfield, the cyan lines are the grid, and the yellow pair is the top move.

### Hotkeys

| Key | Action |
| --- | --- |
| `Alt + L` | Learn |
| `Alt + S` | Execute / Stop |
| `Escape` | Abort at once |

### Speed

`Fast`, `Normal`, `Safe` change the drag step count, the settle poll rate and
the maximum wait for cascades. Use `Safe` on a slow connection or a slow
machine. Use `Fast` only when the board settles quickly.

### Console API

The panel is optional. The same functions are on `window.CCRush`:

```js
CCRush.learn();          // read and score the board
CCRush.oneMove();        // play the top move once
CCRush.execute();        // play until Stop, Escape or a guard trips
CCRush.stop();
CCRush.getMoves();       // ranked moves for the learned board
CCRush.plan();           // next moves + rough move count for the learned board
CCRush.setSpeed('safe');
CCRush.calibrate(true);  // draw the read on the game canvas
CCRush.calibrate(false);
CCRush.setGrid(9, 9);    // manual grid size if detection is wrong
CCRush.setBox(0, 0, 600, 600); // manual playfield box in canvas pixels
CCRush.readBoard();      // raw read: grid + board meta
CCRush.goals();          // goal counts of the last read
CCRush.setMoves(21);     // moves left, by hand (the counter is in the canvas)
CCRush.plan();           // next moves + rough move count
CCRush.stats();          // raw per-cell features, for tuning the classifier
```

---

## 4. Troubleshooting Facebook and iframe quirks

**No panel**

- Reload the page after installing.
- Check that Tampermonkey is enabled for `facebook.com` and for the game host.
- If the game runs in a cross-origin iframe, the top page cannot read the
  canvas. Open the game frame in its own tab. The script then starts inside
  that tab and the panel works there.
- The console message `[ccrush] the game is in a cross-origin frame` means the
  browser blocked the read. This is expected and cannot be bypassed.

**Panel shows `no valid move`**

- The board is mid-animation. Wait, then press `1. Learn` again.
- A popup or a "level complete" screen is open. Close it and learn again.

**Preview does not match the board**

- Click `🎯` and compare the green box and the grid lines with the real
  candies. The coloured tint shows the colour the bot read for each cell.
- Wrong grid size. Run `CCRush.setGrid(rows, cols)` in the console, then learn.
- Wrong playfield box. Run `CCRush.setBox(x, y, w, h)` in canvas pixels.
- Colours are shifted by a level tint. Learn again on a full, still board.
- Very low zoom or a scaled canvas can blur cells. Use 100% browser zoom.

**`cannot read canvas pixels (tainted ...)`**

- The canvas holds an image from another origin. The browser blocks pixel
  reads. Nothing can be done from a userscript; open the game directly on a
  supported host.

**Moves fire but the board does not change**

- The game may ignore synthetic pointer events. Try `Safe` speed first.
- If it still fails, the game build changed its input handling. The dispatch
  fallback covers `pointer*`, `mouse*` and `click`; report the issue.

**The bot plays one move and stops**

- That is a guard, not a crash. The status line gives the reason. Read it,
  fix the board state, then Execute again.

---

## 5. Repository layout

```
src/ccrush-bot.user.js     the whole userscript (single file, no runtime deps)
build/build.mjs            validate, version check, write dist/
dist/ccrush-bot.user.js    install this
dist/ccrush-bot.meta.js    metadata only, for auto-update
tests/board-scorer.test.mjs unit tests for the board logic
tests/browser-smoke.py     browser smoke test (needs Playwright)
js/, userscript/, *.py     older bot work kept for reference
```

`src/ccrush-bot.user.js` has two blocks:

- **pure core** - grid, matching, scoring, validation. No DOM, no timers.
  It exports itself when `module.exports` exists, so the test loads the real
  file.
- **browser part** - canvas discovery, compositing, panel, input, guards.

---

## 6. Build and test

```bash
npm run build          # validate + write dist/
npm run build:bump     # bump patch version, then build
npm test               # unit tests (no dependencies needed)
npm run check          # build, new tests and the older bot checks

# optional browser smoke test: draws a 9x9 board, injects dist/, checks
# the panel, the read grid, the preview and the swap guard
python3 tests/browser-smoke.py
```

The smoke test needs Playwright with Chromium. It does not use Facebook or the
network. It checks 19 points: panel build, Learn on a 9x9 board, all 81 cells read
correctly, the preview text, the calibration overlay, pointer events sent, and
the stop guard on a board that does not change.

The build fails on:

- a missing or wrong header field (`@run-at` must be `document-start`,
  `@grant` must be `none`)
- a version that does not match `package.json`
- `@require`, `@resource`, `@noframes`, inline `<script>`
- a syntax error (checked with `node:vm`, the code is not run)

The build writes the version, build time and a short `sha256` into the built
file, so you can see which build is installed.

---

## 7. What is checked, and what is not

Checked in the Node tests: the shape rules above, the combo scores, gravity
through voids, fences, locks, ingredient drops, goal counts, pace, ranking,
and every digit of the built-in font.

Checked in the browser on four mock boards: void cutouts, jelly, frosting,
chocolate, licorice, a lock, a 7x8 board and a plain 8x9 board.

Not checked on the real game yet: the HUD digits, the fence picture, fish and
lucky candy sprites, and the goal-card icons.

## 8. What is not automatic yet

- **Moves counter.** It is text on the game canvas. Without OCR the bot cannot
  read it, so use `CCRush.setMoves(n)`.
- **Goal cards.** "Collect 40 blue" or "clear 3 cakes" sit on the HUD as
  sprites. The bot counts the entities on the board instead.
- **Ingredient, fish and lucky candy sprites.** The core models them
  (`ingredient`, drop scoring, gravity), but the sprite test is not tuned on a
  real board yet, so a cherry can read as an empty cell.
- **Fences and barriers.** The core stops a swap across a stored bar, but the
  visual fence test is not tuned on a real board yet.
- **Colour bomb + fish, colour bomb + wrapped.** The colour bomb is scored and
  simulated; the fish and wrapped parts are counted as a plain special hit.

All of these need one screenshot of the real game with the calibration overlay
on. Send that, and the tests get tuned to it.

## 9. Limits

- The classifier is a set of measured heuristics, not a trained model. It can
  misread a cell on an unusual level or a heavy animation. The Learn preview
  exists so you can see the read before you trust it.
- Pixel reads need a same-origin canvas. Cross-origin frames are reported, not
  bypassed.
- No network calls, no analytics, no remote code. Zero runtime dependencies.
- Use it only where the site rules allow automation. You use it at your own
  risk.

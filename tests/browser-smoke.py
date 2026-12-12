"""Browser smoke test for dist/ccrush-bot.user.js.

Draws a 9x9 board on a canvas with known colours, injects the built userscript,
then checks discovery, grid detection, cell reading, preview and the swap guard.

Run:  python tests/browser-smoke.py
It needs Playwright with Chromium. It does not use Facebook or the network.
"""

import json
import sys
from playwright.sync_api import sync_playwright

PALETTE = ['red', 'orange', 'yellow', 'green', 'blue', 'purple']
RGB = {
    'red': '#e33b3b', 'orange': '#f08a2a', 'yellow': '#f2d22e',
    'green': '#4cc44c', 'blue': '#3a7bf0', 'purple': '#a259d6',
}

PAGE = """
<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:#2b2b33;height:100%}
#wrap{position:absolute;left:40px;top:70px}
canvas{display:block;width:540px;height:540px}
</style></head><body>
<div id="wrap"><canvas id="game" width="540" height="540"></canvas></div>
<script>
const RGB = __RGB__;
const COLS = __COLS__;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
let seed = 12345;
function rnd(){ seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
function pick(){ return Math.floor(rnd() * 6); }
function hasMatch(g){
  for (let r=0;r<9;r++) for (let c=0;c<9;c++){
    if (c<7 && g[r][c]===g[r][c+1] && g[r][c]===g[r][c+2]) return true;
    if (r<7 && g[r][c]===g[r+1][c] && g[r][c]===g[r+2][c]) return true;
  }
  return false;
}
let grid;
do { grid = []; for (let r=0;r<9;r++){ const row=[]; for (let c=0;c<9;c++) row.push(pick()); grid.push(row);} } while (hasMatch(grid));
window.__EXPECTED__ = grid.map(row => row.map(i => COLS[i]));

ctx.fillStyle = '#140d24';
ctx.fillRect(0,0,540,540);
for (let r=0;r<9;r++) for (let c=0;c<9;c++){
  const name = COLS[grid[r][c]];
  ctx.fillStyle = RGB[name];
  ctx.fillRect(c*60+4, r*60+4, 52, 52);
  ctx.fillStyle = 'rgba(255,255,255,.18)';
  ctx.beginPath(); ctx.arc(c*60+22, r*60+20, 7, 0, 6.3); ctx.fill();
}
window.__EVENTS__ = 0;
['pointerdown','pointermove','pointerup','mousedown','mouseup','click'].forEach(t => {
  canvas.addEventListener(t, () => { window.__EVENTS__++; }, true);
});
</script></body></html>
""".replace('__RGB__', json.dumps(RGB)).replace('__COLS__', json.dumps(PALETTE))

checks = []


def check(name, ok, detail=''):
    checks.append((name, ok, detail))
    print(('  ok   ' if ok else '  FAIL ') + name + (('  -> ' + str(detail)) if detail else ''))


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={'width': 900, 'height': 760})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.set_content(PAGE)
        page.add_script_tag(path='dist/ccrush-bot.user.js')

        page.wait_for_selector('#ccrush-panel', timeout=15000)
        check('panel is built', True)
        check('status starts ready', 'ready' in page.inner_text('#ccrush-panel [data-role=status]'))
        check('buttons exist',
              page.locator('#ccrush-panel button[data-act=learn]').count() == 1
              and page.locator('#ccrush-panel button[data-act=one]').count() == 1
              and page.locator('#ccrush-panel button[data-role=exec]').count() == 1)

        page.click('#ccrush-panel button[data-act=learn]')
        page.wait_for_function(
            "document.querySelector('#ccrush-panel [data-role=status]').textContent.indexOf('learned') >= 0",
            timeout=10000)
        status = page.inner_text('#ccrush-panel [data-role=status]')
        check('learn reports 9x9', 'learned 9x9' in status, status)

        info = page.evaluate("""() => {
          const s = window.CCRush.getState();
          const l = s.learned;
          return l ? {
            grid: l.grid.map(r => r.map(c => c.blocker && c.blocker !== 'none' ? c.blocker : (c.special === 'bomb' ? 'bomb' : c.color))),
            moves: l.moves.length,
            rows: l.board.rows, cols: l.board.cols,
            auto: l.board.box.auto,
            top: l.moves[0] || null
          } : null;
        }""")
        check('board was read', info is not None)
        if info:
            check('grid size 9x9 detected', info['rows'] == 9 and info['cols'] == 9, (info['rows'], info['cols']))
            check('playfield box was auto detected', info['auto'] is True)
            expected = page.evaluate('window.__EXPECTED__')
            bad = []
            if info['rows'] == 9 and info['cols'] == 9:
                bad = [(r, c, info['grid'][r][c], expected[r][c])
                       for r in range(9) for c in range(9) if info['grid'][r][c] != expected[r][c]]
                check('all 81 cells read correctly', len(bad) == 0, bad[:6])
            else:
                check('all 81 cells read correctly', False, 'wrong grid size, skipped')
            check('moves were found', info['moves'] > 0, info['moves'])
            if info['top']:
                m = info['top']
                d = abs(m['a']['r'] - m['b']['r']) + abs(m['a']['c'] - m['b']['c'])
                check('top move is adjacent', d == 1, m)

        move_text = page.inner_text('#ccrush-panel [data-role=move]')
        check('preview text shows the swap', '<->' in move_text and 'score' in move_text, move_text)

        page.click('#ccrush-panel button[data-act=cal]')
        page.wait_for_timeout(200)
        cal = page.evaluate("""() => {
          const el = document.getElementById('ccrush-overlay');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const d = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
          let painted = 0;
          for (let i = 3; i < d.length; i += 4) if (d[i]) painted++;
          return { w: Math.round(r.width), h: Math.round(r.height),
                   left: Math.round(r.left), top: Math.round(r.top), painted };
        }""")
        check('calibration overlay is drawn', cal is not None, cal)
        if cal:
            check('overlay covers the game canvas',
                  cal['w'] == 540 and cal['h'] == 540
                  and abs(cal['left'] - 40) <= 1 and abs(cal['top'] - 70) <= 1, cal)
            check('overlay has visible pixels', cal['painted'] > 500, cal['painted'])
        page.click('#ccrush-panel button[data-act=cal]')
        page.wait_for_timeout(150)
        check('overlay turns off',
              page.evaluate("document.getElementById('ccrush-overlay') === null"))

        before = page.evaluate('window.__EVENTS__')
        page.click('#ccrush-panel button[data-act=one]')
        # An expression, not an arrow function: Playwright would treat a
        # function object as a truthy value and return at once.
        page.wait_for_function(
            "window.CCRush.getState().status.indexOf('one move failed') >= 0"
            " || window.CCRush.getState().status.indexOf('one move done') >= 0",
            timeout=25000)
        after = page.evaluate('window.__EVENTS__')
        check('pointer and mouse events were sent', after - before >= 10, after - before)
        status = page.evaluate('window.CCRush.getState().status')
        check('static board stops after one move', 'did not change' in status, status)
        panel_status = page.inner_text('#ccrush-panel [data-role=status]')
        check('panel shows the error', 'did not change' in panel_status, panel_status)

        page.screenshot(path='/tmp/ccrush-shot.png')
        check('no page errors', not errors, errors)
        browser.close()

    failed = [c for c in checks if not c[1]]
    print('')
    print('%d passed, %d failed' % (len(checks) - len(failed), len(failed)))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())

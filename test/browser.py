"""Touch UI end-to-end checks. Run with Python + Playwright + Chromium."""
from pathlib import Path
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from functools import partial
import os

from playwright.sync_api import sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


root = Path(__file__).resolve().parents[1]
http = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(root)))
Thread(target=http.serve_forever, daemon=True).start()
url = 'http://127.0.0.1:' + str(http.server_port) + '/'
errors = []


def visit(browser, w, h, disabled=False):
    p = browser.new_page(viewport={'width': w, 'height': h}, has_touch=True, is_mobile=w<800)
    p.set_default_timeout(3500)
    p.on('pageerror', lambda exc: errors.append(str(exc)))
    p.route('**/*', lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    p.add_init_script('let seed=77; Math.random=()=> (seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296')
    if disabled:
        p.add_init_script("""Object.defineProperty(window,'localStorage',{get(){throw new Error('blocked')}})""")
    p.goto(url)
    return p


def press_and_hold(page, cell):
    session = page.context.new_cdp_session(page)
    rect = cell.bounding_box()
    session.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [
        {'x':rect['x']+rect['width']/2, 'y':rect['y']+rect['height']/2}]})
    page.wait_for_timeout(580)
    session.send('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})


def snapshot(page):
    return page.locator('.cell').evaluate_all('cells => cells.map(c=>c.dataset.view)')


def gameplay(page):
    assert page.locator('.closed').count()==81
    page.locator('.cell').nth(40).tap()
    assert page.locator('.exposed').count()>0
    page.tap('#hint')
    assert page.locator('.clue').count()==1
    i = page.locator('.closed').first.get_attribute('data-index')
    target = page.locator('[data-index="'+i+'"]')
    press_and_hold(page,target)
    assert page.inner_text('#flags')=='9' and 'flagged' in target.get_attribute('class')
    target.click(button='right')
    assert page.inner_text('#flags')=='10'
    page.tap('#flag')
    target.tap()
    page.tap('#open')
    target.tap()
    assert page.inner_text('#flags')=='9'
    start = snapshot(page)
    page.tap('#pause')
    stamp = page.inner_text('#clock')
    page.wait_for_timeout(1100)
    assert page.inner_text('#clock')==stamp
    page.tap('#confirm')
    page.tap('#new')
    page.tap('#dismiss')
    assert start==snapshot(page)
    page.reload()
    assert start==snapshot(page) and page.inner_text('#flags')=='9'
    target.focus()
    page.keyboard.press('f')
    assert page.inner_text('#flags')=='10'
    page.locator('[data-index="0"]').focus()
    page.keyboard.press('ArrowRight')
    assert page.evaluate("document.activeElement.dataset.index")=='1'
    page.keyboard.press('p')
    assert page.locator('dialog').is_visible()
    page.keyboard.press('p')
    page.select_option('#size','hard')
    assert page.locator('.cell').count()==480
    page.locator('#area').scroll_into_view_if_needed()
    # Dragging an unopened board must scroll without starting a new game.
    session = page.context.new_cdp_session(page)
    rect = page.locator('#area').bounding_box()
    start_x = rect['x'] + rect['width']*.65
    start_y = rect['y'] + rect['height']*.4
    for i in range(8):
        session.send('Input.dispatchTouchEvent', {
            'type': 'touchMove' if i else 'touchStart',
            'touchPoints':[{'x':start_x-i*16,'y':start_y}]})
    session.send('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})
    assert page.locator('.closed').count()==480
    page.wait_for_function("document.getElementById('area').scrollLeft > 0")
    page.wait_for_function("""() => {
        const a = document.getElementById("area");
        if (a.scrollLeft !== window.previousX) {
            window.previousX = a.scrollLeft; window.still = 0;
        }
        return ++window.still > 5;
    }""")
    page.tap('#fit')
    assert page.eval_on_selector('#area','a=>a.scrollWidth<=a.clientWidth+1')
    page.tap('#plus')
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    page.select_option('#size','easy')
    assert page.locator('.exposed').count()>0
    for mode in ['RPG_SIMPLE','RPG_LAYERED']:
        page.tap('[data-mode="'+mode+'"]')
        page.locator('.cell').nth(40).tap()
        if mode=='RPG_LAYERED':
            assert page.locator('.cell[aria-label$="宝箱"]').count()>=2
            for chest in reversed(page.locator('.cell[aria-label$="宝箱"]').all()):
                chest.tap()
            assert 'つるはし 10' in page.inner_text('#items') and '剣 2' in page.inner_text('#items')
            wall = page.locator('.cell[aria-label$="壁"]').first
            wall.tap()
            assert 'つるはし 9' in page.inner_text('#items')
        state, items = snapshot(page), page.inner_text('#items')
        page.reload()
        assert state==snapshot(page) and items==page.inner_text('#items')
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    page.tap('#help')
    page.tap('#confirm')
    page.tap('#new')
    page.tap('#confirm')
    assert page.locator('.closed').count()==81


def descend(page, mode):
    page.goto(url+'?mode='+mode)
    tiles = page.locator('.cell')
    tiles.nth(40).tap()
    def board():
        key = 'sweep.v1.RPG_'+mode.upper()+'.easy'
        return page.evaluate("k => JSON.parse(localStorage.getItem(k)).board?.flat()",key)
    if mode=='layered':
        for i,cell in enumerate(board()):
            if cell[2] in ('sword','pickaxe'):
                tiles.nth(i).tap()
    else:
        for i,cell in enumerate(board()):
            if cell[0]=='enemy':
                tiles.nth(i).tap()
    for kind in ['treasure','stairs']:
        index = next(i for i,c in enumerate(board()) if c[0]==kind and
                     (kind=='stairs' or c[2]=='key'))
        if board()[index][3]:
            tiles.nth(index).tap()
        if board()[index][1]==0 and not (mode=='layered' and kind=='stairs'):
            tiles.nth(index).tap()
        tiles.nth(index).tap()
        if kind=='treasure':
            assert '鍵 あり' in page.inner_text('#items')
    assert page.inner_text('#stat')=='B2F'
    page.reload()
    assert page.inner_text('#stat')=='B2F'
    assert '鍵 なし' in page.inner_text('#items') and page.inner_text('#flags')=='11'
    assert page.locator('.closed').count()==81


def endgame(page):
    page.locator('.cell').nth(40).tap()
    # Locate a mine in the test fixture, then drive the real input event.
    def board():
        return page.evaluate("JSON.parse(localStorage.getItem('sweep.v1.CLASSIC.easy')).board.flat()")
    def tile(index):
        return page.locator('.cell').nth(index)
    mine = next(i for i,c in enumerate(board()) if c[0]=='mine')
    tile(mine).click()
    assert page.inner_text('#heading')=='地雷を踏みました'
    page.click('#dismiss')
    assert 'hit' in tile(mine).get_attribute('class')
    page.click('#new')
    tile(40).focus()
    page.keyboard.press('Enter')
    for i,c in enumerate(board()):
        if c[0]!='mine' and 'closed' in tile(i).get_attribute('class'):
            tile(i).click()
    assert page.inner_text('#heading')=='全マスクリア'
    page.click('#confirm')
    assert page.inner_text('#record')!='—'
    page.reload()
    assert page.locator('.closed').count()==81 and page.inner_text('#record')!='—'


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM'))
    for width,height in [(320,568),(375,760),(740,360),(1280,800)]:
        page = visit(browser,width,height)
        gameplay(page)
        print('Controls, zoom, pause, checkpoints and tools OK',width,height)
        page.close()
    page = visit(browser,1024,768)
    endgame(page)
    descend(page,"simple")
    descend(page,"layered")
    page.close()
    page = visit(browser,375,760,disabled=True)
    page.locator('.cell').nth(40).tap()
    before = snapshot(page)
    page.tap('[data-mode="RPG_SIMPLE"]')
    page.tap('[data-mode="CLASSIC"]')
    assert snapshot(page)==before and 'ページ内' in page.inner_text('#save-state')
    browser.close()
http.shutdown()
assert not errors,errors
print('Win, loss, personal best, both RPG floor transitions and disabled storage OK')

"""앱팩마블 라이브 스모크 — v1.6 배포본에서 새 기능 3종 DOM 확인 (짧게 1건)"""
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads')
LIVE = 'https://appfac-marble.pages.dev/'
RESULTS = []


def check(name, cond, extra=''):
    RESULTS.append((bool(cond), name, extra))
    print(('PASS  ' if cond else 'FAIL  ') + name + (f'  [{extra}]' if extra else ''))


def force_dice(page, a, b):
    page.evaluate("""([a, b]) => {
        const orig = Math.random;
        const vals = [(a - 1 + 0.5) / 6, (b - 1 + 0.5) / 6];
        let i = 0;
        Math.random = () => (i < vals.length ? vals[i++] : (Math.random = orig, orig()));
    }""", [a, b])


def main():
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        ctx.route('**/*', lambda r: r.abort() if any(k in r.request.url for k in ('googlesyndication', 'doubleclick', 'cloudflareinsights')) else r.continue_())
        p = ctx.new_page()
        errs = []
        p.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        p.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        p.goto(LIVE, wait_until='load')
        p.wait_for_timeout(900)
        check('라이브 v1.6.3', p.evaluate('() => window.AppFacMarble && window.AppFacMarble.version') == '1.6.3',
              p.evaluate('() => window.AppFacMarble && window.AppFacMarble.version'))
        p.fill('#nickInput', '성민')
        p.click('#btnLocal')
        p.wait_for_timeout(250)
        p.locator('#localCountRow [data-n="2"]').click()
        p.wait_for_timeout(120)
        p.click('#localGo')
        p.wait_for_timeout(600)
        p.evaluate("""() => { const st = window.AppFacMarble.state();
            st.players.forEach((pl) => { pl.cash = 700; pl.props = {}; pl.pos = 0; });
            st.players[0].name = '성민'; st.players[1].name = '지우';
            st.players[1].props = { 3: 0 };
            st.turn = 0; st.phase = 'idle'; st.pending = null; st.lastDouble = false; st.status = 'playing';
            window.AppFacMarble.refresh(); }""")
        p.wait_for_timeout(300)
        pot = p.evaluate("() => { const e = document.querySelector('#tilesLayer [data-tile=\"16\"] .c-pot'); return e ? e.textContent : ''; }")
        owner = p.evaluate("() => { const e = document.querySelector('#tilesLayer [data-tile=\"3\"] .t-owner'); return e ? e.textContent : ''; }")
        check('라이브: 회식비 칸 적립금 배지', pot == '0원', pot)
        check('라이브: 소유 칸 소유자 이름 태그', owner == '지우', owner)
        # 세금 칸까지 굴려 도착 후 돈 흐름 확인
        p.evaluate("""() => { const st = window.AppFacMarble.state(); st.players[0].pos = 9; st.turn = 0; st.phase = 'idle'; window.AppFacMarble.refresh(); }""")
        p.wait_for_timeout(250)
        force_dice(p, 1, 2)
        p.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        mid = 0
        for _ in range(60):  # 연출 도중 돈 연출 0건 확인
            s = p.evaluate("() => ({a: window.AppFacMarble.anim(), n: document.querySelectorAll('#fxMoney .money-banner, #fxMoney .money-float').length})")
            if s['a']['stage'] in ('roll', 'badge', 'move') and s['n']:
                mid += 1
            if s['a']['stage'] == 'arrive' and mid == 0:
                mid = 0
            if s['a']['stage'] == 'arrive':
                break
            p.wait_for_timeout(60)
        check('라이브: 이동 중 돈 연출 0건', mid == 0, f'위반 {mid}')
        t0 = time.time()
        banner = False
        while time.time() - t0 < 4:
            if p.evaluate("() => document.querySelectorAll('#fxMoney .money-banner').length"):
                banner = True
                break
            p.wait_for_timeout(60)
        check('라이브: 도착 후 돈 흐름 배너', banner)
        pot2 = p.evaluate("() => { const e = document.querySelector('#tilesLayer [data-tile=\"16\"] .c-pot'); return e ? e.textContent : ''; }")
        check('라이브: 회식비 적립금 갱신(₩21만 · 세금 30%)', pot2 == '₩21만', pot2)
        p.screenshot(path=str(OUT / 'marble-live-check.png'))
        check('라이브 콘솔 오류 0', len(errs) == 0, errs[:3])
        b.close()
    fails = [r for r in RESULTS if not r[0]]
    print(f'\n{len(RESULTS) - len(fails)}/{len(RESULTS)} PASS')
    return 0 if not fails else 1


if __name__ == '__main__':
    raise SystemExit(main())

"""앱팩마블 — 라이브(390px) 통행료 인상 · 뱃지 · 멀티 돈 흐름 배너 스크린샷

사용: python3 tools/shots_boost_live.py
결과: downloads/marble-badge-boost-live.png · downloads/marble-multiflow-live.png (+ 보조 2장)
"""
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads')
OUT.mkdir(exist_ok=True)
BASE = 'https://appfac-marble.pages.dev/?cb=shots'


def wait_sel(page, sel, timeout=10.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            loc = page.locator(sel)
            if loc.count():
                return loc.first
        except Exception:
            pass
        page.wait_for_timeout(60)
    return None


def start_local(page, count='2'):
    page.fill('#nickInput', '성민')
    page.click('#btnLocal')
    page.wait_for_timeout(300)
    page.locator(f'#localCountRow [data-n="{count}"]').click()
    page.wait_for_timeout(150)
    page.click('#localGo')
    wait_sel(page, '#view-game:not(.hidden)', 8)


def force_dice(page, a, b):
    page.evaluate("""([a, b]) => {
        const orig = Math.random;
        const vals = [(a - 1 + 0.5) / 6, (b - 1 + 0.5) / 6];
        let i = 0;
        Math.random = () => (i < vals.length ? vals[i++] : (Math.random = orig, orig()));
    }""", [a, b])


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        page = ctx.new_page()
        errs = []
        page.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        page.goto(BASE, wait_until='load')
        page.wait_for_timeout(700)
        print('version', page.evaluate('() => window.AppFacMarble && window.AppFacMarble.version'))
        start_local(page, '2')

        # ── 보드: 소유자 색 뱃지 + 인상률 ──
        page.evaluate("""() => {
            const st = window.AppFacMarble.state();
            st.players.forEach((p, i) => { p.pos = 20 + i; p.cash = 1000; p.props = {}; p.tollBoost = {}; });
            st.players[0].props = { 17: 2, 5: 1 };
            st.players[0].tollBoost = { 17: 45 };
            st.players[1].props = { 9: 0, 10: 1 };
            st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null; st.lastRoll = null;
            window.AppFacMarble.refresh();
        }""")
        page.wait_for_timeout(500)
        page.screenshot(path=str(OUT / 'marble-badge-live.png'))

        # ── 인상 쿠폰 사용 → 보드 선택 → 인상 알림 배너 ──
        page.evaluate("""() => {
            const st = window.AppFacMarble.state();
            st.players[0].boost30 = 1;
            st.players[0].tollBoost = {};
            st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null; st.lastRoll = null;
            window.AppFacMarble.refresh();
        }""")
        page.wait_for_timeout(2900)  # 상태 변경으로 뜬 돈 흐름 배너가 지나가길 기다린다
        page.locator('#centerM .card-btn').click()
        wait_sel(page, '#modalRoot [data-boost-use="boost30"]', 6)
        page.wait_for_timeout(900)
        page.screenshot(path=str(OUT / 'marble-boost-hand-live.png'))
        page.locator('#modalRoot [data-boost-use="boost30"]').click()
        page.wait_for_timeout(400)
        page.screenshot(path=str(OUT / 'marble-boost-pick-live.png'))
        page.locator('#tilesLayer [data-tile="17"]').click()
        # 배너가 뜬 순간
        wait_sel(page, '#fxMoneyStack .boost-banner', 6)
        page.wait_for_timeout(250)
        page.screenshot(path=str(OUT / 'marble-badge-boost-live.png'))

        # ── 3단계 재도착 인상 투자 모달 ──
        page.wait_for_timeout(1200)
        page.evaluate("""() => {
            const st = window.AppFacMarble.state();
            st.players[0].props = { 17: 3 };
            st.players[0].tollBoost = { 17: 30 };
            st.players[0].cash = 1000;
            st.players[0].pos = 14; st.players[0].jail = 0;
            st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null;
            st.lastRoll = null; st.lastWarp = null;
            window.AppFacMarble.refresh();
        }""")
        page.wait_for_timeout(350)
        force_dice(page, 1, 2)
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        if wait_sel(page, '#decisionRoot .invest-modal', 14):
            page.wait_for_timeout(300)
            page.screenshot(path=str(OUT / 'marble-invest-modal-live.png'))
            page.locator('#decisionRoot [data-act="invest_boost"]').click()
            page.wait_for_timeout(500)
            page.screenshot(path=str(OUT / 'marble-invest-banner-live.png'))

        # ── 4인 · 여러 줄 돈 흐름 배너 ──
        page.wait_for_timeout(1200)
        page.locator('#btnLeave').click()
        wait_sel(page, '#modalRoot #leaveConfirmBtn', 6)
        page.locator('#leaveConfirmBtn').click()
        page.wait_for_timeout(600)
        start_local(page, '4')
        page.evaluate("""() => {
            const st = window.AppFacMarble.state();
            st.players.forEach((p, i) => { p.pos = 20 + i; p.cash = 1000; p.props = {}; p.tollBoost = {}; });
            st.players[0].pos = 0;
            st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null; st.lastRoll = null;
            st.deck = ['c14']; st.discard = [];
            window.AppFacMarble.refresh();
        }""")
        page.wait_for_timeout(350)
        force_dice(page, 1, 3)
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        wait_sel(page, '#decisionRoot [data-act="card_ok"]', 14)
        page.locator('#decisionRoot [data-act="card_ok"]').first.click()
        t0 = time.time()
        while time.time() - t0 < 8:
            if page.evaluate("() => document.querySelectorAll('#fxMoneyStack .money-banner').length >= 3"):
                break
            page.wait_for_timeout(80)
        page.wait_for_timeout(400)
        n = page.evaluate("() => document.querySelectorAll('#fxMoneyStack .money-banner').length")
        print('money banners:', n)
        page.screenshot(path=str(OUT / 'marble-multiflow-live.png'))
        print('console errors:', len(errs), errs[:3])
        browser.close()


if __name__ == '__main__':
    main()

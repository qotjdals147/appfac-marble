"""앱팩마블 — 라이브 랜덤 카드 스크린샷 (보드 · 카드 모달 · 통행료 카드 선택)
사용: LD_LIBRARY_PATH=/workspace/lib/usr/lib/x86_64-linux-gnu python3 tools/shots_live_cards.py
"""
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads')
LIVE = 'https://appfac-marble.pages.dev/?fast=1'


def wait_sel(page, sel, timeout=8.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            loc = page.locator(sel)
            if loc.count() and loc.first.is_visible():
                return loc.first
        except Exception:
            pass
        page.wait_for_timeout(60)
    return None


def force_dice(page, a, b):
    page.evaluate("""([a, b]) => {
        const orig = Math.random;
        const vals = [(a - 1 + 0.5) / 6, (b - 1 + 0.5) / 6];
        let i = 0;
        Math.random = () => (i < vals.length ? vals[i++] : (Math.random = orig, orig()));
    }""", [a, b])


def start(page):
    page.fill('#nickInput', '성민')
    page.click('#btnLocal')
    page.wait_for_timeout(250)
    page.locator('#localCountRow [data-n="2"]').click()
    page.wait_for_timeout(120)
    page.click('#localGo')
    page.wait_for_timeout(600)


def main():
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        ctx.route('**/*', lambda r: r.abort() if any(k in r.request.url for k in ('googlesyndication', 'doubleclick', 'cloudflareinsights')) else r.continue_())
        page = ctx.new_page()
        page.goto(LIVE, wait_until='load')
        page.wait_for_timeout(1000)
        start(page)
        page.wait_for_timeout(300)
        page.screenshot(path=str(OUT / 'marble-live-board-random-card-m.png'))

        # 즉시 발동 카드 (최고가 상권 70% 강제 매각)
        page.evaluate("""() => {
            const st = window.AppFacMarble.state();
            st.players.forEach((p) => { p.pos = 31; p.cash = 1300; p.props = {}; });
            st.players[0].props = { 17: 3 };
            st.players[0].pos = 0;
            st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null;
            st.deck = ['c19']; st.discard = [];
            window.AppFacMarble.refresh();
        }""")
        page.wait_for_timeout(250)
        force_dice(page, 1, 3)
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        wait_sel(page, '#decisionRoot .timing-badge.instant')
        page.wait_for_timeout(300)
        page.screenshot(path=str(OUT / 'marble-live-card-instant-m.png'))
        page.locator('#decisionRoot [data-act="card_ok"]').click()
        page.wait_for_timeout(400)

        # 통행료 모달 — 보유 카드 3종 선택
        page.evaluate("""() => {
            const st = window.AppFacMarble.state();
            const me = st.players[0], foe = st.players[1];
            me.skip100 = 1; me.skip50 = 2; me.skip30 = 1; me.cash = 300;
            foe.props = { 17: 2 };
            me.pos = 17;
            st.turn = 0; st.phase = 'toll';
            st.pending = { playerId: me.id, tile: 17, ownerId: foe.id, toll: 144 };
            st.currentCard = null;
            window.AppFacMarble.refresh();
        }""")
        wait_sel(page, '#decisionRoot [data-act="use_skip"]')
        page.wait_for_timeout(300)
        page.screenshot(path=str(OUT / 'marble-live-toll-cards-m.png'))
        print('shots done')
        b.close()


if __name__ == '__main__':
    main()

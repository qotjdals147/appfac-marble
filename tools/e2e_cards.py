"""앱팩마블 — 랜덤 카드 E2E 검증 (⚡ 즉시 발동 · 🎒 보유 후 사용 · 통행료 카드 3종 선택 · 보유함)

사전: wrangler dev(127.0.0.1:8787) + http.server(127.0.0.1:8801) 가 떠 있어야 한다.
사용: bash tools/run_with_servers.sh python3 tools/e2e_cards.py
"""
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads')
OUT.mkdir(exist_ok=True)
BASE = 'http://127.0.0.1:8801/?api=http://127.0.0.1:8787&fast=1'

RESULTS = []


def check(name, cond, extra=''):
    RESULTS.append((bool(cond), name, extra))
    print(('PASS  ' if cond else 'FAIL  ') + name + (f'  [{extra}]' if extra else ''))


def block_ads(ctx):
    ctx.route('**/*', lambda route: route.abort()
              if any(k in route.request.url for k in ('googlesyndication', 'doubleclick', 'cloudflareinsights'))
              else route.continue_())


def goto(page, url=BASE):
    page.goto(url, wait_until='load')
    page.wait_for_timeout(450)


def wait_sel(page, sel, timeout=6.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            loc = page.locator(sel)
            if loc.count():
                return loc.first
        except Exception:
            pass
        page.wait_for_timeout(40)
    return None


def state(page):
    return page.evaluate('window.AppFacMarble.state()')


def force_dice(page, a, b):
    page.evaluate("""([a, b]) => {
        const orig = Math.random;
        const vals = [(a - 1 + 0.5) / 6, (b - 1 + 0.5) / 6];
        let i = 0;
        Math.random = () => (i < vals.length ? vals[i++] : (Math.random = orig, orig()));
    }""", [a, b])


def start_local(page, center):
    """한 기기 2인 로컬 게임 시작 (AI 없음 → 타이머 간섭 없음)."""
    page.fill('#nickInput', '성민')
    page.click('#btnLocal')
    page.wait_for_timeout(200)
    page.locator('#localCountRow [data-n="2"]').click()
    page.wait_for_timeout(100)
    page.click('#localGo')
    page.wait_for_timeout(400)
    check('로컬 2인 진입', page.locator('#view-game:not(.hidden)').count() == 1)


def mobile_case(browser):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
    block_ads(ctx)
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    goto(page)
    start_local(page, '#centerM')

    # 보드 4칸 · 중앙 보유함 버튼 이름
    names = page.evaluate("""() => Array.from(document.querySelectorAll('#tilesLayer .tile.sp-card .s-name')).map(e => e.textContent.trim())""")
    check('보드 랜덤 카드 칸 4개', len(names) == 4 and all(n == '랜덤 카드' for n in names), names)
    page.wait_for_timeout(150)
    page.screenshot(path=str(OUT / 'marble-board-random-card-m.png'))
    hand_btn = page.locator('#centerM .card-btn')
    check('보드 중앙 버튼 🃏 랜덤 카드', '랜덤 카드' in hand_btn.inner_text() and '🃏' in hand_btn.inner_text(), hand_btn.inner_text().replace('\n', ' '))

    # ── 즉시 발동: 최고가 상권 70% 강제 매각 ──
    page.evaluate("""() => {
        const st = window.AppFacMarble.state();
        st.players.forEach((p) => { p.pos = 31; p.cash = 1000; p.props = {}; });
        st.players[0].props = { 1: 2 };   // 성수동 2단계 자산가치 420
        st.players[0].pos = 0;
        st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null;
        st.deck = ['c19']; st.discard = [];
        window.AppFacMarble.refresh();
    }""")
    page.wait_for_timeout(150)
    force_dice(page, 1, 3)  # 0 → 4번 랜덤 카드
    page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
    modal = wait_sel(page, '#decisionRoot .modal', 6)
    badge = page.locator('#decisionRoot .timing-badge.instant')
    check('카드 뽑기 모달 표시', bool(modal))
    check('즉시 발동 카드 → ⚡ 즉시 발동 배지', badge.count() == 1 and '즉시 발동' in badge.inner_text(), badge.inner_text() if badge.count() else '')
    title = page.locator('#decisionRoot .m-ctitle').inner_text() if page.locator('#decisionRoot .m-ctitle').count() else ''
    note = page.locator('#decisionRoot .m-note').inner_text() if page.locator('#decisionRoot .m-note').count() else ''
    check('모달 제목 = 최고가 상권 70% 강제 매각', '최고가 상권 70% 강제 매각' in title, title)
    check('모달 결과 줄 = 성수동 매각 안내', '성수동' in note and '70%' in note, note)
    check('모달 kicker 🃏 랜덤 카드', '랜덤 카드' in page.locator('#decisionRoot .m-kicker').inner_text())
    st = state(page)
    check('70% 강제 매각 반영 (420의 70% = 294 · 상권 제거)', st['players'][0]['cash'] == 1294 and '1' not in st['players'][0]['props'],
          f"cash={st['players'][0]['cash']} props={st['players'][0]['props']}")
    page.wait_for_timeout(200)
    page.screenshot(path=str(OUT / 'marble-card-instant-m.png'))
    page.locator('#decisionRoot [data-act="card_ok"]').click()
    page.wait_for_timeout(300)

    # ── 보유 후 사용: 통행료 50% 할인권 ──
    page.evaluate("""() => {
        const st = window.AppFacMarble.state();
        st.players[0].pos = 0; st.players[0].phase = 'idle';
        st.players[0].cash = 1000;
        st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null;
        st.deck = ['c09']; st.discard = [];
        window.AppFacMarble.refresh();
    }""")
    page.wait_for_timeout(150)
    force_dice(page, 1, 3)
    page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
    wait_sel(page, '#decisionRoot .modal', 6)
    badge = page.locator('#decisionRoot .timing-badge.keep')
    check('보유 카드 → 🎒 보유 후 사용 배지', badge.count() == 1 and '보유 후 사용' in badge.inner_text(), badge.inner_text() if badge.count() else '')
    title = page.locator('#decisionRoot .m-ctitle').inner_text()
    check('모달 제목 = 통행료 50% 할인권', '통행료 50% 할인권' in title, title)
    page.wait_for_timeout(150)
    page.screenshot(path=str(OUT / 'marble-card-keep-m.png'))
    page.locator('#decisionRoot [data-act="card_ok"]').click()
    page.wait_for_timeout(300)
    st = state(page)
    check('보유함에 50% 할인권 1장', st['players'][0]['skip50'] == 1, f"skip50={st['players'][0]['skip50']}")

    # ── 보유함 모달 ──
    page.evaluate("""() => {
        const st = window.AppFacMarble.state();
        st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null;
        window.AppFacMarble.refresh();
    }""")
    page.wait_for_timeout(120)
    page.locator('#centerM .card-btn').click()
    wait_sel(page, '#modalRoot .hand-cards', 3)
    check('보유함: 🃏 랜덤 카드 보유함 제목', '랜덤 카드' in page.locator('#modalRoot .m-kicker').inner_text())
    check('보유함: 🎒 보유 후 사용 · ⚡ 즉시 발동 배지 둘 다', page.locator('#modalRoot .timing-badge.keep').count() == 1 and page.locator('#modalRoot .timing-badge.instant').count() == 1)
    check('보유함: 통행료 카드 3종 + 야근 면제권 + 인상 쿠폰 4종 = 8줄', page.locator('#modalRoot .hand-card').count() == 8,
          page.locator('#modalRoot .hand-card').count())
    check('보유함: 📈 통행료 인상 쿠폰 배지', page.locator('#modalRoot .timing-badge.boost').count() == 1)
    hand_txt = page.locator('#modalRoot').inner_text()
    check('보유함: 100%·50%·30% 표기', '100%' in hand_txt and '50%' in hand_txt and '30%' in hand_txt)
    row50 = page.locator('#modalRoot .hand-card').nth(2).inner_text().replace('\n', ' ')
    check('보유함: 50% 할인권 1장 표시', '통행료 50% 할인권' in row50 and '1장' in row50, row50)
    check('보유함: 즉시 발동 카드 목록', page.locator('#modalRoot .hand-instant .hi-chip').count() >= 10,
          page.locator('#modalRoot .hand-instant .hi-chip').count())
    page.wait_for_timeout(150)
    page.screenshot(path=str(OUT / 'marble-card-hand-m.png'))
    page.locator('#modalRoot [data-ui="close"]').first.click()
    page.wait_for_timeout(150)

    # ── 통행료 모달: 100/50/30% 카드 선택 버튼 ──
    page.evaluate("""() => {
        const st = window.AppFacMarble.state();
        const me = st.players[0], foe = st.players[1];
        me.skip100 = 1; me.skip50 = 2; me.skip30 = 1; me.cash = 1000;
        foe.props = { 17: 2 }; foe.tollBoost = {};   // 강남 2단계 → 통행료 700 (가격 400 × 2단계 175%)
        me.pos = 17; me.phase = 'toll';
        st.turn = 0; st.phase = 'toll';
        st.pending = { playerId: me.id, tile: 17, ownerId: foe.id, toll: 700 };
        st.currentCard = null;
        window.AppFacMarble.refresh();
    }""")
    wait_sel(page, '#decisionRoot [data-act="use_skip"]', 4)
    btns = page.locator('#decisionRoot [data-act="use_skip"]')
    labels = [btns.nth(i).inner_text().replace('\n', ' ') for i in range(btns.count())]
    check('통행료 모달: 카드 버튼 3개', btns.count() == 3, btns.count())
    check('통행료 모달: 100% 면제권 버튼 (전액 면제)', any('100%' in l and '전액 면제' in l for l in labels), labels)
    check('통행료 모달: 50% 할인권 버튼 (−₩350만)', any('50%' in l and '₩350만' in l for l in labels), labels)
    check('통행료 모달: 30% 할인권 버튼 (−₩490만)', any('30%' in l and '₩490만' in l for l in labels), labels)
    check('통행료 모달: 납부 버튼 유지', page.locator('#decisionRoot [data-act="pay_toll"]').count() == 1)
    page.wait_for_timeout(150)
    page.screenshot(path=str(OUT / 'marble-toll-cards-m.png'))
    box = page.locator('#decisionRoot .modal').bounding_box()
    check('통행료 모달: 390×844 화면 안에 들어옴', box and box['x'] >= 0 and box['y'] >= 0 and box['x'] + box['width'] <= 391 and box['y'] + box['height'] <= 845, box)

    page.locator('#decisionRoot [data-act="use_skip"][data-kind="skip50"]').click()
    page.wait_for_timeout(350)
    st = state(page)
    me = st['players'][0]
    foe = st['players'][1]
    check('50% 할인권 사용 → 절반(₩350만)만 납부', me['cash'] == 650 and foe['cash'] == 1350 and me['skip50'] == 1,
          f"cash={me['cash']} foe={foe['cash']} n={me['skip50']}")
    check('50% 할인권 사용 후 턴 종료 단계', st['phase'] in ('end', 'idle'), st['phase'])
    check('랜덤 카드 콘솔 오류 0', len(errs) == 0, errs[:3])
    ctx.close()


def pc_case(browser):
    ctx = browser.new_context(viewport={'width': 1440, 'height': 900}, device_scale_factor=1, locale='ko-KR')
    block_ads(ctx)
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    goto(page)
    start_local(page, '#centerP')
    page.evaluate("""() => {
        const st = window.AppFacMarble.state();
        st.players.forEach((p) => { p.pos = 31; p.cash = 1000; p.props = {}; });
        st.players[0].props = { 17: 3 };  // 강남 3단계 자산가치 1000
        st.players[0].pos = 0;
        st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null;
        st.deck = ['c20']; st.discard = [];
        window.AppFacMarble.refresh();
    }""")
    page.wait_for_timeout(150)
    force_dice(page, 1, 3)
    page.locator('#centerP [data-act="roll"]:not([disabled])').first.click()
    wait_sel(page, '#decisionRoot .modal', 6)
    page.wait_for_timeout(200)
    page.screenshot(path=str(OUT / 'marble-card-instant-pc.png'))
    check('PC 보드 랜덤 카드 칸 4개', page.locator('#tilesLayer .tile.sp-card').count() == 4)
    check('PC 즉시 발동 배지', page.locator('#decisionRoot .timing-badge.instant').count() == 1)
    page.screenshot(path=str(OUT / 'marble-board-random-card-pc.png'))
    page.locator('#decisionRoot [data-act="card_ok"]').click()
    page.wait_for_timeout(300)
    page.locator('#centerP .card-btn').click()
    wait_sel(page, '#modalRoot .hand-cards', 3)
    page.wait_for_timeout(200)
    page.screenshot(path=str(OUT / 'marble-card-hand-pc.png'))
    box = page.locator('#modalRoot .modal').bounding_box()
    check('PC 보유함 모달 화면 안', box and box['x'] >= 0 and box['y'] >= 0 and box['x'] + box['width'] <= 1441 and box['y'] + box['height'] <= 901, box)
    check('PC 랜덤 카드 콘솔 오류 0', len(errs) == 0, errs[:3])
    ctx.close()


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        mobile_case(browser)
        pc_case(browser)
        browser.close()

    fails = [r for r in RESULTS if not r[0]]
    print(f'\n총 {len(RESULTS)}항목 · 실패 {len(fails)}')
    if fails:
        for f in fails:
            print('FAILED:', f[1], f[2])
        sys.exit(1)


if __name__ == '__main__':
    main()

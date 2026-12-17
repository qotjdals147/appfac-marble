"""앱팩마블 — 통행료 인상 · 소유자 뱃지 · 멀티 돈 흐름 배너 E2E (모바일 390px)

사전: wrangler dev(127.0.0.1:8787) + http.server(127.0.0.1:8801) 가 떠 있어야 한다.
사용: bash tools/run_with_servers.sh python3 tools/e2e_boost.py

검증
  1) 보드 칸 소유자 색 뱃지 + 통행료 인상률(+XX%) 표시 · 칸 배경 착색 제거
  2) 랜덤 카드 인상 쿠폰 [사용] → 보드 선택 모드 → 통행료 인상 알림 배너
  3) 3단계 재도착 5% 인상 투자 모달 → 투자 반영
  4) 여러 건 돈 흐름 배너가 겹치지 않고 세로로 동시 표시
"""
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads')
OUT.mkdir(exist_ok=True)
# 배너·연출을 눈으로 확인해야 하므로 fast 모드를 쓰지 않는다
BASE = 'http://127.0.0.1:8801/?api=http://127.0.0.1:8787'

RESULTS = []


def check(name, cond, extra=''):
    RESULTS.append((bool(cond), name, extra))
    print(('PASS  ' if cond else 'FAIL  ') + name + (f'  [{extra}]' if extra else ''))


def block_ads(ctx):
    ctx.route('**/*', lambda route: route.abort()
              if any(k in route.request.url for k in ('googlesyndication', 'doubleclick', 'cloudflareinsights'))
              else route.continue_())


def wait_sel(page, sel, timeout=8.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            loc = page.locator(sel)
            if loc.count():
                return loc.first
        except Exception:
            pass
        page.wait_for_timeout(50)
    return None


def wait_fn(page, expr, timeout=8.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if page.evaluate(expr):
                return True
        except Exception:
            pass
        page.wait_for_timeout(50)
    return False


def state(page):
    return page.evaluate('window.AppFacMarble.state()')


def force_dice(page, a, b):
    page.evaluate("""([a, b]) => {
        const orig = Math.random;
        const vals = [(a - 1 + 0.5) / 6, (b - 1 + 0.5) / 6];
        let i = 0;
        Math.random = () => (i < vals.length ? vals[i++] : (Math.random = orig, orig()));
    }""", [a, b])


def start_local(page, count='2'):
    page.fill('#nickInput', '성민')
    page.click('#btnLocal')
    page.wait_for_timeout(250)
    page.locator(f'#localCountRow [data-n="{count}"]').click()
    page.wait_for_timeout(120)
    page.click('#localGo')
    page.wait_for_timeout(500)
    check(f'로컬 {count}인 진입', page.locator('#view-game:not(.hidden)').count() == 1)


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctx)
        page = ctx.new_page()
        errs = []
        page.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        page.goto(BASE, wait_until='load')
        page.wait_for_timeout(500)
        start_local(page, '2')

        # ── 1) 소유자 뱃지 + 인상률 표시 ──
        page.evaluate("""() => {
            const st = window.AppFacMarble.state();
            st.players.forEach((p, i) => { p.pos = 20 + i; p.cash = 1000; p.props = {}; p.tollBoost = {}; });
            st.players[0].props = { 17: 2 };           // 강남 2단계
            st.players[0].tollBoost = { 17: 30 };      // +30% 인상
            st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null;
            window.AppFacMarble.refresh();
        }""")
        page.wait_for_timeout(250)
        badge = page.evaluate("""() => {
            const el = document.querySelector('#tilesLayer [data-tile="17"] .t-owner');
            const tile = document.querySelector('#tilesLayer [data-tile="17"]');
            return el ? { text: el.textContent.trim(), bg: getComputedStyle(el).backgroundColor,
                          tileBg: getComputedStyle(tile).backgroundColor } : null;
        }""")
        check('보드 칸에 소유자 뱃지(성민) 표시', bool(badge) and badge['text'] == '성민', badge)
        check('뱃지 배경 = 소유자 색(#FF7A1A)', bool(badge) and badge['bg'] == 'rgb(255, 122, 26)', badge['bg'] if badge else '')
        check('칸 배경 착색 제거 (기본 흰 바탕)', bool(badge) and badge['tileBg'] == 'rgb(255, 255, 255)', badge['tileBg'] if badge else '')
        boost_txt = page.evaluate("""() => { const e = document.querySelector('#tilesLayer [data-tile="17"] .t-boost'); return e ? e.textContent.trim() : ''; }""")
        check('칸에 인상률 +30% 표시', boost_txt == '+30%', boost_txt)
        none_boost = page.evaluate("""() => document.querySelectorAll('#tilesLayer [data-tile="1"] .t-boost').length""")
        check('주인 없는 칸에는 인상률 칩 없음', none_boost == 0)
        page.wait_for_timeout(150)
        page.screenshot(path=str(OUT / 'marble-boost-badge-m.png'))

        # 칸 정보 모달 — 인상률·인상된 통행료
        page.locator('#tilesLayer [data-tile="17"]').click()
        wait_sel(page, '#modalRoot .modal', 4)
        modal_txt = page.locator('#modalRoot').inner_text().replace('\n', ' ')
        check('칸 정보 모달에 인상률 +30%', '인상 +30%' in modal_txt, modal_txt[:160])
        check('칸 정보 모달 통행료 = 910만 (700 × 1.3)', '₩910만' in modal_txt, modal_txt[:160])
        page.locator('#modalRoot [data-ui="close"]').first.click()
        page.wait_for_timeout(200)

        # ── 2) 인상 쿠폰 사용 — 보드 선택 모드 + 알림 배너 ──
        page.evaluate("""() => {
            const st = window.AppFacMarble.state();
            st.players[0].boost30 = 1;
            st.players[0].tollBoost = {};
            st.players[0].cash = 1000;
            st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null;
            window.AppFacMarble.refresh();
        }""")
        page.wait_for_timeout(200)
        page.locator('#centerM .card-btn').click()
        wait_sel(page, '#modalRoot .hand-cards', 4)
        use_btn = page.locator('#modalRoot [data-boost-use="boost30"]')
        check('보유함에 인상 쿠폰 [사용] 버튼', use_btn.count() == 1 and use_btn.first.is_enabled())
        check('보유함 인상 쿠폰 4종', page.locator('#modalRoot .hand-boosts .hand-card').count() == 4)
        page.wait_for_timeout(120)
        page.screenshot(path=str(OUT / 'marble-boost-hand-m.png'))
        use_btn.first.click()
        page.wait_for_timeout(300)
        pick = page.evaluate("""() => ({
            picks: document.querySelectorAll('#tilesLayer .tile.boost-pick').length,
            dims: document.querySelectorAll('#tilesLayer .tile.boost-dim').length,
            hint: (document.querySelector('#centerM .boost-pick-hint') || {}).innerText || '',
            cancel: document.querySelectorAll('#centerM [data-boost-cancel]').length,
        })""")
        check('보드 선택 모드 — 내 상권만 하이라이트', pick['picks'] == 1 and pick['dims'] > 10, pick)
        check('보드 선택 모드 안내 + 취소 버튼', '내 상권' in pick['hint'] and pick['cancel'] == 1, pick['hint'])
        page.wait_for_timeout(120)
        page.screenshot(path=str(OUT / 'marble-boost-pick-m.png'))
        page.locator('#tilesLayer [data-tile="17"]').click()
        page.wait_for_timeout(500)
        st = state(page)
        check('쿠폰 사용 → 인상률 30% 누적', st['players'][0]['tollBoost'].get('17') == 30, st['players'][0]['tollBoost'])
        check('쿠폰 1장 소모', st['players'][0]['boost30'] == 0, st['players'][0]['boost30'])
        banner = page.evaluate("""() => { const e = document.querySelector('#fxMoneyStack .boost-banner'); return e ? e.innerText.replace(/\\n/g, ' ') : ''; }""")
        check('인상 알림 배너 (강남 · +30% · 누적 +30%)', '강남' in banner and '+30%' in banner and '누적 +30%' in banner, banner)
        page.screenshot(path=str(OUT / 'marble-boost-banner-m.png'))

        # ── 3) 3단계 재도착 — 5% 인상 투자 모달 ──
        page.wait_for_timeout(700)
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
        page.wait_for_timeout(250)
        force_dice(page, 1, 2)  # 14 → 17 (강남)
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        modal = wait_sel(page, '#decisionRoot .invest-modal', 8)
        check('3단계 재도착 → 인상 투자 모달', bool(modal))
        if modal:
            txt = page.locator('#decisionRoot').inner_text().replace('\n', ' ')
            check('투자금 = 현금 10% (₩100만)', '₩100만' in txt, txt[:200])
            check('현재 인상률 +30% · 투자 후 통행료', '+30%' in txt and '투자 후 통행료' in txt, txt[:200])
            page.wait_for_timeout(150)
            page.screenshot(path=str(OUT / 'marble-invest-modal-m.png'))
            page.locator('#decisionRoot [data-act="invest_boost"]').click()
            page.wait_for_timeout(600)
            st = state(page)
            check('투자 → 인상률 +35% · 현금 -100', st['players'][0]['tollBoost'].get('17') == 35 and st['players'][0]['cash'] == 900,
                  f"boost={st['players'][0]['tollBoost']} cash={st['players'][0]['cash']}")
            banner = page.evaluate("""() => { const e = document.querySelector('#fxMoneyStack .boost-banner'); return e ? e.innerText.replace(/\\n/g, ' ') : ''; }""")
            check('투자 후 알림 배너 (누적 +35%)', '+5%' in banner and '누적 +35%' in banner, banner)
            page.screenshot(path=str(OUT / 'marble-invest-banner-m.png'))
            # 모달이 닫히고 턴이 자동으로 넘어가거나 종료 대기
            page.wait_for_timeout(600)

        # ── 4) 여러 줄 돈 흐름 배너 — 4인 · 전원에게 20만씩 내기 ──
        page.evaluate("""() => { window.AppFacMarble.state(); }""")
        page.locator('#btnLeave').click()
        wait_sel(page, '#modalRoot .modal', 4)
        page.locator('#leaveConfirmBtn').click()
        page.wait_for_timeout(400)
        start_local(page, '4')
        page.evaluate("""() => {
            const st = window.AppFacMarble.state();
            st.players.forEach((p, i) => { p.pos = 20 + i; p.cash = 1000; p.props = {}; p.tollBoost = {}; });
            st.players[0].pos = 0;
            st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null; st.lastRoll = null;
            st.deck = ['c14']; st.discard = [];   // 회식비 보태기 — 모두에게 20만씩
            window.AppFacMarble.refresh();
        }""")
        page.wait_for_timeout(250)
        force_dice(page, 1, 3)  # 0 → 4 랜덤 카드
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        wait_sel(page, '#decisionRoot .modal', 10)
        if page.locator('#decisionRoot [data-act="card_ok"]').count():
            page.locator('#decisionRoot [data-act="card_ok"]').first.click()
        # 여러 줄이 동시에 뜰 때까지
        ok = wait_fn(page, "() => document.querySelectorAll('#fxMoneyStack .money-banner').length >= 3", 8)
        page.wait_for_timeout(420)
        info = page.evaluate("""() => {
            const st = document.getElementById('fxMoneyStack');
            if (!st) return { n: 0, boxes: [], texts: [] };
            const boxes = Array.from(st.querySelectorAll('.money-banner, .boost-banner')).map((e) => {
                const r = e.getBoundingClientRect();
                return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), text: e.innerText.replace(/\\n/g, ' ') };
            });
            return { n: boxes.length, boxes, texts: boxes.map((b) => b.text) };
        }""")
        check('돈 흐름 배너 3줄 이상 동시 표시', info['n'] >= 3, info['texts'])
        overlap = False
        for i in range(1, len(info['boxes'])):
            a, b = info['boxes'][i - 1], info['boxes'][i]
            if b['top'] < a['bottom'] - 2:
                overlap = True
        check('배너끼리 세로로 겹치지 않음', info['n'] >= 3 and not overlap,
              [f"{b['top']}~{b['bottom']}" for b in info['boxes']])
        in_screen = all(b['left'] >= -1 and b['right'] <= 391 for b in info['boxes'])
        check('390px 화면 폭 안에 들어옴', in_screen, [f"{b['left']}~{b['right']}" for b in info['boxes']])
        page.screenshot(path=str(OUT / 'marble-multiflow-m.png'))

        check('콘솔 오류 없음', len(errs) == 0, ' | '.join(errs[:3]))
        browser.close()

    fails = [r for r in RESULTS if not r[0]]
    print(f'\n결과 — PASS {len(RESULTS) - len(fails)} / FAIL {len(fails)}')
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())

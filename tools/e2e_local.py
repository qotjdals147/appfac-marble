"""앱팩마블 — 로컬 E2E 검증 (솔로 AI 대전 · 로컬 2인 · 레이아웃 · 콘솔 오류)

사전: wrangler dev(127.0.0.1:8787) + http.server(127.0.0.1:8801) 가 떠 있어야 한다.
사용: LD_LIBRARY_PATH=/workspace/lib/usr/lib/x86_64-linux-gnu python3 tools/e2e_local.py
"""
import json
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


def goto_lobby(page):
    page.goto(BASE, wait_until='load')
    page.wait_for_timeout(500)


def solo_autoplay(page, max_steps=600):
    """사람 차례만 클릭, AI 는 스스로 진행."""
    steps = 0
    while steps < max_steps:
        st = page.evaluate('window.AppFacMarble.state()')
        if not st:
            page.wait_for_timeout(100)
            continue
        if st['status'] == 'finished':
            return st, steps
        cur = st['players'][st['turn']]
        if cur.get('isAI'):
            page.wait_for_timeout(60)
            continue
        phase = st['phase']
        if phase == 'idle':
            if cur.get('jail', 0) > 0:
                btn = page.locator('#decisionRoot [data-act], #view-game [data-act="jail_card"]')
                if cur.get('releaseCards', 0) > 0 and page.locator('#centerM [data-act="jail_card"]:visible:not([disabled])').count():
                    page.locator('#centerM [data-act="jail_card"]:visible:not([disabled])').first.click()
                else:
                    page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
            else:
                page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        elif phase == 'end':
            page.locator('#centerM [data-act="end_turn"]:visible:not([disabled])').first.click()
        elif phase == 'buy':
            btn = page.locator('#decisionRoot [data-act="buy"]:not([disabled])')
            if btn.count():
                btn.first.click()
            else:
                page.locator('#decisionRoot [data-act="pass"]').first.click()
        elif phase == 'toll':
            if page.locator('#decisionRoot [data-act="use_skip"]').count():
                page.locator('#decisionRoot [data-act="use_skip"]').first.click()
            elif page.locator('#decisionRoot [data-act="buyout"]:not([disabled])').count() and cur['cash'] > 600:
                page.locator('#decisionRoot [data-act="buyout"]:not([disabled])').first.click()
            else:
                page.locator('#decisionRoot [data-act="pay_toll"]').first.click()
        elif phase == 'warp':
            page.locator('#decisionRoot .warp-btn').first.click()
        elif phase == 'card':
            page.locator('#decisionRoot [data-act="card_ok"]').first.click()
        elif phase == 'debt':
            pay = page.locator('#decisionRoot [data-act="debt_pay"]:not([disabled])')
            sell = page.locator('#decisionRoot [data-act="sell"]')
            if pay.count():
                pay.first.click()
            elif sell.count():
                sell.first.click()
            else:
                page.locator('#decisionRoot [data-act="bankrupt"]').first.click()
        else:
            page.wait_for_timeout(80)
        steps += 1
        page.wait_for_timeout(120)
    return page.evaluate('window.AppFacMarble.state()'), steps


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()

        # ── 1) 솔로 AI 대전 (모바일 390×844) ─────────────────────
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctx)
        page = ctx.new_page()
        errs = []
        page.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        goto_lobby(page)

        # 프로필
        page.locator('#avatarGrid [data-avatar]').nth(0).click()
        page.fill('#nickInput', '성민')
        page.click('#btnSaveProfile')
        page.wait_for_timeout(150)
        check('프로필 저장 토스트', page.locator('.toast').count() >= 1)

        # 15턴 스피드전 모드 선택 후 AI 대전
        page.click('#modeCards [data-mode="speed15"]')
        page.click('#btnSolo')
        page.wait_for_timeout(200)
        page.locator('#soloAiRow [data-ai="3"]').click()
        page.wait_for_timeout(100)
        page.screenshot(path=str(OUT / 'marble-solo-setup-m.png'))
        page.click('#soloGo')
        page.wait_for_timeout(400)

        check('게임 화면 진입', page.locator('#view-game:not(.hidden)').count() == 1)
        check('타일 32칸 렌더', page.locator('#tilesLayer .tile').count() == 32, page.locator('#tilesLayer .tile').count())
        check('참가자 4명 카드(모바일)', page.locator('#playersM .pcard').count() == 4, page.locator('#playersM .pcard').count())
        check('모드 표기', page.locator('#gMode').inner_text() == '15턴 스피드전', page.locator('#gMode').inner_text())
        check('가로 오버플로 없음(모바일 게임)', page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'),
              page.evaluate('[document.documentElement.scrollWidth, window.innerWidth]'))
        h = page.evaluate('document.documentElement.scrollHeight')
        check('모바일 게임 세로 한 화면(±10px)', h <= 844 + 10, h)

        # 타일 위치 검증: 0 = 좌하단, 8 = 우하단, 16 = 우상단, 24 = 좌상단
        boxes = page.evaluate('''() => {
            const b = document.getElementById('board').getBoundingClientRect();
            const rel = (i) => { const r = document.querySelector(`#tilesLayer [data-tile="${i}"]`).getBoundingClientRect();
              return {x: Math.round(r.left - b.left), y: Math.round(r.top - b.top), w: Math.round(r.width), h: Math.round(r.height)}; };
            return {b: {w: Math.round(b.width), h: Math.round(b.height)}, t0: rel(0), t8: rel(8), t16: rel(16), t24: rel(24), t1: rel(1)};
        }''')
        check('보드 정사각형(모바일)', abs(boxes['b']['w'] - boxes['b']['h']) <= 1 and boxes['b']['w'] >= 370, boxes['b'])
        check('타일0 좌하단', boxes['t0']['x'] < 20 and boxes['t0']['y'] > boxes['b']['h'] / 2, boxes['t0'])
        check('타일8 우하단', boxes['t8']['x'] > boxes['b']['w'] / 2 and boxes['t8']['y'] > boxes['b']['h'] / 2, boxes['t8'])
        check('타일16 우상단', boxes['t16']['x'] > boxes['b']['w'] / 2 and boxes['t16']['y'] < 20, boxes['t16'])
        check('타일24 좌상단', boxes['t24']['x'] < 20 and boxes['t24']['y'] < 20, boxes['t24'])

        page.wait_for_timeout(300)
        page.screenshot(path=str(OUT / 'marble-game-solo-m-start.png'))

        # 첫 턴 진행(사람) 후 스크린샷
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        page.wait_for_timeout(500)
        page.screenshot(path=str(OUT / 'marble-game-solo-m-roll.png'))
        st = page.evaluate('window.AppFacMarble.state()')
        check('사람 주사위 굴림 반영', st['dice'] is not None, st['dice'])

        final, steps = solo_autoplay(page, 900)
        check('솔로 AI 게임 종료(15턴)', final['status'] == 'finished', f"{final.get('endReason')} / steps={steps}")
        check('스피드전 종료 사유', '15턴' in (final.get('endReason') or ''), final.get('endReason'))
        check('순위 4명 기록', final['ranking'] and len(final['ranking']) == 4, len(final['ranking'] or []))
        check('결과 모달 표시', page.locator('#decisionRoot .result-winner').count() == 1)
        page.wait_for_timeout(350)
        page.screenshot(path=str(OUT / 'marble-game-solo-m-result.png'))

        # 한 판 더
        page.locator('#decisionRoot [data-act="again_local"]').click()
        page.wait_for_timeout(500)
        st2 = page.evaluate('window.AppFacMarble.state()')
        check('한 판 더 재시작', st2 and st2['status'] == 'playing' and st2['turnCount'] <= 2, st2 and st2['turnCount'])
        page.screenshot(path=str(OUT / 'marble-game-solo-m-restart.png'))
        check('모바일 콘솔 오류 0', len(errs) == 0, errs[:3])
        ctx.close()

        # ── 2) PC 1440×900 레이아웃 ────────────────────────────
        ctx = browser.new_context(viewport={'width': 1440, 'height': 900}, device_scale_factor=1, locale='ko-KR')
        block_ads(ctx)
        page = ctx.new_page()
        errs2 = []
        page.on('console', lambda m: errs2.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        page.on('pageerror', lambda e: errs2.append('pageerror: ' + str(e)))
        goto_lobby(page)
        page.fill('#nickInput', '성민')
        page.click('#modeCards [data-mode="classic"]')
        page.click('#btnSolo')
        page.wait_for_timeout(200)
        page.locator('#soloAiRow [data-ai="3"]').click()
        page.click('#soloGo')
        page.wait_for_timeout(500)
        page.locator('#centerP [data-act="roll"]:not([disabled])').first.click()
        page.wait_for_timeout(500)
        # 카드가 열려 있으면 닫기
        if page.locator('#decisionRoot [data-act="card_ok"]').count():
            page.locator('#decisionRoot [data-act="card_ok"]').first.click()
            page.wait_for_timeout(300)
        page.screenshot(path=str(OUT / 'marble-game-solo-pc-start.png'))
        check('PC 보드 크기 ≈760', page.evaluate('Math.round(document.getElementById("board").getBoundingClientRect().width)') == 760,
              page.evaluate('Math.round(document.getElementById("board").getBoundingClientRect().width)'))
        check('PC 페이지 오버플로 없음', page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1 && document.documentElement.scrollHeight <= window.innerHeight + 1'),
              page.evaluate('[document.documentElement.scrollWidth, innerWidth, document.documentElement.scrollHeight, innerHeight]'))
        check('PC 타일 32칸', page.locator('#tilesLayer .tile').count() == 32)
        check('PC 플레이어 4행', page.locator('#playersPC .pl-row').count() == 4)
        check('PC 중앙 영역 표시', page.locator('#centerP .cp-turn').is_visible())
        check('PC 모바일 도크 숨김', not page.locator('#dockM').is_visible())

        # 결정 모달이 뜰 때까지 진행해 PC 스크린샷 확보 (매입 모달 등)
        for _ in range(30):
            st = page.evaluate('window.AppFacMarble.state()')
            if st['status'] != 'playing': break
            cur = st['players'][st['turn']]
            if cur.get('isAI'):
                page.wait_for_timeout(80); continue
            if st['phase'] in ('buy', 'toll', 'warp', 'card', 'debt'):
                break
            if st['phase'] == 'idle':
                page.locator('#centerP [data-act="roll"]:not([disabled])').first.click()
            elif st['phase'] == 'end':
                page.locator('#centerP [data-act="end_turn"]:not([disabled])').first.click()
            page.wait_for_timeout(180)
        page.wait_for_timeout(250)
        page.screenshot(path=str(OUT / 'marble-game-solo-pc-modal.png'))

        # 칸 정보 모달(내 상권 또는 아무 상권)
        page.keyboard.press('Escape')
        page.wait_for_timeout(150)
        ctx.close()

        # ── 3) 한 기기로 같이하기 (로컬 2인, 모바일) ───────────
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctx)
        page = ctx.new_page()
        errs3 = []
        page.on('console', lambda m: errs3.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        page.on('pageerror', lambda e: errs3.append('pageerror: ' + str(e)))
        goto_lobby(page)
        page.fill('#nickInput', '성민')
        page.click('#btnLocal')
        page.wait_for_timeout(200)
        page.screenshot(path=str(OUT / 'marble-local-setup-m.png'))
        page.locator('#localCountRow [data-n="2"]').click()
        page.wait_for_timeout(100)
        page.click('#localGo')
        page.wait_for_timeout(400)
        check('로컬 2인 진입', page.locator('#view-game:not(.hidden)').count() == 1)
        check('로컬 2인 플레이어 카드', page.locator('#playersM .pcard').count() == 2, page.locator('#playersM .pcard').count())
        check('로컬 채팅 숨김', page.locator('#dockM').is_hidden())

        # P1 굴리기 → 매입 등 처리 → 턴 종료 → P2 확인 (중간에 더블로 한 번 더 굴러도 끝까지 진행)
        def drive_turn(page, max_iter=40):
            for _ in range(max_iter):
                st = page.evaluate('window.AppFacMarble.state()')
                if st['status'] != 'playing':
                    return st
                cur = st['players'][st['turn']]
                ph = st['phase']
                if ph == 'idle':
                    if cur.get('jail', 0) > 0 and page.locator('#centerM [data-act="jail_card"]:visible:not([disabled])').count():
                        page.locator('#centerM [data-act="jail_card"]:visible:not([disabled])').first.click()
                    else:
                        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
                elif ph == 'end':
                    page.locator('#centerM [data-act="end_turn"]:visible:not([disabled])').first.click()
                    page.wait_for_timeout(200)
                    return page.evaluate('window.AppFacMarble.state()')
                elif ph == 'buy':
                    if page.locator('#decisionRoot [data-act="buy"]:not([disabled])').count():
                        page.locator('#decisionRoot [data-act="buy"]:not([disabled])').first.click()
                    else:
                        page.locator('#decisionRoot [data-act="pass"]').first.click()
                elif ph == 'toll':
                    if page.locator('#decisionRoot [data-act="use_skip"]').count():
                        page.locator('#decisionRoot [data-act="use_skip"]').first.click()
                    else:
                        page.locator('#decisionRoot [data-act="pay_toll"]').first.click()
                elif ph == 'warp':
                    page.locator('#decisionRoot .warp-btn').first.click()
                elif ph == 'card':
                    page.locator('#decisionRoot [data-act="card_ok"]').first.click()
                elif ph == 'debt':
                    pay = page.locator('#decisionRoot [data-act="debt_pay"]:not([disabled])')
                    sell = page.locator('#decisionRoot [data-act="sell"]')
                    if pay.count():
                        pay.first.click()
                    elif sell.count():
                        sell.first.click()
                    else:
                        page.locator('#decisionRoot [data-act="bankrupt"]').first.click()
                page.wait_for_timeout(150)
            return page.evaluate('window.AppFacMarble.state()')

        before = page.evaluate('window.AppFacMarble.state()')
        check('로컬 시작 플레이어 P1', before['turn'] == 0 and not before['players'][0]['isAI'], before['turn'])
        s1 = drive_turn(page)
        check('P1 턴 종료 후 P2 차례', s1['status'] == 'playing' and s1['turn'] == 1, f"turn={s1['turn']} phase={s1['phase']}")
        page.screenshot(path=str(OUT / 'marble-game-local-m.png'))
        s2 = drive_turn(page)
        check('P2 턴 종료 후 다시 P1 차례', s2['status'] == 'playing' and s2['turn'] == 0 and s2['turnCount'] == 3,
              f"turn={s2['turn']} turnCount={s2['turnCount']} phase={s2['phase']}")
        check('로컬 상태 로그 누적', len(s2['log']) >= 4, len(s2['log']))
        check('로컬 콘솔 오류 0', len(errs3) == 0, errs3[:3])
        ctx.close()

        browser.close()

    fails = [r for r in RESULTS if not r[0]]
    print(f'\n총 {len(RESULTS)}항목 · 실패 {len(fails)}')
    if fails:
        for f in fails:
            print('FAILED:', f[1], f[2])
        sys.exit(1)


if __name__ == '__main__':
    main()

"""앱팩마블 — 라이브(https://appfac-marble.pages.dev) E2E 검증.

검증: 실서버 연결 · 로비 · AI 대전(모바일/PC) · 온라인 방 생성/입장/초대 링크/동기화/정리 · 콘솔 오류
사용: LD_LIBRARY_PATH=/workspace/lib/usr/lib/x86_64-linux-gnu python3 tools/e2e_live.py
"""
import json
import re
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads')
LIVE = 'https://appfac-marble.pages.dev'
API = 'https://appfac-marble-rt.simhyeonu8.workers.dev'
RESULTS = []


def check(name, cond, extra=''):
    RESULTS.append((bool(cond), name, extra))
    print(('PASS  ' if cond else 'FAIL  ') + name + (f'  [{extra}]' if extra else ''))


def wait_until(fn, timeout=10.0, step=0.15):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            v = fn()
            if v:
                return v
        except Exception:
            pass
        time.sleep(step)
    return None


def mk(browser, vp, dpr=1):
    ctx = browser.new_context(viewport=vp, device_scale_factor=dpr, locale='ko-KR')
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    return ctx, page, errs


def clean_errs(errs):
    # 광고 스크립트·서드파티 네트워크 오류는 제외
    out = []
    for e in errs:
        if any(k in e for k in ('googlesyndication', 'doubleclick', 'Failed to load resource', 'ERR_BLOCKED', 'ERR_FAILED', 'adsbygoogle', 'cloudflareinsights', 'net::ERR')):
            continue
        out.append(e)
    return out


def state(page):
    return page.evaluate('window.AppFacMarble.state()')


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        # ── 1) 모바일 라이브: 로비 → AI 대전 ───────────────
        ctxM, M, errM = mk(browser, {'width': 390, 'height': 844}, 2)
        M.goto(LIVE + '/', wait_until='load'); M.wait_for_timeout(900)
        check('라이브 API 주소', M.evaluate('window.AppFacMarble.api') == API, M.evaluate('window.AppFacMarble.api'))
        check('로비 타이틀', '앱팩마블' in M.title(), M.title())
        check('라이브 가로 오버플로 없음(로비 모바일)', M.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'))
        M.screenshot(path=str(OUT / 'marble-live-lobby-m.png'))
        M.fill('#nickInput', '성민')
        M.click('#btnSaveProfile'); M.wait_for_timeout(200)
        M.click('#btnSolo'); M.wait_for_timeout(300)
        M.locator('#soloAiRow [data-ai="2"]').click()
        M.click('#soloGo'); M.wait_for_timeout(600)
        check('라이브 AI 대전 진입', M.locator('#view-game:not(.hidden)').count() == 1 and state(M)['status'] == 'playing')
        check('라이브 타일 32칸', M.locator('#tilesLayer .tile').count() == 32)
        M.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click(); M.wait_for_timeout(600)
        check('라이브 주사위 굴림', state(M)['dice'] is not None, state(M)['dice'])
        M.screenshot(path=str(OUT / 'marble-live-game-m.png'))
        M.wait_for_timeout(400)
        ctxM.close()

        # ── 2) PC 라이브: 로비 → AI 대전 화면 ─────────────
        ctxP, P, errP = mk(browser, {'width': 1440, 'height': 900}, 1)
        P.goto(LIVE + '/', wait_until='load'); P.wait_for_timeout(900)
        P.screenshot(path=str(OUT / 'marble-live-lobby-pc.png'))
        P.fill('#nickInput', '성민')
        P.click('#btnSolo'); P.wait_for_timeout(300)
        P.locator('#soloAiRow [data-ai="3"]').click()
        P.click('#soloGo'); P.wait_for_timeout(600)
        check('라이브 PC 보드 760', P.evaluate('Math.round(document.getElementById("board").getBoundingClientRect().width)') == 760)
        check('라이브 PC 오버플로 없음', P.evaluate('document.documentElement.scrollWidth <= innerWidth + 1 && document.documentElement.scrollHeight <= innerHeight + 1'))
        P.screenshot(path=str(OUT / 'marble-live-game-pc.png'))
        P.wait_for_timeout(300)
        ctxP.close()

        # ── 3) 라이브 온라인: 생성 → 로비 입장 → 초대 링크 입장 → 동기화 → 정리 ──
        ctxA, A, errA = mk(browser, {'width': 1440, 'height': 900}, 1)
        A.goto(LIVE + '/', wait_until='load'); A.wait_for_timeout(800)
        A.fill('#nickInput', '성민')
        A.fill('#roomTitle', '라이브 점검 방')
        A.click('#modeCards [data-mode="speed15"]')
        A.click('#btnCreateRoom')
        ok = wait_until(lambda: A.locator('#view-room:not(.hidden)').count() == 1 and A.locator('#wrCode').inner_text().strip() != 'AB-4821')
        check('라이브 방 생성', bool(ok))
        code = A.locator('#wrCode').inner_text().strip()
        check('라이브 방 코드', bool(re.match(r'^[A-Z]{2}-\d{4}$', code)), code)
        check('라이브 초대 URL', A.locator('#wrUrl').inner_text().strip() == f'{LIVE}/?r={code}', A.locator('#wrUrl').inner_text().strip())

        ctxB, B, errB = mk(browser, {'width': 390, 'height': 844}, 2)
        B.goto(LIVE + '/', wait_until='load'); B.wait_for_timeout(900)
        B.fill('#nickInput', '지우')
        ok = wait_until(lambda: B.locator(f'#roomsList [data-enter="{code}"]').count() == 1, timeout=14)
        check('라이브 로비에 방 노출', bool(ok))
        B.click(f'#roomsList [data-enter="{code}"]')
        ok = wait_until(lambda: B.locator('#view-room:not(.hidden)').count() == 1)
        check('라이브 로비 입장', bool(ok))

        ctxC, C, errC = mk(browser, {'width': 390, 'height': 844}, 2)
        C.goto(f'{LIVE}/?r={code}', wait_until='load')
        ok = wait_until(lambda: C.locator('#view-setup:not(.hidden)').count() == 1)
        check('라이브 초대 링크 첫 방문 → 프로필 화면', bool(ok))
        C.fill('#nickInput2', '도윤'); C.locator('#avatarGrid2 [data-avatar]').nth(3).click()
        C.click('#btnSetupGo')
        ok = wait_until(lambda: C.locator('#view-room:not(.hidden)').count() == 1 and C.locator('#wrCount').inner_text() == '3/4')
        check('라이브 초대 링크 자동 입장 (3/4)', bool(ok), C.locator('#wrCount').inner_text())
        C.wait_for_timeout(300)
        C.screenshot(path=str(OUT / 'marble-live-waiting-m.png'))

        A.wait_for_timeout(300)
        A.click('#wrQr'); A.wait_for_timeout(500)
        qr = A.evaluate('''() => { const c = document.getElementById('qrCanvasModal'); const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data; let dark=0; for (let i=0;i<d.length;i+=4) if (d[i] < 60) dark++; return {w:c.width, dark}; }''')
        check('라이브 QR 코드 렌더', qr['dark'] > 500, qr)
        A.keyboard.press('Escape'); A.wait_for_timeout(200)

        A.click('#wrStart')
        ok = wait_until(lambda: all(pg.locator('#view-game:not(.hidden)').count() == 1 for pg in (A, B, C)))
        check('라이브 게임 시작(3인)', bool(ok))
        st = state(A)
        check('라이브 게임 상태', st['status'] == 'playing' and len(st['players']) == 3)
        pids = {'A': A.evaluate('window.AppFacMarble.profile().pid'), 'B': B.evaluate('window.AppFacMarble.profile().pid'), 'C': C.evaluate('window.AppFacMarble.profile().pid')}
        pgs = {'A': A, 'B': B, 'C': C}

        # A 굴리기 → 모두 동기화
        A.locator('[data-act="roll"]:visible:not([disabled])').first.click()
        ok = wait_until(lambda: state(B)['dice'] is not None and json.dumps(state(A)['dice']) == json.dumps(state(B)['dice']) and json.dumps(state(A)['dice']) == json.dumps(state(C)['dice']))
        check('라이브 주사위 동기화(3화면)', bool(ok), state(A)['dice'])
        A.wait_for_timeout(300)
        A.screenshot(path=str(OUT / 'marble-live-online-pc.png'))
        C.wait_for_timeout(200)
        C.screenshot(path=str(OUT / 'marble-live-online-m.png'))

        # 채팅 동기화
        C.fill('#chatInputM', '라이브 채팅 테스트')
        C.click('#chatSendM')
        ok = wait_until(lambda: '라이브 채팅 테스트' in A.locator('#chatMsgs').inner_text())
        check('라이브 채팅 동기화', bool(ok))
        C.locator('#dockM [data-react="🎉"]').click()
        ok = wait_until(lambda: '🎉' in A.locator('#chatMsgs').inner_text())
        check('라이브 리액션 동기화', bool(ok))

        # 몇 턴 진행하며 상태 일치 확인
        for _ in range(3):
            st = state(A)
            if st['status'] != 'playing':
                break
            cur = st['players'][st['turn']]
            pg = next((pgs[k] for k in ('A', 'B', 'C') if pids[k] == cur['id']), None)
            if not pg:
                break
            wait_until(lambda pg=pg: json.dumps(state(pg), sort_keys=True) == json.dumps(state(A), sort_keys=True), timeout=4)
            for _i in range(30):
                st2 = state(pg)
                if st2['status'] != 'playing':
                    break
                cur2 = st2['players'][st2['turn']]
                if cur2['id'] != cur['id']:
                    break
                ph = st2['phase']
                if ph == 'idle':
                    pg.locator('[data-act="roll"]:visible:not([disabled])').first.click()
                elif ph == 'end':
                    pg.locator('[data-act="end_turn"]:visible:not([disabled])').first.click()
                    pg.wait_for_timeout(350)
                    break
                elif ph == 'buy':
                    (pg.locator('#decisionRoot [data-act="buy"]:not([disabled])').first.click() if pg.locator('#decisionRoot [data-act="buy"]:not([disabled])').count() else pg.locator('#decisionRoot [data-act="pass"]').first.click())
                elif ph == 'toll':
                    pg.locator('#decisionRoot [data-act="pay_toll"]').first.click()
                elif ph == 'warp':
                    pg.locator('#decisionRoot .warp-btn').first.click()
                elif ph == 'card':
                    pg.locator('#decisionRoot [data-act="card_ok"]').first.click()
                elif ph == 'debt':
                    pg.locator('#decisionRoot [data-act="bankrupt"]').first.click()
                pg.wait_for_timeout(320)
            st3 = state(A)
        sync = all(wait_until(lambda p=p: json.dumps(state(p), sort_keys=True) == json.dumps(state(A), sort_keys=True), timeout=3) for p in (A, B, C))
        check('라이브 턴 진행 후 3화면 상태 일치', bool(sync), f"turnCount={state(A)['turnCount']} phase={state(A)['phase']}")

        # 정리: 세 명 모두 나가기 → 방 삭제
        for name, pg in (('C', C), ('B', B), ('A', A)):
            if pg.locator('#btnLeave:visible').count():
                pg.locator('#btnLeave:visible').first.click(); pg.wait_for_timeout(200)
                if pg.locator('#leaveConfirmBtn').count():
                    pg.locator('#leaveConfirmBtn').click()
                wait_until(lambda p=pg: p.locator('#view-lobby:not(.hidden)').count() == 1, timeout=6)
        ok = wait_until(lambda: code not in [r.get('code') for r in (A.evaluate(f"fetch('{API}/api/rooms').then(r=>r.json())").get('rooms') or [])], timeout=6)
        check('라이브 방 정리(로비에서 제거)', bool(ok))

        for name, errs in (('M', errM), ('P', errP), ('A', errA), ('B', errB), ('C', errC)):
            ce = clean_errs(errs)
            check(f'라이브 콘솔 오류 0 ({name})', len(ce) == 0, ce[:3])

        for c in (ctxA, ctxB, ctxC):
            c.close()
        browser.close()

    fails = [r for r in RESULTS if not r[0]]
    print(f'\n총 {len(RESULTS)}항목 · 실패 {len(fails)}')
    if fails:
        for f in fails:
            print('FAILED:', f[1], f[2])
        sys.exit(1)


if __name__ == '__main__':
    main()

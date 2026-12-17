"""앱팩마블 — 라이브(https://appfac-marble.pages.dev) E2E 검증.

검증: 실서버 연결 · 로비 · AI 대전(모바일/PC) · 연출(배지·모달 지연) · 규칙 요약 · 사운드 토글 ·
온라인 방 생성/입장/초대 링크/동기화/관전 모드/채팅/자동턴/정리 · 잠수(AFK) 카운트다운 · 대기실 AI 추가 + AI 자동 턴 · 콘솔 오류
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


def wait_sel(page, sel, timeout=8.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            loc = page.locator(sel)
            if loc.count() and loc.first.is_visible():
                return loc.first
        except Exception:
            pass
        page.wait_for_timeout(80)
    return None


def need(page, sel, timeout=12.0):
    el = wait_sel(page, sel, timeout)
    if el is None:
        try:
            st = state(page)
            print('DEBUG need failed:', sel)
            print(' state:', json.dumps({k: st.get(k) for k in ('turn', 'turnCount', 'phase', 'pending', 'dice', 'rollSeq', 'status')}, ensure_ascii=False)[:400])
            print(' players:', [(p['id'][-4:], p['pos'], p['cash'], p['props'], p.get('afk')) for p in st.get('players', [])])
            print(' anim:', page.evaluate('window.AppFacMarble.anim && window.AppFacMarble.anim()'))
            print(' decisionRoot:', page.locator('#decisionRoot').inner_html()[:300])
        except Exception as e:
            print(' debug err', e)
        raise RuntimeError('need failed: ' + sel)
    return el


def mk(browser, vp, dpr=1):
    ctx = browser.new_context(viewport=vp, device_scale_factor=dpr, locale='ko-KR')
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    return ctx, page, errs


def clean_errs(errs):
    out = []
    for e in errs:
        if any(k in e for k in ('googlesyndication', 'doubleclick', 'Failed to load resource', 'ERR_BLOCKED', 'ERR_FAILED', 'adsbygoogle', 'cloudflareinsights', 'net::ERR')):
            continue
        out.append(e)
    return out


def state(page):
    return page.evaluate('window.AppFacMarble.state()')


def wait_state(page, pred, timeout=10.0):
    t0 = time.time()
    st = None
    while time.time() - t0 < timeout:
        st = state(page)
        if st and pred(st):
            return st
        page.wait_for_timeout(110)
    return st


def drive_turn(page, pass_buy=False, max_iter=70):
    first = state(page)
    if not first or first['status'] != 'playing':
        return first, False
    start_pid = first['players'][first['turn']]['id']
    start_tc = first['turnCount']
    manual_end = False

    def moved(s):
        if not s or s['status'] != 'playing':
            return True
        cur = s['players'][s['turn']]
        return cur['id'] != start_pid or s['turnCount'] != start_tc

    for _ in range(max_iter):
        st = state(page)
        if not st or st['status'] != 'playing':
            return st, manual_end
        if moved(st):
            return st, manual_end
        cur = st['players'][st['turn']]
        ph = st['phase']
        if ph == 'idle':
            btn = wait_sel(page, '[data-act="roll"]:visible:not([disabled])', 6)
            if not btn:
                page.wait_for_timeout(120); continue
            seq0 = st.get('rollSeq') or 0
            btn.click()
            wait_state(page, lambda s: moved(s) or (s.get('rollSeq') or 0) != seq0, 8)
        elif ph == 'end':
            t_end = time.time()
            while time.time() - t_end < 12.0:
                st_now = state(page)
                if moved(st_now):
                    return st_now, manual_end
                eb = page.locator('[data-act="end_turn"]:visible:not([disabled])')
                if eb.count():
                    manual_end = True
                    eb.first.click()
                    break
                page.wait_for_timeout(120)
            wait_state(page, moved, 12)
            return state(page), manual_end
        elif ph == 'buy':
            need(page, '#decisionRoot [data-act="pass"]')
            if pass_buy or not page.locator('#decisionRoot [data-act="buy"]:not([disabled])').count():
                page.locator('#decisionRoot [data-act="pass"]').first.click()
            else:
                page.locator('#decisionRoot [data-act="buy"]:not([disabled])').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'buy', 8)
        elif ph == 'build':
            need(page, '#decisionRoot [data-act="build_pass"]')
            b = page.locator('#decisionRoot [data-act="build_to"]:not([disabled])')
            if pass_buy or not b.count():
                page.locator('#decisionRoot [data-act="build_pass"]').first.click()
            else:
                b.first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'build', 8)
        elif ph == 'invest':
            need(page, '#decisionRoot [data-act="invest_pass"]')
            page.locator('#decisionRoot [data-act="invest_pass"]').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'invest', 8)
        elif ph == 'toll':
            need(page, '#decisionRoot [data-act="pay_toll"]')
            if page.locator('#decisionRoot [data-act="use_skip"]').count():
                page.locator('#decisionRoot [data-act="use_skip"]').first.click()
            else:
                page.locator('#decisionRoot [data-act="pay_toll"]').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'toll', 8)
        elif ph == 'warp':
            need(page, '#tilesLayer [data-tile].warp-pick', 8)
            page.locator('#tilesLayer [data-tile].warp-pick').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'warp', 8)
        elif ph == 'card':
            need(page, '#decisionRoot [data-act="card_ok"]')
            page.locator('#decisionRoot [data-act="card_ok"]').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'card', 8)
        elif ph == 'debt':
            need(page, '#decisionRoot [data-act="debt_pay"]')
            pay = page.locator('#decisionRoot [data-act="debt_pay"]:not([disabled])')
            if pay.count():
                pay.first.click()
            elif page.locator('#decisionRoot [data-loan-go]').count():
                page.locator('#decisionRoot [data-loan-go]').first.click()
            elif page.locator('#decisionRoot [data-act="sell_building"]').count():
                page.locator('#decisionRoot [data-act="sell_building"]').first.click()
            elif page.locator('#decisionRoot [data-act="sell"]').count():
                page.locator('#decisionRoot [data-act="sell"]').first.click()
            else:
                page.locator('#decisionRoot [data-act="bankrupt"]').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'debt', 8)
        page.wait_for_timeout(110)
    return state(page), manual_end


def sound_checks(page, label):
    check(f'라이브 사운드({label}): 게임 헤더 🎵/🔊 토글 버튼', page.locator('#btnBgm').is_visible() and page.locator('#btnSfx').is_visible() and page.evaluate('!!window.MB_Sound && window.MB_Sound.supported() !== undefined'))
    b1 = page.locator('#btnBgm').bounding_box(); b2 = page.locator('#btnSfx').bounding_box()
    lim = 391 if label == 'M' else 1441
    fit = bool(b1 and b2 and b1['x'] >= 0 and b2['x'] + b2['width'] <= lim and abs(b1['y'] - b2['y']) <= 2)
    check(f'라이브 사운드({label}): 토글 두 개 나란히·화면 안', fit, (b1, b2))
    page.locator('#btnSfx').click()
    check(f'라이브 사운드({label}): 🔊 클릭 → 효과음 OFF·저장', page.locator('#btnSfx').get_attribute('aria-pressed') == 'false' and page.evaluate("localStorage.getItem('mb_sfx')") == '0')
    page.locator('#btnSfx').click()
    check(f'라이브 사운드({label}): 다시 클릭 → 효과음 ON', page.evaluate('window.MB_Sound.sfxOn()') is True)
    page.locator('#btnBgm').click()
    check(f'라이브 사운드({label}): 🎵 클릭 → 배경음 OFF·저장', page.locator('#btnBgm').get_attribute('aria-pressed') == 'false' and page.evaluate("localStorage.getItem('mb_bgm')") == '0')
    page.locator('#btnBgm').click()
    check(f'라이브 사운드({label}): 다시 클릭 → 배경음 ON', page.evaluate('window.MB_Sound.bgmOn()') is True)
    ok_sfx = page.evaluate("""() => { try { ['dice','step','buy','build','salary','card','toll','double','win','turn'].forEach((n) => window.MB_Sound.play(n)); return true; } catch (e) { return String(e); } }""")
    check(f'라이브 사운드({label}): 모든 효과음 호출 예외 없음', ok_sfx is True, ok_sfx)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        # ── 1) 모바일 라이브: 로비 → AI 대전 · 연출(배지) · 사운드 토글 ───────────────
        ctxM, M, errM = mk(browser, {'width': 390, 'height': 844}, 2)
        M.goto(LIVE + '/', wait_until='load'); M.wait_for_timeout(900)
        check('라이브 API 주소', M.evaluate('window.AppFacMarble.api') == API, M.evaluate('window.AppFacMarble.api'))
        src_js = M.evaluate("fetch('/js/app.js', {cache: 'no-store'}).then(r => r.text())")
        src_css = M.evaluate("fetch('/css/app.css', {cache: 'no-store'}).then(r => r.text())")
        check('라이브 app.js: 여유 템포(주사위 1.1초·배지 0.95초·한 칸 280·도착 800ms · 가드 10초)',
              all(k in src_js for k in ('roll: 1100', 'badge: 950', 'step: 280', 'highlight: 800', 'autoEnd: 850', 'FAST ? 1600 : 10000')))
        check('라이브 app.js: 돈 흐름 연출(±금액 플로팅 · 💸 칩 · 누가→누구 배너) 존재',
              all(k in src_js for k in ('trackMoneyFlow', 'money-float', 'money-chip', 'money-banner', 'flyMoneyChips')))
        check('라이브 app.js+css: 고속열차는 팝업 대신 보드 칸 직접 클릭(warp-pick)', 'warpModalHTML' not in src_js and 'warp-pick' in src_js and 'warp-pick' in src_css and '보드에서 눌러' in src_js)
        check('라이브 app.js: AFK 는 주사위 대기(idle)에서만 · 연출 중 배지 숨김',
              "state.phase !== 'idle' || !state.afkDeadline" in src_js and "if (ANIM.busy) return ''; // 주사위·이동·워프 연출 중에는" in src_js)
        check('라이브 app.js: 더블 알림 초기화(clearCenterNotice) 적용', 'function clearCenterNotice' in src_js and 'clearCenterNotice(); // 직전 더블 알림' in src_js)
        check('라이브 app.js: 수동 턴 종료 제거·무조건 자동 넘김 + 매입·건설 pop-build 연출', 'endActionAvailable' not in src_js and 'function trackBoardPop' in src_js and 'pop-build' in src_js and 'autoEnd: 850' in src_js)
        check('라이브 css: pop-build 키프레임', 'popBuild' in src_css)
        check('라이브 app.js+css: 접이식 [🏦 은행 대출] + 단 1회·3턴 자동 상환 안내', all(k in src_js for k in ('data-loan-toggle', '한 게임에 <b>단 1회</b>만 가능', 'data-loan-done')) and '.loan-toggle' in src_css and '.lb-rule' in src_css)
        check('로비 타이틀', '앱팩마블' in M.title(), M.title())
        check('라이브 가로 오버플로 없음(로비 모바일)', M.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'))
        check('라이브 로비 게임 방법 요약 카드 3칸', M.locator('#guide .guide-cards .g-card').count() == 3)
        M.screenshot(path=str(OUT / 'marble-live-lobby-m.png'))
        M.fill('#nickInput', '성민')
        M.click('#btnSaveProfile'); M.wait_for_timeout(200)
        M.click('#btnSolo'); M.wait_for_timeout(300)
        M.locator('#soloAiRow [data-ai="2"]').click()
        M.click('#soloGo'); M.wait_for_timeout(500)
        check('라이브 AI 대전 진입', M.locator('#view-game:not(.hidden)').count() == 1 and state(M)['status'] == 'playing')
        check('라이브 타일 32칸', M.locator('#tilesLayer .tile').count() == 32)
        card_names = M.evaluate("""() => Array.from(document.querySelectorAll('#tilesLayer .tile.sp-card .s-name')).map(e => e.textContent.trim())""")
        check('라이브 보드 랜덤 카드 칸 4개', len(card_names) == 4 and all(n == '랜덤 카드' for n in card_names), card_names)
        check('라이브 보드 중앙 🃏 랜덤 카드 버튼', '🃏 랜덤 카드' in M.locator('#centerM .card-btn').inner_text(), M.locator('#centerM .card-btn').inner_text().replace('\n', ' '))
        check('라이브 모바일 게임 세로 한 화면', M.evaluate('document.documentElement.scrollHeight <= 844 + 10'), M.evaluate('document.documentElement.scrollHeight'))
        sound_checks(M, 'M')
        M.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        badge = wait_sel(M, '#fxBadge .roll-badge', 4)
        check('라이브 연출: 중앙 숫자 배지 등장', bool(badge), badge.inner_text().replace('\n', ' ') if badge else '')
        check('라이브 연출: 배지 시점엔 모달 없음', M.locator('#decisionRoot .modal-overlay').count() == 0)
        check('라이브 주사위 굴림', state(M)['dice'] is not None, state(M)['dice'])
        M.screenshot(path=str(OUT / 'marble-live-game-m.png'))
        done = wait_until(lambda: M.locator('#decisionRoot .modal-overlay').count() == 1 or M.locator('#centerM [data-act="roll"]:visible:not([disabled])').count() == 1 or state(M)['turn'] != 0, 10)
        check('라이브 연출: 이동·도착 강조 뒤 모달/다음 차례', bool(done))
        M.wait_for_timeout(250)
        ctxM.close()

        # ── 2) PC 라이브: 로비 → AI 대전 화면 + 규칙 요약 + 사운드 토글 ───────────────
        ctxP, P, errP = mk(browser, {'width': 1440, 'height': 900}, 1)
        P.goto(LIVE + '/', wait_until='load'); P.wait_for_timeout(900)
        P.screenshot(path=str(OUT / 'marble-live-lobby-pc.png'))
        P.locator('#guide').scroll_into_view_if_needed(); P.wait_for_timeout(200)
        P.screenshot(path=str(OUT / 'marble-live-lobby-guide-pc.png'))
        P.fill('#nickInput', '성민')
        P.click('#btnSolo'); P.wait_for_timeout(300)
        P.locator('#soloAiRow [data-ai="3"]').click()
        P.click('#soloGo'); P.wait_for_timeout(500)
        check('라이브 PC 보드 760', P.evaluate('Math.round(document.getElementById("board").getBoundingClientRect().width)') == 760)
        check('라이브 PC 오버플로 없음', P.evaluate('document.documentElement.scrollWidth <= innerWidth + 1 && document.documentElement.scrollHeight <= innerHeight + 1'))
        check('라이브 PC 규칙 요약: 수치 칩 6개 · 줄글 없음', P.locator('#infoBody .rule-chips .rule-chip').count() == 6 and P.locator('#infoBody p').count() == 0)
        check('라이브 PC 규칙 요약: 인수 문구 없음', '인수' not in P.locator('#infoBody').inner_text())
        P.locator('#centerP .card-btn').click()
        wait_sel(P, '#modalRoot .hand-cards', 4)
        hand = P.locator('#modalRoot').inner_text()
        check('라이브 보유함: 🃏 랜덤 카드 · 즉시 발동/보유 후 사용 배지', '랜덤 카드 보유함' in hand and P.locator('#modalRoot .timing-badge.keep').count() == 1 and P.locator('#modalRoot .timing-badge.instant').count() == 1)
        check('라이브 보유함: 통행료 100·50·30% 3줄 + 야근 면제권 + 인상 쿠폰 4종', P.locator('#modalRoot .hand-card').count() == 8 and '100%' in hand and '30%' in hand and '인상 쿠폰' in hand)
        P.wait_for_timeout(150)
        P.screenshot(path=str(OUT / 'marble-live-card-hand-pc.png'))
        P.locator('#modalRoot [data-ui="close"]').first.click()
        sound_checks(P, 'PC')
        P.wait_for_timeout(150)
        P.screenshot(path=str(OUT / 'marble-live-rules-pc.png'))
        ctxP.close()

        # ── 3) 라이브 온라인: 생성 → 입장 → 관전 → 동기화 → 정리 ───────────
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
        check('라이브 대기실 AI 버튼 (방장)', A.locator('#wrAiCtrls').is_visible())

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
        C.wait_for_timeout(250)
        C.screenshot(path=str(OUT / 'marble-live-waiting-m.png'))

        A.wait_for_timeout(200)
        A.click('#wrQr'); A.wait_for_timeout(500)
        qr = A.evaluate('''() => { const c = document.getElementById('qrCanvasModal'); const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data; let dark=0; for (let i=0;i<d.length;i+=4) if (d[i] < 60) dark++; return {w:c.width, dark}; }''')
        check('라이브 QR 코드 렌더', qr['dark'] > 500, qr)
        A.keyboard.press('Escape'); A.wait_for_timeout(200)

        # 관전자 S — 로비에 미리 대기 (게임 시작 후 [👀 관전] 버튼으로 즉시 입장)
        ctxS, S, errS = mk(browser, {'width': 390, 'height': 844}, 2)
        S.goto(LIVE + '/', wait_until='load'); S.wait_for_timeout(700)
        S.fill('#nickInput', '관전자'); S.click('#btnSaveProfile'); S.wait_for_timeout(200)
        ok = wait_until(lambda: S.locator(f'#roomsList [data-code="{code}"]').count() == 1, 12)
        check('라이브 로비에 관전 대기 화면', bool(ok))

        A.click('#wrStart')
        ok = wait_until(lambda: all(pg.locator('#view-game:not(.hidden)').count() == 1 for pg in (A, B, C)))
        check('라이브 게임 시작(3인)', bool(ok))
        g0 = state(A)
        check('라이브 게임 상태', g0['status'] == 'playing' and len(g0['players']) == 3)
        check('라이브 온라인: 잠수 카운트다운 표시', wait_until(lambda: B.locator('#centerM .afk-count').count() == 1, 3) is not None)
        pids = {'A': A.evaluate('window.AppFacMarble.profile().pid'), 'B': B.evaluate('window.AppFacMarble.profile().pid'), 'C': C.evaluate('window.AppFacMarble.profile().pid')}
        pgs = {'A': A, 'B': B, 'C': C}

        # A 굴리기 → 동기화 + 상대 화면(C) 배지 연출 + A 모달 지연
        A.locator('[data-act="roll"]:visible:not([disabled])').first.click()
        ok = wait_until(lambda: state(B)['dice'] is not None and json.dumps(state(A)['dice']) == json.dumps(state(B)['dice']) and json.dumps(state(A)['dice']) == json.dumps(state(C)['dice']))
        check('라이브 주사위 동기화(3화면)', bool(ok), state(A)['dice'])
        badge_c = wait_until(lambda: C.locator('#fxBadge .roll-badge').count() == 1, 6)
        check('라이브 연출: 상대 화면에도 중앙 숫자 배지', bool(badge_c))
        check('라이브 연출: 배지 시점엔 결정 모달 아직 없음', A.locator('#decisionRoot .modal-overlay').count() == 0)
        done_a = wait_until(lambda: A.locator('#decisionRoot .modal-overlay').count() == 1 or A.locator('[data-act="end_turn"]:not([disabled])').count() == 1 or state(A)['turn'] != 0, 12)
        check('라이브 연출: 도착 강조 후 모달/자동 턴 진행', bool(done_a))
        A.wait_for_timeout(150)
        A.screenshot(path=str(OUT / 'marble-live-online-pc.png'))
        C.wait_for_timeout(100)
        C.screenshot(path=str(OUT / 'marble-live-online-m.png'))

        # ── 관전 모드: 진행 중 방을 로비 [👀 관전] 버튼으로 입장 ──
        ok = wait_until(lambda: S.locator(f'#roomsList [data-code="{code}"] .enter').count() == 1 and '관전' in S.locator(f'#roomsList [data-code="{code}"] .enter').inner_text(), 5)
        check('라이브 로비: 진행 중 방 [👀 관전] 버튼', bool(ok))
        S.click(f'#roomsList [data-code="{code}"] .enter')
        ok = wait_until(lambda: S.locator('#view-game:not(.hidden)').count() == 1 and S.locator('#specBar:not(.hidden)').count() == 1, 8)
        check('라이브 관전: 게임 화면 + 👀 관전 배지', bool(ok) and '관전 중' in S.locator('#specBar').inner_text() and '다음 판부터 참여' in S.locator('#specBar').inner_text(),
              S.locator('#specBar').inner_text() if S.locator('#specBar').count() else '')
        ok = wait_until(lambda: json.dumps(state(S), sort_keys=True) == json.dumps(state(A), sort_keys=True), 5)
        check('라이브 관전: 실시간 상태 동기화', bool(ok))
        check('라이브 관전: 행동 권한 없음', S.locator('#centerM [data-act="roll"]:visible:not([disabled])').count() == 0)
        S.screenshot(path=str(OUT / 'marble-live-spectator-m.png'))
        S.fill('#chatInputM', '라이브 관전 채팅')
        S.click('#chatSendM')
        ok = wait_until(lambda: '라이브 관전 채팅' in A.locator('#chatMsgs').inner_text())
        check('라이브 관전: 채팅 참여 동기화', bool(ok))

        # A 의 첫 턴을 마저 끝내고(모달 처리 → 자동/수동 종료) 이어서 진행
        drive_turn(A, pass_buy=True)
        # 채팅/리액션 — 결과 모달이 뜨기 전 현재 차례 화면에서
        st_now = state(A)
        cur_pg = pgs.get(next((k for k, v in pids.items() if v == st_now['players'][st_now['turn']]['id']), 'B'), B)
        sender = C if cur_pg is not C else B
        sender.fill('#chatInputM', '라이브 채팅 테스트')
        sender.click('#chatSendM')
        ok = wait_until(lambda: '라이브 채팅 테스트' in A.locator('#chatMsgs').inner_text())
        check('라이브 채팅 동기화', bool(ok))
        sender.locator('#dockM [data-react="🎉"]').click()
        ok = wait_until(lambda: '🎉' in A.locator('#chatMsgs').inner_text())
        check('라이브 리액션 동기화', bool(ok))

        # 3턴 진행하며 상태 일치 확인 (연출·자동턴 포함 흐름)
        for _ in range(3):
            st = state(A)
            if st['status'] != 'playing':
                break
            cur = st['players'][st['turn']]
            pg = next((pgs[k] for k in ('A', 'B', 'C') if pids[k] == cur['id']), None)
            if not pg:
                break
            wait_until(lambda pg=pg: json.dumps(state(pg), sort_keys=True) == json.dumps(state(A), sort_keys=True), timeout=5)
            drive_turn(pg)
        sync = all(wait_until(lambda p=p: json.dumps(state(p), sort_keys=True) == json.dumps(state(A), sort_keys=True), timeout=4) for p in (A, B, C, S))
        check('라이브 턴 진행 후 4화면 상태 일치', bool(sync), f"turnCount={state(A)['turnCount']} phase={state(A)['phase']}")
        check('라이브 온라인: 아무도 잠수(AFK) 전환 안 됨', not any(p.get('afk') for p in state(A)['players']), [(p.get('name'), p.get('afk')) for p in state(A)['players']])

        # 정리: 관전자·플레이어 모두 나가기 → 방 삭제
        for name, pg in (('S', S), ('C', C), ('B', B), ('A', A)):
            if pg.locator('#btnLeave:visible').count():
                pg.locator('#btnLeave:visible').first.click(); pg.wait_for_timeout(250)
                if pg.locator('#leaveConfirmBtn').count():
                    pg.locator('#leaveConfirmBtn').click()
                wait_until(lambda p=pg: p.locator('#view-lobby:not(.hidden)').count() == 1, timeout=8)
        ok = wait_until(lambda: code not in [r.get('code') for r in (A.evaluate(f"fetch('{API}/api/rooms').then(r=>r.json())").get('rooms') or [])], timeout=8)
        check('라이브 방 정리(로비에서 제거)', bool(ok))
        ctxS.close()

        # ── 라이브 대기실 AI 추가 + AI 자동 턴 ──
        A.goto(LIVE + '/', wait_until='load'); A.wait_for_timeout(600)
        A.fill('#nickInput', '성민')
        A.fill('#roomTitle', '라이브 AI 점검')
        A.click('#btnCreateRoom')
        ok = wait_until(lambda: A.locator('#view-room:not(.hidden)').count() == 1)
        check('라이브 AI 방 생성', bool(ok))
        A.click('#wrAddAi')
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '2/4' and A.locator('#wrPlayers .wr-ai').count() == 1, 6)
        check('라이브 + AI 추가 → 2/4', bool(ok))
        A.click('#wrStart')
        ok = wait_until(lambda: A.locator('#view-game:not(.hidden)').count() == 1, 6)
        check('라이브 사람 1 + AI 1 시작', bool(ok))
        st = state(A)
        check('라이브 게임: AI 포함 2명', st and len(st['players']) == 2 and st['players'][1].get('isAI') is True)
        st2, _m = drive_turn(A, pass_buy=True)
        check('라이브: 사람 턴 종료 → AI 차례', st2 and st2['turn'] == 1 and st2['players'][1].get('isAI') is True, f"turn={st2 and st2['turn']} tc={st2 and st2['turnCount']}")
        st3 = wait_state(A, lambda s: s['status'] != 'playing' or s['turnCount'] >= 3, 30)
        check('라이브: AI 턴 서버 자동 진행 → 다음 차례', st3 and (st3['status'] != 'playing' or st3['turnCount'] >= 3), f"turn={st3 and st3['turn']} tc={st3 and st3['turnCount']}")
        ai_log = json.dumps(st3['log'], ensure_ascii=False) if st3 else ''
        check('라이브: AI가 주사위 굴려 이동/행동', '지우' in ai_log, ai_log[:120])
        if A.locator('#btnLeave:visible').count():
            A.locator('#btnLeave:visible').first.click(); A.wait_for_timeout(250)
            if A.locator('#leaveConfirmBtn').count():
                A.locator('#leaveConfirmBtn').click()
            wait_until(lambda: A.locator('#view-lobby:not(.hidden)').count() == 1, timeout=8)
        ctxB.close(); ctxC.close()

        for name, errs in (('M', errM), ('P', errP), ('A', errA), ('B', errB), ('C', errC), ('S', errS)):
            ce = clean_errs(errs)
            check(f'라이브 콘솔 오류 0 ({name})', len(ce) == 0, ce[:3])

        A.close()
        ctxA.close()
        browser.close()

    fails = [r for r in RESULTS if not r[0]]
    print(f'\n총 {len(RESULTS)}항목 · 실패 {len(fails)}')
    if fails:
        for f in fails:
            print('FAILED:', f[1], f[2])
        sys.exit(1)


if __name__ == '__main__':
    main()

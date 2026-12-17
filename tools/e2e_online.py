"""앱팩마블 — 온라인 실시간 멀티 E2E (로컬 wrangler dev 대상)

검증: 공개방 목록 실시간 · 방 만들기 · 로비 입장 · 초대 링크 첫 방문(프로필 설정 후 자동 입장) ·
대기실 채팅 · 게임 시작 · 자동 턴 넘김 · 연출/모달 · 턴/상태 동기화(3인) · 채팅·리액션 · QR 모달 ·
관전 모드 → 다음 판 자동 합류 · 비밀번호 방 · 초대 전용 방 · 스피드전 종료 · 같은 멤버로 다시 하기 ·
대기실 AI 추가/빼기 · AI 자동 턴
사용: bash tools/run_with_servers.sh python3 tools/e2e_online.py
"""
import json
import re
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads'); OUT.mkdir(exist_ok=True)
API = 'http://127.0.0.1:8787'
SITE = 'http://127.0.0.1:8801'
Q = '?api=http://127.0.0.1:8787&fast=1'
RESULTS = []


def check(name, cond, extra=''):
    RESULTS.append((bool(cond), name, extra))
    print(('PASS  ' if cond else 'FAIL  ') + name + (f'  [{extra}]' if extra else ''))


def block_ads(ctx):
    ctx.route('**/*', lambda route: route.abort()
              if any(k in route.request.url for k in ('googlesyndication', 'doubleclick', 'cloudflareinsights'))
              else route.continue_())


def wait_until(fn, timeout=8.0, step=0.12):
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
        page.wait_for_timeout(60)
    return None


def mk(browser, vp, dpr=1):
    ctx = browser.new_context(viewport=vp, device_scale_factor=dpr, locale='ko-KR',
                              permissions=['clipboard-read', 'clipboard-write'])
    block_ads(ctx)
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    return ctx, page, errs


def state(page):
    return page.evaluate('window.AppFacMarble.state()')


def wait_state(page, pred, timeout=8.0):
    t0 = time.time()
    st = None
    while time.time() - t0 < timeout:
        st = state(page)
        if st and pred(st):
            return st
        page.wait_for_timeout(60)
    return st


def drive_turn(page, pass_buy=False, max_iter=90):
    """현재 차례인 화면에서 그 턴을 끝까지 진행한다(온라인: 서버 응답 대기 포함).
    반환: (턴이 넘어간 뒤 상태, 수동 '턴 종료'를 눌렀는지)"""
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
            btn = wait_sel(page, '[data-act="roll"]:visible:not([disabled])', 5)
            if not btn:
                page.wait_for_timeout(60); continue
            seq0 = st.get('rollSeq') or 0
            jc = page.locator('[data-act="jail_card"]:visible:not([disabled])')
            if cur.get('jail', 0) > 0 and jc.count():
                jc.first.click()
            else:
                btn.click()
            wait_state(page, lambda s: moved(s) or (s.get('rollSeq') or 0) != seq0, 5)
        elif ph == 'end':
            eb = page.locator('[data-act="end_turn"]:visible:not([disabled])')
            if eb.count():
                manual_end = True
                eb.first.click()
            # 자동이든 수동이든 다음 참가자로 넘어갈 때까지 대기
            wait_state(page, moved, 8)
            return state(page), manual_end
        elif ph == 'buy':
            wait_sel(page, '#decisionRoot [data-act="pass"]', 8)
            if pass_buy or not page.locator('#decisionRoot [data-act="buy"]:not([disabled])').count():
                page.locator('#decisionRoot [data-act="pass"]').first.click()
            else:
                page.locator('#decisionRoot [data-act="buy"]:not([disabled])').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'buy', 5)
        elif ph == 'build':
            wait_sel(page, '#decisionRoot [data-act="build_pass"]', 8)
            b = page.locator('#decisionRoot [data-act="build_to"]:not([disabled])')
            if pass_buy or not b.count():
                page.locator('#decisionRoot [data-act="build_pass"]').first.click()
            else:
                b.first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'build', 5)
        elif ph == 'toll':
            wait_sel(page, '#decisionRoot [data-act="pay_toll"]', 8)
            if page.locator('#decisionRoot [data-act="use_skip"]').count():
                page.locator('#decisionRoot [data-act="use_skip"]').first.click()
            else:
                page.locator('#decisionRoot [data-act="pay_toll"]').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'toll', 5)
        elif ph == 'warp':
            wait_sel(page, '#decisionRoot .warp-btn', 8)
            page.locator('#decisionRoot .warp-btn').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'warp', 5)
        elif ph == 'card':
            wait_sel(page, '#decisionRoot [data-act="card_ok"]', 8)
            page.locator('#decisionRoot [data-act="card_ok"]').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'card', 5)
        elif ph == 'debt':
            wait_sel(page, '#decisionRoot [data-act="debt_pay"]', 8)
            pay = page.locator('#decisionRoot [data-act="debt_pay"]:not([disabled])')
            if pay.count():
                pay.first.click()
            elif page.locator('#decisionRoot [data-loan-go]').count():
                page.locator('#decisionRoot [data-loan-go]').first.click()
            elif page.locator('#decisionRoot [data-act="sell_building"]').count():
                cash0 = cur['cash']
                page.locator('#decisionRoot [data-act="sell_building"]').first.click()
                wait_state(page, lambda s: moved(s) or s['phase'] != 'debt' or s['players'][st['turn']]['cash'] != cash0, 4)
            elif page.locator('#decisionRoot [data-act="sell"]').count():
                cash0 = cur['cash']
                page.locator('#decisionRoot [data-act="sell"]').first.click()
                wait_state(page, lambda s: moved(s) or s['phase'] != 'debt' or s['players'][st['turn']]['cash'] != cash0, 4)
            else:
                page.locator('#decisionRoot [data-act="bankrupt"]').first.click()
            wait_state(page, lambda s: moved(s) or s['phase'] != 'debt', 5)
        page.wait_for_timeout(70)
    return state(page), manual_end


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        all_errs = []

        # ── A: PC 방장 ─────────────────────────────────────
        ctxA, A, errA = mk(browser, {'width': 1440, 'height': 900}, 1)
        all_errs.append(('A', errA))
        A.goto(SITE + '/' + Q, wait_until='load'); A.wait_for_timeout(400)
        A.fill('#nickInput', '성민')
        A.click('#btnSaveProfile'); A.wait_for_timeout(150)

        # ── D: 구경용 모바일 (로비 목록 실시간 확인) ─────────
        ctxD, D, errD = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('D', errD))
        D.goto(SITE + '/' + Q, wait_until='load'); D.wait_for_timeout(500)
        D.fill('#nickInput', '도윤')

        # ── 방 만들기 (공개방 · 15턴 스피드전) ──────────────
        A.fill('#roomTitle', '성수동 한판 하실 분')
        A.click('#modeCards [data-mode="speed15"]')
        A.wait_for_timeout(100)
        A.click('#btnCreateRoom')
        ok = wait_until(lambda: A.locator('#view-room:not(.hidden)').count() == 1)
        check('방 생성 → 대기실 진입', bool(ok))
        code = A.locator('#wrCode').inner_text().strip()
        check('방 코드 형식(AA-1234)', bool(re.match(r'^[A-Z]{2}-\d{4}$', code)), code)
        check('방 제목 표시', A.locator('#wrTitle').inner_text() == '성수동 한판 하실 분', A.locator('#wrTitle').inner_text())
        inv = A.locator('#wrUrl').inner_text().strip()
        check('초대 URL ?r=코드', inv.endswith('/?r=' + code), inv)
        A.wait_for_timeout(300)
        A.screenshot(path=str(OUT / 'marble-online-waiting-pc.png'))
        check('방장 시작 버튼은 1명일 때 비활성', A.locator('#wrStart').is_disabled())
        check('대기실 AI 추가/빼기 버튼 (방장)', A.locator('#wrAiCtrls').is_visible() and A.locator('#wrAddAi').is_visible() and A.locator('#wrRemoveAi').is_visible())

        # 클립보드 복사
        A.click('#wrCopy'); A.wait_for_timeout(250)
        clip = A.evaluate('navigator.clipboard.readText()')
        check('초대 링크 복사', clip == inv, clip)

        # 로비 목록 실시간 반영(D)
        ok = wait_until(lambda: D.locator(f'#roomsList .room[data-code="{code}"]').count() == 1)
        check('로비 공개방 목록 실시간 반영', bool(ok))
        D.wait_for_timeout(200)
        D.screenshot(path=str(OUT / 'marble-lobby-rooms-m.png'))

        # ── B: 로비 목록에서 입장 (모바일 390×844) ──────────
        ctxB, B, errB = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('B', errB))
        B.goto(SITE + '/' + Q, wait_until='load'); B.wait_for_timeout(400)
        B.fill('#nickInput', '지우')
        B.wait_for_timeout(300)
        ok = wait_until(lambda: B.locator(f'#roomsList [data-enter="{code}"]').count() == 1)
        check('B 로비에 방 보임', bool(ok))
        B.click(f'#roomsList [data-enter="{code}"]')
        ok = wait_until(lambda: B.locator('#view-room:not(.hidden)').count() == 1)
        check('B 로비에서 입장 → 대기실', bool(ok))
        B.wait_for_timeout(300)
        check('비방장은 AI 버튼 숨김', B.locator('#wrAiCtrls').is_hidden())

        # ── C: 초대 링크 첫 방문 (프로필 미설정 → 선택 화면 → 자동 입장) ──
        ctxC, C, errC = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('C', errC))
        C.goto(SITE + '/?r=' + code + '&api=http://127.0.0.1:8787&fast=1', wait_until='load')
        ok = wait_until(lambda: C.locator('#view-setup:not(.hidden)').count() == 1)
        check('초대 링크 첫 방문 → 닉네임·아바타 선택 화면', bool(ok))
        check('선택 화면에 방 제목 안내', '성수동 한판' in C.locator('#setupTitle').inner_text(), C.locator('#setupTitle').inner_text())
        C.locator('#avatarGrid2 [data-avatar]').nth(2).click()
        C.fill('#nickInput2', '도윤')
        C.screenshot(path=str(OUT / 'marble-invite-setup-m.png'))
        C.click('#btnSetupGo')
        ok = wait_until(lambda: C.locator('#view-room:not(.hidden)').count() == 1 and C.locator('#wrCount').inner_text() == '3/4')
        check('첫 방문자 자동 입장 (3/4명)', bool(ok), C.locator('#wrCount').inner_text())
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '3/4')
        check('방장 화면 인원 갱신', bool(ok), A.locator('#wrCount').inner_text())
        check('방장 시작 버튼 활성', not A.locator('#wrStart').is_disabled())
        C.wait_for_timeout(250)
        C.screenshot(path=str(OUT / 'marble-online-waiting-m.png'))

        # 대기실 채팅
        C.fill('#wrChatInput', '안녕하세요!')
        C.click('#wrChatSend')
        ok = wait_until(lambda: '안녕하세요!' in A.locator('#wrChatMsgs').inner_text())
        check('대기실 채팅 동기화 (C→A)', bool(ok))

        # QR 모달
        A.click('#wrQr'); A.wait_for_timeout(400)
        check('QR 모달 열림', A.locator('#qrCanvasModal').count() == 1)
        qr_info = A.evaluate('''() => { const c = document.getElementById('qrCanvasModal'); const g = c.getContext('2d'); const d = g.getImageData(0,0,c.width,c.height).data; let dark=0; for (let i=0;i<d.length;i+=4){ if (d[i]<60) dark++; } const m = window.MB_QR.matrix(location.origin + '/?r=' + document.getElementById('wrCode').textContent.trim()); return {w:c.width,h:c.height,dark, msize:m.size, rows:m.rows.length}; }''')
        check('QR 캔버스에 실제 패턴 렌더', qr_info['dark'] > 500 and qr_info['msize'] >= 21, qr_info)
        A.screenshot(path=str(OUT / 'marble-online-qr-modal-pc.png'))
        A.keyboard.press('Escape'); A.wait_for_timeout(150)

        # ── 게임 시작 ─────────────────────────────────────
        A.click('#wrStart')
        ok = wait_until(lambda: all(pg.locator('#view-game:not(.hidden)').count() == 1 for pg in (A, B, C)))
        check('세 화면 모두 게임 화면 진입', bool(ok))
        A.wait_for_timeout(400)
        st = state(A)
        check('게임 상태 생성(3명)', st and st['status'] == 'playing' and len(st['players']) == 3, st and len(st['players']))
        check('B도 같은 상태 수신', json.dumps(state(B), sort_keys=True) == json.dumps(st, sort_keys=True))
        check('C도 같은 상태 수신', json.dumps(state(C), sort_keys=True) == json.dumps(st, sort_keys=True))
        check('온라인 게임 PC 상단 제목', A.locator('#gTitle').inner_text() == '성수동 한판 하실 분', A.locator('#gTitle').inner_text())
        pids = {pg_name: pg.evaluate('window.AppFacMarble.profile().pid') for pg_name, pg in (('A', A), ('B', B), ('C', C))}
        pid2pg = {pids[n]: pg for n, pg in (('A', A), ('B', B), ('C', C))}

        # D 로비: 진행 중인 방은 '👀 관전' 버튼으로 입장 가능
        ok = wait_until(lambda: D.locator(f'#roomsList .room[data-code="{code}"] .enter').count() == 1 and '관전' in D.locator(f'#roomsList .room[data-code="{code}"] .enter').inner_text(), 6)
        check('로비: 진행 중 방 [👀 관전] 버튼', bool(ok) and not D.locator(f'#roomsList .room[data-code="{code}"] .enter').is_disabled(),
              D.locator(f'#roomsList .room[data-code="{code}"] .enter').inner_text() if D.locator(f'#roomsList .room[data-code="{code}"] .enter').count() else '')

        # 첫 턴: A(방장) — 매입은 넘기고 진행 → 자동 턴 넘김 확인
        st_turn, manual = drive_turn(A, pass_buy=True)
        check('자동턴(온라인): 할 행동 없으면 턴 종료 클릭 없이 자동 진행', manual is False and st_turn and st_turn['status'] == 'playing', f'manual={manual} turn={st_turn and st_turn["turn"]}')
        check('자동턴(온라인): 다음 참가자(B) 차례로 넘어감', st_turn['turn'] == 1 and st_turn['turnCount'] == 2, f"turn={st_turn['turn']} tc={st_turn['turnCount']}")
        ok = wait_until(lambda: json.dumps(state(B), sort_keys=True) == json.dumps(state(A), sort_keys=True))
        check('A 첫 턴 → B/C 동기화', bool(ok))

        # ── S: 진행 중인 방에 관전자로 입장 (초대 링크 첫 방문 경로) ──
        ctxS, S, errS = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('S', errS))
        S.goto(SITE + '/?r=' + code + '&api=http://127.0.0.1:8787&fast=1', wait_until='load')
        ok = wait_until(lambda: S.locator('#view-setup:not(.hidden)').count() == 1)
        check('관전: 진행 중 방 링크 → 프로필 선택 화면', bool(ok))
        check('관전: 진행 중 안내 문구', '진행 중' in S.locator('#setupSub').inner_text(), S.locator('#setupSub').inner_text())
        S.fill('#nickInput2', '관전자')
        S.click('#btnSetupGo')
        ok = wait_until(lambda: S.locator('#view-game:not(.hidden)').count() == 1, 8)
        check('관전: 입장 거부 대신 게임 화면 진입', bool(ok))
        ok = wait_until(lambda: S.locator('#specBar:not(.hidden)').count() == 1, 4)
        check('관전: 상단 배지 "👀 관전 중 · 다음 판부터 참여"', bool(ok) and '관전 중' in S.locator('#specBar').inner_text() and '다음 판부터 참여' in S.locator('#specBar').inner_text(),
              S.locator('#specBar').inner_text() if S.locator('#specBar').count() else '')
        ok = wait_until(lambda: json.dumps(state(S), sort_keys=True) == json.dumps(state(A), sort_keys=True))
        check('관전: 실시간 보드 상태 수신', bool(ok))
        S.wait_for_timeout(150)
        check('관전: 주사위/행동 권한 없음 (버튼 비활성)', S.locator('#centerM [data-act="roll"]:visible:not([disabled])').count() == 0 and S.locator('#decisionRoot .modal-overlay').count() == 0)
        S.screenshot(path=str(OUT / 'marble-online-spectator-m.png'))
        # 관전 채팅
        S.fill('#chatInputM', '관전 인사')
        S.click('#chatSendM')
        ok = wait_until(lambda: '관전 인사' in A.locator('#chatMsgs').inner_text())
        check('관전: 채팅·리액션 참여 가능 (S→A)', bool(ok))
        S.locator('#dockM [data-react="👍"]').click()
        ok = wait_until(lambda: '👍' in A.locator('#chatMsgs').inner_text())
        check('관전: 리액션 동기화', bool(ok))

        # 채팅 + 리액션 (게임 중)
        B.fill('#chatInputM', '성수동 비싸다 ㅋㅋ') if B.locator('#chatInputM').is_visible() else B.fill('#chatInputPC', '성수동 비싸다 ㅋㅋ')
        B.locator('#chatSendM:visible, #chatSendPC:visible').first.click()
        ok = wait_until(lambda: '성수동 비싸다' in A.locator('#chatMsgs').inner_text())
        check('게임 중 채팅 동기화 (B→A)', bool(ok))
        ok = wait_until(lambda: '성수동 비싸다' in C.locator('#chatFlash').inner_text())
        check('모바일 최근 채팅 표시 (C)', bool(ok), C.locator('#chatFlash').inner_text())
        B.locator('#dockM [data-react="🔥"]').click()
        ok = wait_until(lambda: '🔥' in A.locator('#chatMsgs').inner_text())
        check('이모티콘 리액션 동기화 (B→A)', bool(ok))
        A.wait_for_timeout(200)
        A.screenshot(path=str(OUT / 'marble-online-game-pc-chat.png'))
        C.screenshot(path=str(OUT / 'marble-online-game-m-chat.png'))

        # 턴 진행(3명 × 5턴) 자동 — 매 턴 화면 상태 일치 확인
        sync_ok = True
        turn_log = []
        for _ in range(18):
            st = state(A)
            if st['status'] != 'playing':
                break
            cur_pid = st['players'][st['turn']]['id']
            pg = pid2pg.get(cur_pid)
            if pg is None:
                sync_ok = False; break
            before_turn = st['turnCount']; before_id = cur_pid
            snap = json.dumps(st, sort_keys=True)
            wait_until(lambda: json.dumps(state(pg), sort_keys=True) == snap, timeout=4)
            st, _m = drive_turn(pg)
            turn_log.append((before_turn, cur_pid[-4:], st.get('turnCount')))
            for other in (A, B, C, S):
                o = wait_until(lambda oo=other: json.dumps(state(oo), sort_keys=True) == json.dumps(state(A), sort_keys=True), timeout=4)
                if not o:
                    sync_ok = False
        check('18턴 이상 연속 진행 중 4화면 상태 일치 유지', sync_ok, turn_log[:6])
        st = state(A)
        check('스피드전 15턴 종료', st['status'] == 'finished' and '15턴' in (st.get('endReason') or ''), f"{st['status']} / {st.get('endReason')} / turnCount={st['turnCount']}")
        ok = wait_until(lambda: A.locator('#decisionRoot .result-winner').count() == 1 and C.locator('#decisionRoot .result-winner').count() == 1)
        check('결과 모달 모두 표시', bool(ok))
        ok = wait_until(lambda: S.locator('#decisionRoot .result-winner').count() == 1)
        check('관전자에게도 결과 모달 표시', bool(ok))
        A.wait_for_timeout(300)
        A.screenshot(path=str(OUT / 'marble-online-result-pc.png'))
        C.screenshot(path=str(OUT / 'marble-online-result-m.png'))

        # 방장: 같은 멤버로 다시 하기 → 전원 대기실 복귀 + 관전자 자동 합류 (4/4)
        check('방장에게 다시 하기 버튼', A.locator('#decisionRoot [data-act="restart_online"]').count() == 1)
        check('비방장은 다시 하기 버튼 없음', C.locator('#decisionRoot [data-act="restart_online"]').count() == 0)
        A.locator('#decisionRoot [data-act="restart_online"]').click()
        ok = wait_until(lambda: all(pg.locator('#view-room:not(.hidden)').count() == 1 for pg in (A, B, C, S)) and A.locator('#wrCount').inner_text() == '4/4', 8)
        check('다시 하기 → 전원 대기실 복귀 + 관전자 자동 합류(4/4)', bool(ok), A.locator('#wrCount').inner_text())
        check('관전자가 플레이어로 합류 (명단에 표시)', '관전자' in S.locator('#wrPlayers').inner_text() and '나' in S.locator('#wrPlayers').inner_text(), S.locator('#wrPlayers').inner_text().replace('\n', ' '))
        check('합류한 관전자도 시작 버튼은 방장만', S.locator('#wrStart').is_hidden() and A.locator('#wrStart').is_visible())
        S.screenshot(path=str(OUT / 'marble-online-joined-m.png'))

        # 대기실에서 나가기 → B, S 로비 복귀, 인원 감소
        B.click('#btnRoomLeaveTop')
        ok = wait_until(lambda: B.locator('#view-lobby:not(.hidden)').count() == 1)
        check('대기실 나가기 → 로비 (B)', bool(ok))
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '3/4')
        check('B 나간 뒤 인원 3/4', bool(ok), A.locator('#wrCount').inner_text())
        ctxB.close()
        S.click('#btnRoomLeaveTop')
        ok = wait_until(lambda: S.locator('#view-lobby:not(.hidden)').count() == 1)
        check('대기실 나가기 → 로비 (합류했던 관전자)', bool(ok))
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '2/4')
        check('S 나간 뒤 인원 2/4', bool(ok), A.locator('#wrCount').inner_text())
        ctxS.close()

        # ── 비밀번호 방 (공개 목록에 🔒 표시) ───────────────
        A.goto(SITE + '/' + Q, wait_until='load'); A.wait_for_timeout(400)
        A.click('#visPrivate'); A.wait_for_timeout(120)
        check('비밀방 선택 시 잠금 옵션 표시', A.locator('#lockOpts').is_visible())
        A.click('#optPin')
        A.fill('#pinInput', '1234')
        A.click('#modeCards [data-mode="classic"]')
        A.fill('#roomTitle', '비밀방 테스트')
        A.click('#btnCreateRoom')
        ok = wait_until(lambda: A.locator('#view-room:not(.hidden)').count() == 1)
        check('비밀번호 방 생성', bool(ok))
        code2 = A.locator('#wrCode').inner_text().strip()
        check('비밀방 안내 문구', '비밀번호 없이' in A.locator('#wrNote').inner_text(), A.locator('#wrNote').inner_text())
        ok = wait_until(lambda: D.locator(f'#roomsList .room[data-code="{code2}"] .lock-chip').count() == 1)
        check('로비 목록에 🔒 비밀방 표시', bool(ok))
        D.click(f'#roomsList [data-enter="{code2}"]')
        ok = wait_until(lambda: D.locator('#pinModalInput').count() == 1)
        check('비밀방 입장 → 비밀번호 모달', bool(ok))
        D.fill('#pinModalInput', '0000'); D.click('#pinModalGo')
        ok = wait_until(lambda: D.locator('#pinModalInput').count() == 1 and '맞지 않' in D.locator('#pinErr').inner_text(), timeout=5)
        check('틀린 비밀번호 거부', bool(ok), D.locator('#pinErr').inner_text() if D.locator('#pinErr').count() else '')
        D.fill('#pinModalInput', '1234'); D.click('#pinModalGo')
        ok = wait_until(lambda: D.locator('#view-room:not(.hidden)').count() == 1 and D.locator('#wrCount').inner_text() == '2/4')
        check('맞는 비밀번호로 입장 (방장+1 = 2/4)', bool(ok), D.locator('#wrCount').inner_text())

        # 초대 링크로는 비밀번호 없이 입장 (새 컨텍스트 E: 프로필 있음)
        ctxE, E, errE = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('E', errE))
        E.goto(SITE + '/' + Q, wait_until='load'); E.wait_for_timeout(300)
        E.fill('#nickInput', '서연'); E.click('#btnSaveProfile'); E.wait_for_timeout(200)
        E.goto(SITE + '/?r=' + code2 + '&api=http://127.0.0.1:8787&fast=1', wait_until='load')
        ok = wait_until(lambda: E.locator('#view-room:not(.hidden)').count() == 1 and E.locator('#wrCount').inner_text() == '3/4')
        check('비밀방도 초대 링크로는 바로 입장 (3/4)', bool(ok), E.locator('#wrCount').inner_text())
        ctxE.close()

        # ── 초대 전용 방: 로비 목록 비노출 ─────────────────
        A.goto(SITE + '/' + Q, wait_until='load'); A.wait_for_timeout(300)
        A.click('#visPrivate'); A.wait_for_timeout(100)
        A.click('#optInvite'); A.wait_for_timeout(100)
        A.fill('#roomTitle', '초대 전용 방')
        A.click('#btnCreateRoom')
        ok = wait_until(lambda: A.locator('#view-room:not(.hidden)').count() == 1)
        check('초대 전용 방 생성', bool(ok))
        code3 = A.locator('#wrCode').inner_text().strip()
        A.wait_for_timeout(700)
        # D 는 비밀방 대기실에 있으니 로비로 돌아가 확인
        if D.locator('#view-room:not(.hidden)').count():
            D.click('#btnRoomLeaveTop'); wait_until(lambda: D.locator('#view-lobby:not(.hidden)').count() == 1)
        D.wait_for_timeout(500)
        check('초대 전용 방 로비 비노출', D.locator(f'#roomsList [data-code="{code3}"]').count() == 0)
        # 링크로 입장
        ctxF, F, errF = mk(browser, {'width': 390, 'height': 844}, 2)
        all_errs.append(('F', errF))
        F.goto(SITE + '/?r=' + code3 + '&api=http://127.0.0.1:8787&fast=1', wait_until='load')
        wait_until(lambda: F.locator('#view-setup:not(.hidden)').count() == 1)
        F.fill('#nickInput2', '현우'); F.click('#btnSetupGo')
        ok = wait_until(lambda: F.locator('#view-room:not(.hidden)').count() == 1 and F.locator('#wrCount').inner_text() == '2/4')
        check('초대 전용 방 링크 입장 (2/4)', bool(ok), F.locator('#wrCount').inner_text())
        F.click('#btnRoomLeaveTop')
        wait_until(lambda: F.locator('#view-lobby:not(.hidden)').count() == 1)
        ctxF.close()

        # 없는 코드 링크 → 로비로
        ctxG, G, errG = mk(browser, {'width': 390, 'height': 844}, 2)
        G.goto(SITE + '/?r=ZZ-9999&api=http://127.0.0.1:8787&fast=1', wait_until='load')
        ok = wait_until(lambda: G.locator('#view-lobby:not(.hidden)').count() == 1 and G.locator('.toast').count() >= 1)
        check('없는 방 코드 → 안내 후 로비', bool(ok))
        ctxG.close()

        # 방 나가기(방장) → 방 삭제·목록 제거
        A.click('#btnRoomLeaveTop')
        ok = wait_until(lambda: A.locator('#view-lobby:not(.hidden)').count() == 1)
        check('방장 나가기 → 로비', bool(ok))
        ok = wait_until(lambda: D.locator(f'#roomsList [data-code="{code3}"]').count() == 0)
        check('빈 방은 로비에서 제거됨', bool(ok))

        # ── 대기실 AI 추가/빼기 + AI 자동 턴 (사람 1 + AI 1) ─────────
        A.goto(SITE + '/' + Q, wait_until='load'); A.wait_for_timeout(400)
        A.fill('#roomTitle', 'AI 섞기 방')
        A.click('#modeCards [data-mode="classic"]')
        A.click('#btnCreateRoom')
        ok = wait_until(lambda: A.locator('#view-room:not(.hidden)').count() == 1)
        check('AI 섞기 방 생성', bool(ok))
        code4 = A.locator('#wrCode').inner_text().strip()
        check('방장 1명일 때 시작 비활성', A.locator('#wrStart').is_disabled())
        check('방장에게 + AI 추가 / AI 빼기 버튼', A.locator('#wrAddAi').is_visible() and A.locator('#wrRemoveAi').is_disabled())
        A.click('#wrAddAi')
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '2/4' and A.locator('#wrPlayers .wr-ai').count() == 1)
        check('+ AI 추가 → 2/4 · AI 참가자 표시', bool(ok), A.locator('#wrPlayers').inner_text().replace('\n', ' '))
        check('AI 추가 후 시작 버튼 활성 (사람+AI)', not A.locator('#wrStart').is_disabled())
        A.click('#wrAddAi')
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '3/4' and A.locator('#wrPlayers .wr-ai').count() == 2)
        check('+ AI 두 번째 추가 → 3/4', bool(ok))
        A.click('#wrRemoveAi')
        ok = wait_until(lambda: A.locator('#wrCount').inner_text() == '2/4' and A.locator('#wrPlayers .wr-ai').count() == 1)
        check('AI 빼기 → 2/4', bool(ok))
        A.wait_for_timeout(200)
        A.screenshot(path=str(OUT / 'marble-online-ai-waiting-pc.png'))
        A.click('#wrStart')
        ok = wait_until(lambda: A.locator('#view-game:not(.hidden)').count() == 1, 5)
        check('사람 1 + AI 1 게임 시작', bool(ok))
        st = state(A)
        check('게임 상태: AI 플레이어 포함 2명', st and len(st['players']) == 2 and st['players'][1].get('isAI') is True, st and [(x['name'], x.get('isAI')) for x in st['players']])
        # A(사람) 첫 턴 진행 → AI 자동 턴 → 다시 A 차례로
        st2, manual2 = drive_turn(A, pass_buy=True)
        check('사람 턴 종료 → AI 차례 (turn 1)', st2['turn'] == 1 and st2['players'][1].get('isAI') is True, f"turn={st2['turn']} tc={st2['turnCount']}")
        st3 = wait_state(A, lambda s: s['status'] != 'playing' or s['turnCount'] >= 3, 18)
        check('AI 턴이 서버에서 자동 실행되어 다음 차례로 진행', st3 and (st3['status'] != 'playing' or st3['turnCount'] >= 3), f"turn={st3['turn']} tc={st3['turnCount']}")
        ai_log = json.dumps(st3['log'], ensure_ascii=False) if st3 else ''
        ai_pos = st3['players'][1]['pos'] if st3 else 0
        check('AI가 주사위를 굴려 이동/행동함', ('지우' in ai_log) and (ai_pos != 0 or any('지우' in (l.get('who') or '') for l in st3['log'])), f"pos={ai_pos}")
        # 정리: A 나가기
        if A.locator('#btnLeave:visible').count():
            A.locator('#btnLeave:visible').first.click(); A.wait_for_timeout(250)
            if A.locator('#leaveConfirmBtn').count():
                A.locator('#leaveConfirmBtn').click()
            wait_until(lambda: A.locator('#view-lobby:not(.hidden)').count() == 1, 6)
        check('AI 방에서 나가기 → 로비', A.locator('#view-lobby:not(.hidden)').count() == 1)

        for n, e in all_errs:
            check(f'{n} 콘솔 오류 0', len(e) == 0, e[:3])

        for c in (ctxA, ctxC, ctxD):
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

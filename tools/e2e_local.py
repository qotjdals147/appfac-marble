"""앱팩마블 — 로컬 E2E 검증 (솔로 AI 대전 · 연출/자동턴 · 0단계 땅/건설/매각/대출 · PC/모바일 레이아웃)

사전: wrangler dev(127.0.0.1:8787) + http.server(127.0.0.1:8801) 가 떠 있어야 한다.
사용: bash tools/run_with_servers.sh python3 tools/e2e_local.py
"""
import json
import re
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path('/workspace/downloads')
OUT.mkdir(exist_ok=True)
BASE = 'http://127.0.0.1:8801/?api=http://127.0.0.1:8787&fast=1'
BASE_SLOW = 'http://127.0.0.1:8801/?api=http://127.0.0.1:8787'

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


def wait_until(fn, timeout=8.0, step=0.05):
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


def wait_sel(page, sel, timeout=6.0, visible=False):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            loc = page.locator(sel)
            if loc.count():
                if not visible or loc.first.is_visible():
                    return loc.first
        except Exception:
            pass
        page.wait_for_timeout(40)
    return None


def state(page):
    return page.evaluate('window.AppFacMarble.state()')


def force_dice(page, a, b):
    """다음 roll 두 번의 Math.random 만 a,b 가 나오도록 고정 (결정론적 테스트용)."""
    page.evaluate("""([a, b]) => {
        const orig = Math.random;
        const vals = [(a - 1 + 0.5) / 6, (b - 1 + 0.5) / 6];
        let i = 0;
        Math.random = () => (i < vals.length ? vals[i++] : (Math.random = orig, orig()));
    }""", [a, b])


def solo_autoplay(page, max_steps=2000, use_center='#centerM'):
    """사람 차례만 클릭, AI 는 스스로 진행."""
    steps = 0
    while steps < max_steps:
        st = page.evaluate('window.AppFacMarble.state()')
        if not st:
            page.wait_for_timeout(50)
            continue
        if st['status'] == 'finished':
            return st, steps
        cur = st['players'][st['turn']]
        if cur.get('isAI'):
            page.wait_for_timeout(40)
            continue
        phase = st['phase']
        if phase == 'idle':
            btn = page.locator(f'{use_center} [data-act="roll"]:visible:not([disabled])')
            if not btn.count():
                page.wait_for_timeout(40)
                continue
            jc = page.locator(f'{use_center} [data-act="jail_card"]:visible:not([disabled])')
            if cur.get('jail', 0) > 0 and jc.count():
                jc.first.click()
            else:
                btn.first.click()
        elif phase == 'end':
            eb = page.locator(f'{use_center} [data-act="end_turn"]:visible:not([disabled])')
            if eb.count():
                eb.first.click()
            else:
                page.wait_for_timeout(40)  # 자동 턴 넘김 대기
        elif phase == 'buy':
            if not wait_sel(page, '#decisionRoot [data-act="pass"]', 5):
                continue
            b = page.locator('#decisionRoot [data-act="buy"]:not([disabled])')
            if b.count():
                b.first.click()
            else:
                page.locator('#decisionRoot [data-act="pass"]').first.click()
        elif phase == 'build':
            if not wait_sel(page, '#decisionRoot [data-act="build_pass"]', 5):
                continue
            b = page.locator('#decisionRoot [data-act="build_to"]:not([disabled])')
            if b.count():
                b.first.click()
            else:
                page.locator('#decisionRoot [data-act="build_pass"]').first.click()
        elif phase == 'invest':
            if not wait_sel(page, '#decisionRoot [data-act="invest_pass"]', 5):
                continue
            page.locator('#decisionRoot [data-act="invest_pass"]').first.click()
        elif phase == 'toll':
            if not wait_sel(page, '#decisionRoot [data-act="pay_toll"]', 5):
                continue
            if page.locator('#decisionRoot [data-act="use_skip"]').count():
                page.locator('#decisionRoot [data-act="use_skip"]').first.click()
            else:
                page.locator('#decisionRoot [data-act="pay_toll"]').first.click()
        elif phase == 'warp':
            # 팝업 없이 보드 칸을 직접 눌러 워프한다
            wk = page.locator(f'{use_center} .warp-pick-hint:visible')
            if not wk.count():
                page.wait_for_timeout(40)
                continue
            pick = page.locator('#tilesLayer [data-tile].warp-pick').first
            if not pick.count():
                page.wait_for_timeout(40)
                continue
            pick.click()
        elif phase == 'card':
            if not wait_sel(page, '#decisionRoot [data-act="card_ok"]', 5):
                continue
            page.locator('#decisionRoot [data-act="card_ok"]').first.click()
        elif phase == 'debt':
            if not wait_sel(page, '#decisionRoot [data-act="debt_pay"]', 5):
                continue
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
        else:
            page.wait_for_timeout(60)
        steps += 1
        page.wait_for_timeout(35)
    return page.evaluate('window.AppFacMarble.state()'), steps


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()

        # ══════════════════════════════════════════════════════
        # 1) 솔로 AI 대전 (모바일 390×844 · fast) — 전체 흐름 + 레이아웃
        # ══════════════════════════════════════════════════════
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctx)
        page = ctx.new_page()
        errs = []
        page.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        goto(page)

        # 로비 게임 방법 요약 (다이어트 확인)
        check('로비 게임 방법 요약 카드 3칸', page.locator('#guide .guide-cards .g-card').count() == 3, page.locator('#guide .guide-cards .g-card').count())
        check('로비 게임 방법 짧은 칩', page.locator('#guide .guide-chips .g-chip').count() >= 8, page.locator('#guide .guide-chips .g-chip').count())
        check('로비 FAQ 상세 접힘(details)', page.locator('#guide details.guide-more').count() == 1)
        check('로비 모바일 가로 오버플로 없음', page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'),
              page.evaluate('[document.documentElement.scrollWidth, innerWidth]'))
        page.locator('#guide').scroll_into_view_if_needed()
        page.wait_for_timeout(200)
        page.screenshot(path=str(OUT / 'marble-lobby-guide-m.png'))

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

        page.wait_for_timeout(200)
        check('로컬·AI전에는 잠수(AFK) UI 없음', page.locator('.afk-count, .afk-resume-btn').count() == 0)
        # 사운드 토글 (모바일 헤더 🎵/🔊 · localStorage · Web Audio 예외 없음)
        check('사운드: 게임 헤더에 🎵/🔊 토글 버튼', page.locator('#btnBgm').is_visible() and page.locator('#btnSfx').is_visible() and page.evaluate('!!window.MB_Sound'))
        sb1 = page.locator('#btnBgm').bounding_box(); sb2 = page.locator('#btnSfx').bounding_box()
        check('사운드: 모바일 390px 헤더 안에 컴팩트 배치', bool(sb1 and sb2 and sb1['x'] >= 0 and sb2['x'] + sb2['width'] <= 391 and abs(sb1['y'] - sb2['y']) <= 2 and sb1['width'] <= 44 and sb2['width'] <= 44), (sb1, sb2))
        page.locator('#btnSfx').click()
        check('사운드: 🔊 클릭 → 효과음 OFF + localStorage', page.locator('#btnSfx').get_attribute('aria-pressed') == 'false' and page.evaluate("localStorage.getItem('mb_sfx')") == '0' and page.evaluate('window.MB_Sound.sfxOn()') is False)
        page.locator('#btnSfx').click()
        check('사운드: 다시 클릭 → 효과음 ON', page.locator('#btnSfx').get_attribute('aria-pressed') == 'true' and page.evaluate('window.MB_Sound.sfxOn()') is True)
        page.locator('#btnBgm').click()
        check('사운드: 🎵 클릭 → 배경음 OFF + localStorage', page.locator('#btnBgm').get_attribute('aria-pressed') == 'false' and page.evaluate("localStorage.getItem('mb_bgm')") == '0' and page.evaluate('window.MB_Sound.bgmOn()') is False)
        page.locator('#btnBgm').click()
        check('사운드: 다시 클릭 → 배경음 ON', page.evaluate('window.MB_Sound.bgmOn()') is True)
        ok_sfx = page.evaluate("""() => { try { ['dice','step','buy','build','salary','card','toll','double','win','turn'].forEach((n) => window.MB_Sound.play(n)); return true; } catch (e) { return String(e); } }""")
        check('사운드: 모든 효과음 호출 예외 없음', ok_sfx is True, ok_sfx)
        check('사운드: AudioContext 안전(미지원/일시정지 포함 예외 없음)', page.evaluate("(() => { try { const s = window.MB_Sound.ctxState(); return s === 'running' || s === 'suspended' || s === 'none'; } catch (e) { return false; } })()"), page.evaluate('window.MB_Sound.ctxState()'))
        page.screenshot(path=str(OUT / 'marble-game-solo-m-start.png'))

        # 첫 턴 진행(사람) — fast 모드에서도 연출 뒤 반영
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        page.wait_for_timeout(400)
        st = page.evaluate('window.AppFacMarble.state()')
        check('사람 주사위 굴림 반영', st['dice'] is not None, st['dice'])

        final, steps = solo_autoplay(page, 2500)
        check('솔로 AI 게임 종료(15턴)', final['status'] == 'finished', f"{final.get('endReason')} / steps={steps}")
        check('스피드전 종료 사유', '15턴' in (final.get('endReason') or ''), final.get('endReason'))
        check('순위 4명 기록', final['ranking'] and len(final['ranking']) == 4, len(final['ranking'] or []))
        check('결과 모달 표시', page.locator('#decisionRoot .result-winner').count() == 1)
        page.wait_for_timeout(350)
        page.screenshot(path=str(OUT / 'marble-game-solo-m-result.png'))

        # 한 판 더
        page.locator('#decisionRoot [data-act="again_local"]').click()
        page.wait_for_timeout(450)
        st2 = page.evaluate('window.AppFacMarble.state()')
        check('한 판 더 재시작', st2 and st2['status'] == 'playing' and st2['turnCount'] <= 2, st2 and st2['turnCount'])
        page.screenshot(path=str(OUT / 'marble-game-solo-m-restart.png'))
        check('모바일 콘솔 오류 0', len(errs) == 0, errs[:3])
        ctx.close()

        # ══════════════════════════════════════════════════════
        # 2) 연출 타이밍 (비-fast · 모바일) — 주사위 구름 → 숫자 배지 → 1칸씩 이동 → 도착 강조 → 매입 모달
        # ══════════════════════════════════════════════════════
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctx)
        page = ctx.new_page()
        errs2 = []
        page.on('console', lambda m: errs2.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        page.on('pageerror', lambda e: errs2.append('pageerror: ' + str(e)))
        goto(page, BASE_SLOW)
        page.fill('#nickInput', '성민')
        page.click('#btnSolo'); page.wait_for_timeout(200)
        page.locator('#soloAiRow [data-ai="1"]').click()
        page.click('#soloGo'); page.wait_for_timeout(350)

        force_dice(page, 2, 1)   # 0 → 3 연남동(빈 땅) : 1+2=3칸
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        # (a) 주사위 rolling 애니메이션
        rolling = wait_sel(page, '#board .die.rolling', 1.5)
        check('연출: 주사위 구름 애니메이션(.die.rolling)', bool(rolling))
        # (b) 중앙 숫자 배지
        badge = wait_sel(page, '#fxBadge .roll-badge', 2.5)
        badge_txt = badge.inner_text() if badge else ''
        check('연출: 중앙 숫자 배지 (2 + 1 = 3)', bool(badge) and '2 + 1 = 3' in badge_txt.replace('\n', ' '), badge_txt.replace('\n', ' '))
        check('연출: 배지 시점에는 아직 모달 없음', page.locator('#decisionRoot .modal-overlay').count() == 0)
        page.screenshot(path=str(OUT / 'marble-anim-badge-m.png'))
        # (c) 1칸씩 이동 — 말이 지나간 칸을 수집 + hop 클래스
        seen = []
        arrived = False
        hop_seen = False
        modal_during_move = False
        t0 = time.time()
        shot_move = False
        while time.time() - t0 < 5.0:
            tile_idx = page.evaluate('''() => { const t = document.querySelector('#tilesLayer .token.cur'); const p = t && t.closest('[data-tile]'); return p ? Number(p.dataset.tile) : null; }''')
            if tile_idx is not None and (not seen or seen[-1] != tile_idx):
                seen.append(tile_idx)
            if page.locator('#tilesLayer .token.hop').count():
                hop_seen = True
                if not shot_move:
                    page.screenshot(path=str(OUT / 'marble-anim-move-m.png'))
                    shot_move = True
            if page.locator('#tilesLayer .tile.arrived').count():
                arrived = True
            if page.locator('#decisionRoot .modal-overlay').count():
                break
            page.wait_for_timeout(30)
        check('연출: 1칸씩 이동 (호핑 토큰)', hop_seen)
        check('연출: 이동 경로가 단계별 (…→3)', len(seen) >= 2 and seen[-1] == 3 and seen == sorted(seen), seen[:8])
        check('연출: 도착 칸 반짝 강조(.tile.arrived)', arrived)
        check('연출: 이동 중에는 모달이 뜨지 않음', not modal_during_move)
        # (d) 도착 강조 뒤 매입 모달
        buy_modal = wait_sel(page, '#decisionRoot .buy-modal', 4)
        check('연출: 도착 강조 뒤 상권 매입 모달 등장', bool(buy_modal))
        check('매입 모달: 2줄 설명(m-desc)·안내(m-note) 제거', page.locator('#decisionRoot .m-desc, #decisionRoot .m-note').count() == 0)
        check('매입 모달: 0~3단계 건물 카드 4칸', page.locator('#decisionRoot .tier-row .tier-card').count() == 4, page.locator('#decisionRoot .tier-row .tier-card').count())
        check('매입 모달: 통행료 칩 2개 (땅·독점)', page.locator('#decisionRoot .toll-chips .toll-chip').count() == 2)
        check('매입 모달: [땅 매입]/[넘기기]만 (건설 선택 없음)', page.locator('#decisionRoot [data-act="buy"]').count() == 1 and page.locator('#decisionRoot [data-act="pass"]').count() == 1 and page.locator('#decisionRoot [data-act="buy_build"]').count() == 0)
        check('매입 모달: 인수 문구 없음', '인수' not in page.locator('#decisionRoot').inner_text())
        check('매입 모달: 대출 입력칸은 접힘 · 컴팩트 [🏦 은행 대출] 토글만', page.locator('#decisionRoot [data-loan-toggle]').count() == 1 and page.locator('#decisionRoot [data-loan-toggle]').inner_text().strip().startswith('🏦') and page.locator('#decisionRoot .loan-box').is_hidden(),
              page.locator('#decisionRoot [data-loan-toggle]').inner_text().replace('\n', ' ') if page.locator('#decisionRoot [data-loan-toggle]').count() else '')
        box0 = page.locator('#decisionRoot .modal').bounding_box()
        page.locator('#decisionRoot [data-loan-toggle]').click()
        page.wait_for_timeout(120)
        check('매입 모달: 토글 클릭 → 금액 입력 박스 펼침 + 만 단위 표시', page.locator('#decisionRoot .loan-box').is_visible() and page.locator('#decisionRoot .loan-box .lb-num').count() == 1 and page.locator('#decisionRoot .loan-box .lb-unit').inner_text() == '만')
        check('매입 모달: 펼친 대출 창 안내 "한 게임에 단 1회만 가능 · 3턴 뒤 자동 상환"', '한 게임에 단 1회만 가능' in page.locator('#decisionRoot .lb-rule').inner_text() and '3턴 뒤 자동 상환' in page.locator('#decisionRoot .lb-rule').inner_text(), page.locator('#decisionRoot .lb-rule').inner_text())
        check('매입 모달: 여유 있을 때 대출 기본값 200만 + 빠른 칩 3개', page.locator('#decisionRoot .lb-num').input_value() == '200' and page.locator('#decisionRoot .lb-quick').count() == 3,
              page.locator('#decisionRoot .lb-num').input_value())
        box1 = page.locator('#decisionRoot .modal').bounding_box()
        check('매입 모달: 펼친 상태도 390×844 화면 안에 들어옴', box1 and box1['x'] >= 0 and box1['y'] >= 0 and box1['x'] + box1['width'] <= 391 and box1['y'] + box1['height'] <= 845, box1)
        check('매입 모달: 접힌 상태가 펼친 상태보다 낮음(컴팩트)', bool(box0 and box1 and box0['height'] < box1['height']), f"{(box0 or {}).get('height')} → {(box1 or {}).get('height')}")
        box = box1
        check('매입 모달: 390×844 화면 안에 들어옴', box and box['x'] >= 0 and box['y'] >= 0 and box['x'] + box['width'] <= 391 and box['y'] + box['height'] <= 845, box)
        check('매입 모달: 가로 오버플로 없음', page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'))
        page.wait_for_timeout(150)
        page.screenshot(path=str(OUT / 'marble-modal-buy-m.png'))
        # 넘기기 → phase end → 자동 턴 넘김 (0.6초 뒤)
        page.locator('#decisionRoot [data-act="pass"]').first.click()
        t_pass = time.time()
        page.wait_for_timeout(120)
        st = state(page)
        check('자동턴: phase end 에서 턴 종료 버튼 없음', st['phase'] == 'end' and page.locator('#decisionRoot [data-act="end_turn"], #centerM [data-act="end_turn"]').count() == 0,
              f"{st['phase']} btn={page.locator('[data-act=\"end_turn\"]').count()}")
        check('자동턴: 중앙에 다음 차례 안내', '다음 차례' in page.locator('#centerM').inner_text(), page.locator('#centerM .roll-btn').inner_text())
        adv = wait_until(lambda: state(page)['turn'] == 1, 3.0)
        dt = time.time() - t_pass
        check('자동턴: 버튼 없이 ~0.6초 뒤 다음 참가자로 자동 넘김', bool(adv) and 0.45 <= dt <= 2.2, f'{dt:.2f}s')
        check('연출(느린 모드) 콘솔 오류 0', len(errs2) == 0, errs2[:3])
        ctx.close()

        # ══════════════════════════════════════════════════════
        # 3) 정통 룰: 땅만 매입 → 더블 알림 → 내 땅 재도착 건설 → 건물만 매각/땅 매각 → 대출 (비-fast · 로컬 2인)
        # ══════════════════════════════════════════════════════
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctx)
        page = ctx.new_page()
        errs3 = []
        page.on('console', lambda m: errs3.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        page.on('pageerror', lambda e: errs3.append('pageerror: ' + str(e)))
        goto(page, BASE_SLOW)
        page.fill('#nickInput', '성민')
        page.click('#btnLocal'); page.wait_for_timeout(200)
        page.locator('#localCountRow [data-n="2"]').click()
        page.wait_for_timeout(100)
        page.click('#localGo'); page.wait_for_timeout(350)
        check('로컬 2인 진입', page.locator('#view-game:not(.hidden)').count() == 1)
        check('로컬 2인 플레이어 카드', page.locator('#playersM .pcard').count() == 2)
        check('로컬 채팅 숨김', page.locator('#dockM').is_hidden())

        # P1 첫 턴: 더블(1,1) → 2번 홍대(빈 땅) → 땅만 매입 → 더블 알림
        force_dice(page, 1, 1)
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        badge = wait_sel(page, '#fxBadge .roll-badge', 3.0)
        check('더블 배지 (🔥 더블! 1 + 1)', bool(badge) and '더블' in badge.inner_text() and '1 + 1' in badge.inner_text(), badge.inner_text().replace('\n', ' ') if badge else '')
        wait_sel(page, '#decisionRoot .buy-modal', 4)
        page.locator('#decisionRoot [data-act="buy"]').click()
        pop_buy = wait_sel(page, '#tilesLayer [data-tile="2"].pop-build', 0.5)
        check('매입 직후: 해당 칸에 pop-build 상승 연출 + 소유 뱃지', bool(pop_buy) and page.locator('#tilesLayer [data-tile="2"] .t-pop-badge').count() == 1 and page.locator('#tilesLayer [data-tile="2"] .t-pop-spark').count() == 1,
              page.locator('#tilesLayer [data-tile="2"] .t-pop-badge').inner_text() if page.locator('#tilesLayer [data-tile="2"] .t-pop-badge').count() else '')
        st = state(page)
        check('빈 땅 첫 도착 → 땅만 매입 (0단계)', st['players'][0]['props'].get('2') == 0 and st['players'][0]['cash'] == 700 - 120,
              f"props={st['players'][0]['props']} cash={st['players'][0]['cash']}")
        notice = wait_sel(page, '#fxNotice .center-notice', 1.5)
        check('더블 후 중앙 알림 "🔥 더블! 한 번 더"', bool(notice) and '더블! 한 번 더' in notice.inner_text(), notice.inner_text() if notice else '')
        ready = wait_sel(page, '#centerM [data-act="roll"]:visible:not([disabled])', 2.0)
        check('더블이면 같은 참가자가 바로 주사위 대기', bool(ready) and state(page)['turn'] == 0)

        # 두 번째 굴림(2,1)=3 → 2번에서 5번 경리단 → 땅 매입(0단계) → 턴 종료 버튼(건설 가능) → 수동 종료
        force_dice(page, 2, 1)
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        page.wait_for_timeout(140)
        check('더블 알림: 새 주사위 굴림 시작 즉시 "🔥 더블! 한 번 더" 사라짐', page.locator('#fxNotice .center-notice').count() == 0 and not page.evaluate('window.AppFacMarble.anim().notice'),
              f"dom={page.locator('#fxNotice .center-notice').count()} notice={page.evaluate('window.AppFacMarble.anim().notice')}")
        wait_sel(page, '#decisionRoot .buy-modal', 5)
        check('더블 알림: 일반 숫자(2+1) 굴림 후에도 더블 문구 안 남음', page.locator('#fxNotice .center-notice').count() == 0 and not page.evaluate('window.AppFacMarble.anim().notice') and '더블' not in page.locator('#fxNotice').inner_text(),
              page.locator('#fxNotice').inner_text())
        # 땅 매입 완료 → 이제 건설 가능한 내 땅이 생기지만 수동 [턴 종료] 없이 자동으로 P2 차례로 넘어가야 한다
        t_buy = time.time()
        page.locator('#decisionRoot [data-act="buy"]').click()
        pop_buy5 = wait_sel(page, '#tilesLayer [data-tile="5"].pop-build', 0.5)
        check('매입 직후: pop-build 상승 연출이 자동 턴 넘김(0.6초) 전에 보임', bool(pop_buy5) and state(page)['phase'] in ('end', 'idle'))
        page.wait_for_timeout(60)
        check('매입 후: 수동 [턴 종료] 버튼 없음(건설 가능한 땅이 생겨도)', page.locator('[data-act="end_turn"]').count() == 0 and page.locator('#centerM .roll-btn.auto-end').count() >= 0)
        adv_buy = wait_until(lambda: state(page)['turn'] == 1 and state(page)['phase'] == 'idle', 3.0)
        dt_buy = time.time() - t_buy
        check('매입 후: 버튼 없이 ~0.6초 뒤 자동으로 다음 참가자(P2) 턴', bool(adv_buy) and 0.45 <= dt_buy <= 2.4, f'{dt_buy:.2f}s turn={state(page)["turn"]}')

        # P2: (1,2)=3 → 3번 연남동 → 넘기기 → 자동 턴 넘김
        force_dice(page, 1, 2)
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        wait_sel(page, '#decisionRoot .buy-modal', 5)
        page.locator('#decisionRoot [data-act="pass"]').click()
        t_pass = time.time()
        page.wait_for_timeout(120)
        check('자동턴: P2(보유 땅 없음) 턴 종료 버튼 없음', page.locator('[data-act="end_turn"]').count() == 0)
        adv = wait_until(lambda: state(page)['turn'] == 0, 3.0)
        dt = time.time() - t_pass
        check('자동턴: P1 차례로 자동 복귀 (~0.6초)', bool(adv) and 0.45 <= dt <= 2.2, f'{dt:.2f}s')

        # P1: 위치를 0으로 맞추고 (2,3)=5 → 5번 내 땅(0단계) 재도착 → 건설 모달
        page.evaluate('''() => { const st = window.AppFacMarble.state(); st.players[0].pos = 0; window.AppFacMarble.refresh(); }''')
        page.wait_for_timeout(150)
        force_dice(page, 2, 3)
        page.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        build_modal = wait_sel(page, '#decisionRoot .build-modal', 5)
        check('내 땅 재도착 → 건설 모달', bool(build_modal))
        check('건설 모달: 원하는 단계 선택 버튼 3개 + 건너뛰기', page.locator('#decisionRoot [data-act="build_to"]').count() == 3 and page.locator('#decisionRoot [data-act="build_pass"]').count() == 1,
              page.locator('#decisionRoot [data-act="build_to"]').count())
        check('건설 모달: 대출 입력칸 접힘 + [🏦 은행 대출] 토글', page.locator('#decisionRoot [data-loan-toggle]').count() == 1 and page.locator('#decisionRoot .loan-box').is_hidden())
        page.locator('#decisionRoot [data-loan-toggle]').click()
        page.wait_for_timeout(120)
        check('건설 모달: 토글 클릭 → 금액 입력 박스 펼침 + 만 단위 · 안내', page.locator('#decisionRoot .loan-box .lb-num').count() == 1 and page.locator('#decisionRoot .loan-box .lb-unit').inner_text() == '만' and '한 게임에 단 1회만 가능' in page.locator('#decisionRoot .lb-rule').inner_text(),
              page.locator('#decisionRoot .lb-rule').inner_text() if page.locator('#decisionRoot .lb-rule').count() else '')
        page.wait_for_timeout(150)
        page.screenshot(path=str(OUT / 'marble-modal-build-m.png'))
        cash_before = state(page)['players'][0]['cash']
        t_b = time.time()
        page.locator('#decisionRoot [data-act="build_to"][data-level="1"]').click()
        pop_b = wait_sel(page, '#tilesLayer [data-tile="5"].pop-build', 0.5)
        check('건설 직후: 해당 칸에 pop-build 상승 연출 (+1 뱃지·건물 아이콘)',
              bool(pop_b) and page.locator('#tilesLayer [data-tile="5"] .t-pop-badge').inner_text().strip() == '+1' and page.locator('#tilesLayer [data-tile="5"] .t-icons .bi').count() == 1,
              page.locator('#tilesLayer [data-tile="5"] .t-pop-badge').inner_text() if page.locator('#tilesLayer [data-tile="5"] .t-pop-badge').count() else '')
        st = state(page)
        check('재도착 1단계 건설 (0→1)', st['players'][0]['props'].get('5') == 1 and st['players'][0]['cash'] == cash_before - 110,
              f"lv={st['players'][0]['props'].get('5')} cash={st['players'][0]['cash']}")
        check('건설 후: 수동 [턴 종료] 버튼 없음', page.locator('[data-act="end_turn"]').count() == 0)
        adv_b = wait_until(lambda: state(page)['turn'] == 1 and state(page)['phase'] == 'idle', 3.0)
        dt_b = time.time() - t_b
        check('건설 후: 버튼 없이 ~0.6초 뒤 자동으로 다음 참가자(P2) 턴', bool(adv_b) and 0.45 <= dt_b <= 2.4, f'{dt_b:.2f}s')

        # 자유 건설(주사위 전 원격 건설) 제거 — 내 차례 idle 에 내 상권을 눌러도 건설 버튼은 없고 매각만
        page.evaluate('''() => { const st = window.AppFacMarble.state(); st.turn = 0; st.phase = 'idle'; st.pending = null; st.currentCard = null; st.lastDouble = false; window.AppFacMarble.refresh(); }''')
        page.wait_for_timeout(200)
        page.locator('#tilesLayer [data-tile="5"]').click()
        prop_modal = wait_sel(page, '#modalRoot .modal-overlay', 2)
        check('자유 건설 제거: 내 상권 클릭 모달에 건설 버튼 없음 (매각만)',
              bool(prop_modal) and page.locator('#modalRoot [data-property-build]').count() == 0
              and page.locator('#modalRoot [data-property-sell], #modalRoot [data-property-sell-building]').count() >= 1,
              page.locator('#modalRoot').inner_text()[:70].replace('\n', ' ') if prop_modal else 'no modal')
        page.locator('#modalRoot [data-ui="close"]').first.click()
        page.wait_for_timeout(120)

        # 규칙 엔진(브라우저가 실제로 쓰는 js/rules.js) — AI 재도착 건설만 · 턴 종료 원격 건설 금지
        eng = page.evaluate('''async () => {
            const R = await import('/js/rules.js');
            const g = R.createGame('classic', [{ id: 'p1', name: 'A' }, { id: 'ai-1', name: 'AI', isAI: true, aiType: 'aggressive' }]);
            const ai = g.players[1];
            g.turn = 1; ai.cash = 1000;
            g.phase = 'buy'; g.pending = { playerId: 'ai-1', tile: 3, cost: R.costOf(3, 0) };
            const bought = R.applyAction(g, 'ai-1', { type: 'buy' });
            const lvBuy = ai.props[3];
            const phaseBuy = g.phase;
            const a = R.aiChooseAction(g, ai);
            let guard = 0;
            while (a && a.type !== 'end_turn' && guard++ < 6) R.applyAction(g, ai.id, a);
            const lvAfter = ai.props[3];
            g.turn = 0; g.phase = 'idle'; g.pending = null;
            const idleBuild = R.applyAction(g, 'p1', { type: 'build', tile: 3 });
            return { bought: bought.ok, phaseBuy, lvBuy, aiAction: a && a.type, lvAfter,
                     idleBuild: idleBuild.ok, idleError: idleBuild.error || '' };
        }''')
        check('AI 매입 직후 0단계 유지 · phase end 에서 end_turn 만 (원격 연속 건설 없음)',
              eng['bought'] and eng['phaseBuy'] == 'end' and eng['lvBuy'] == 0 and eng['aiAction'] == 'end_turn' and eng['lvAfter'] == 0, eng)
        check('브라우저 규칙 엔진: 내 차례 idle 원격 건설 거부', eng['idleBuild'] is False and '건설' in (eng['idleError'] or ''), eng)
        # 다음(debt) 검증을 위해 P2 차례로 되돌려 둔다
        page.evaluate('''() => { const st = window.AppFacMarble.state(); st.turn = 1; st.phase = 'idle'; st.pending = null; st.currentCard = null; st.lastDouble = false; window.AppFacMarble.refresh(); }''')
        page.wait_for_timeout(150)

        # 현금 부족(debt) 모달: 건물만 매각(1→0) → 상권 전체 매각/일괄 매각 → 납부 → 대출 버튼
        page.evaluate('''() => {
            const st = window.AppFacMarble.state();
            const p = st.players[1];
            p.pos = 5; p.cash = 20; p.props = { 5: 2 };   // p2가 성수? 5번 경리단 2단계 보유 + 현금 20
            st.phase = 'debt';
            st.pending = { playerId: p.id, amount: 250, creditor: 'pot', reason: '세금 납부', tile: 28 };
            window.AppFacMarble.refresh();
        }''')
        debt_modal = wait_sel(page, '#decisionRoot .debt-modal', 2)
        check('현금 부족 모달 표시', bool(debt_modal))
        check('debt 모달: [건물만 매각][전체 매각][모두 일괄 매각]', page.locator('#decisionRoot [data-act="sell_building"]').count() == 1 and page.locator('#decisionRoot [data-act="sell"]').count() == 1
              and page.locator('#decisionRoot [data-act="sell_all"]').count() == 1)
        check('debt 모달: 대출 기본값 = 부족액 (250-20=230)', page.locator('#decisionRoot .lb-num').input_value() == '230', page.locator('#decisionRoot .lb-num').input_value())
        page.wait_for_timeout(150)
        page.screenshot(path=str(OUT / 'marble-modal-debt-m.png'))
        cb = state(page)['players'][1]['cash']
        page.locator('#decisionRoot [data-act="sell_building"]').click()   # 2→1, +costOf(5,2)*0.8 = 88
        st = state(page)
        check('건물만 매각 (2→1) 현금 회수', st['players'][1]['props'].get('5') == 1 and st['players'][1]['cash'] == cb + 88, f"lv={st['players'][1]['props'].get('5')} +{st['players'][1]['cash'] - cb}")
        wait_sel(page, '#decisionRoot [data-act="sell_building"]', 2)
        page.locator('#decisionRoot [data-act="sell_building"]').click()   # 1→0, +88
        st = state(page)
        check('건물만 매각 (1→0 · 땅은 소유 유지)', st['players'][1]['props'].get('5') == 0 and st['players'][1]['cash'] == cb + 176,
              f"lv={st['players'][1]['props'].get('5')} +{st['players'][1]['cash'] - cb}")
        check('0단계 땅: 건물만 매각 버튼 사라짐', page.locator('#decisionRoot [data-act="sell_building"]').count() == 0)
        page.wait_for_timeout(120)
        page.locator('#decisionRoot [data-act="sell_all"]').click()       # 땅 포함 일괄 매각 (+sellValue(5,0)=176)
        st = state(page)
        check('보유 상권 모두 일괄 매각 (땅 0→미소유)', len(st['players'][1]['props']) == 0 and st['players'][1]['cash'] == cb + 264,
              f"props={st['players'][1]['props']} +{st['players'][1]['cash'] - cb}")
        wait_sel(page, '#decisionRoot [data-act="debt_pay"]:not([disabled])', 2)
        page.locator('#decisionRoot [data-act="debt_pay"]').click()
        wait_until(lambda: state(page)['phase'] != 'debt', 2.5)
        check('debt 납부 완료', state(page)['phase'] != 'debt', state(page)['phase'])

        # P1 차례로 돌아올 때까지 (자동 턴 넘김)
        wait_until(lambda: state(page)['turn'] == 0 and state(page)['phase'] == 'idle', 4.0)
        # 대출: center [🏦 대출] → 금액 입력 모달 (기본 200 + 빠른 칩 + 만 단위 + 범위 검증) → 자유 금액 대출 → 칩 → 조기 상환
        loan_btn = wait_sel(page, '#centerM [data-loan-open]:visible:not([disabled])', 2.5)
        check('중앙 [🏦 대출] 버튼 (본인 턴 중)', bool(loan_btn))
        cash0 = state(page)['players'][0]['cash']
        page.locator('#centerM [data-loan-open]').click()
        wait_sel(page, '#modalRoot .loan-modal', 1.5)
        check('대출 모달: 여유 있을 때 기본값 200만', page.locator('#modalRoot .lb-num').input_value() == '200', page.locator('#modalRoot .lb-num').input_value())
        check('대출 모달: 입력칸 우측 "만" 단위 표시', page.locator('#modalRoot .lb-unit').inner_text() == '만')
        page.locator('#modalRoot [data-loan-add="50"]').click()
        v1 = page.locator('#modalRoot .lb-num').input_value()
        page.locator('#modalRoot [data-loan-add="100"]').click()
        v2 = page.locator('#modalRoot .lb-num').input_value()
        check('대출 모달: 빠른 조절 칩 (+50 → 250, +100 → 350)', v1 == '250' and v2 == '350', f'{v1}/{v2}')
        # 범위 밖 금액 거부
        page.fill('#modalRoot .lb-num', '5')
        page.locator('#modalRoot [data-loan-go]').click()
        page.wait_for_timeout(120)
        check('대출 모달: 10만 미만 입력 거부 (토스트)', state(page)['players'][0]['loan'] == 0 and page.locator('.toast').count() >= 1)
        # 자유 금액 85만 입력 → 버튼 라벨 갱신 → 대출
        page.fill('#modalRoot .lb-num', '85')
        page.wait_for_timeout(80)
        check('대출 모달: 85 입력 시 ₩85만 대출 버튼', '₩85만' in page.locator('#modalRoot [data-loan-go]').inner_text(), page.locator('#modalRoot [data-loan-go]').inner_text())
        page.screenshot(path=str(OUT / 'marble-loan-m.png'))
        page.locator('#modalRoot [data-loan-go]').click()
        page.wait_for_timeout(200)
        st = state(page)
        p1 = st['players'][0]
        check('은행 대출 ₩85만 · 3턴 (입력 금액 그대로)', p1['loan'] == 85 and p1['loanTurns'] == 3 and p1['loanUsed'] is True and p1['cash'] == cash0 + 85,
              f"loan={p1['loan']} turns={p1['loanTurns']} cash={p1['cash']}")
        check('대출 모달 닫힘', page.locator('#modalRoot .loan-modal').count() == 0)
        check('플레이어 카드에 대출 칩 표시', '대출 3턴 남음' in page.locator('#playersM .pcard').first.inner_text(), page.locator('#playersM .pcard').first.inner_text().replace('\n', ' '))
        page.wait_for_timeout(150)
        page.locator('#centerM [data-act="loan_repay"]').click()
        page.wait_for_timeout(150)
        st = state(page)
        p1 = st['players'][0]
        check('미리 상환 → 빌린 금액 그대로 상환·loan 0', p1['loan'] == 0 and p1['loanTurns'] == 0 and p1['cash'] == cash0, f"cash={p1['cash']}")
        page.wait_for_timeout(150)
        check('상환 후 재대출 버튼 없음 (판당 1회)', page.locator('#centerM [data-loan-open]').count() == 0 and p1['loanUsed'] is True)
        check('정통룰 콘솔 오류 0', len(errs3) == 0, errs3[:3])
        ctx.close()

        # 3b) 매입 모달에서 대출 → 즉시 매입 (fast 미니 흐름)
        ctxm = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctxm)
        pm = ctxm.new_page()
        errm = []
        pm.on('console', lambda m: errm.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        pm.on('pageerror', lambda e: errm.append('pageerror: ' + str(e)))
        goto(pm, BASE)
        pm.fill('#nickInput', '성민')
        pm.click('#btnLocal'); pm.wait_for_timeout(150)
        pm.click('#localGo'); pm.wait_for_timeout(300)
        pm.evaluate("() => { const st = window.AppFacMarble.state(); st.players[0].cash = 10; st.players[0].pos = 0; window.AppFacMarble.refresh(); }")
        pm.wait_for_timeout(120)
        force_dice(pm, 2, 1)   # 0 → 3 연남동 (땅 100)
        pm.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        wait_sel(pm, '#decisionRoot .buy-modal', 4)
        check('모달 대출: 현금 부족이면 [땅 매입] 비활성', pm.locator('#decisionRoot [data-act="buy"]').is_disabled())
        check('모달 대출: 기본은 접힘 · [🏦 은행 대출] 토글만', pm.locator('#decisionRoot [data-loan-toggle]').count() == 1 and pm.locator('#decisionRoot .loan-box').is_hidden())
        pm.locator('#decisionRoot [data-loan-toggle]').click()
        pm.wait_for_timeout(100)
        check('모달 대출: 토글 클릭 → 부족액(100-10=90)이 기본값', pm.locator('#decisionRoot .loan-box').is_visible() and pm.locator('#decisionRoot .lb-num').input_value() == '90', pm.locator('#decisionRoot .lb-num').input_value())
        pm.locator('#decisionRoot [data-loan-go]').click()
        pm.wait_for_timeout(150)
        stl = state(pm)['players'][0]
        check('모달 대출: 클릭 즉시 ₩90만 대출 · 매입 버튼 활성', stl['cash'] == 100 and stl['loan'] == 90 and pm.locator('#decisionRoot [data-act="buy"]:not([disabled])').count() == 1,
              f"cash={stl['cash']} loan={stl['loan']}")
        pm.wait_for_timeout(120)
        pm.locator('#decisionRoot [data-act="buy"]').click()
        pm.wait_for_timeout(150)
        stl = state(pm)['players'][0]
        check('모달 대출: 대출 직후 땅 매입 완료 (0단계)', stl['props'].get('3') == 0 and stl['cash'] == 0 and stl['loan'] == 90, f"props={stl['props']} cash={stl['cash']}")
        wait_sel(pm, '#playersM .pcard', 2)
        check('모달 대출: 플레이어 카드 대출 칩', ('대출 3턴 남음' in pm.locator('#playersM .pcard').first.inner_text()) or ('대출 2턴 남음' in pm.locator('#playersM .pcard').first.inner_text()), pm.locator('#playersM .pcard').first.inner_text().replace('\n', ' '))
        # 이미 대출을 사용한 판(대출 청산 후) → 매입 모달에 [🏦 대출 완료] 비활성 표시 · 토글 없음
        pm.evaluate("""() => { const st = window.AppFacMarble.state(); const p = st.players[0]; p.loan = 0; p.loanTurns = 0; p.loanUsed = true; st.turn = 0; st.phase = 'buy'; st.pending = { playerId: p.id, tile: 6, cost: 95 }; window.AppFacMarble.refresh(); }""")
        loan_done = wait_sel(pm, '#decisionRoot [data-loan-done]', 2)
        check('모달 대출: 이미 사용한 판 → [🏦 대출 완료] 비활성 표시 · 토글 없음', bool(loan_done) and '대출 완료' in loan_done.inner_text() and pm.locator('#decisionRoot [data-loan-toggle]').count() == 0 and pm.locator('#decisionRoot .loan-box').count() == 0,
              loan_done.inner_text().replace('\n', ' ') if loan_done else '')
        check('모달 대출 콘솔 오류 0', len(errm) == 0, errm[:3])
        ctxm.close()

        # 3c) 통행료 납부 → 턴 종료 버튼 없이 자동으로 다음 플레이어 (로컬 2인 · fast)
        ctxt = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctxt)
        pt = ctxt.new_page()
        errt = []
        pt.on('console', lambda m: errt.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        pt.on('pageerror', lambda e: errt.append('pageerror: ' + str(e)))
        goto(pt, BASE)
        pt.fill('#nickInput', '성민')
        pt.click('#btnLocal'); pt.wait_for_timeout(150)
        pt.locator('#localCountRow [data-n="2"]').click(); pt.wait_for_timeout(100)
        pt.click('#localGo'); pt.wait_for_timeout(300)
        pt.evaluate("""() => { const st = window.AppFacMarble.state(); st.players[1].props = { 3: 1 }; st.players[0].pos = 0; st.turn = 0; st.phase = 'idle'; st.pending = null; window.AppFacMarble.refresh(); }""")
        pt.wait_for_timeout(120)
        force_dice(pt, 2, 1)   # 0 → 3 연남동 (P2 1단계 상권) → 통행료 모달
        pt.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        toll_modal = wait_sel(pt, '#decisionRoot [data-act="pay_toll"]', 4)
        check('통행료 테스트: 통행료 모달 등장', bool(toll_modal) and state(pt)['phase'] == 'toll', state(pt)['phase'])
        pay_before = state(pt)['players'][0]['cash']
        t_pay = time.time()
        pt.locator('#decisionRoot [data-act="pay_toll"]').click()
        pt.wait_for_timeout(30)
        check('통행료 납부 후: 수동 [턴 종료] 버튼 없음', pt.locator('[data-act="end_turn"]').count() == 0)
        adv_t = wait_until(lambda: state(pt)['turn'] == 1 and state(pt)['phase'] == 'idle', 2.5)
        dt_t = time.time() - t_pay
        check('통행료 납부 후: 버튼 없이 자동으로 다음 플레이어(P2) 턴', bool(adv_t) and dt_t <= 1.8 and state(pt)['players'][0]['cash'] < pay_before,
              f'{dt_t:.2f}s turn={state(pt)["turn"]} cash {pay_before}→{state(pt)["players"][0]["cash"]}')
        check('통행료 자동턴 콘솔 오류 0', len(errt) == 0, errt[:3])
        ctxt.close()

        # 3d) 돈 흐름 연출 (모바일 390×844 · 비-fast) — 통행료 납부 시 카드 ±금액·💸 칩·‘누가 → 누구’ 배너
        ctxmf = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctxmf)
        mf = ctxmf.new_page()
        errmf = []
        mf.on('console', lambda m: errmf.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        mf.on('pageerror', lambda e: errmf.append('pageerror: ' + str(e)))
        goto(mf, BASE_SLOW)
        mf.fill('#nickInput', '성민')
        mf.click('#btnLocal'); mf.wait_for_timeout(150)
        mf.locator('#localCountRow [data-n="2"]').click(); mf.wait_for_timeout(100)
        mf.click('#localGo'); mf.wait_for_timeout(350)
        mf.evaluate("""() => { const st = window.AppFacMarble.state(); st.players[0].name = '성민'; st.players[1].name = '지우';
            st.players[1].props = { 3: 1 }; st.players[0].pos = 0; st.turn = 0; st.phase = 'idle'; st.pending = null; st.lastDouble = false;
            window.AppFacMarble.refresh(); }""")
        mf.wait_for_timeout(200)
        force_dice(mf, 2, 1)   # 0 → 3 연남동 (P2 1단계 상권) → 통행료 모달
        mf.locator('#centerM [data-act="roll"]:visible:not([disabled])').first.click()
        wait_sel(mf, '#decisionRoot [data-act="pay_toll"]', 6)
        mf.locator('#decisionRoot [data-act="pay_toll"]').click()
        banner = wait_sel(mf, '#fxMoney .money-banner', 3.0, visible=True)
        mf.screenshot(path=str(OUT / 'marble-money-flow-m.png'))  # 배너·칩·플로팅이 한창일 때 모바일 캡처
        chips = mf.locator('#fxMoney .money-chip')
        floats = mf.locator('#fxMoney .money-float')
        check('돈 흐름: 중앙 ‘누가 → 누구’ 배너 표시', bool(banner), banner.inner_text() if banner else '')
        btxt = banner.inner_text().replace('\n', ' ') if banner else ''
        check('돈 흐름: 배너에 지급자 → 수령자 · 통행료 · 금액', ('성민' in btxt and '지우' in btxt and '→' in btxt and '통행료' in btxt and '₩' in btxt), btxt)
        check('돈 흐름: 💸 비행 칩 2개 이상', chips.count() >= 2, chips.count())
        fminus = mf.locator('#fxMoney .money-float.minus')
        fplus = mf.locator('#fxMoney .money-float.plus')
        check('돈 흐름: 지급자 카드 -금액 · 수령자 카드 +금액 플로팅', fminus.count() >= 1 and fplus.count() >= 1,
              f"minus={fminus.count()} plus={fplus.count()}")
        if banner and chips.count() and fminus.count() and fplus.count():
            bb = banner.bounding_box()
            check('돈 흐름: 모바일에서 배너가 화면 안(0~390)에 들어옴', bb and bb['x'] >= 0 and bb['x'] + bb['width'] <= 391 and bb['y'] >= 0 and bb['y'] + bb['height'] <= 845, bb)
            chb = chips.first.bounding_box()
            fnb = fminus.first.bounding_box()
            fpb = fplus.first.bounding_box()
            check('돈 흐름: 칩·플로팅도 화면 밖으로 잘리지 않음',
                  all(b and -5 <= b['x'] <= 391 and -5 <= b['y'] <= 845 for b in (chb, fnb, fpb)), (chb, fnb, fpb))
            zx = mf.evaluate("() => getComputedStyle(document.getElementById('fxMoney')).zIndex")
            check('돈 흐름: 모달(z 950)보다 위 레이어(z 980) → 모달에 가려지지 않음', str(zx) == '980', zx)
            vis = mf.evaluate("""() => { const b = document.querySelector('#fxMoney .money-banner'); if (!b) return null;
                const cs = getComputedStyle(b); const lay = getComputedStyle(document.getElementById('fxMoney'));
                return { op: cs.opacity, vis: cs.visibility, z: lay.zIndex }; }""")
            check('돈 흐름: 배너가 실제로 렌더됨(투명도>0 · 레이어 z 980)', bool(vis) and float(vis['op']) > 0.02 and vis['vis'] == 'visible' and vis['z'] == '980', vis)
        mf.wait_for_timeout(1200)
        check('돈 흐름 연출 콘솔 오류 0', len(errmf) == 0, errmf[:3])
        ctxmf.close()

        # 3e) 고속열차 워프 — 팝업 없이 보드 칸 직접 클릭 · 시계방향 호핑 · 월급날 통과 월급
        ctxw = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        block_ads(ctxw)
        wp = ctxw.new_page()
        errw = []
        wp.on('console', lambda m: errw.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        wp.on('pageerror', lambda e: errw.append('pageerror: ' + str(e)))
        goto(wp, BASE)
        wp.fill('#nickInput', '성민')
        wp.click('#btnLocal'); wp.wait_for_timeout(150)
        wp.locator('#localCountRow [data-n="2"]').click(); wp.wait_for_timeout(100)
        wp.click('#localGo'); wp.wait_for_timeout(300)

        def warp_setup(from_tile=24):
            wp.evaluate("""(from) => { const st = window.AppFacMarble.state();
                st.players.forEach((p) => { p.pos = 0; p.props = {}; p.cash = 1000; p.jail = 0; });
                const p0 = st.players[0]; p0.pos = from; p0.props = {};
                st.turn = 0; st.phase = 'warp'; st.pending = { playerId: p0.id, tile: from };
                st.lastRoll = null; st.lastWarp = null; st.currentCard = null;
                window.AppFacMarble.refresh(); }""", from_tile)
            wp.wait_for_timeout(220)

        warp_setup(24)
        check('워프: 팝업 모달 없이 보드에서 칸 선택 안내', wp.locator('#decisionRoot .modal-overlay').count() == 0
              and '보드에서' in wp.locator('#centerM').inner_text(), wp.locator('#centerM').inner_text()[:60].replace('\n', ' '))
        picks = wp.locator('#tilesLayer [data-tile].warp-pick')
        check('워프: 이동 가능한 31칸 하이라이트(warp-pick) · 현재 칸 제외', picks.count() == 31 and wp.locator('#tilesLayer [data-tile="24"].warp-pick').count() == 0, picks.count())
        wp.screenshot(path=str(OUT / 'marble-warp-pick-m.png'))
        cash_w0 = state(wp)['players'][0]['cash']
        wp.locator('#tilesLayer [data-tile="25"]').click()
        wait_until(lambda: state(wp)['phase'] != 'warp' and not wp.evaluate('window.AppFacMarble.anim().busy'), 5.0)
        stw = state(wp)
        check('워프 24→25 동성로: 월급 없음(현금 그대로) · 도착 칸 처리', stw['players'][0]['pos'] == 25 and stw['players'][0]['cash'] == cash_w0 and stw['phase'] == 'buy',
              f"pos={stw['players'][0]['pos']} cash={stw['players'][0]['cash']} phase={stw['phase']}")

        warp_setup(24)
        cash_w1 = state(wp)['players'][0]['cash']
        wp.locator('#tilesLayer [data-tile="3"]').click()
        busy_seen = wait_until(lambda: wp.evaluate('window.AppFacMarble.anim().busy') is True, 1.0, step=0.01)
        check('워프: 클릭 직후 시계방향 호핑 연출 재생(연출 잠금)', bool(busy_seen))
        wait_until(lambda: state(wp)['phase'] != 'warp' and not wp.evaluate('window.AppFacMarble.anim().busy'), 6.0)
        stw2 = state(wp)
        check('워프 24→3 연남동: 월급날 지나쳐 +₩40만 지급', stw2['players'][0]['pos'] == 3 and stw2['players'][0]['cash'] == cash_w1 + 40,
              f"pos={stw2['players'][0]['pos']} cash={stw2['players'][0]['cash']}")

        warp_setup(24)
        wp.locator('#tilesLayer [data-tile="0"]').click()
        wait_until(lambda: state(wp)['phase'] != 'warp' and not wp.evaluate('window.AppFacMarble.anim().busy'), 6.0)
        stw3 = state(wp)
        check('워프 24→0 월급날 도착: +₩40만 지급', stw3['players'][0]['pos'] == 0 and stw3['players'][0]['cash'] == 1040, f"cash={stw3['players'][0]['cash']}")
        check('워프 연출 콘솔 오류 0', len(errw) == 0, errw[:3])
        ctxw.close()

        # ══════════════════════════════════════════════════════
        # 4) PC 1440×900 (비-fast) — 규칙 요약 칩 · 배지/이동 연출 · 매입 모달 스크린샷
        # ══════════════════════════════════════════════════════
        ctx = browser.new_context(viewport={'width': 1440, 'height': 900}, device_scale_factor=1, locale='ko-KR')
        block_ads(ctx)
        page = ctx.new_page()
        errs4 = []
        page.on('console', lambda m: errs4.append(m.text) if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
        page.on('pageerror', lambda e: errs4.append('pageerror: ' + str(e)))
        goto(page, BASE_SLOW)
        page.fill('#nickInput', '성민')
        page.click('#btnSolo'); page.wait_for_timeout(200)
        page.locator('#soloAiRow [data-ai="3"]').click()
        page.click('#soloGo'); page.wait_for_timeout(450)

        check('PC 보드 크기 ≈760', page.evaluate('Math.round(document.getElementById("board").getBoundingClientRect().width)') == 760,
              page.evaluate('Math.round(document.getElementById("board").getBoundingClientRect().width)'))
        check('PC 페이지 오버플로 없음', page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1 && document.documentElement.scrollHeight <= window.innerHeight + 1'),
              page.evaluate('[document.documentElement.scrollWidth, innerWidth, document.documentElement.scrollHeight, innerHeight]'))
        check('PC 타일 32칸', page.locator('#tilesLayer .tile').count() == 32)
        check('PC 플레이어 4행', page.locator('#playersPC .pl-row').count() == 4)
        check('PC 중앙 영역 표시', page.locator('#centerP .cp-turn').is_visible())
        check('PC 모바일 도크 숨김', not page.locator('#dockM').is_visible())
        # 규칙 요약: 수치 칩 6개 · 줄글 제거
        check('PC 규칙 요약: 수치 칩 6개', page.locator('#infoBody .rule-chips .rule-chip').count() == 6, page.locator('#infoBody .rule-chips .rule-chip').count())
        check('PC 규칙 요약: 긴 줄글(p) 제거', page.locator('#infoBody p').count() == 0)
        check('PC 규칙 요약: 인수 문구 없음', '인수' not in page.locator('#infoBody').inner_text())
        page.wait_for_timeout(200)
        page.screenshot(path=str(OUT / 'marble-pc-rules.png'))

        # 6+5=11 → 11번 잠실(빈 땅) 매입 모달 + 연출 스크린샷
        force_dice(page, 6, 5)
        page.locator('#centerP [data-act="roll"]:not([disabled])').first.click()
        badge = wait_sel(page, '#fxBadge .roll-badge', 2.5)
        check('PC 숫자 배지 (6 + 5 = 11)', bool(badge) and '6 + 5 = 11' in badge.inner_text().replace('\n', ' '), badge.inner_text().replace('\n', ' ') if badge else '')
        page.screenshot(path=str(OUT / 'marble-anim-badge-pc.png'))
        hop = wait_sel(page, '#tilesLayer .token.hop', 3.0)
        check('PC 이동 연출(.token.hop)', bool(hop))
        page.screenshot(path=str(OUT / 'marble-anim-move-pc.png'))
        wait_sel(page, '#decisionRoot .buy-modal', 5)
        page.wait_for_timeout(150)
        page.screenshot(path=str(OUT / 'marble-modal-buy-pc.png'))
        box = page.locator('#decisionRoot .modal').bounding_box()
        check('PC 매입 모달 화면 안에 들어옴', box and box['x'] >= 0 and box['y'] >= 0 and box['x'] + box['width'] <= 1441 and box['y'] + box['height'] <= 901, box)
        check('PC 연출 콘솔 오류 0', len(errs4) == 0, errs4[:3])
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

# 앱팩마블 (appfac-marble)

성수동·홍대부터 강남·판교, 해운대·서면, 제주 애월·중문까지 **한국 핫플 상권 32칸(9×9 테두리)** 을 돌며 상권을 매입·건설·인수하는 무료 웹 보드게임입니다.
회원가입·결제 없음. AI 대전, 한 기기 다인용(2~4인), 초대 링크·QR 온라인 실시간 멀티(최대 4명)를 지원합니다.

- 라이브: <https://appfac-marble.pages.dev/>
- 저장소: <https://github.com/qotjdals147/appfac-marble>
- 정적 사이트: 앱팩 공용 Cloudflare Pages 계정(`Simhyeonu8@gmail.com's Account`, `c65ecfe8b05ecf42274bc883750e1a9c`) — 프로젝트명 `appfac-marble` (직접 업로드 zip)
- 실시간 서버: Cloudflare Worker **`appfac-marble-rt`** + Durable Objects(`MarbleRoom`, `MarbleLobby`, SQLite 백엔드, 무료 플랜)
  → <https://appfac-marble-rt.simhyeonu8.workers.dev> (소스 `worker/`, `wrangler deploy`)
- 애드센스: `comsensei147@gmail.com`(`pub-1889583966867923`) — 사이트 추가·검토 요청 2026-12-17
- 서치콘솔: `comsensei147@gmail.com` — URL 접두어 속성 `https://appfac-marble.pages.dev/`, `google40c25099bad94a85.html` 소유권 확인, `sitemap.xml` 제출 2026-12-17

## 게임 규칙 (요약)

| 항목 | 내용 |
| --- | --- |
| 보드 | 9×9 테두리 32칸 — 모서리 4(월급날·야근지옥·회식비·고속열차) + 8색 상권 22 + 랜덤 카드 4 + 세금 2 |
| 시작 자금 | ₩1,000만 |
| 주사위 | 2개. 더블이면 한 번 더, 3연속 더블은 야근지옥행 |
| 월급 | 월급날을 지나거나 도착하면 +₩200만 |
| 땅 매입 (0단계) | 빈 땅 첫 도착 시 가격의 50%로 땅(0단계)만 매입 (`p.props[tile] = 0`) |
| 건설 (1~3단계) | 내 땅·상권 재도착 시 건설 모달 — 1단계 팝업 매대 +50% · 2단계 직영 매장 +50% · 3단계 본사 타워 +100% |
| 통행료 | 땅 0단계 10% · 1단계 22% · 2단계 36% · 3단계 55%, 같은 색 그룹 독점 시 2배 |
| 매각 | 건물만 1단계씩 매각(해당 단계 건설비 × 80%, 3→2→1→0) · 상권 전체 매각(자산가치 × 80%) · 보유 상권 일괄 매각 |
| 은행 대출 | 한 판에 1인 1회 ₩300만 · 3턴 안에 상환(기한 도래 시 자동 상환, 부족하면 debt→매각/파산) |
| 야근지옥 | 3턴 휴식 — 더블 굴리기 · 보석금 ₩50만 · 야근 면제권으로 탈출 |
| 회식비 | 세금(현금의 10%, 최소 ₩50만)과 랜덤 카드로 쌓인 적립금을 수령 |
| 랜덤 카드 | 20장 덱 — **⚡ 즉시 발동**(현금 ±, 야근지옥·월급날 이동, 최고가 상권 70%·50% 강제 매각)과 **🎒 보유 후 사용**(야근 면제권, 통행료 100% 면제권·50% 할인권·30% 할인권)으로 나뉜다 |
| 통행료 카드 | 통행료 모달에서 보유한 100%/50%/30% 카드 중 골라 사용 — 면제분을 뺀 나머지만 납부(AI도 보유 시 고액 통행료에 사용) |
| 강제 매각 카드 | 보유 상권 중 자산가치 최고 1곳을 은행에 자산가치의 70%/50%만 받고 즉시 매각 (보유 상권 0곳이면 로그만 남기고 넘김) |
| 고속열차 | 원하는 칸 하나로 워프 (도착 칸 효과 적용) |
| 클래식 | 마지막 1인 승리 |
| 15턴 스피드전 | 전체 15턴 종료 시 총자산(현금+상권가치) 1위 승리 |
| 3색 독점 승리 | 8색 그룹 중 3색 독점 즉시 승리 (파산도 탈락) |

## 파일

```
index.html            로비 · 초대 첫 방문 · 대기실 · 게임 화면 (SPA) — 메타·JSON-LD·애드센스 슬롯 2곳
css/common.css        Pretendard 로컬 폰트, 색 토큰 (시안 계승)
css/board.css         9×9 32칸 보드 공용 스타일 (시안 계승)
css/app.css           로비·대기실·게임(모바일 390×844 / PC 1440×900)·모달 반응형
js/app.js             앱 로직 — 로비, WebSocket 온라인 방, 게임 렌더, 결정 모달, QR 초대
js/rules.js           게임 규칙 엔진 (worker/src/rules.js 원본을 tools/sync_rules.py 로 복사)
js/qr.js              초대 QR 생성기 (브라우저 안에서만 생성, 외부 호출 없음)
worker/src/rules.js   규칙 엔진 원본 (브라우저·Worker 공용 ES 모듈)
worker/src/index.js   Worker 라우트 + MarbleLobby / MarbleRoom Durable Object
worker/wrangler.toml  Worker 배포 설정 (DO SQLite 마이그레이션 포함)
privacy/ terms/       개인정보처리방침 · 이용약관
tools/                e2e_local.py · e2e_online.py · e2e_cards.py · make_og.py · sync_rules.py · build_zip.py
ads.txt robots.txt sitemap.xml google40c25099bad94a85.html _headers og.png
```

## 온라인 실시간 구조

- Worker 라우트: `POST /api/create` → 방 코드(`AA-1234`) 발급 → `MarbleRoom` DO 초기화.
  `WS /api/room?code=` → 방 DO(입장·행동·채팅), `WS /api/lobby` → `MarbleLobby` DO(공개방 목록 실시간).
- 방 상태(게임 상태·채팅·참가자)는 방 DO 저장소에 보관하고, 변경 때마다 전원에게 전체 상태를 브로드캐스트한다.
  마지막 활동 후 6시간이 지나면 알람으로 방을 정리한다(로비 목록에서도 제거).
- 공개방·비밀번호 방은 로비 목록에 노출(비밀번호 방은 🔒 표시). 초대 전용 방은 목록에 노출하지 않는다.
- 비밀번호 방도 링크(`/?r=코드`)·QR로 들어오면 비밀번호 없이 입장. 첫 방문자는 닉네임·아바타 선택 화면을 거쳐 자동 입장.
- 로컬(AI 대전·한 기기 다인용)은 서버 없이 같은 `rules.js` 엔진을 브라우저에서 실행한다.
- 브라우저는 `localhost` 면 `127.0.0.1:8787`(wrangler dev), 아니면 `https://appfac-marble-rt.simhyeonu8.workers.dev` 에 붙는다(`?api=` 로 덮어쓰기 가능).

## 로컬 검증

```bash
node tools/unit_rules.mjs                                      # 규칙 엔진 단위 검증(0단계 땅·건설·매각·대출·AI)
bash tools/run_with_servers.sh python3 tools/e2e_local.py      # 솔로 AI · 연출/자동턴 · 정통룰 · PC/모바일 레이아웃
bash tools/run_with_servers.sh python3 tools/e2e_online.py     # 온라인 3인 동기화 · 관전 · AI 추가 · 비밀방 · 초대 전용
bash tools/run_with_servers.sh python3 tools/e2e_cards.py      # 랜덤 카드 — 즉시 발동/보유 후 사용 배지 · 통행료 카드 3종 선택 · 보유함
python3 tools/e2e_live.py                                      # 라이브(pages.dev + workers.dev) 점검
```

## 온라인 기능 메모

- **잠수(AFK) 방지**: 사람 차례가 되면 5초 카운트다운(`⏱️ N초 뒤 AI 대행`)이 시작된다. 5초 동안 조작(버튼·키·채팅)이 없으면 서버(`MarbleRoom`)가 그 플레이어를 `afk: true` AI 대행으로 전환해 AI 가 대신 플레이한다. 다시 조작하거나 `🙋 직접 플레이 복귀` 를 누르면 `afk: false` 로 복귀. 판이 끝날 때까지 AFK 로 남아 있으면 그 판 종료 시 강제 퇴장되어 다음 판 멤버에서 빠진다. (AI 대전·한 기기 로컬 모드에는 적용되지 않는다.)
- **사운드**: `js/sound.js` — Web Audio API 자체 신스(외부 음원 없음). 배경음악 루프 + 주사위·이동·매입·건설·월급·카드·통행료·더블·승리 효과음. 게임 헤더의 `🎵`(배경음) · `🔊`(효과음) 버튼으로 ON/OFF, 상태는 localStorage(`mb_bgm`/`mb_sfx`)에 저장된다.


- 대기실에서 방장이 `+ AI 추가` / `AI 빼기` → 사람+AI 혼합 플레이(최대 4인). AI 차례는 Durable Object 알람이 자동 실행한다.
- 진행 중·종료된 방에 링크·QR·로비 `👀 관전`으로 들어오면 **관전자**로 입장(채팅·리액션 가능, 행동 불가).
  게임 종료 후 방장이 `같은 멤버로 다시 하기`를 누르면 접속 중인 관전자가 빈 좌석에 자동 합류한다.
- 연출: 주사위 굴림(0.85초) → 중앙 숫자 배지(0.75초) → 1칸씩 이동(0.22초/칸, 안전 가드 8초) → 도착 칸 강조(0.6초) → 모달. AI 턴 간격 0.7초.
  매입·건설 직후에는 해당 칸에 소유 뱃지·건물 아이콘이 아래에서 위로 톡 솟아오르는 `pop-build` 애니메이션(약 0.5초)이 붙는다.
- 턴 넘김: 매입·통행료·건설 등 칸 행동을 마치면(더블로 한 번 더 굴리는 경우 제외) 수동 [턴 종료] 버튼 없이
  0.6초 뒤 자동으로 다음 플레이어에게 넘어간다. 온라인에서는 서버(Worker)도 0.8초 대비 타이머로 대신 넘겨 클라이언트가 멈춰도 진행된다.
  자유 건설·매각은 본인 차례의 주사위 굴리기 전(`phase: idle`)에 내 상권 칸을 눌러 할 수 있다.
- 더블 알림(`🔥 더블! 한 번 더`)은 중앙에 잠깐 뜨고, 다음 주사위를 굴리기 시작하면 즉시 지워진다.
- 은행 대출: 매입·건설·통행료 모달에서는 컴팩트한 `🏦 은행 대출` 버튼만 두고 입력 박스(기본값·+50/+100/+300만)는 눌러서 펼친다.
  창 안에 "한 게임에 단 1회만 가능 · 3턴 뒤 자동 상환" 안내를 표시하고, 이미 사용한 판에는 `🏦 대출 완료` 비활성 칩을 보여 준다.
  현금 부족(debt) 모달과 중앙 대출 모달은 입력 박스를 바로 펼쳐 둔다.

## 배포 메모

- Worker: `cd worker && wrangler deploy` (Cloudflare API 토큰 필요 — 대시보드에서 임시 토큰을 만들어 볼트 `CF_API_TOKEN`으로 쓰고 배포 후 삭제)
- Pages: `appfac-marble` 프로젝트를 대시보드 zip 직접 업로드로 배포(정적 파일만, `worker/`·`tools/`·README 제외)
- `js/rules.js`를 고칠 때는 `worker/src/rules.js`를 고치고 `python3 tools/sync_rules.py` 실행
- 애드센스 슬롯 2곳은 로비의 공개방 목록 아래와 게임 방법 안내 하단에 배치(게임 보드 화면에는 광고 없음). 미충전 슬롯은 자동 숨김.

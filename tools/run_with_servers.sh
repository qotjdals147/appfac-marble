#!/usr/bin/env bash
# 로컬 검증용 — wrangler dev(8787) + 정적 http.server(8801) 를 띄우고 명령을 실행한 뒤 정리한다.
# 사용: bash tools/run_with_servers.sh python3 tools/e2e_local.py
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH=/workspace/.tools/node-v22.14.0-linux-x64/bin:$PATH
WRANGLER=/workspace/tmp/wr/node_modules/.bin/wrangler
LOG=/workspace/tmp/marble-wrangler.log
HTTPLOG=/workspace/tmp/marble-http.log
(cd "$ROOT/worker" && "$WRANGLER" dev --ip 127.0.0.1 --port 8787 > "$LOG" 2>&1) &
WPID=$!
(cd "$ROOT" && python3 -m http.server 8801 --bind 127.0.0.1 > "$HTTPLOG" 2>&1) &
HPID=$!
cleanup() {
  kill "$WPID" "$HPID" 2>/dev/null
  # wrangler 자식(workerd) 정리
  for p in $(ls /proc 2>/dev/null | grep -E '^[0-9]+$'); do
    if grep -qa "wrangler dev --ip 127.0.0.1 --port 8787" /proc/$p/cmdline 2>/dev/null || grep -qa "http.server 8801" /proc/$p/cmdline 2>/dev/null || grep -qa "workerd" /proc/$p/cmdline 2>/dev/null; then
      kill -9 "$p" 2>/dev/null
    fi
  done
}
trap cleanup EXIT
for i in $(seq 1 60); do
  sleep 0.5
  if curl -s -m 1 http://127.0.0.1:8787/api/health | grep -q '"ok":true'; then break; fi
done
if ! curl -s -m 1 http://127.0.0.1:8787/api/health | grep -q '"ok":true'; then
  echo "wrangler dev did not start"; tail -20 "$LOG"; exit 1
fi
export LD_LIBRARY_PATH=/workspace/lib/usr/lib/x86_64-linux-gnu:${LD_LIBRARY_PATH:-}
cd "$ROOT"
"$@"
RC=$?
exit $RC

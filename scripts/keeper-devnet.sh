#!/usr/bin/env bash
# Durable devnet keeper: (re)starts AutoCall's keeper in the background, auto-respawning on crash.
#   bash scripts/keeper-devnet.sh start|stop|restart|status|logs
# Log:  ../logs/keeper-devnet.log   PID file: ../logs/keeper-devnet.supervisor.pid
# The keeper's own pid is recorded in $STATE_DIR/keeper.lock (see src/lock.ts).
# Override any setting by exporting it first, e.g.  MARKET_DURATION_SECS=3600 BUDGET_UNTIL=2026-12-15T21:00:00Z bash scripts/keeper-devnet.sh restart
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOGDIR="$(cd "$ROOT/.." && pwd)/logs"; mkdir -p "$LOGDIR"
LOG="$LOGDIR/keeper-devnet.log"; PID="$LOGDIR/keeper-devnet.supervisor.pid"
STATE_DIR="${STATE_DIR:-$ROOT/state/devnet}"
LOCK="${STATE_DIR}/keeper.lock"
# Must match LOCK_HELD_EXIT_CODE in src/lock.ts. The supervisor exits on this instead of retrying.
LOCK_HELD_EXIT=75

lock_pid() {
  [ -f "$LOCK" ] || return 0
  python3 -c "import json,sys
try:
  print(int(json.load(open(sys.argv[1]))['pid']))
except Exception:
  pass" "$LOCK" 2>/dev/null || true
}

# True when the pid is alive and its command line contains the marker. Guards against a stale lock or pid file whose
# pid has since been reused by an unrelated process.
pid_is() {
  local pid="$1" marker="$2"
  [ -n "${pid:-}" ] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  ps -p "$pid" -o args= 2>/dev/null | grep -qF -- "$marker"
}

# Signal one recorded pid only, and only if it still looks like ours (marker). Never kill by command-line pattern
# (that can hit unrelated keepers, e.g. a lifecycle test).
stop_pid() {
  local pid="$1" sig="${2:-TERM}" marker="${3:-}"
  [ -n "${pid:-}" ] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  if [ -n "$marker" ] && ! pid_is "$pid" "$marker"; then
    echo "pid $pid is not a '$marker' process (stale pid file?); not signalling it" >&2
    return 0
  fi
  kill -s "$sig" "$pid" 2>/dev/null || true
}

run_supervisor() {
  cd "$ROOT" || exit 1
  export NETWORK=devnet ORACLE=pyth ASSETS="${ASSETS:-SOL}"
  export BUILDER_KEYPAIR="${BUILDER_KEYPAIR:-../keys/devnet-builder.json}"
  export STATE_DIR="${STATE_DIR:-$ROOT/state/devnet}"
  export MARKET_DURATION_SECS="${MARKET_DURATION_SECS:-3600}"   # minimum market length; stretched automatically to fit the SOL budget
  export BUDGET_UNTIL="${BUDGET_UNTIL:-2026-12-15T21:00:00Z}"   # 15 Dec 23:00 Nicosia
  export MARKETS_PER_ASSET=1 SEED_LIQUIDITY_USDC="${SEED_LIQUIDITY_USDC:-50}" KEEPER_INTERVAL_SECS="${KEEPER_INTERVAL_SECS:-30}"
  while true; do
    echo "$(date -u +%FT%TZ) [supervisor] starting keeper" >> "$LOG"
    ./node_modules/.bin/tsx src/keeper.ts >> "$LOG" 2>&1
    code=$?
    if [ "$code" -eq "$LOCK_HELD_EXIT" ]; then
      echo "$(date -u +%FT%TZ) [supervisor] keeper exited: lock already held (exit $code). Not restarting." >> "$LOG"
      exit "$code"
    fi
    echo "$(date -u +%FT%TZ) [supervisor] keeper exited ($code), restarting in 20s" >> "$LOG"
    sleep 20
  done
}

alive() { [ -f "$PID" ] && kill -0 "$(cat "$PID")" 2>/dev/null; }
case "${1:-status}" in
  _run) run_supervisor ;;
  start)
    if alive; then echo "already running (supervisor $(cat "$PID"))"; exit 0; fi
    nohup setsid bash "$0" _run >/dev/null 2>&1 &
    echo $! > "$PID"; sleep 2; echo "started, supervisor pid $(cat "$PID"); log: $LOG" ;;
  stop)
    # Kill only the pids we recorded: the keeper lock, then the supervisor (and its process group from setsid).
    kpid="$(lock_pid || true)"
    stop_pid "$kpid" TERM keeper.ts
    if alive; then
      p="$(cat "$PID")"
      # The supervisor is a setsid session leader, so its process group id equals its pid.
      if pid_is "$p" keeper-devnet.sh; then
        kill -TERM -- "-$p" 2>/dev/null || stop_pid "$p" TERM keeper-devnet.sh
        for _ in 1 2 3 4 5; do
          kill -0 "$p" 2>/dev/null || break
          sleep 0.2
        done
        kill -KILL -- "-$p" 2>/dev/null || stop_pid "$p" KILL keeper-devnet.sh
      else
        echo "supervisor pid $p is not a keeper-devnet.sh process (stale pid file?); not signalling it" >&2
      fi
      rm -f "$PID"
    fi
    # If a keeper pid is still around (supervisor was already gone), finish it off.
    kpid="$(lock_pid || true)"
    stop_pid "$kpid" TERM keeper.ts
    sleep 0.2
    stop_pid "$kpid" KILL keeper.ts
    echo stopped ;;
  restart) "$0" stop; sleep 1; "$0" start ;;
  status)
    if alive; then
      echo "running: supervisor $(cat "$PID"), keeper pid: $(lock_pid || echo none)"
    else
      echo "not running"
    fi
    tail -n 5 "$LOG" 2>/dev/null ;;
  logs) tail -n 50 -f "$LOG" ;;
esac

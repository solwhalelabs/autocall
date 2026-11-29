#!/usr/bin/env bash
# Refresh the public proof files (web/public/stats.json, SETTLEMENTS.jsonl) and, only when the change is meaningful,
# commit them. Safe for cron / the keeper host: it never pushes unless asked.
#   bash scripts/publish-proof.sh                 # regenerate only
#   bash scripts/publish-proof.sh --commit        # regenerate; commit if meaningful
#   bash scripts/publish-proof.sh --push          # ... and push to origin/main (needs GITHUB_AUTOCALL_TOKEN in this shell)
# Meaningful = >= 6 new settlements, or >= 5 new trades, or a new external wallet, since the last committed version
# (tune with MIN_NEW_SETTLEMENTS / MIN_NEW_TRADES). Secret scan runs before every commit.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
MODE="${1:-}"
FILES="SETTLEMENTS.jsonl web/public/SETTLEMENTS.jsonl web/public/stats.json"
RUNLOG=$(mktemp); trap 'rm -f "$RUNLOG"' EXIT
npx tsx scripts/stats.ts > "$RUNLOG" 2>&1 || { tail -5 "$RUNLOG"; exit 1; }
[ -z "$MODE" ] && { echo "regenerated"; exit 0; }

old_s=$(git show HEAD:SETTLEMENTS.jsonl 2>/dev/null | grep -c . || true)
new_s=$(grep -c . SETTLEMENTS.jsonl || true)
j() { python3 -c "import json,sys;d=json.load(sys.stdin);print(d.get('$1',0))"; }
old_t=$(git show HEAD:web/public/stats.json 2>/dev/null | j trades || echo 0)
new_t=$(j trades < web/public/stats.json)
old_w=$(git show HEAD:web/public/stats.json 2>/dev/null | j externalWallets || echo 0)
new_w=$(j externalWallets < web/public/stats.json)
meaningful=0
[ $((new_s - old_s)) -ge "${MIN_NEW_SETTLEMENTS:-6}" ] && meaningful=1
[ $((new_t - old_t)) -ge "${MIN_NEW_TRADES:-5}" ] && meaningful=1
[ "$new_w" -gt "$old_w" ] && meaningful=1
if [ "$meaningful" = 0 ]; then
  git checkout -- $FILES 2>/dev/null || true
  echo "not meaningful (settlements $old_s->$new_s, trades $old_t->$new_t, external wallets $old_w->$new_w); nothing committed"; exit 0
fi
# secret scan on what we are about to commit
if ! python3 scripts/secret-scan.py $FILES; then echo "SECRET SCAN FAILED"; exit 2; fi
git add $FILES
git -c user.name=solwhalelabs -c user.email=208081051+solwhalelabs@users.noreply.github.com commit -q -m "Proof refresh: $new_s settlements, $new_t trades, $new_w external wallets"
git log --oneline | head -1
if [ "$MODE" = "--push" ]; then
  A=$(mktemp); trap 'rm -f "$A" "$RUNLOG"' EXIT
  printf '#!/bin/sh\ncase "$1" in Username*) echo x-access-token;; *) echo "$GITHUB_AUTOCALL_TOKEN";; esac\n' > "$A"; chmod 700 "$A"
  GIT_ASKPASS="$A" GIT_TERMINAL_PROMPT=0 git push origin main 2>&1 | sed "s/${GITHUB_AUTOCALL_TOKEN:-__none__}/***/g"
fi

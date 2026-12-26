#!/usr/bin/env bash
# mutate.sh <name> <words from a probe's name> [mode]
#
# Puts a fault back and checks that a probe fails because of it.
#
# This is the whole of how a change is proven here, and it matters more than the number of green probes. A
# probe that cannot fail is worse than no probe: it reports success whatever the app does, and it is
# indistinguishable from a real one until the day it matters. So every fix is followed by taking the fix
# out, building, running, and finding the probe's name in the failures. If it is not there, the probe is
# wrong, not the mutation.
#
# Use it like this:
#
#   1. edit the source to undo the fix (by hand, or with a small python patch)
#   2. scripts/mutate.sh myfix "the words in the probe's name" boxes-ui
#   3. restore the source
#
# It prints, for example:
#
#   myfix: caught=True failing=1
#       and the strip never showed two transfers at once, so no Cancel ever sat on a finished one
#
# caught=False means the probe cannot see the fault. That is a finding about the probe. Several of this
# app's probes were written again because of it: one pressed nothing and called a function directly, one
# counted tabs and called it order, one sampled a repainting strip and so passed or failed by luck.
#
# Mutation runs are serial. Two builds racing corrupt dist/ and the app then lists its own files
# mid-replacement, which looks like a fault in the app and is not.
set -u
name="${1:?a name for this mutation}"
want="${2:?some words from the name of the probe that should fail}"
mode="${3:-boxes-ui}"
cd "$(dirname "$0")/.."
log="${TMPDIR:-/tmp}/mutate-$name.log"

./scripts/build.sh >"${TMPDIR:-/tmp}/mutate-$name-build.log" 2>&1 || { echo "$name BUILD-FAILED"; exit 1; }
pkill -9 -u demo 2>/dev/null
./scripts/probe.sh "$mode" "$log" >/dev/null 2>&1

python3 - "$name" "$want" "$log" <<'PY'
import json, re, sys
name, want, log = sys.argv[1], sys.argv[2], sys.argv[3]
text = open(log, encoding='utf-8', errors='replace').read()
found = re.search(r'SELFTEST (\{.*\})', text)
if not found:
    print(name, 'NO RESULT: the run did not finish, read', log)
    raise SystemExit(1)
results = json.loads(found.group(1))['results']
bad = [r['name'] for r in results if not r['ok']]
hit = [b for b in bad if want in b]
print(f"{name}: caught={bool(hit)} failing={len(bad)} of {len(results)}")
for b in bad[:6]:
    print('   ', b[:100])
PY

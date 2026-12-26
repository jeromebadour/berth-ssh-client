#!/usr/bin/env bash
# probe.sh <mode> <logfile> [pictures]
#
# Runs one self-test mode and writes its log. This is the same run scripts/smoke.sh makes, with nothing
# around it: no install, no packaging, no comparison between builders. It exists so that a change can be
# tried in a few minutes rather than twenty, and so that the way of running it is in the repo rather than in
# whichever container happened to be open at the time.
#
#   scripts/probe.sh boxes-ui /tmp/run.log        the box screens, no pictures (fastest, ~3 min)
#   scripts/probe.sh boxes-ui /tmp/run.log pics   the same with every picture drawn
#   scripts/probe.sh all /tmp/run.log             the rest of the app
#   scripts/probe.sh seven /tmp/run.log           the timing ones
#
# The app runs as its own user with Chromium's sandbox on, because that is how it runs on his machine and a
# probe run that turns the sandbox off is proving a different program.
set -u
mode="${1:?mode: boxes-ui, all or seven}"
log="${2:?a path to write the log to}"
pics="${3:-}"
cd "$(dirname "$0")/.."

id demo >/dev/null 2>&1 || useradd -m -s /bin/bash demo
for f in node_modules/electron/dist/chrome-sandbox; do
  [ "$(stat -c '%U:%a' "$f")" = "root:4755" ] || { chown root:root "$f"; chmod 4755 "$f"; }
done
mkdir -p "$PWD/.build/pics" && chmod 777 "$PWD/.build/pics"
chmod -R a+rX "$PWD" 2>/dev/null

shots=()
# The app reads SSHAPP_PICTURES. This said SSHAPP_PICS, so asking for pictures drew none and said nothing
# about it: a switch that does nothing is the same fault as a check that cannot fail.
[ -n "$pics" ] && shots=(SSHAPP_PICTURES="$PWD/.build/pics" SSHAPP_PICTURE_COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo working)")

timeout 600 runuser -u demo -- xvfb-run -a --server-args="-screen 0 1440x900x24" \
  env -u NODE_OPTIONS SSHAPP_SELFTEST="$mode" SSHAPP_BUDGET_FACTOR=1 \
  SSHAPP_LABBOX="$PWD/.build/labbox/labbox" "${shots[@]}" \
  node_modules/electron/dist/electron . >"$log" 2>&1
echo "exit $?"

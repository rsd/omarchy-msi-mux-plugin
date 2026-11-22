#!/bin/bash

# The debug read's command (Model.debugArgv: Model.DEBUG_SCRIPT around
# `timeout -k 2 10 <binary> --debug --json [flags]`) run for real against the
# fake binaries in tests/fixtures: the plain fake (its capture comes through
# byte for byte and parses), a producer's exit status kept, the flooding fake
# on stdout, stderr and both (stopped at the cap within moments, read as an
# error, never parsed), the hanging fake (ended by the timeout's TERM and then
# KILL, here with the timeout shortened to 1 s through the argv), exactly the
# cap against one byte over it, and NUL bytes counted. Each result is read by
# Model.parseDebugRead. Then a backend matrix: the plain fake emulating the
# 0.2.0 and 0.3.0 releases' hardware gates (MM_FAKE_BACKEND) on the native,
# allowlisted, unknown-BIOS and unknown machines, each read and switched with
# the flags Model.hardwareDecision gives (or not at all when it says
# unavailable), and the single-flag semantics of each release.
#
# Nothing here runs the real msi-mux-switch: every binary is a copy of a
# fixture in a temporary directory.

set -u

PLUGIN_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
FIXTURES=$PLUGIN_DIR/tests/fixtures
FAILED=0
CHECKS=0

ok() { CHECKS=$((CHECKS + 1)); echo "ok   $*"; }
fail() { CHECKS=$((CHECKS + 1)); FAILED=$((FAILED + 1)); echo "FAIL $*"; }

T=$(mktemp -d) || exit 1
trap 'rm -rf "$T"' EXIT

helper() { node "$PLUGIN_DIR/tests/debug-read-text.js" "$@"; }

mapfile -t CONST < <(helper --constants)
CAP=${CONST[0]} TIMEOUT_S=${CONST[1]} KILL_S=${CONST[2]}
FLAGS=(--allow-unsupported-hardware --allow-unvalidated-bios)

for f in fake-msi-mux-switch fake-msi-mux-switch-hang fake-msi-mux-switch-flood; do
  cp "$FIXTURES/$f" "$T/$f"
  chmod 755 "$T/$f"
done
export MM_FAKE_CAPTURE=$FIXTURES/debug-discrete.json

argv_of() { mapfile -d '' -t ARGV < <(helper --argv "$@"); }

# run_read <argv...>: runs it with stdout and stderr to $T/out and $T/err,
# under an outer `timeout 30` so a broken cap fails the case instead of
# hanging the suite. Sets STATUS and MS (wall time).
run_read() {
  local start end
  start=$(date +%s%N)
  timeout 30 "$@" >"$T/out" 2>"$T/err"
  STATUS=$?
  end=$(date +%s%N)
  MS=$(((end - start) / 1000000))
}

parsed() { helper --parse "$T/out" "$T/err" "$STATUS"; }

# The argv: bash, the script, its $0, then the timeout around the tool.
argv_of "$T/fake-msi-mux-switch" "${FLAGS[@]}"
if [[ ${ARGV[0]} == bash && ${ARGV[1]} == -c && ${ARGV[3]} == msi-mux-debug &&
  "${ARGV[*]:4}" == "timeout -k $KILL_S $TIMEOUT_S $T/fake-msi-mux-switch --debug --json ${FLAGS[*]}" ]]; then
  ok "argv: bash -c <script> msi-mux-debug timeout -k $KILL_S $TIMEOUT_S <binary> --debug --json <flags>"
else
  fail "argv: ${ARGV[*]:0:2} … ${ARGV[*]:3}"
fi
if [[ ${#ARGV[@]} -eq 13 && $CAP -eq 1048576 && $TIMEOUT_S -eq 10 && $KILL_S -eq 2 ]]; then
  ok "the cap is 1 MiB per stream, the timeout 10 s then KILL 2 s later"
else
  fail "constants: cap $CAP timeout $TIMEOUT_S kill $KILL_S argc ${#ARGV[@]}"
fi
SCRIPT=("${ARGV[@]:0:4}")

# The plain fake through the plugin's own argv: the capture byte for byte.
: >"$T/fake.log"
MM_FAKE_LOG=$T/fake.log run_read "${ARGV[@]}"
if ((STATUS == 0)) && cmp -s <(cat -- "$MM_FAKE_CAPTURE"; printf '\nstatus 0\n') "$T/out" &&
  [[ $(cat "$T/err") == $'\nend' ]]; then
  ok "plain fake: its stdout, then 'status 0'; stderr empty, then 'end'"
else
  fail "plain fake: status $STATUS, stdout $(head -c 80 "$T/out" | tr '\n' '|')…, stderr $(tr '\n' '|' <"$T/err")"
fi
if [[ $(cat "$T/fake.log") == "--debug --json ${FLAGS[*]}" ]]; then
  ok "the fake got exactly --debug --json and the flags"
else
  fail "the fake got: $(tr '\n' '|' <"$T/fake.log")"
fi
p=$(parsed)
if [[ $p == '{"ok":true,"error":"","current":"discrete","target":"discrete","pending":false,"modes":["discrete","mshybrid","integrated"]}' ]]; then
  ok "plain fake: parsed (current discrete, three modes)"
else
  fail "plain fake parsed as $p"
fi

# A producer's exit status and its stderr error line are kept.
run_read "${SCRIPT[@]}" sh -c 'printf "%s\n" "{\"event\":\"error\",\"level\":\"error\",\"message\":\"boom\"}" >&2; exit 3'
if [[ $(tail -1 "$T/out") == "status 3" && $(parsed) == *'"error":"boom"'* ]]; then
  ok "exit status 3 is kept and its error line is the message"
else
  fail "exit status: $(tr '\n' '|' <"$T/out") / $(parsed)"
fi

# Floods: stopped at the cap (the fake dies of SIGPIPE), refused unread.
for where in stdout stderr both; do
  MM_FAKE_FLOOD=$where run_read "${ARGV[@]/fake-msi-mux-switch/fake-msi-mux-switch-flood}"
  out=$(od -An -c "$T/out" | tr -s ' ' | tr -d '\n') err=$(od -An -c "$T/err" | tr -s ' ' | tr -d '\n')
  want_out=" \n s t a t u s 1 4 1 \n" want_err=" \n o v e r \n"
  [[ $where == stdout ]] && want_out=" \n o v e r \n" want_err=" \n e n d \n"
  [[ $where == both ]] && want_out=" \n o v e r \n"
  if ((STATUS == 0 && MS < 5000)) && [[ $out == "$want_out" && $err == "$want_err" ]]; then
    ok "flood on $where: over the cap in ${MS} ms; the script prints only its own lines"
  else
    fail "flood on $where: status $STATUS in ${MS} ms, stdout '$out', stderr '$err'"
  fi
  if [[ $(parsed) == *'"ok":false,"error":"msi-mux-switch --debug printed more than 1 MiB; not read."'* ]]; then
    ok "flood on $where: read as an error, not parsed"
  else
    fail "flood on $where parsed as $(parsed)"
  fi
done

# Hangs, the timeout shortened to 1 s through the argv: one that ignores
# TERM is killed 1 s later (137); one that does not ends on TERM (124).
hang=("${ARGV[@]/fake-msi-mux-switch/fake-msi-mux-switch-hang}")
hang[6]=1 hang[7]=1
# It runs in a session of its own (setsid; its first process writes the
# session ID, which is its PID), so what it started is found by that ID and
# never by name or pattern.
# shellcheck disable=SC2016 # $$ and $1 belong to the inner bash
run_read setsid bash -c 'printf "%s\n" "$$" >"$1" && shift && exec "$@"' msi-mux-hang "$T/hang.sid" "${hang[@]}"
HANG_SID=$(cat "$T/hang.sid" 2>/dev/null)
if ((STATUS == 0 && MS >= 1500 && MS < 5000)) && [[ $(cat "$T/out") == $'\nstatus 137' ]]; then
  ok "hang ignoring TERM: killed after the timeout and the grace period (${MS} ms, 137)"
else
  fail "hang ignoring TERM: status $STATUS in ${MS} ms, stdout $(tr '\n' '|' <"$T/out")"
fi
if [[ $(parsed) == *'"error":"msi-mux-switch --debug did not answer within 10 s."'* ]]; then
  ok "a timed-out read says so"
else
  fail "timed out read parsed as $(parsed)"
fi
sleep 0.2
if [[ ! $HANG_SID =~ ^[1-9][0-9]*$ ]]; then
  fail "the hanging read's session ID was not recorded ('$HANG_SID')"
else
  mapfile -t LEFT < <(ps -o pid= -s "$HANG_SID" | tr -d ' ')
  if ((${#LEFT[@]})); then
    fail "the hanging fake's session still has processes: ${LEFT[*]}"
    # Only the PIDs found in the session this test started.
    kill -KILL -- "${LEFT[@]}" 2>/dev/null
  else
    ok "the hanging fake and its children are gone (nothing left in its session)"
  fi
fi
run_read "${SCRIPT[@]}" timeout 1 sleep 30
if ((MS < 3000)) && [[ $(tail -1 "$T/out") == "status 124" && $(parsed) == *'did not answer within 10 s.'* ]]; then
  ok "hang ending on TERM: 124, read as timed out (${MS} ms)"
else
  fail "hang ending on TERM: ${MS} ms, $(tr '\n' '|' <"$T/out")"
fi

# Exactly the cap passes whole; one byte over is refused. NUL bytes count.
head -c "$CAP" /dev/zero | tr '\0' 'a' >"$T/exact"
run_read "${SCRIPT[@]}" cat -- "$T/exact"
if [[ $(head -c "$CAP" "$T/out" | cmp -s - "$T/exact" && tail -c +$((CAP + 1)) "$T/out") == $'\nstatus 0' ]]; then
  ok "exactly $CAP bytes pass whole"
else
  fail "exactly the cap: $(wc -c <"$T/out") bytes, ends $(tail -c 12 "$T/out" | tr '\n' '|')"
fi
printf 'a' >>"$T/exact"
run_read "${SCRIPT[@]}" cat -- "$T/exact"
if [[ $(cat "$T/out") == $'\nover' ]]; then ok "one byte over the cap is refused"; else fail "cap + 1: $(head -c 40 "$T/out")"; fi
head -c $((CAP + 1)) /dev/zero >"$T/nul"
run_read "${SCRIPT[@]}" cat -- "$T/nul"
if [[ $(cat "$T/out") == $'\nover' ]] && ! grep -q 'null byte' "$T/err"; then
  ok "NUL bytes count: cap + 1 of them is refused"
else
  fail "NUL bytes: $(head -c 40 "$T/out" | od -An -c | head -1) / $(head -c 80 "$T/err")"
fi
printf '{"a":\0}' >"$T/nul"
run_read "${SCRIPT[@]}" cat -- "$T/nul"
if [[ $(od -An -c "$T/out" | tr -s ' ' | tr -d '\n') == ' { " a " : 032 } \n s t a t u s 0 \n' ]]; then
  ok "a NUL byte is kept as SUB (1:1)"
else
  fail "NUL kept: $(od -An -c "$T/out" | tr -d '\n')"
fi

# ------------------------------------------------------------ backend matrix

VENDOR="Micro-Star International Co., Ltd."
VECTOR="Vector 16 HX AI A2XWIG" STEALTH="Stealth 16Studio A13VG"
FAKE=$T/fake-msi-mux-switch
UNSUP_READ_020="use the explicit override only for a deliberate read-only capture"
NO_LAYOUT="use the explicit override only after reviewing the firmware layout"
BIOS_020="is not the characterized 'E15M3IMS.116'; use --allow-unvalidated-bios only after reviewing firmware changes"

# backend_run <backend> <model> <board> <bios> [flags...]: the plugin's
# debug argv (Model.debugArgv) and its switch argv to mshybrid
# (Model.switchArgv, without its pkexec prefix, MM_FAKE_SWITCH=1 and a fresh
# state) run against the fake emulating that backend and machine. Sets READ
# ("ok" or parseDebugRead's error), EXPECTED (the read's expected_hardware),
# SWITCH ("ok" or the switch's error message), and RUNLOG (the fake's
# argument lines).
backend_run() {
  local backend=$1 model=$2 board=$3 bios=$4 p sw
  shift 4
  : >"$T/matrix.log"
  rm -f "$T/matrix.state"
  argv_of "$FAKE" "$@"
  MM_FAKE_LOG=$T/matrix.log MM_FAKE_BACKEND=$backend MM_FAKE_MODEL=$model MM_FAKE_BOARD=$board MM_FAKE_BIOS=$bios \
    run_read "${ARGV[@]}"
  p=$(parsed)
  READ=ok
  [[ $p == *'"ok":true'* ]] || READ=$(printf '%s' "$p" | sed -n 's/.*"error":"\([^"]*\)".*/\1/p')
  EXPECTED=$(sed -n 's/.*"expected_hardware": \([a-z]*\).*/\1/p' "$T/out")
  mapfile -d '' -t sw < <(helper --switch-argv "$FAKE" mshybrid "$@")
  SWITCH="bad switch argv: ${sw[*]}"
  if ((${#sw[@]} >= 3)) && [[ ${sw[0]} == pkexec && ${sw[1]} == --disable-internal-agent && ${sw[2]} == "$FAKE" ]]; then
    MM_FAKE_LOG=$T/matrix.log MM_FAKE_BACKEND=$backend MM_FAKE_MODEL=$model MM_FAKE_BOARD=$board MM_FAKE_BIOS=$bios \
      MM_FAKE_SWITCH=1 MM_FAKE_STATE=$T/matrix.state run_read "${sw[@]:2}"
    if ((STATUS == 0)) && [[ $(tail -1 "$T/out") == '{"event":"success",'* ]]; then
      SWITCH=ok
    else
      SWITCH=$(grep '"event":"error"' "$T/err" | tail -1 | sed -n 's/.*"message":"\([^"]*\)".*/\1/p')
      [[ -n $SWITCH ]] || SWITCH="exit $STATUS without an error line"
    fi
  fi
  RUNLOG=$(tr '\n' '|' <"$T/matrix.log")
}

# decision_flags <model> <board> <bios>: sets DECISION (state) and DFLAGS
# from Model.hardwareDecision on an MSI machine.
decision_flags() {
  local d
  d=$(helper --decision "$VENDOR" "$1" "$2" "$3")
  DECISION=$(printf '%s' "$d" | sed -n 's/^{"state":"\([a-z]*\)".*/\1/p')
  DFLAGS=()
  [[ $d == *'"flags":["--allow-unsupported-hardware","--allow-unvalidated-bios"]'* ]] && DFLAGS=("${FLAGS[@]}")
  [[ $d == *'"flags":[]'* || ${#DFLAGS[@]} -eq 2 ]] || DECISION="odd flags in $d"
}

# plugin_case <backend> <model> <board> <bios> <read> <switch>: <read> and
# <switch> are "ok", "unavailable" (the plugin runs nothing: its decision is
# unavailable) or the expected error message. A read that fails is never
# followed by a switch in the plugin (Model.switchBlocker); <switch> is then
# "blocked" and only the fake's own switch refusal is recorded.
plugin_case() {
  local backend=$1 model=$2 board=$3 bios=$4 want_read=$5 want_switch=$6
  local name="$backend $model / $board / $bios"
  decision_flags "$model" "$board" "$bios"
  if [[ $want_read == unavailable ]]; then
    if [[ $DECISION == unavailable ]]; then
      ok "$name: the plugin's decision is unavailable, so it runs no read and no switch"
    else
      fail "$name: decision $DECISION, expected unavailable"
    fi
    return
  fi
  if [[ $DECISION != available ]]; then
    fail "$name: decision $DECISION, expected available"
    return
  fi
  backend_run "$backend" "$model" "$board" "$bios" "${DFLAGS[@]}"
  if [[ $READ == "$want_read" ]]; then
    ok "$name: read with flags [${DFLAGS[*]}] -> ${READ:0:60}"
  else
    fail "$name: read '$READ', expected '$want_read'"
  fi
  if [[ $want_switch == blocked ]]; then
    if [[ $READ != ok ]]; then
      ok "$name: the read failed (tests/model-test.js covers switchBlocker blocking every switch on such a read)"
    else
      fail "$name: the read passed, expected it to block the switch"
    fi
  elif [[ $SWITCH == "$want_switch" ]]; then
    ok "$name: switch with flags [${DFLAGS[*]}] -> ${SWITCH:0:60}"
  else
    fail "$name: switch '$SWITCH', expected '$want_switch'"
  fi
}

for backend in 0.2.0 0.3.0; do
  plugin_case "$backend" "$VECTOR" MS-15M3 E15M3IMS.116 ok ok
  plugin_case "$backend" "$VECTOR" MS-15M3 E15M3IMS.10E ok ok
  plugin_case "$backend" "$VECTOR" MS-15M3 E15M3IMS.999 unavailable -
  plugin_case "$backend" "$STEALTH" MS-15F2 E15F2IMS.999 unavailable -
  plugin_case "$backend" Raider MS-1 X unavailable -
done
plugin_case 0.3.0 "$STEALTH" MS-15F2 E15F2IMS.10F ok ok
plugin_case 0.2.0 "$STEALTH" MS-15F2 E15F2IMS.10F \
  "unsupported hardware: model '$STEALTH', board 'MS-15F2'; $UNSUP_READ_020" blocked

# The allowlisted machine passes its flags to both runs.
decision_flags "$VECTOR" MS-15M3 E15M3IMS.10E
backend_run 0.2.0 "$VECTOR" MS-15M3 E15M3IMS.10E "${DFLAGS[@]}"
if [[ $RUNLOG == "--debug --json ${FLAGS[*]}|mshybrid --json ${FLAGS[*]}|" ]]; then
  ok "allowlisted .10E: the read and the switch both get the two flags"
else
  fail "allowlisted .10E: the fake got $RUNLOG"
fi
decision_flags "$STEALTH" MS-15F2 E15F2IMS.10F
backend_run 0.3.0 "$STEALTH" MS-15F2 E15F2IMS.10F "${DFLAGS[@]}"
if [[ $RUNLOG == "--debug --json|mshybrid --json|" ]]; then
  ok "native .10F: the read and the switch get no flags"
else
  fail "native .10F: the fake got $RUNLOG"
fi

# Without the flags a 0.2.0 backend reads .10E but refuses its switch: why
# the allowlist keeps passing them.
backend_run 0.2.0 "$VECTOR" MS-15M3 E15M3IMS.10E
if [[ $READ == ok && $SWITCH == "BIOS 'E15M3IMS.10E' $BIOS_020" ]]; then
  ok "0.2.0 .10E without flags: read ok, switch refused on the BIOS"
else
  fail "0.2.0 .10E without flags: read '$READ', switch '$SWITCH'"
fi
# And on 0.3.0 the flags change nothing for .10E: both pass without them.
backend_run 0.3.0 "$VECTOR" MS-15M3 E15M3IMS.10E
if [[ $READ == ok && $SWITCH == ok && $EXPECTED == true ]]; then
  ok "0.3.0 .10E without flags: read ok (expected_hardware true), switch ok"
else
  fail "0.3.0 .10E without flags: read '$READ', switch '$SWITCH', expected_hardware '$EXPECTED'"
fi
# 0.2.0 refuses the .10F machine's switch too, before any firmware event.
backend_run 0.2.0 "$STEALTH" MS-15F2 E15F2IMS.10F
if [[ $SWITCH == "unsupported hardware: model '$STEALTH', board 'MS-15F2'; $NO_LAYOUT" ]] &&
  ! grep -q '"event":"current_mode"' "$T/out"; then
  ok "0.2.0 .10F: the fake's switch is refused as unsupported hardware, before any event"
else
  fail "0.2.0 .10F switch: '$SWITCH', stdout $(head -c 80 "$T/out")"
fi

# The emulation pinned on the machines the plugin never runs on: 0.3.0
# refuses their read without the flags.
for m in "$VECTOR|MS-15M3|E15M3IMS.999" "$STEALTH|MS-15F2|E15F2IMS.999" "Raider|MS-1|X"; do
  IFS='|' read -r model board bios <<<"$m"
  backend_run 0.3.0 "$model" "$board" "$bios"
  want="unsupported hardware: model '$model', board '$board', BIOS '$bios'; use the explicit override only for a deliberate read-only capture"
  if [[ $READ == "$want" ]]; then
    ok "0.3.0 fake, no flags, $model / $board / $bios: read refused"
  else
    fail "0.3.0 fake, no flags, $model / $board / $bios: read '$READ'"
  fi
done
backend_run 0.3.0 "$VECTOR" MS-15M3 E15M3IMS.999
if [[ $SWITCH == "BIOS 'E15M3IMS.999' is not characterized for this model and board (characterized: 'E15M3IMS.116', 'E15M3IMS.10E'); use --allow-unvalidated-bios only after reviewing firmware changes" ]]; then
  ok "0.3.0 fake, no flags, Vector .999: switch refused, naming both characterized BIOSes"
else
  fail "0.3.0 fake, Vector .999 switch: '$SWITCH'"
fi
backend_run 0.3.0 Raider MS-1 X
if [[ $SWITCH == "unsupported hardware: model 'Raider', board 'MS-1'; $NO_LAYOUT" ]]; then
  ok "0.3.0 fake, no flags, Raider: switch refused as unsupported hardware"
else
  fail "0.3.0 fake, Raider switch: '$SWITCH'"
fi

# expected_hardware as each release reports it.
backend_run 0.2.0 "$VECTOR" MS-15M3 E15M3IMS.999
if [[ $READ == ok && $EXPECTED == true ]]; then
  ok "0.2.0 Vector .999: read ok, expected_hardware true (0.2.0 ignores the BIOS)"
else
  fail "0.2.0 Vector .999: read '$READ', expected_hardware '$EXPECTED'"
fi
backend_run 0.3.0 "$VECTOR" MS-15M3 E15M3IMS.999 --allow-unsupported-hardware
if [[ $READ == ok && $EXPECTED == false ]]; then
  ok "0.3.0 Vector .999 with --allow-unsupported-hardware: read ok, expected_hardware false"
else
  fail "0.3.0 Vector .999 with the override: read '$READ', expected_hardware '$EXPECTED'"
fi

# Single-flag semantics. single_case <what> <backend> <model> <board> <bios>
# <read> <switch> [flags...]: READ and SWITCH, each "ok" or the exact message.
single_case() {
  local what=$1 backend=$2 model=$3 board=$4 bios=$5 want_read=$6 want_switch=$7
  shift 7
  backend_run "$backend" "$model" "$board" "$bios" "$@"
  if [[ $READ == "$want_read" && $SWITCH == "$want_switch" ]]; then
    ok "$backend $what: read ${want_read:0:40}, switch ${want_switch:0:40}"
  else
    fail "$backend $what: read '$READ' (want '$want_read'), switch '$SWITCH' (want '$want_switch')"
  fi
}
UNSUP_SW="unsupported hardware: model 'Raider', board 'MS-1'; $NO_LAYOUT"
UNSUP_RD_999="unsupported hardware: model '$VECTOR', board 'MS-15M3', BIOS 'E15M3IMS.999'; $UNSUP_READ_020"
BIOS_030="BIOS 'E15M3IMS.999' is not characterized for this model and board (characterized: 'E15M3IMS.116', 'E15M3IMS.10E'); use --allow-unvalidated-bios only after reviewing firmware changes"
BIOS_020_999="BIOS 'E15M3IMS.999' is not the characterized 'E15M3IMS.116'; use --allow-unvalidated-bios only after reviewing firmware changes"
UNSUP=--allow-unsupported-hardware
UNVAL=--allow-unvalidated-bios

# a. 0.3.0 lib: --allow-unsupported-hardware on a model+board with no profile
# also skips the BIOS check; 0.2.0 still checks the BIOS for every machine.
single_case "Raider, only $UNSUP" 0.3.0 Raider MS-1 X ok ok "$UNSUP"
single_case "Raider, only $UNSUP" 0.2.0 Raider MS-1 X ok "BIOS 'X' is not the characterized 'E15M3IMS.116'; use --allow-unvalidated-bios only after reviewing firmware changes" "$UNSUP"
# b. --allow-unvalidated-bios applies only to a recognized model+board (0.3.0)
# and never passes the 0.2.0 model gate: unsupported hardware either way.
single_case "Raider, only $UNVAL" 0.3.0 Raider MS-1 X "unsupported hardware: model 'Raider', board 'MS-1', BIOS 'X'; $UNSUP_READ_020" "$UNSUP_SW" "$UNVAL"
single_case "Raider, only $UNVAL" 0.2.0 Raider MS-1 X "unsupported hardware: model 'Raider', board 'MS-1'; $UNSUP_READ_020" "$UNSUP_SW" "$UNVAL"
# c. Recognized model on an unlisted BIOS, only the BIOS flag: 0.3.0 debug also
# needs the BIOS profile (read refused), the switch passes; 0.2.0 debug ignores the BIOS.
single_case "Vector .999, only $UNVAL" 0.3.0 "$VECTOR" MS-15M3 E15M3IMS.999 "$UNSUP_RD_999" ok "$UNVAL"
single_case "Vector .999, only $UNVAL" 0.2.0 "$VECTOR" MS-15M3 E15M3IMS.999 ok ok "$UNVAL"
# d. Same machine, only the hardware flag: reads, but the switch BIOS check
# stands on a recognized model+board (0.3.0 names both BIOSes, 0.2.0 names .116).
single_case "Vector .999, only $UNSUP" 0.3.0 "$VECTOR" MS-15M3 E15M3IMS.999 ok "$BIOS_030" "$UNSUP"
single_case "Vector .999, only $UNSUP" 0.2.0 "$VECTOR" MS-15M3 E15M3IMS.999 ok "$BIOS_020_999" "$UNSUP"
# e. The plugin's pair reads and switches on any machine under both releases.
for backend in 0.2.0 0.3.0; do
  for m in "$VECTOR|MS-15M3|E15M3IMS.999" "$STEALTH|MS-15F2|E15F2IMS.999" "Raider|MS-1|X"; do
    IFS='|' read -r model board bios <<<"$m"
    single_case "$model / $board / $bios, both flags" "$backend" "$model" "$board" "$bios" ok ok "${FLAGS[@]}"
  done
done

echo "$((CHECKS - FAILED))/$CHECKS passed"
((FAILED == 0))

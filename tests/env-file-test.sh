#!/bin/bash

# The env file (Model.envFileText) sourced the way uwsm sources it: with `.`
# inside a function of a POSIX sh, IFS set to ":", against fixture trees that
# stand in for /sys/class/drm (the generated text with that one path
# replaced). For each case and each base it checks AQ_DRM_DEVICES, that
# nothing is printed on stdout or stderr, that the sourcing status is 0 and
# that no msi_mux_ variable is left behind; under sh, dash and busybox sh
# when present, and bash --posix. Then `sh -n` (and `dash -n`) and
# `shellcheck -s sh` on the text itself. Then the plugin's own read and
# write commands against a temporary HOME: absent, its own file, a symbolic
# link, a FIFO, a directory, an oversized file, and the previous build's
# temporary name left behind (a file, a symbolic link, a directory); the
# folders created at mode 755 whatever the umask, the file at 0644; the
# refusals of a ~/.config/uwsm or env.d that is a symbolic link, not a folder,
# or writable by group or others, by the write and by the removal alike (a
# missing folder is nothing to remove, and the removal creates none); and no
# staging folder or staged file left by a failing write or rename.
#
# Nothing under ~/.config is read or written: every file is in a temporary
# directory.

set -u

PLUGIN_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
FAILED=0
CHECKS=0

ok() { CHECKS=$((CHECKS + 1)); echo "ok   $*"; }
fail() { CHECKS=$((CHECKS + 1)); FAILED=$((FAILED + 1)); echo "FAIL $*"; }

T=$(mktemp -d) || exit 1
umask 022
trap 'chmod -R u+rwx "$T" 2>/dev/null; rm -rf "$T"' EXIT

SHELLS=("sh")
command -v dash >/dev/null && SHELLS+=("dash")
command -v busybox >/dev/null && busybox sh -c 'exit 0' 2>/dev/null && SHELLS+=("busybox sh")
SHELLS+=("bash --posix")

for base in intel rtx; do
  if ! node "$PLUGIN_DIR/tests/env-file-text.js" "$base" >"$T/env-$base"; then
    echo "FAIL could not generate the $base text"
    exit 1
  fi
  if ! grep -qF '/sys/class/drm/card*' "$T/env-$base"; then
    echo "FAIL the $base text does not scan /sys/class/drm/card*"
    exit 1
  fi
done

# card <case> <name> <vendor|"unreadable"|"dir"|"none">
card() {
  local dir=$T/drm-$1/$2
  mkdir -p "$dir/device"
  case $3 in
    none) ;;
    dir) mkdir -p "$dir/device/vendor" ;;
    unreadable)
      printf '0x8086\n' >"$dir/device/vendor"
      chmod 000 "$dir/device/vendor"
      ;;
    *) printf '%s\n' "$3" >"$dir/device/vendor" ;;
  esac
}

mkdir -p "$T/drm-empty"
card both card0 0x8086
card both card1 0x10de
card swapped card0 0x10de
card swapped card1 0x8086
card nvidia card1 0x10de
card nvidia card1-eDP-2 none
card intel card0 0x8086
card connectors card0 0x8086
card connectors card1 0x10de
card connectors card0-eDP-1 0x10de
card connectors card1-DP-1 0x8086
card connectoronly card1 0x10de
card connectoronly card1-eDP-1 0x8086
card unreadable card0 unreadable
card unreadable card1 0x10de
card vendordir card0 dir
card vendordir card1 0x10de
card twointel card0 0x8086
card twointel card1 0x10de
card twointel card2 0x8086
card other card0 0x1002
card other card1 0x10de

# The sourcing shell: uwsm's source_file does `. "$1"` inside a function,
# with IFS=":" at that point. Results go to fd 3; stdout and stderr must stay
# empty. Single quotes on purpose: the sourcing shell expands it.
# shellcheck disable=SC2016
HARNESS='
IFS=:
src() { . "$1"; }
src "$1"
status=$?
IFS=" "
left=$(set | grep "^msi_mux_" || true)
printf "status=%s\n" "$status" >&3
printf "aq=%s\n" "${AQ_DRM_DEVICES-<unset>}" >&3
printf "left=%s\n" "$left" >&3
'

# check <case> <base> <expected AQ_DRM_DEVICES or <unset>> [shell...]
check() {
  local case=$1 base=$2 want=$3 file sh res out err
  file=$T/env-$base-$case
  sed "s|/sys/class/drm|$T/drm-$case|g" "$T/env-$base" >"$file"
  for sh in "${SHELLS[@]}"; do
    for mode in "" "set -u;"; do
      res=$T/res out=$T/out err=$T/err
      # shellcheck disable=SC2086
      env -u AQ_DRM_DEVICES $sh -c "$mode$HARNESS" harness "$file" 3>"$res" >"$out" 2>"$err"
      local label="$case, $base base, $sh${mode:+ (set -u)}"
      if [[ -s $out || -s $err ]]; then
        fail "$label: printed something: $(cat "$out" "$err" | tr '\n' '|')"
        continue
      fi
      if [[ $(sed -n 's/^status=//p' "$res") != 0 ]]; then
        fail "$label: sourcing status $(sed -n 's/^status=//p' "$res")"
        continue
      fi
      if [[ -n $(sed -n 's/^left=//p' "$res") ]]; then
        fail "$label: variables left behind: $(sed -n 's/^left=//p' "$res")"
        continue
      fi
      local got
      got=$(sed -n 's/^aq=//p' "$res")
      if [[ $got == "$want" ]]; then
        ok "$label: AQ_DRM_DEVICES=$got"
      else
        fail "$label: AQ_DRM_DEVICES=$got, want $want"
      fi
    done
  done
}

check both intel /dev/dri/card0:/dev/dri/card1
check both rtx /dev/dri/card1:/dev/dri/card0
check swapped intel /dev/dri/card1:/dev/dri/card0
check swapped rtx /dev/dri/card0:/dev/dri/card1
check nvidia intel "<unset>"
check nvidia rtx "<unset>"
check intel intel "<unset>"
check intel rtx "<unset>"
check empty intel "<unset>"
check empty rtx "<unset>"
check missing intel "<unset>"
check missing rtx "<unset>"
check connectors intel /dev/dri/card0:/dev/dri/card1
check connectors rtx /dev/dri/card1:/dev/dri/card0
check connectoronly rtx "<unset>"
check twointel intel /dev/dri/card0:/dev/dri/card1
check other rtx "<unset>"
check vendordir rtx "<unset>"
if [[ $(id -u) -ne 0 ]]; then
  check unreadable rtx "<unset>"
  check unreadable intel "<unset>"
else
  echo "skip the unreadable vendor case (root reads a mode-000 file)"
fi

# An AQ_DRM_DEVICES set before is left as it was when nothing is exported.
sed "s|/sys/class/drm|$T/drm-nvidia|g" "$T/env-rtx" >"$T/env-keep"
kept=$(AQ_DRM_DEVICES=/dev/dri/card9 sh -c '. "$1"; printf %s "$AQ_DRM_DEVICES"' keep "$T/env-keep" 2>&1)
if [[ $kept == /dev/dri/card9 ]]; then ok "an AQ_DRM_DEVICES set earlier is untouched when one GPU is present"; else fail "earlier AQ_DRM_DEVICES became: $kept"; fi

# The text itself.
for base in intel rtx; do
  if sh -n "$T/env-$base" 2>"$T/err"; then ok "sh -n: the $base text parses"; else fail "sh -n ($base): $(cat "$T/err")"; fi
  if command -v dash >/dev/null; then
    if dash -n "$T/env-$base" 2>"$T/err"; then ok "dash -n: the $base text parses"; else fail "dash -n ($base): $(cat "$T/err")"; fi
  else
    echo "skip dash -n (dash not installed)"
  fi
  if grep -qE '(^|[^_[:alnum:]])(exit|return)([^_[:alnum:]]|$)|set -e|^[[:space:]]*(echo|printf)' "$T/env-$base"; then
    fail "the $base text has an exit, return, set -e or a print"
  else
    ok "the $base text has no exit, return, set -e or print"
  fi
done

SC=${SHELLCHECK:-}
if [[ -z $SC ]] && command -v shellcheck >/dev/null && shellcheck --version >/dev/null 2>&1; then SC=shellcheck; fi
if [[ -n $SC ]]; then
  for base in intel rtx; do
    if out=$("$SC" -s sh -f gcc "$T/env-$base" 2>&1); then
      ok "shellcheck -s sh: the $base text is clean"
    else
      fail "shellcheck -s sh ($base): $out"
    fi
  done
else
  echo "skip shellcheck -s sh (no working shellcheck; run through tests/run.sh, which finds one)"
fi

# --- the plugin's own read and write (Model.envReadArgv / envWriteArgv), run
# as the widget runs them, against a temporary HOME.

H=$T/home
F=$H/.config/uwsm/env.d/90-msi-mux-gpu
helper() { node "$PLUGIN_DIR/tests/env-file-text.js" "$@"; }
argv_of() { mapfile -d '' -t ARGV < <(helper "$@"); }

# read_choice: runs the read (bounded by `timeout`, so a blocking read fails
# the case instead of hanging the suite) and parses its output.
read_choice() {
  argv_of --read-argv "$H"
  timeout 5 "${ARGV[@]}" 2>/dev/null | helper --parse-read
}

mkdir -p "$H"
choice=$(read_choice)
if [[ $choice == auto ]]; then ok "read: no file is Auto"; else fail "read: no file gave '$choice'"; fi

argv_of --write-argv "$H" intel
if "${ARGV[@]}" && cmp -s "$F" "$T/env-intel"; then ok "write: env.d created, the Intel text written exactly"; else fail "write: Intel"; fi
left=$(find "${F%/*}" -mindepth 1 -printf '%f ')
if [[ $left == "90-msi-mux-gpu " ]]; then ok "write: no temporary file left"; else fail "write left: $left"; fi
choice=$(read_choice)
if [[ $choice == intel ]]; then ok "read: the plugin's Intel file is Intel"; else fail "read: Intel file gave '$choice'"; fi

# A symbolic link at the path: read as modified, replaced (not followed) by a
# write.
printf 'keep\n' >"$T/target"
rm -f "$F"
ln -s "$T/target" "$F"
choice=$(read_choice)
if [[ $choice == modified ]]; then ok "read: a symbolic link is modified, not followed"; else fail "read: symlink gave '$choice'"; fi
argv_of --write-argv "$H" rtx
"${ARGV[@]}"
if [[ ! -L $F && $(cat "$T/target") == keep ]] && cmp -s "$F" "$T/env-rtx"; then
  ok "write: a symbolic link is replaced by the file; its target is untouched"
else
  fail "write over a symbolic link"
fi

# A symbolic link to a directory: the rename never moves into it; the link
# is replaced, and nothing is written in the directory it points to.
rm -f "$F"
mkdir "$T/pointed"
ln -s "$T/pointed" "$F"
argv_of --write-argv "$H" intel
"${ARGV[@]}" 2>/dev/null
if [[ -z $(find "$T/pointed" -mindepth 1 -print -quit) && ! -L $F ]] && cmp -s "$F" "$T/env-intel"; then
  ok "write: a symbolic link to a directory is replaced; nothing is written in that directory"
else
  fail "write over a symbolic link to a directory: $(find "$T/pointed" -mindepth 1 -printf '%f ')"
fi
left=$(find "${F%/*}" -mindepth 1 -printf '%f ')
if [[ $left == "90-msi-mux-gpu " ]]; then ok "write over a link to a directory: no temporary file left"; else fail "link to a directory left: $left"; fi

# A directory at the path: the write fails, nothing is moved into it, and no
# temporary file is left; the removal fails too and leaves it (never
# recursive).
rm -f "$F"
mkdir "$F"
argv_of --write-argv "$H" rtx
if "${ARGV[@]}" 2>/dev/null; then fail "write: a directory at the path was reported written"; else ok "write: a directory at the path fails"; fi
left=$(find "${F%/*}" -mindepth 1 -printf '%P ')
if [[ $left == "90-msi-mux-gpu " ]]; then ok "write into a directory: nothing moved into it, no temporary file left"; else fail "write into a directory left: $left"; fi
printf 'keep\n' >"$F/inside"
argv_of --remove-argv "$H"
if "${ARGV[@]}" 2>/dev/null; then fail "remove: a directory at the path was reported removed"; else ok "remove: a directory at the path fails"; fi
if [[ -d $F && $(cat "$F/inside") == keep ]]; then ok "remove: the directory and its content are left in place"; else fail "remove: the directory was removed or emptied"; fi
rm -rf "$F"

# The rename fails (an mv that always fails, first on PATH): an error, and the
# staged file and its staging folder are removed.
mkdir -p "$T/failmv"
printf '#!/bin/sh\nexit 1\n' >"$T/failmv/mv"
chmod 755 "$T/failmv/mv"
argv_of --write-argv "$H" intel
if PATH="$T/failmv:$PATH" "${ARGV[@]}"; then fail "write: a failing mv was reported written"; else ok "write: a failing rename fails the write"; fi
left=$(find "${F%/*}" -mindepth 1 -printf '%f ')
if [[ -z $left ]]; then ok "write: a failing rename leaves no temporary file"; else fail "failing rename left: $left"; fi

# Auto removes the file, a leftover temporary file and the previous build's
# temporary name, and nothing else in env.d.
argv_of --write-argv "$H" intel
"${ARGV[@]}"
printf 'x\n' >"${F%/*}/.90-msi-mux-gpu.tmp"
printf 'x\n' >"${F%/*}/90-msi-mux-gpu.new"
printf 'x\n' >"${F%/*}/90-other"
argv_of --remove-argv "$H"
if "${ARGV[@]}"; then ok "remove: succeeds"; else fail "remove failed"; fi
left=$(find "${F%/*}" -mindepth 1 -printf '%f ')
if [[ $left == "90-other " ]]; then ok "remove: the file and both temporary names are gone; other files stay"; else fail "remove left: $left"; fi
rm -f "${F%/*}/90-other"

# A write removes the previous build's temporary name too (uwsm would source
# it): a regular file there is gone; a symbolic link there is removed, never
# followed; a directory there is left in place and the write still succeeds.
N=${F%/*}/90-msi-mux-gpu.new
printf 'x\n' >"$N"
argv_of --write-argv "$H" rtx
if "${ARGV[@]}" && cmp -s "$F" "$T/env-rtx" && [[ ! -e $N && ! -L $N ]]; then
  ok "write: a stale 90-msi-mux-gpu.new is removed"
else
  fail "write with a stale .new: $(find "${F%/*}" -mindepth 1 -printf '%f ')"
fi
printf 'keep\n' >"$T/new-target"
ln -s "$T/new-target" "$N"
argv_of --write-argv "$H" intel
if "${ARGV[@]}" && cmp -s "$F" "$T/env-intel" && [[ ! -e $N && ! -L $N && $(cat "$T/new-target") == keep ]]; then
  ok "write: a .new symbolic link is removed; its target is untouched"
else
  fail "write with a .new symbolic link: $(find "${F%/*}" -mindepth 1 -printf '%f ')"
fi
mkdir "$T/new-pointed"
printf 'keep\n' >"$T/new-pointed/inside"
ln -s "$T/new-pointed" "$N"
argv_of --write-argv "$H" rtx
if "${ARGV[@]}" && [[ ! -L $N && $(find "$T/new-pointed" -mindepth 1 -printf '%f ') == "inside " && $(cat "$T/new-pointed/inside") == keep ]]; then
  ok "write: a .new link to a directory is removed; nothing in that directory is touched"
else
  fail "write with a .new link to a directory: $(find "$T/new-pointed" -mindepth 1 -printf '%f ')"
fi
mkdir "$N"
printf 'keep\n' >"$N/inside"
argv_of --write-argv "$H" intel
if "${ARGV[@]}" 2>/dev/null && cmp -s "$F" "$T/env-intel"; then
  ok "write: a .new directory does not stop the write"
else
  fail "write with a .new directory failed"
fi
if [[ -d $N && $(cat "$N/inside") == keep ]]; then
  ok "write: a .new directory and its content are left in place"
else
  fail "write: the .new directory was removed or emptied"
fi
rm -rf "$N"
rm -f "$F"

# --- the folders the write goes into must be private (another account able
# to write there could plant a symbolic link at the name about to be
# written). Each case has its own HOME; write_in runs the write there and
# leaves its exit status in RC.
write_in() {
  local home=$1 base=$2
  argv_of --write-argv "$home" "$base"
  RC=0
  "${ARGV[@]}" 2>/dev/null || RC=$?
}
mode_of() { stat -c %a -- "$1"; }
tree_of() { find "$1" -mindepth 1 -printf '%P ' 2>/dev/null; }

# Created when missing, mode 755 whatever the caller's umask; the file is
# 0644, and nothing but it is left in env.d.
for um in 077 000 022; do
  HM=$T/home-umask-$um
  mkdir "$HM"
  (umask "$um" && write_in "$HM" intel && exit "$RC")
  RC=$?
  E=$HM/.config/uwsm/env.d
  if ((RC == 0)) && [[ $(mode_of "$HM/.config/uwsm") == 755 && $(mode_of "$E") == 755 ]]; then
    ok "write under umask $um: ~/.config/uwsm and env.d created, mode 755"
  else
    fail "write under umask $um: status $RC, uwsm $(mode_of "$HM/.config/uwsm" 2>&1), env.d $(mode_of "$E" 2>&1)"
  fi
  if cmp -s "$E/90-msi-mux-gpu" "$T/env-intel" && [[ $(mode_of "$E/90-msi-mux-gpu") == 644 && $(tree_of "$E") == "90-msi-mux-gpu " ]]; then
    ok "write under umask $um: the file is mode 0644, nothing else left in env.d"
  else
    fail "write under umask $um: file mode $(mode_of "$E/90-msi-mux-gpu" 2>&1), env.d holds: $(tree_of "$E")"
  fi
  # Again, over the existing file, still under that umask.
  (umask "$um" && write_in "$HM" rtx && exit "$RC")
  RC=$?
  if ((RC == 0)) && cmp -s "$E/90-msi-mux-gpu" "$T/env-rtx" && [[ $(mode_of "$E/90-msi-mux-gpu") == 644 && $(tree_of "$E") == "90-msi-mux-gpu " ]]; then
    ok "rewrite under umask $um: mode 0644, nothing else left"
  else
    fail "rewrite under umask $um: status $RC, mode $(mode_of "$E/90-msi-mux-gpu" 2>&1), env.d holds: $(tree_of "$E")"
  fi
done

# refused <label> <home> <want status> <dir that must stay as it was>...:
# the write exits with the refusal code and writes nothing anywhere.
refused() {
  local label=$1 home=$2 want=$3 before after
  shift 3
  before=$(for d in "$home" "$@"; do find "$d" -printf '%P %y %m\n'; done | sort)
  write_in "$home" intel
  after=$(for d in "$home" "$@"; do find "$d" -printf '%P %y %m\n'; done | sort)
  if ((RC == want)) && [[ $before == "$after" ]]; then
    ok "write refused ($label): status $want, nothing written"
  else
    fail "write ($label): status $RC, want $want; changed: $(diff <(echo "$before") <(echo "$after") | tr '\n' '|')"
  fi
}

# env.d a symbolic link (to a folder of yours): 21, nothing in its target.
HM=$T/home-envd-link
mkdir -p "$HM/.config/uwsm" "$T/envd-target"
ln -s "$T/envd-target" "$HM/.config/uwsm/env.d"
refused "env.d a symbolic link" "$HM" 21 "$T/envd-target"
if [[ -z $(tree_of "$T/envd-target") ]]; then ok "env.d a symbolic link: its target is still empty"; else fail "env.d link target holds: $(tree_of "$T/envd-target")"; fi
# A dangling one: still 21, and it is not created through.
HM=$T/home-envd-dangling
mkdir -p "$HM/.config/uwsm"
ln -s "$T/envd-nowhere" "$HM/.config/uwsm/env.d"
refused "env.d a dangling symbolic link" "$HM" 21
if [[ ! -e $T/envd-nowhere ]]; then ok "env.d a dangling symbolic link: nothing created at its target"; else fail "a dangling env.d link was created through"; fi

# ~/.config/uwsm a symbolic link: 11, nothing in its target (env.d not
# created there either).
HM=$T/home-uwsm-link
mkdir -p "$HM/.config" "$T/uwsm-target"
ln -s "$T/uwsm-target" "$HM/.config/uwsm"
refused "uwsm folder a symbolic link" "$HM" 11 "$T/uwsm-target"
if [[ -z $(tree_of "$T/uwsm-target") ]]; then ok "uwsm a symbolic link: its target is still empty"; else fail "uwsm link target holds: $(tree_of "$T/uwsm-target")"; fi
# A dangling one: still 11, and it is not created through.
HM=$T/home-uwsm-dangling
mkdir -p "$HM/.config"
ln -s "$T/uwsm-nowhere" "$HM/.config/uwsm"
refused "uwsm folder a dangling symbolic link" "$HM" 11
if [[ ! -e $T/uwsm-nowhere ]]; then ok "uwsm a dangling symbolic link: nothing created at its target"; else fail "a dangling uwsm link was created through"; fi

# Not a folder: 22 for env.d, 12 for ~/.config/uwsm; the file is untouched.
HM=$T/home-envd-file
mkdir -p "$HM/.config/uwsm"
printf 'keep\n' >"$HM/.config/uwsm/env.d"
refused "env.d a regular file" "$HM" 22
if [[ $(cat "$HM/.config/uwsm/env.d") == keep ]]; then ok "env.d a regular file: left as it was"; else fail "env.d a regular file was changed"; fi
HM=$T/home-uwsm-file
mkdir -p "$HM/.config"
printf 'keep\n' >"$HM/.config/uwsm"
refused "uwsm folder a regular file" "$HM" 12

# Writable by group or others: 24 for env.d, 14 for ~/.config/uwsm.
for m in 775 757 777; do
  HM=$T/home-envd-$m
  mkdir -p "$HM/.config/uwsm/env.d"
  chmod "$m" "$HM/.config/uwsm/env.d"
  refused "env.d mode $m" "$HM" 24
  HM=$T/home-uwsm-$m
  mkdir -p "$HM/.config/uwsm/env.d"
  chmod "$m" "$HM/.config/uwsm"
  refused "uwsm folder mode $m" "$HM" 14
done
# A sticky, other-writable env.d (as /tmp is) is refused too.
HM=$T/home-envd-sticky
mkdir -p "$HM/.config/uwsm/env.d"
chmod 1777 "$HM/.config/uwsm/env.d"
refused "env.d mode 1777" "$HM" 24
# A group-writable ~/.config/uwsm is refused before env.d is created in it.
HM=$T/home-uwsm-noenvd
mkdir -p "$HM/.config/uwsm"
chmod 775 "$HM/.config/uwsm"
refused "uwsm folder mode 775, env.d missing" "$HM" 14
# "Not owned by you" (13 for ~/.config/uwsm, 23 for env.d) needs a folder
# owned by another account, which only root can make: not produced here.
# Model.envWriteErrorText's wording for 13 and 23 is in tests/model-test.js.

# The removal (Auto) runs the same folder checks before its rm, with the
# same codes, and removes nothing anywhere when one refuses.
remove_refused() {
  local label=$1 home=$2 want=$3 before after
  shift 3
  before=$(for d in "$home" "$@"; do find "$d" -printf '%P %y %m\n'; done | sort)
  argv_of --remove-argv "$home"
  RC=0
  "${ARGV[@]}" 2>/dev/null || RC=$?
  after=$(for d in "$home" "$@"; do find "$d" -printf '%P %y %m\n'; done | sort)
  if ((RC == want)) && [[ $before == "$after" ]]; then
    ok "remove refused ($label): status $want, nothing removed"
  else
    fail "remove ($label): status $RC, want $want; changed: $(diff <(echo "$before") <(echo "$after") | tr '\n' '|')"
  fi
}
# env.d a symbolic link to a folder holding a file of that name: 21, and the
# file at the link's target stays.
HM=$T/rm-envd-link
mkdir -p "$HM/.config/uwsm" "$T/rm-envd-target"
printf 'PRECIOUS\n' >"$T/rm-envd-target/90-msi-mux-gpu"
printf 'x\n' >"$T/rm-envd-target/90-msi-mux-gpu.new"
ln -s "$T/rm-envd-target" "$HM/.config/uwsm/env.d"
remove_refused "env.d a symbolic link" "$HM" 21 "$T/rm-envd-target"
if [[ $(cat "$T/rm-envd-target/90-msi-mux-gpu") == PRECIOUS && -e $T/rm-envd-target/90-msi-mux-gpu.new ]]; then
  ok "remove: env.d a symbolic link: the files at its target are untouched"
else
  fail "remove: a file at the env.d link's target was removed or changed"
fi
# ~/.config/uwsm a symbolic link: 11.
HM=$T/rm-uwsm-link
mkdir -p "$HM/.config" "$T/rm-uwsm-target/env.d"
printf 'PRECIOUS\n' >"$T/rm-uwsm-target/env.d/90-msi-mux-gpu"
ln -s "$T/rm-uwsm-target" "$HM/.config/uwsm"
remove_refused "uwsm folder a symbolic link" "$HM" 11 "$T/rm-uwsm-target"
# Writable by group or others: 24 for env.d, 14 for ~/.config/uwsm; the file stays.
for m in 775 757; do
  HM=$T/rm-envd-$m
  mkdir -p "$HM/.config/uwsm/env.d"
  printf 'keep\n' >"$HM/.config/uwsm/env.d/90-msi-mux-gpu"
  chmod "$m" "$HM/.config/uwsm/env.d"
  remove_refused "env.d mode $m" "$HM" 24
  HM=$T/rm-uwsm-$m
  mkdir -p "$HM/.config/uwsm/env.d"
  printf 'keep\n' >"$HM/.config/uwsm/env.d/90-msi-mux-gpu"
  chmod "$m" "$HM/.config/uwsm"
  remove_refused "uwsm folder mode $m" "$HM" 14
done
# env.d not a folder: 22, left as it was.
HM=$T/rm-envd-file
mkdir -p "$HM/.config/uwsm"
printf 'keep\n' >"$HM/.config/uwsm/env.d"
remove_refused "env.d a regular file" "$HM" 22
# Missing folders: nothing to remove, success, and nothing created.
for missing in uwsm env.d; do
  HM=$T/rm-missing-$missing
  mkdir -p "$HM/.config"
  [[ $missing == env.d ]] && mkdir "$HM/.config/uwsm"
  before=$(find "$HM" -printf '%P %y %m\n' | sort)
  argv_of --remove-argv "$HM"
  RC=0
  "${ARGV[@]}" 2>/dev/null || RC=$?
  after=$(find "$HM" -printf '%P %y %m\n' | sort)
  if ((RC == 0)) && [[ $before == "$after" ]]; then
    ok "remove with $missing missing: success, nothing created"
  else
    fail "remove with $missing missing: status $RC; changed: $(diff <(echo "$before") <(echo "$after") | tr '\n' '|')"
  fi
done
# A private env.d: removed, other files kept.
HM=$T/rm-private
mkdir -p "$HM/.config/uwsm/env.d"
printf 'x\n' >"$HM/.config/uwsm/env.d/90-msi-mux-gpu"
printf 'x\n' >"$HM/.config/uwsm/env.d/90-other"
argv_of --remove-argv "$HM"
RC=0
"${ARGV[@]}" 2>/dev/null || RC=$?
if ((RC == 0)) && [[ $(tree_of "$HM/.config/uwsm/env.d") == "90-other " ]]; then
  ok "remove in a private env.d: the file is gone, other files stay"
else
  fail "remove in a private env.d: status $RC, left: $(tree_of "$HM/.config/uwsm/env.d")"
fi
# A read-only (but private) env.d: rm fails, exit 1 (the generic "Could not remove").
HM=$T/rm-readonly
mkdir -p "$HM/.config/uwsm/env.d"
printf 'x\n' >"$HM/.config/uwsm/env.d/90-msi-mux-gpu"
chmod 555 "$HM/.config/uwsm/env.d"
argv_of --remove-argv "$HM"
RC=0
"${ARGV[@]}" 2>/dev/null || RC=$?
chmod 755 "$HM/.config/uwsm/env.d"
if ((RC == 1)) && [[ -e $HM/.config/uwsm/env.d/90-msi-mux-gpu ]]; then
  ok "remove in a read-only env.d: fails with 1, the generic failure"
else
  fail "remove in a read-only env.d: status $RC"
fi

# A write that fails part way (the file size limit: the text is cut at 1 KiB
# and the writing subshell is killed by SIGXFSZ): it fails, and no staging
# folder, staged file or target is left.
HM=$T/home-fsize
mkdir "$HM"
(ulimit -f 1 && write_in "$HM" intel && exit "$RC")
RC=$?
E=$HM/.config/uwsm/env.d
if ((RC != 0)) && [[ -d $E && -z $(tree_of "$E") ]]; then
  ok "a write cut part way fails; no staging folder, staged file or target left"
else
  fail "a write cut part way: status $RC, env.d holds: $(tree_of "$E")"
fi
# Over an existing file: that file stays as it was.
write_in "$HM" rtx
(ulimit -f 1 && write_in "$HM" intel && exit "$RC")
RC=$?
if ((RC != 0)) && cmp -s "$E/90-msi-mux-gpu" "$T/env-rtx" && [[ $(tree_of "$E") == "90-msi-mux-gpu " ]]; then
  ok "a write cut part way leaves the existing file as it was, and nothing else"
else
  fail "a write cut part way over a file: status $RC, env.d holds: $(tree_of "$E")"
fi
# The staging folder cannot be made (env.d read-only): it fails, nothing left.
HM=$T/home-readonly
mkdir -p "$HM/.config/uwsm/env.d"
chmod 555 "$HM/.config/uwsm/env.d"
refused "env.d read-only (not a refusal)" "$HM" 1

# A write removes both fixed temporary names of earlier builds: a file
# .90-msi-mux-gpu.tmp and a file 90-msi-mux-gpu.new are gone; a symbolic
# link .90-msi-mux-gpu.tmp is removed, not followed.
HM=$T/home-oldtemp
E=$HM/.config/uwsm/env.d
mkdir -p "$E"
printf 'x\n' >"$E/.90-msi-mux-gpu.tmp"
printf 'x\n' >"$E/90-msi-mux-gpu.new"
write_in "$HM" intel
if ((RC == 0)) && cmp -s "$E/90-msi-mux-gpu" "$T/env-intel" && [[ $(tree_of "$E") == "90-msi-mux-gpu " ]]; then
  ok "write: the old fixed temporary names .90-msi-mux-gpu.tmp and 90-msi-mux-gpu.new are removed"
else
  fail "write with old temporary names: status $RC, env.d holds: $(tree_of "$E")"
fi
printf 'keep\n' >"$T/tmp-target"
ln -s "$T/tmp-target" "$E/.90-msi-mux-gpu.tmp"
write_in "$HM" rtx
if ((RC == 0)) && [[ $(tree_of "$E") == "90-msi-mux-gpu " && $(cat "$T/tmp-target") == keep ]]; then
  ok "write: a .90-msi-mux-gpu.tmp symbolic link is removed; its target is untouched"
else
  fail "write with a .tmp symbolic link: status $RC, env.d holds: $(tree_of "$E")"
fi

# The same script under every POSIX shell present (as /bin/sh may be dash or
# busybox): a write, then a refusal. The argv is `timeout -k 1 3 sh -c ...`:
# the shell replaces its "sh".
for sh in "${SHELLS[@]}"; do
  HM=$T/home-shell-${sh// /-}
  mkdir "$HM"
  argv_of --write-argv "$HM" rtx
  if [[ "${ARGV[*]:0:5}" != "timeout -k 1 3 sh" ]]; then fail "$sh: the write's argv is not timeout -k 1 3 sh: ${ARGV[*]:0:5}"; continue; fi
  ARGV=("${ARGV[@]:4}")
  RC=0
  # shellcheck disable=SC2086
  $sh "${ARGV[@]:1}" 2>"$T/err" || RC=$?
  E=$HM/.config/uwsm/env.d
  if ((RC == 0)) && [[ ! -s $T/err ]] && cmp -s "$E/90-msi-mux-gpu" "$T/env-rtx" && [[ $(tree_of "$E") == "90-msi-mux-gpu " ]]; then
    ok "$sh: the write succeeds, quietly, leaving only the file"
  else
    fail "$sh: write status $RC, stderr $(tr '\n' '|' <"$T/err"), env.d holds: $(tree_of "$E")"
  fi
  chmod 775 "$E"
  RC=0
  # shellcheck disable=SC2086
  $sh "${ARGV[@]:1}" 2>/dev/null || RC=$?
  if ((RC == 24)) && cmp -s "$E/90-msi-mux-gpu" "$T/env-rtx"; then ok "$sh: a group-writable env.d is refused (24)"; else fail "$sh: group-writable env.d gave $RC"; fi
done

# A FIFO (a read would block) and a directory: modified, without reading.
rm -f "$F"
mkfifo "$F"
choice=$(read_choice)
if [[ $choice == modified ]]; then ok "read: a FIFO is modified, and the read does not block"; else fail "read: FIFO gave '$choice'"; fi
rm -f "$F"
mkdir "$F"
choice=$(read_choice)
if [[ $choice == modified ]]; then ok "read: a directory is modified"; else fail "read: directory gave '$choice'"; fi
rmdir "$F"

# A huge file: at most 64 KiB + 1 byte is read, and it is modified.
head -c 5000000 /dev/zero | tr '\0' 'x' >"$F"
argv_of --read-argv "$H"
bytes=$(timeout 5 "${ARGV[@]}" | wc -c)
if ((bytes == 5 + 65537)); then ok "read: a 5 MB file is read up to 64 KiB + 1 byte"; else fail "read: a 5 MB file gave $bytes bytes"; fi
choice=$(read_choice)
if [[ $choice == modified ]]; then ok "read: an oversized file is modified"; else fail "read: oversized gave '$choice'"; fi
rm -f "$F"

echo "$((CHECKS - FAILED))/$CHECKS passed"
((FAILED == 0))

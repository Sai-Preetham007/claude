#!/bin/sh
# Usage: progress.sh <current> <total> "<label>"
# Optional: export PROGRESS_START=$(date +%s) once at job start to get elapsed + ETA.
# Prints e.g.:  ⏳ [▓▓▓▓░░░░░░] 40% · step 2/5 · label · 2m 10s elapsed · ~3m 15s left
cur=${1:?current step}; tot=${2:?total steps}; label=${3:-}
[ "$tot" -gt 0 ] 2>/dev/null || { echo "progress.sh: total must be > 0" >&2; exit 1; }
[ "$cur" -gt "$tot" ] && cur=$tot

fmt_dur() {
  s=$1
  if [ "$s" -lt 60 ]; then printf '%ss' "$s"
  elif [ "$s" -lt 3600 ]; then printf '%sm %02ds' $((s / 60)) $((s % 60))
  else printf '%sh %sm' $((s / 3600)) $((s % 3600 / 60)); fi
}

pct=$((cur * 100 / tot)); filled=$((cur * 10 / tot)); empty=$((10 - filled))
bar=""; i=0
while [ $i -lt $filled ]; do bar="${bar}▓"; i=$((i + 1)); done
i=0
while [ $i -lt $empty ]; do bar="${bar}░"; i=$((i + 1)); done

timing=""
if [ -n "${PROGRESS_START:-}" ] && [ "$PROGRESS_START" -gt 0 ] 2>/dev/null; then
  elapsed=$(( $(date +%s) - PROGRESS_START )); [ "$elapsed" -lt 0 ] && elapsed=0
  if [ "$cur" -eq "$tot" ]; then
    timing=" · took $(fmt_dur "$elapsed")"
  elif [ "$cur" -gt 0 ]; then
    left=$(( elapsed * (tot - cur) / cur ))
    timing=" · $(fmt_dur "$elapsed") elapsed · ~$(fmt_dur "$left") left"
  else
    timing=" · $(fmt_dur "$elapsed") elapsed"
  fi
fi

if [ "$cur" -eq "$tot" ]; then
  printf '✅ DONE [%s] 100%% · step %s/%s · %s%s\n' "$bar" "$cur" "$tot" "$label" "$timing"
else
  printf '⏳ [%s] %s%% · step %s/%s · %s%s\n' "$bar" "$pct" "$cur" "$tot" "$label" "$timing"
fi

#!/usr/bin/env bash
# Inject a reproducible, harmless load into the machine the stack runs on, so
# you can ask ai-sre about it and watch it measure the effect.
#
#   scripts/demo.sh cpu-start | cpu-stop
#   scripts/demo.sh mem-start | mem-stop
#   scripts/demo.sh reset            # stop everything this script started
#
# Everything runs as throwaway containers named aiops-demo-*, which is the only
# thing this script ever stops. Nothing touches the ai-sre stack itself.
set -euo pipefail

MEM_MB="${DEMO_MEM_MB:-0}"   # 0 = about 60% of the Docker VM's memory

need_docker() { docker info >/dev/null 2>&1 || { echo "Docker is not running" >&2; exit 1; }; }

stop_prefix() {
  local ids
  ids=$(docker ps -q --filter "name=^aiops-demo-$1")
  [ -n "$ids" ] && docker stop $ids >/dev/null || true
  echo "stopped aiops-demo-$1*"
}

case "${1:-}" in
  cpu-start)
    need_docker
    n=$(docker info --format '{{.NCPU}}')
    for i in $(seq 1 "$n"); do
      docker run -d --rm --name "aiops-demo-cpu-$i" alpine sh -c 'while :; do :; done' >/dev/null
    done
    echo "burning $n CPUs. Wait ~45s, then ask: 'why is CPU high on this server?'"
    ;;
  cpu-stop) stop_prefix cpu ;;
  mem-start)
    need_docker
    mb="$MEM_MB"
    if [ "$mb" -eq 0 ]; then
      total=$(docker info --format '{{.MemTotal}}')
      mb=$(( total / 1024 / 1024 * 60 / 100 ))
    fi
    # A tmpfs file lives in RAM and is not reclaimable, so MemAvailable drops.
    docker run -d --rm --name aiops-demo-mem --tmpfs "/hold:size=$((mb + 64))m" alpine \
      sh -c "dd if=/dev/zero of=/hold/fill bs=1M count=${mb} 2>/dev/null; sleep 3600" >/dev/null
    echo "holding ~${mb} MB. Wait ~45s, then ask: 'is memory a problem on this server?'"
    ;;
  mem-stop) stop_prefix mem ;;
  reset) stop_prefix "" ;;
  *) sed -n 2,9p "$0"; exit 2 ;;
esac

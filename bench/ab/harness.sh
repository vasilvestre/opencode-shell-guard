#!/usr/bin/env bash
# Small wrapper for the model-driven shell-guard A/B benchmark.
# Usage: ./harness.sh [reps] [--model MODEL] [--tasks a,b] [--arms a,b]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
exec node "$HERE/run.mjs" "$@"

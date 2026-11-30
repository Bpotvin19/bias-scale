#!/bin/sh
set -eu
local_port=${OLLAMA_PORT:-11434}
local_bin=$(command -v ollama || true)
local_models=${OLLAMA_MODELS:-}
local_test_dir=.local-ollama-path
if [ -z "$local_bin" ] && [ -x /Applications/Ollama.app/Contents/Resources/ollama ]; then
  local_bin=/Applications/Ollama.app/Contents/Resources/ollama
fi
if [ -z "$local_bin" ] && [ -r "$local_test_dir" ] &&
   ! curl -fsS --max-time 2 "http://127.0.0.1:$local_port/api/tags" >/dev/null 2>&1; then
  IFS= read -r local_dir < "$local_test_dir"
  case "$local_dir" in
    /private/tmp/bias-ollama.*)
      if [ -x "$local_dir/ollama" ] && [ -d "$local_dir/models" ]; then
        local_bin="$local_dir/ollama"
        local_models="$local_dir/models"
        local_port=${OLLAMA_PORT:-11435}
      fi ;;
  esac
fi
if ! curl -fsS --max-time 2 "http://127.0.0.1:$local_port/api/tags" >/dev/null 2>&1; then
  if [ -z "$local_bin" ]; then
    echo "Install Ollama for Mac from https://ollama.com/download/mac, then run npm run local again." >&2
    exit 1
  fi
  if [ -n "$local_models" ]; then export OLLAMA_MODELS="$local_models"; fi
  OLLAMA_NO_CLOUD=1 OLLAMA_HOST="127.0.0.1:$local_port" "$local_bin" serve &
  local_pid=$!
  trap 'kill "$local_pid" 2>/dev/null || true' EXIT
  attempts=0
  until curl -fsS --max-time 2 "http://127.0.0.1:$local_port/api/tags" >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 15 ]; then echo "Ollama did not start on port $local_port." >&2; exit 1; fi
    sleep 1
  done
fi
if curl -fsS --max-time 5 http://127.0.0.1:3002 | grep -q '<title>Bias Scale</title>'; then
  echo "Bias Scale is already running at http://127.0.0.1:3002"
  exit 0
fi
OLLAMA_PORT="$local_port" npm run dev

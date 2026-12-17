#!/usr/bin/env bash
# Install Ollama for Mahorabot without root, then pull the chat model the bot uses.
# After cloning: ./setup-ollama.sh
# Then reload the extension and refresh the Krillion tab.

set -euo pipefail

OLLAMA_VERSION="v0.40.23"
OLLAMA_MODEL="qwen2.5:3b"
OLLAMA_URL="https://github.com/ollama/ollama/releases/download/${OLLAMA_VERSION}/ollama-linux-amd64.tar.zst"
LISTEN="127.0.0.1:11434"
PREFIX="${HOME}/.local"

if [[ "$(uname -s)" != "Linux" || "$(uname -m)" != "x86_64" ]]; then
  echo "This setup expects Linux x86_64." >&2
  exit 1
fi

if ! command -v curl >/dev/null || ! command -v tar >/dev/null || ! command -v zstd >/dev/null; then
  echo "Install curl, tar, and zstd, then run this again." >&2
  exit 1
fi

install_ollama() {
  if command -v ollama >/dev/null && ollama --version >/dev/null 2>&1; then
    return
  fi
  local archive="${HOME}/.cache/ollama-linux-amd64.tar.zst"
  mkdir -p "${HOME}/.cache" "${PREFIX}"
  curl -fL --retry 3 --retry-delay 2 -o "${archive}" "${OLLAMA_URL}"
  tar --zstd -xf "${archive}" -C "${PREFIX}"
  rm -f "${archive}"
  export PATH="${PREFIX}/bin:${PATH}"
}

write_service() {
  local unit_dir="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"
  local bin
  bin="$(command -v ollama)"
  mkdir -p "${unit_dir}"
  cat > "${unit_dir}/ollama.service" <<EOF
[Unit]
Description=Ollama
After=network-online.target

[Service]
ExecStart=${bin} serve
Restart=always
RestartSec=3
Environment=HOME=%h
Environment=OLLAMA_HOST=${LISTEN}
Environment=OLLAMA_KEEP_ALIVE=30m

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now ollama.service
  loginctl enable-linger "${USER}" 2>/dev/null || true
}

start_server() {
  if curl -sf "http://${LISTEN}/api/tags" >/dev/null; then
    return
  fi
  if systemctl --user show-environment >/dev/null 2>&1; then
    write_service
  else
    mkdir -p "${HOME}/.cache"
    OLLAMA_HOST="${LISTEN}" OLLAMA_KEEP_ALIVE=30m nohup ollama serve >"${HOME}/.cache/ollama.log" 2>&1 &
  fi
  local _try
  for _try in $(seq 1 30); do
    if curl -sf "http://${LISTEN}/api/tags" >/dev/null; then
      return
    fi
    sleep 1
  done
  echo "Ollama did not start on ${LISTEN}." >&2
  exit 1
}

install_ollama
start_server
OLLAMA_HOST="http://${LISTEN}" ollama pull "${OLLAMA_MODEL}"

if ! OLLAMA_HOST="http://${LISTEN}" ollama list | grep -q "${OLLAMA_MODEL}"; then
  echo "Ollama is up, but ${OLLAMA_MODEL} is not installed." >&2
  exit 1
fi

echo "Ollama is listening on http://${LISTEN} with ${OLLAMA_MODEL}."

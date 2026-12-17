#!/usr/bin/env bash
# Install Strata and start the local "strata" model on http://127.0.0.1:8080.
# After cloning: ./setup-strata.sh
# Needs a supported GPU and its driver. Then reload the extension and refresh the Krillion tab.

set -euo pipefail

if [[ "$(uname -s)" != "Linux" && "$(uname -s)" != "Darwin" ]]; then
  echo "On Windows, run the installer from https://github.com/Niko1221/Strata/releases/latest/download/install.ps1" >&2
  exit 1
fi

export PATH="${HOME}/.local/bin:${PATH}"

if ! command -v strata >/dev/null; then
  installer="$(mktemp)"
  curl -fsSL --connect-timeout 15 --max-time 180 \
    "https://github.com/Niko1221/Strata/releases/latest/download/install.sh" -o "${installer}"
  sh "${installer}"
  rm -f "${installer}"
fi

if ! command -v strata >/dev/null; then
  echo "Strata installed, but strata is not on PATH. Open a new terminal and run this again." >&2
  exit 1
fi

echo "Checking whether qwen q2_0 fits this computer..."
strata launch --family qwen --model q2_0 --context 32k --plan --output json
strata launch --family qwen --model q2_0 --context 32k --yes --no-tui

curl -fsS "http://127.0.0.1:8080/health"
echo
curl -fsS "http://127.0.0.1:8080/v1/models"
echo
echo "Strata is listening on http://127.0.0.1:8080 with model strata."

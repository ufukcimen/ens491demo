#!/bin/sh
# Double-click this file on macOS to start the AI Delivery Platform.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install the LTS version from https://nodejs.org/en/download and try again."
  read -r _
  exit 1
fi
[ -d node_modules ] || npm install
npm start

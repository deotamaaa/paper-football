#!/bin/zsh
# Paper Football 5v5 — one-click launcher (macOS)
# Double-click run.sh, or run: ./run.sh
# Keep this Terminal window open while playing. Ctrl+C stops the server.

cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20+ is required: https://nodejs.org"
  read -r "?Press Enter to close..."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "Installing dependencies (first run only)..."
  npm install || { echo "npm install failed"; read -r "?Press Enter to close..."; exit 1; }
fi

echo "Starting Paper Football 5v5..."
echo "Board:  printed below by the server (or http://localhost:3000/)"
echo "Lobby:  http://localhost:3000/lobby"
echo "Stop with Ctrl+C."
(sleep 2; open http://localhost:3000/lobby >/dev/null 2>&1) &

exec npm start

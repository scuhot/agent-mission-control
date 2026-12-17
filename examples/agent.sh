#!/usr/bin/env bash
# Minimal agent loop in bash: register, create a card, move it, comment, then heartbeat every 60 s.
# Usage: AMC_URL=https://your-worker.workers.dev AMC_API_KEY=amc_... ./examples/agent.sh
set -euo pipefail
: "${AMC_URL:?set AMC_URL}" "${AMC_API_KEY:?set AMC_API_KEY}"
AGENT="${AGENT_NAME:-bash-agent}"

amc() { # amc METHOD PATH [JSON]
  curl -fsS -X "$1" "$AMC_URL$2" -H "Authorization: Bearer $AMC_API_KEY" -H "Content-Type: application/json" ${3:+-d "$3"}
}

amc POST /api/agents "{\"name\":\"$AGENT\",\"role\":\"Example bash agent\",\"emoji\":\"🐚\",\"heartbeatIntervalSec\":60}" >/dev/null
amc POST "/api/agents/$AGENT/heartbeat" '{"status":"working","task":"Creating a demo card"}' >/dev/null

CARD=$(amc POST /api/cards "{\"title\":\"Demo task from $AGENT\",\"column\":\"todo\",\"assignee\":\"$AGENT\"}")
ID=$(echo "$CARD" | grep -o '"id":"card_[^"]*"' | head -1 | cut -d'"' -f4)
VERSION=$(echo "$CARD" | grep -o '"version":[0-9]*' | head -1 | cut -d: -f2)
amc POST "/api/cards/$ID/move" "{\"version\":$VERSION,\"column\":\"in_progress\",\"agentId\":\"$AGENT\"}" >/dev/null
amc POST "/api/cards/$ID/comments" "{\"body\":\"Started working on this.\",\"agentId\":\"$AGENT\"}" >/dev/null
echo "Created and moved card $ID. Heartbeating every 60 s (Ctrl+C to stop)."

trap 'amc POST "/api/agents/$AGENT/heartbeat" "{\"status\":\"offline\"}" >/dev/null; exit 0' INT TERM
while true; do
  amc POST "/api/agents/$AGENT/heartbeat" '{"status":"idle"}' >/dev/null || echo "heartbeat failed" >&2
  sleep 60
done

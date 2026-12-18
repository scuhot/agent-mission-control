#!/usr/bin/env bash
# Talks to the MCP endpoint with plain curl, in both protocol styles.
#   AMC_URL=http://localhost:8787 AMC_API_KEY=amc_... bash examples/mcp.sh
set -euo pipefail

URL="${AMC_URL:-http://localhost:8787}/mcp"
KEY="${AMC_API_KEY:?Set AMC_API_KEY to an API key from API & Keys}"

rpc() { # rpc <extra curl args...>  (body on stdin)
	curl -sS -X POST "$URL" \
		-H "Authorization: Bearer $KEY" \
		-H "Content-Type: application/json" \
		-H "Accept: application/json, text/event-stream" \
		--data-binary @- "$@"
	echo
}

echo "== 2025-11-25 style: initialize, then tools/list"
rpc <<'JSON'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1.0.0"}}}
JSON
rpc -H "MCP-Protocol-Version: 2025-11-25" -o /dev/null -w "notifications/initialized -> HTTP %{http_code}\n" <<'JSON'
{"jsonrpc":"2.0","method":"notifications/initialized"}
JSON
rpc -H "MCP-Protocol-Version: 2025-11-25" <<'JSON'
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
JSON

echo "== 2026-07-28 style: no handshake, per-request _meta mirrored in headers"
META='"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0.0"},"io.modelcontextprotocol/clientCapabilities":{}}'
rpc -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: server/discover" <<JSON
{"jsonrpc":"2.0","id":3,"method":"server/discover","params":{$META}}
JSON
rpc -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/call" -H "Mcp-Name: create_card" <<JSON
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"create_card","arguments":{"title":"Created over MCP","column":"todo"},$META}}
JSON

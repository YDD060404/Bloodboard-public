#!/bin/bash
# Launch a private room from the current Mac release. Share its address and code manually.
set -euo pipefail
umask 077

usage() {
  cat <<'HELP'
用法: Start BO3 Room.command [--remote | --lan | --public-url https://host] [--port N] [--no-open]

--remote       用已安装的 cloudflared 建立临时 HTTPS 隧道。
--lan          在同一 Wi-Fi 或双方都能访问的私有 VPN 中开房。
--public-url   使用你已有的 HTTPS 入口，代理到 127.0.0.1:8787 或 --port 指定的端口。
--no-open      只显示地址，不打开浏览器。
HELP
}

fail() { printf '%s\n' "$*" >&2; exit 1; }
mode=
port=
public_url=
open_browser=yes
while [[ $# -gt 0 ]]; do
  case "$1" in
    --remote|--lan)
      [[ -z "$mode" ]] || fail '只选择一种连接方式。'
      mode="$1"
      shift ;;
    --public-url)
      [[ -z "$mode" && $# -ge 2 ]] || fail '请提供唯一的 HTTPS 入口。'
      mode=--proxy
      public_url="$2"
      [[ "$public_url" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$ ]] || fail 'HTTPS 入口应为 https://域名，可附端口。'
      shift 2 ;;
    --port)
      [[ $# -ge 2 && "$2" =~ ^[0-9]{1,5}$ ]] && (( 10#$2 <= 65535 )) || fail '端口必须为 0–65535。'
      port=$((10#$2))
      shift 2 ;;
    --no-open)
      open_browser=no
      shift ;;
    --help|-h)
      usage
      exit 0 ;;
    *) usage >&2; fail "不认识的选项：$1" ;;
  esac
done

if [[ -z "$mode" ]]; then
  [[ -t 0 ]] || { usage >&2; exit 2; }
  printf '开房方式：[R] 临时 HTTPS 远程联机，[L] 同一 Wi-Fi／私有 VPN。\n'
  read -r -p '请选择 [R/L]：' choice
  case "$choice" in
    r|R|'') mode=--remote ;;
    l|L) mode=--lan ;;
    *) fail '已退出，未启动服务器。' ;;
  esac
fi

# Finder starts with a minimal PATH. Keep normal overrides first.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
node_bin=$(command -v node) || fail '找不到 Node.js。安装 Node.js 22 或更新版本后再开房。'
"$node_bin" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' ||
  fail 'Bloodboard 房主端需要 Node.js 22 或更新版本。'

here=$(cd -- "$(dirname -- "$0")" && pwd)
if [[ -f "$here/server.mjs" ]]; then
  lan_dir="$here"
  root=$(dirname -- "$here")
else
  lan_dir="$here/lan"
  root="$here"
fi
[[ -f "$lan_dir/server.mjs" && -f "$lan_dir/engine.mjs" && -f "$lan_dir/bp-fixture.mjs" && -f "$lan_dir/bp-fixture-worker.mjs" ]] ||
  fail '找不到完整的 Bloodboard 联机组件。请从当前安装目录运行此开房器。'

if [[ "$mode" == --remote ]]; then
  tunnel_bin="$lan_dir/bin/cloudflared"
  if [[ ! -x "$tunnel_bin" ]]; then
    tunnel_bin=$(command -v cloudflared) ||
      fail '远程 HTTPS 需要 cloudflared。可以先运行 brew install cloudflared，再重开此窗口。私有 VPN 或同一 Wi-Fi 可选 --lan。'
  fi
fi
if [[ "$mode" == --proxy && "$port" == 0 ]]; then fail '已有 HTTPS 代理需要固定的本地端口。'; fi

# Prefer the exact web resources in the installed app. A source checkout uses dist/web.
web=
for candidate in "$root"/*.app/Contents/Resources/web "$root/dist/web" "$root/web"; do
  if [[ -f "$candidate/index.html" && -f "$candidate/ai/bloodboard-balanced.json" ]]; then
    web="$candidate"
    break
  fi
done
[[ -n "$web" ]] || fail '找不到可用的 Bloodboard 客户端。'
"$node_bin" --input-type=module -e '
  import {readFileSync} from "node:fs";
  import {pathToFileURL} from "node:url";
  const engine = await import(pathToFileURL(process.argv[1]));
  const web = JSON.parse(readFileSync(process.argv[2], "utf8"));
  if (!engine.bpTurnKey || engine.BUILD_FINGERPRINT?.rulesHash !== web.fingerprint?.rulesHash) process.exit(1);
' "$lan_dir/engine.mjs" "$web/build-info.json" ||
  fail '联机服务器与当前客户端版本不一致，请重新安装同一版 Bloodboard。'

journal_root="${BLOODBOARD_BO3_JOURNAL_ROOT:-$HOME/Library/Application Support/Bloodboard/BO3 Rooms}"
mkdir -p "$journal_root"
journal_dir=$(mktemp -d "$journal_root/room.XXXXXXXX")
io_dir=$(mktemp -d "${TMPDIR:-/tmp}/bloodboard-bo3.XXXXXXXX")
server_pid=
tunnel_pid=
server_output_pid=
tunnel_output_pid=

cleanup() {
  for pid in "$tunnel_pid" "$server_pid" "$tunnel_output_pid" "$server_output_pid"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi
  done
  for pid in "$tunnel_pid" "$server_pid" "$tunnel_output_pid" "$server_output_pid"; do
    if [[ -n "$pid" ]]; then wait "$pid" 2>/dev/null || true; fi
  done
  rm -f "$io_dir/server" "$io_dir/tunnel"
  rmdir "$io_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

server_args=(--web "$web" --journal-dir "$journal_dir")
case "$mode" in
  --lan)
    server_args+=(--mode lan --host 0.0.0.0 --port "${port:-0}") ;;
  --remote)
    server_args+=(--mode internet --host 127.0.0.1 --trust-proxy --port "${port:-0}") ;;
  --proxy)
    server_args+=(--mode internet --host 127.0.0.1 --trust-proxy --port "${port:-8787}" --public-url "$public_url") ;;
esac

mkfifo "$io_dir/server"
env BLOODBOARD_HOSTED=0 RENDER=false "$node_bin" "$lan_dir/server.mjs" "${server_args[@]}" >"$io_dir/server" &
server_pid=$!
exec 3<"$io_dir/server"
ready=
code=
deadline=$((SECONDS + 30))
while [[ -z "$ready" || -z "$code" ]]; do
  remaining=$((deadline - SECONDS))
  (( remaining > 0 )) && IFS= read -r -t "$remaining" -u 3 line ||
    fail 'Bloodboard 房间没有启动，请查看上方服务器输出。'
  if [[ "$line" == BLOODBOARD_LAN_READY\ * ]]; then
    ready="${line#BLOODBOARD_LAN_READY }"
  elif [[ "$line" =~ Room\ code:\ +([A-Z0-9]+) ]]; then
    code="${BASH_REMATCH[1]}"
  fi
done
cat <&3 &
server_output_pid=$!
actual_port=$("$node_bin" -e 'const p=JSON.parse(process.argv[1]).port; if (!Number.isInteger(p)||p<1||p>65535) process.exit(1); process.stdout.write(String(p));' "$ready")
local_url="http://127.0.0.1:$actual_port/"

if [[ "$mode" == --remote ]]; then
  printf '正在建立临时 HTTPS 隧道…\n'
  mkfifo "$io_dir/tunnel"
  "$tunnel_bin" tunnel --no-autoupdate --url "$local_url" >"$io_dir/tunnel" 2>&1 &
  tunnel_pid=$!
  exec 4<"$io_dir/tunnel"
  deadline=$((SECONDS + 70))
  line=
  while [[ -z "$public_url" ]]; do
    remaining=$((deadline - SECONDS))
    if ! (( remaining > 0 )) || ! IFS= read -r -t "$remaining" -u 4 line; then
      [[ -z "$line" ]] || printf '%s\n' "$line" >&2
      fail 'HTTPS 隧道没有启动。检查 cloudflared 连接，或改用私有 VPN／局域网。'
    fi
    if [[ "$line" =~ (https://[a-z0-9-]+\.trycloudflare\.com) ]]; then
      public_url="${BASH_REMATCH[1]}/?poll=1"
    fi
  done
  cat <&4 >/dev/null &
  tunnel_output_pid=$!
  printf '正在确认对手可以访问房间…\n'
  health_url="${public_url%/*}/api/ping"
  for attempt in 1 2 3 4 5 6 7 8; do
    if response=$(curl --fail --silent --max-time 2 "$health_url") &&
      "$node_bin" -e 'try { const s=JSON.parse(process.argv[1]); process.exit(s.bloodboardLan && s.bpSeries ? 0 : 1); } catch { process.exit(1); }' "$response"; then
      break
    fi
    [[ "$attempt" != 8 ]] || fail '远程地址尚未能访问房间。请重试或改用私有 VPN。'
    sleep 1
  done
fi

printf '\nBloodboard 全明星 BO3\n'
if [[ -n "$public_url" ]]; then
  printf '发给对手的地址：%s\n' "$public_url"
else
  printf '发给对手的地址（同一 Wi-Fi 或私有 VPN）：\n'
  "$node_bin" -e 'for (const url of JSON.parse(process.argv[1]).urls ?? []) console.log("  "+url);' "$ready"
fi
printf '房间码：%s\n房主地址：%s\n' "$code" "$local_url"
printf '房主选 Player 1，对手选 Player 2。房主在联机窗口启动全明星 BO3。\n'
printf '房间记录：%s\n保留这个窗口可继续游玩，按 Ctrl-C 停止房间。\n\n' "$journal_dir"
if [[ "$open_browser" == yes ]]; then open "$local_url" || true; fi

# Keep the launcher attached to both children. If either service ends, stop the other.
while kill -0 "$server_pid" 2>/dev/null; do
  if [[ -n "$tunnel_pid" ]] && ! kill -0 "$tunnel_pid" 2>/dev/null; then
    fail 'HTTPS 隧道已经关闭，房间已停止。'
  fi
  sleep 1
done
wait "$server_pid"

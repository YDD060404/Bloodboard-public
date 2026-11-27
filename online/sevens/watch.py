"""Loopback-only read-only view of one local referee match."""
import argparse
import json
import mimetypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent


def remove_random_state(value):
    if isinstance(value, dict):
        for key in ("seed", "rng", "rngState"):
            value.pop(key, None)
        for child in value.values():
            remove_random_state(child)
    elif isinstance(value, list):
        for child in value:
            remove_random_state(child)


def read_view(folder):
    state = json.loads((folder / "referee-private.json").read_text(encoding="utf-8"))
    game = state["game"]
    # The public question can be displayed, but pending.base is the referee's exact private position.
    question = (game.get("pending") or {}).get("request")
    game["pending"] = {"request": question} if question else None
    accepted = []
    log = folder / "coach-decisions.jsonl"
    if log.is_file():
        for line in reversed(log.read_text(encoding="utf-8").splitlines()):
            try:
                entry = json.loads(line)
            except ValueError:  # The writer may still be appending this line.
                continue
            if isinstance(entry, dict) and entry.get("stage") == "accepted":
                accepted.append({k: entry[k] for k in ("team", "why", "events") if k in entry})
                if len(accepted) >= 12:
                    break
    latest = accepted[0] if accepted else {}
    revision = len(state["receipts"])
    view = dict(serial=f'{state["serial"]}:{revision}:{len(game["log"])}', revision=revision, phase=game["phase"],
                half=game["match"]["half"], score={k: v["score"] for k, v in game["teams"].items()},
                turn=game["turn"], game=game, why=latest.get("why"), team=latest.get("team"),
                decisions=list(reversed(accepted)), pending=question)
    remove_random_state(view)
    return view


def asset_path(web, allowed, request_path):
    if request_path in ("/", "/live.html"):
        return HERE / "live.html"
    name = request_path[5:] if request_path.startswith("/web/") else request_path[1:]
    if name not in allowed:
        return None
    file = (web / name).resolve()
    return file if file.is_relative_to(web) and file.is_file() else None


def main():
    parser = argparse.ArgumentParser(description="Read a local Sevens match, without sending any commands to the referee.")
    parser.add_argument("--match-dir", type=Path, required=True)
    parser.add_argument("--web-dir", type=Path, default=HERE.parents[1] / "dist" / "web")
    parser.add_argument("--port", type=int, default=48129)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    folder = args.match_dir.resolve()
    web = args.web_dir.resolve()
    manifest = web / "build-info.json"
    if not manifest.is_file():
        parser.error("--web-dir must contain build-info.json. Run npm run build or pass an existing game build.")
    allowed = {*json.loads(manifest.read_text(encoding="utf-8"))["sha256"], "build-info.json"}
    valid_hosts = {f"{host}:{args.port}" for host in ("localhost", "127.0.0.1")}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            host = self.headers.get("Host", "").lower()
            origin = self.headers.get("Origin")
            if host not in valid_hosts or (origin and origin != f"http://{host}") or self.headers.get("Sec-Fetch-Site") == "cross-site":
                self.send_error(403)
                return
            path = urlsplit(self.path).path
            try:
                if path == "/live.json":
                    payload = json.dumps(read_view(folder), ensure_ascii=False, separators=(",", ":")).encode()
                    content = "application/json; charset=utf-8"
                else:
                    file = asset_path(web, allowed, path)
                    if not file:
                        self.send_error(404)
                        return
                    payload = file.read_bytes()
                    content = mimetypes.guess_type(file)[0] or "application/octet-stream"
                self.send_response(200)
                self.send_header("Cache-Control", "no-store" if path in ("/live.json", "/", "/live.html") else "private, max-age=600")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("X-Frame-Options", "DENY")
                self.send_header("Referrer-Policy", "no-referrer")
                self.send_header("Content-Type", content)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            except (ConnectionResetError, BrokenPipeError):
                pass
            except FileNotFoundError:
                self.send_error(404)

        def log_message(self, *args):
            pass

    print(f"Live spectator: http://127.0.0.1:{args.port}/", flush=True)
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.serve_forever()


if __name__ == "__main__":
    main()

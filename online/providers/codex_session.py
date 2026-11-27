"""Two isolated ChatGPT coaches, using the signed-in official Codex app server."""
import asyncio
import json
import sys
import shutil
import tempfile
from pathlib import Path


class CodexCoaches:
    def __init__(self):
        self.pending = {}
        self.turns = {}
        self.answers = {}
        self.seats = {}
        self.seq = 0
        self.models = {}

    async def start(self):
        exe = shutil.which("codex")
        if not exe:
            bundled = Path("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex")
            if not bundled.is_file():
                raise RuntimeError("Install Codex or the ChatGPT Mac app first.")
            exe = str(bundled)
        self.work = tempfile.TemporaryDirectory(prefix="bloodboard-coaches-")
        self.proc = await asyncio.create_subprocess_exec(
            exe, "app-server", "-c", 'web_search="disabled"', "-c", "features.shell_tool=false",
            cwd=self.work.name, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, limit=8_000_000)
        self.reader = asyncio.create_task(self.read())
        await self.call("initialize", {"clientInfo": {"name": "bloodboard-coaches", "version": "1.0"}})
        await self.send({"method": "initialized"})
        info = await self.call("account/read", {"refreshToken": False})
        kind = (info.get("account") or {}).get("type")
        if kind != "chatgpt":
            return {"auth": kind, "models": []}
        models = []
        cursor = None
        while True:
            reply = await self.call("model/list", {"limit": 80, "cursor": cursor})
            models.extend(m.get("model") or m.get("id") for m in reply["data"])
            cursor = reply.get("nextCursor")
            if not cursor:
                break
        return {"auth": kind, "models": models}

    async def send(self, data):
        self.proc.stdin.write((json.dumps(data, ensure_ascii=False) + "\n").encode())
        await self.proc.stdin.drain()

    async def call(self, method, params):
        self.seq += 1
        ident = self.seq
        done = asyncio.get_running_loop().create_future()
        self.pending[ident] = done
        await self.send({"id": ident, "method": method, "params": params})
        return await asyncio.wait_for(done, timeout=120)

    async def read(self):
        try:
            async for line in self.proc.stdout:
                msg = json.loads(line)
                ident, method = msg.get("id"), msg.get("method")
                if method is None and ident in self.pending:
                    done = self.pending.pop(ident)
                    if done.done():
                        continue
                    if "error" in msg:
                        done.set_exception(RuntimeError(str(msg["error"].get("message", "Codex request failed"))[:360]))
                    else:
                        done.set_result(msg["result"])
                    continue
                if ident is not None and method:
                    await self.send({"id": ident, "error": {"code": -32601, "message": "Game coaches may only answer the referee."}})
                    continue
                params = msg.get("params") or {}
                tid = params.get("threadId")
                if tid not in self.turns:
                    continue
                if method == "item/completed":
                    item = params.get("item", {})
                    if item.get("type") == "agentMessage":
                        self.answers[tid] = item.get("text", "")
                if method == "turn/completed":
                    turn = params["turn"]
                    future = self.turns[tid]
                    if not future.done():
                        if turn.get("status") == "completed":
                            future.set_result(self.answers.get(tid, ""))
                        else:
                            err = turn.get("error") or {}
                            future.set_exception(RuntimeError(f'{turn.get("status")}: {str(err.get("message", ""))[:320]}'))
        finally:
            for f in [*self.pending.values(), *self.turns.values()]:
                if not f.done():
                    f.set_exception(RuntimeError("Codex app server disconnected."))

    async def open_seat(self, side, model, instructions):
        self.models[side] = model
        reply = await self.call("thread/start", {
            "model": model, "ephemeral": True, "cwd": self.work.name,
            "approvalPolicy": "never", "sandbox": "read-only",
            "baseInstructions": instructions, "developerInstructions": "You are a game coach. No tools, files or network. Use only the supplied rules and public match state."})
        if reply["model"] != model:
            raise RuntimeError(f'Unexpected model for seat {side}: {reply["model"]}')
        self.seats[side] = reply["thread"]["id"]

    async def choose(self, side, prompt, schema=None, effort="medium"):
        tid = self.seats[side]
        self.answers.pop(tid, None)
        self.turns[tid] = asyncio.get_running_loop().create_future()
        params = {"threadId": tid, "model": self.models[side], "effort": effort,
                  "input": [{"type": "text", "text": prompt}]}
        if schema is not None:
            params["outputSchema"] = schema
        await self.call("turn/start", params)
        return await asyncio.wait_for(self.turns[tid], timeout=220)

    async def close(self):
        if hasattr(self, "proc") and self.proc.returncode is None:
            self.proc.stdin.close()
            try:
                await asyncio.wait_for(self.proc.wait(), timeout=3)
            except asyncio.TimeoutError:
                self.proc.kill()
                await self.proc.wait()
        if hasattr(self, "work"):
            self.work.cleanup()


async def bridge_request():
    request = json.load(sys.stdin)
    client = CodexCoaches()
    try:
        info = await client.start()
        if request["op"] == "status":
            result = info
        elif request["op"] == "complete":
            model = request["model"]
            if info["auth"] != "chatgpt" or model not in info["models"]:
                raise RuntimeError("Sign into ChatGPT and choose an available model.")
            await client.open_seat("coach", model, request["system"])
            text = await client.choose("coach", json.dumps(request["messages"], ensure_ascii=False))
            result = {"text": text, "model": model}
        else:
            raise ValueError("Unknown coach operation.")
        print(json.dumps(result, ensure_ascii=False))
    finally:
        await client.close()


if __name__ == "__main__":
    try:
        asyncio.run(bridge_request())
    except Exception as error:
        print(str(error)[:400], file=sys.stderr)
        sys.exit(1)

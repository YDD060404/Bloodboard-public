"""Drive one mirror match. The only source of coach selections is the two ChatGPT model seats."""
import argparse
import asyncio
import os
import fcntl
import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ONLINE = HERE.parent
sys.path.insert(0, str(ONLINE / "providers"))
from codex_session import CodexCoaches

MODELS = {"A": "gpt-6.2-astra", "B": "gpt-6.2-sol"}
args = argparse.ArgumentParser(description="Run or resume one Astra–Sol Lizardmen Sevens match.")
args.add_argument("--match-dir", type=Path, required=True, help="New or existing match folder")
MATCH = args.parse_args().match_dir.resolve()
MATCH.mkdir(mode=0o700, parents=True, exist_ok=True)
LOG = MATCH / "coach-decisions.jsonl"
BOOK = (ONLINE / "sevens-tactics.zh-CN.md").read_text()
RULES = (HERE / "教练说明.md").read_text()
ODDS = ["pCompleted", "pTurnover", "pTouchdownActive", "pActiveHasBall", "pTargetDown", "pTargetRemoved", "unresolved"]
FORM = {"type": "object", "properties": {
    "kind": {"type": "string", "enum": ["candidate", "option", "custom", "query"]},
    "value": {"type": "string"}, "why": {"type": "string"}},
    "required": ["kind", "value", "why"], "additionalProperties": False}
BASE = ("你是一方实际主教练，用两半场的达阵比分争胜。只操作自己球队，掌握公开引擎观测，"
        "可比较全部候选并主动向裁判查询更优自拟路线。先在赛前研究战术，之后持续承担决策。\n"
        "输出kind=candidate时value填候选编号字符串；option填确切选项ID；custom填完整行动的JSON字符串；"
        "query填1到5个完整行动组成的JSON数组字符串，请求真实引擎概率后再下决定。"
        "why用一两句中文写可在赛后展示的意图，无须写思维过程。每次局面更新都重新考虑。\n"
        + RULES + "\n" + BOOK)

def line(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))

def record(data):
    fd = os.open(LOG, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    with os.fdopen(fd, "a", encoding="utf8") as handle:
        handle.write(line(data) + "\n")

async def referee(command, payload=None):
    proc = await asyncio.create_subprocess_exec("node", str(MATCH / "referee.mjs"), command,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env={**os.environ, "BLOODBOARD_MATCH_DIR":str(MATCH)})
    out, error = await proc.communicate(line(payload).encode() if payload is not None else None)
    if proc.returncode:
        raise ValueError(error.decode()[:800])
    return json.loads(out)

def odds(summary):
    if not summary:
        return None
    return [round(summary.get(k, 0), 5) for k in ODDS]

def public_request(req, last):
    obs = dict(req["observation"])
    task = dict(req["task"])
    obs.pop("pending", None)  # the same legal choices are in task
    if task.get("candidates"):
        table = []
        for c in task["candidates"]:
            entry = [c["id"], c["input"]]
            ana = c.get("analysis", {})
            if ana:
                without = odds(ana.get("withoutTeamRerolls"))
                rr_summary = ana.get("withTeamRerolls")
                with_rr = without if (rr_summary or {}).get("sameAsWithoutTeamRerolls") else odds(rr_summary)
                entry.append(without)
                if without != with_rr:
                    entry.append(with_rr)
            table.append(entry)
        task["candidates"] = table
        task["columns"] = ["id", "input", "noRR probabilities", "withRR probabilities only if different"]
        task["probabilityOrder"] = ODDS
    return {"state": obs, "task": task, "latestPublicEvents": last[-12:]}

async def main():
    lock = open(MATCH / ".match-lock", "a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if (MATCH / "match-replay.json").exists():
        print("已有本场回放：", MATCH / "match-replay.json"); return
    if not (MATCH / "referee.mjs").is_file():
        build = await asyncio.create_subprocess_exec("node", str(HERE / "build-referee.mjs"), "--match-dir", str(MATCH))
        if await build.wait():
            raise RuntimeError("构建裁判失败，请先在项目根目录运行 npm ci 和 npm run build。")
    client = CodexCoaches()
    try:
        info = await client.start()
        if info["auth"] != "chatgpt" or not all(m in info["models"] for m in MODELS.values()):
            raise RuntimeError("请在 Codex 使用 ChatGPT 登录，并检查账号提供两款指定模型。")
        await asyncio.gather(*(client.open_seat(s, m, BASE + "\n你负责 " + s + " 席 " + m + "。") for s, m in MODELS.items()))
        old = [json.loads(x) for x in LOG.read_text().splitlines()] if LOG.exists() else []
        notes_schema = {"type":"object","properties":{"plan":{"type":"string"}},"required":["plan"],"additionalProperties":False}
        async def study(side):
            history = [e for e in old if e.get("team") == side]
            msg = "赛前独立研究。请用中文短段总结你的开球、进攻、防守与零球队重掷风险策略，并说明打算如何利用局面概率。"
            if history:
                msg += " 本场运行恢复。仅提供你自己的在先决策：" + line(history[-4:])[:8000]
            text = json.loads(await client.choose(side, msg, notes_schema, "high"))
            record({"stage":"study","team":side,"model":MODELS[side],"readingSHA256":hashlib.sha256((RULES+BOOK).encode()).hexdigest(),"plan":text["plan"]})
        await asyncio.gather(*(study(side) for side in MODELS))
        if not (MATCH / "referee-private.json").exists():
            print("开赛", await referee("init"), flush=True)
        recent = []
        while True:
            req = await referee("request")
            if req["done"]:
                print("终场", req["score"], await referee("export"), flush=True); return
            side = req["team"]; obs = req["observation"]
            for receipt in req.get("neutral", []):
                recent.extend(receipt.get("events", []))
            question = line(public_request(req, recent))
            for attempt in range(12):
                answer = json.loads(await client.choose(side, question, FORM))
                key, val = answer["kind"], answer["value"]
                base = {"team": side, "token": req["token"]}
                try:
                    if key == "query":
                        extra = await referee("query", dict(base, inputs=json.loads(val)))
                        record({"stage":"query","team":side,"model":MODELS[side],"token":req["token"],"count":len(extra["analyses"])})
                        question = "引擎回复，根据这些概率决定下一步：" + line(extra); continue
                    command = {"candidateId":int(val)} if key == "candidate" else ({"optionId":val} if key == "option" else {"input":json.loads(val)})
                    receipt = await referee("submit", dict(base, **command))
                except (ValueError, KeyError) as err:
                    question = "该请求未被执行，局面未变。请纠正：" + str(err); continue
                recent.extend(receipt.get("events", []))
                recent = recent[-20:]
                record({"stage":"accepted","team":side,"model":MODELS[side],"token":req["token"],"half":obs["half"],"turn":obs["turn"],"score":obs["score"],"selection":command,"why":answer["why"],"events":receipt.get("events",[])})
                print(req["token"], side, obs["half"], obs["turn"], obs["score"], answer["why"][:95], flush=True)
                break
            else:
                raise RuntimeError("多次纠正仍未收到可执行指令；裁判保存了当前局面。")
    finally:
        await client.close()

if __name__ == "__main__":
    asyncio.run(main())

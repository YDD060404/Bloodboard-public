# 七人制蜥蜴人镜像赛

从 Bloodboard 源码根目录运行。需要 Node.js、Python 3.9 以上，以及用于对弈的已登录 Codex 账号。裁判和观赛页可以独立使用，无需登录或调用模型。

```sh
npm ci
npm run build
match_dir="$(mktemp -d)"
node online/sevens/build-referee.mjs --match-dir "$match_dir"
python3 online/sevens/play.py --match-dir "$match_dir"
```

`play.py` 为 Astra 和 Sol 分别开教练席，使用相同的名单、资料和引擎。已有赛程用原来的 `--match-dir` 继续，裁判不会覆盖已开始的局面。若比赛目录已有 `referee.mjs`，沿用这份固定裁判。首次缺少该文件时，`play.py` 会自行构建。保存对局时保留这份裁判，以便使用相同规则续赛。

也可手动操作裁判。对新局先执行一次 `node "$match_dir/referee.mjs" init`，随后反复调用 `request`。把回答写到 `submit` 的标准输入，使用返回的 `token`、`team` 和确切选项或行动。用 `query` 预览至多五项合法自拟行动。终场可调用 `export`，引擎会先重放和验证记录再写原生回放。

在另一个终端运行观赛服务：

```sh
python3 online/sevens/watch.py --match-dir "$match_dir"
```

在本机打开 `http://127.0.0.1:48129/`，或从正式 Bloodboard 的 File 菜单选择「观看本机教练比赛」。可以用 `--web-dir` 指定已有的游戏渲染资源目录。服务只监听本机回环地址，提供比赛画面、已经发生的骰点和公开教练意图。终场保留最后局面。

比赛目录应放在仓库外。不要提交其中的裁判私有状态、教练记录、回放、临时锁、构建输出或任何凭据。裁判私有状态和原生回放带有随机种子，原赛进行时应保留在本机。

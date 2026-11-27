# Bloodboard

Bloodboard 是一款非官方《Blood Bowl》对局工具。用手机或电脑打开网页，就能打七人制或十一人制比赛。你可以和内置 AI 对战，用房间码约朋友，或在战术棋盘上摆出一个局面，反复试走。

**[打开游戏](https://bloodboard-match.onrender.com/)** · [第一次怎么玩](README.zh-CN.md) · [从源码运行](docs/BUILD.md)

![同一场七人制比赛在手机横屏和竖屏上的棋盘，己方古墓王分别守右侧和下方达阵区](docs/images/mobile-pitch.png)

## 先试一局

- **自己玩**。打开「表演赛」，选择七人制或十一人制，把一方设为电脑。想练某个回合，可以从同一张卡进入「战术棋盘」。
- **和朋友玩**。双方打开同一个网址，在「与朋友对战」中用同一个私下共享的房间码加入。Player 1 设置比赛，Player 2 加入另一侧。
- **在手机上走子**。点球员、点目标格，再确认行动。滑动可以查看整块球场。开启「跟随屏幕旋转」时，竖屏向上进攻，横屏向左进攻。

当前公开版是 **Unified 0.2.0**。2026 年 11 月 27 日发布的网页使用规则修订 21 开新局，并支持恢复个人比赛、手机横竖屏操作和更大的桌面棋盘。[版本记录](RELEASE_NOTES_0.2.0.md) · [在线构建清单](https://bloodboard-match.onrender.com/build-info.json)

## 浏览源码

| 你想了解 | 从这里开始 |
| --- | --- |
| 球员行动、掷骰和比赛规则 | [规则引擎](src/engine/) |
| 手机和电脑上的棋盘 | [网页界面](src/ui/) |
| 联机房间与断线恢复 | [房间服务](lan/) · [规则版本兼容说明](docs/HOSTED-RULES-COMPAT.zh-CN.md) |
| 内置 AI 与教练扩展 | [随游戏提供的 AI](ai/) · [扩展接口](docs/AI_EXTENSIONS.md) |
| 在本机运行和测试 | [构建指南](docs/BUILD.md) |

另有配套的 [游戏与六维球探入口](https://bloodboard-hub.dd-bb1.chatgpt.site/) 和 [六维球探源码](https://github.com/YDD060404/blood-bowl-scout-public)。

## English

Play Blood Bowl Sevens or 11-a-side in a phone or desktop browser. Start an **Exhibition** against a built-in coach, join a friend with a private room code, or use the **Tactical board** to practise a position. [Play online](https://bloodboard-match.onrender.com/) · [Build and run locally](docs/BUILD.md)

Bloodboard is an unofficial fan project and is unaffiliated with Games Workshop.

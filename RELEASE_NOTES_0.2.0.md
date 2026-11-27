# Bloodboard Unified 0.2.0

## 当前网页版 · 2026 年 11 月 27 日

- 新开个人比赛和新房间使用第三赛季规则修订 21。已有修订 7 房间使用开赛时的规则，到正常归档后切换。详见[房间兼容说明](docs/HOSTED-RULES-COMPAT.zh-CN.md)。
- 手机支持横竖屏触控、球场平移和分区查看。桌面布局将更多空间留给球场，骰盘、球员资料和日志放在右栏。
- 个人比赛可在浏览器恢复后续玩。玩家可在单局选择后台均衡电脑托管，直到出现下一项人工决定。
- 网页包含当前球队、明星球员、技能和球场美术。桌面端提供[本机七人制教练赛与观赛工具](online/sevens/README.md)。

[在线试玩](https://bloodboard-match.onrender.com/) · [当前部署清单](https://bloodboard-match.onrender.com/build-info.json)

## Initial Unified release

One source core for the native Mac app, standalone browser, hosted match server and Match Lab. Acceptance results are recorded separately; this file describes the intended changes.

- Retains Online 0.1.10 Glotl Stop activation continuation repairs, queued remote playback, durable room recovery, 60-second full-time archival, Chinese/English, keyboard controls, both board orientations and sidelines.
- Adds the accepted local exact ball-chain solver/cache, exact canonical-key loops, actual rules edition in AI observations, and a UTF-8-aware 256 KiB diagnostic trace cap.
- Keeps frozen Balanced and Hopeful 1.5.9. Hopeful S4.37U is a separately identified compatibility build with unchanged training receipts and model weights. It is not a newly trained stronger model. Unaccepted S4.38–S4.41 experiments are excluded.
- New source fingerprints are generated honestly. Old saves/history may be labelled as coming from different rules code. No live journals, teams, settings, imported coaches or credentials are reset during installation.

No 30× whole-match speedup or superiority to 1.5.9 is claimed. Local browser integration checks do not establish a two-physical-device internet match. Native binaries are locally signed; macOS may require the normal first-open action on a different computer.

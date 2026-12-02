# 架构与现场规则

本项目是一个零第三方依赖的本地 Node.js 示范控制器：虚拟灯箱、屏卡、光敏计与前台按钮在同一进程中联调，
所有现场反馈和前台指令都先落入追加式事件日志，再由纯函数归约成现场状态。

## 模块划分

```
src/
  devices.mjs    虚拟灯箱 VirtualLightBox（控制盒+灯道）、屏卡 ScreenCard、光敏计 Photometer
  reasons.mjs    失配原因目录（原因码 + 中文说明）与领域错误 DomainError
  store.mjs      EventStore 追加日志、reduce 纯归约、实物指纹 fingerprintOf、规范化哈希
  verify.mjs     逐屏核对 verifyStand、外观相近识别 lookalikesOf、已展示台账 hasShownBefore
  controller.mjs StoreController：接入、暂存、加载、资格票、回切/恢复、撤销、接续、失配查询
  scenario.mjs   用 inputs/case.json 引导设备、回放历史并执行全流程
demo.mjs         可直接运行的联调演示（六个段落）
*.test.mjs       node --test 内置测试运行器，共 29 个用例
```

## 事件与状态

事件是不可变的追加记录（`boxOnboarded / profileRegistered / standRegistered / adopted / fallback /
restore / stageAck / screenShown / photo / enterSeen / exitSeen / ticketIssued / ticketTaken /
ticketRevoked / stagingRevoked / quarantine`）。`reduce(events)` 是纯函数，任何时候都能用日志重建现场；
`StoreController.resume(storeId, logPath)` 就是"新进程接续旧现场"的入口。

被裁决拒绝的反馈不会丢弃，而是作为 `quarantine` 事件入账，带原因码，可通过 `quarantineList()` 复查。

## 规则与实现位置的对应关系

| 现场规则 | 实现 |
| --- | --- |
| 同一组展柜可切不同照明条件，新盒可分灯道、可暂存下一组 | `VirtualLightBox.adopt/stage/commitStaged`，`stageNext` |
| 旧盒只能整组切换，不能分灯道、不能暂存、不能参加对照 | `OLD_CAPS=['single']`，登记对照柜与核对时的 `FW_OLD_CANNOT_PAIR/FW_OLD_NO_STAGE` |
| 前台"加载"只预约发票，绝不直接换灯 | `requestTicket` 只发 `ticketIssued`；换灯只能来自 `adopted` 反馈 |
| 两屏可能一个读新说明一个还亮旧灯 | `verifyStand` 的 `HALF_ADOPTED/HALF_CARD/HALF_PHOTO` 逐屏裁决 |
| 相同总亮度、不同灯道不能互代 | `lookalikesOf` 标注外观相近版本；灯道逐项比对失败为 `LIGHT_DRIFT`，总量不参与身份判断 |
| 旧设备无法同参照时，保留可现场验证的单屏或等待组合 | 单屏柜 `mode:'single'`；回切后 B 停摆，独立柜 C 可凭真实光敏回报继续（`startSingle`） |
| 屏卡与灯谱必须版本匹配 | `screenShown` 必须等于 profile.card，否则 `CARD_MISMATCH` |
| 前一批观众的组必须能完整结束 | 会话按展柜隔离；回切只停设备不结束会话，`exitSeen` 照常收尾，进行中不可撤销 |
| 回切时如何收尾、下一组何时替换 | `fallbackBox`：保留当前组、清空暂存、盒子 halted；`restoreBox` 后重新逐屏配对才放行 |
| 中途见过的组合不能编成从未显示过 | `seen` 台账（展柜+版本+模式指纹），入场返回 `wasShownBefore` |
| 第二组观众凭前台新发、与实物关联的资格入场 | `requestTicket` 发绑定 `fingerprintOf` 的票；`redeemTicket` 验指纹+核对+会话状态 |
| 重复按键不能重复领取 | 发票幂等返回同票；已领取票再次入场报 `TICKET_ALREADY_TAKEN` |
| 其他门店接新盒/灯/屏，可开始、撤销、接续、查失配 | `onboardBox/registerProfile/registerStand`、`undo`、`resume`、`mismatchReport` |

## 资格票生命周期

1. `requestTicket`：前台按"加载"，生成 `T-门店-观众组` 票据，附带当前实物指纹；可在本组进行中预约，重复按键幂等。
2. `redeemTicket` 入场闸口依次裁决：
   - 票据存在且未被领取（`TICKET_NOT_ISSUED / TICKET_ALREADY_TAKEN`）；
   - 该展柜没有进行中的组（`SESSION_ACTIVE`）；
   - 票据指纹等于当前实物指纹（`TICKET_STALE`，换固件/换灯/换屏/换当前组合都会触发）；
   - 逐屏现场核对全部通过（`TICKET_NOT_VERIFIED`，附全部失配原因）。
3. 入场写 `enterSeen` 并把票标记 `taken`；结束写 `exitSeen`，组合进入已展示台账。
4. 未领取的票可 `revokeTicket`/`undo` 撤销；已领取的票只能随该组完整结束。

## 现场核对（verifyStand）

对展柜内每块屏独立采集三路证据并与登记版本比对：

- 控制盒反馈：`currentProfile`、采用时固件与当前固件、停摆状态、对照能力；
- 屏卡反馈：`screenShown` 是否等于该灯道版本绑定的说明卡；
- 光敏计反馈：分灯道数组是否逐项等于版本声明（灯具另有 `stableLanes` 声明时一并核对）。

光敏总量读数（含环境底噪）只作记录，永远不能替代灯道数组——这是"外观相近不可互代"的技术保证。

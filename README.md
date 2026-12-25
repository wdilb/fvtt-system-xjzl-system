# 侠界之旅系统

![Foundry VTT 14](https://img.shields.io/badge/Foundry_VTT-14-orange)
[![License: MIT](https://img.shields.io/badge/License-MIT-green)](LICENSE)

面向 Foundry VTT V14 的《侠界之旅》游戏系统，提供角色成长、战斗流程、特效自动化、规则书资源和战局管理等功能。

**系统开发与维护：[Tiwelee](https://github.com/wdilb)**

[![侠界交流群](https://img.shields.io/badge/侠界交流群-967477288-blue)](https://qm.qq.com/q/mJfeP61BwQ)
[![系统反馈](https://img.shields.io/badge/系统反馈-818849921-blue)](https://qm.qq.com/q/GOBpPre68q)
[![联系作者](https://img.shields.io/badge/联系作者-273437679-12B7F5)](https://wpa.qq.com/msgrd?v=3&uin=273437679&site=qq&menu=yes)

[安装](#安装) · [快速开始](#快速开始) · [更新旧世界](#更新旧世界前) · [视频教程](#视频教程) · [脚本引擎](#脚本引擎)

## 项目信息

| 项目 | 说明 |
|---|---|
| Foundry VTT | 最低版本 14，已验证版本 14（V13 请使用 2.0.0 之前的版本） |
| 系统 ID | `xjzl-system` |
| 界面语言 | 简体中文 |
| 必需模组 | [socketlib](https://github.com/manuelVo/foundryvtt-socketlib) |
| 源码版本 | 见 [`system.json`](system.json) |
| 已发布版本 | 见 [Releases](https://github.com/wdilb/fvtt-system-xjzl-system/releases) |

系统仅面向 Foundry VTT V14（V13 请使用 2.0.0 之前的版本）。玩家使用权限代理、物资交易及部分自动结算功能时，需要至少一名 GM 在线。

## 安装

本 README 描述当前分支源码；在线安装内容以对应发布清单的兼容声明为准。

### 使用 Manifest URL 安装

Manifest URL 指向 `master` 分支，Foundry 可以据此检查更新。安装前请核对该分支 `system.json` 中的兼容版本；测试未发布改动时使用下方的源码安装方式。

1. 打开 Foundry VTT 的 **Setup** 页面，进入 **Game Systems**。
2. 点击 **Install System**。
3. 将以下地址粘贴到 **Manifest URL** 输入框并确认安装：

   ```text
   https://raw.githubusercontent.com/wdilb/fvtt-system-xjzl-system/master/system.json
   ```

4. 创建或进入世界前，确认必需模组 `socketlib` 已安装并启用。

<details>
<summary>手动安装发布包</summary>

1. 打开项目的 [Releases](https://github.com/wdilb/fvtt-system-xjzl-system/releases) 页面。
2. 下载目标发布版本中的 `xjzl-system.zip`。
3. 解压后确认系统目录名为 `xjzl-system`。
4. 将目录放入 Foundry 用户数据目录下的 `Data/systems/`。
5. 重启 Foundry VTT。

</details>

<details>
<summary>安装仓库源码</summary>

源码安装仅适合测试尚未发布的改动。

1. 下载所需版本对应的仓库分支源码。
2. 将解压后的目录重命名为 `xjzl-system`。
3. 将目录放入 Foundry 用户数据目录下的 `Data/systems/`。
4. 重启 Foundry VTT。

</details>

## 快速开始

1. 使用本系统创建一个 Foundry 世界，并确认 `socketlib` 已启用。
2. 新建 `character` 类型的 Actor。建议对空白角色使用标题栏中的 **建卡向导**；完成向导会重置该角色已有的物品和数据。
3. 从合集目录打开 **江湖万卷阁**，浏览或拖入内功、武学、装备及其他系统内容。
4. 多人游戏时保持一名 GM 在线，以便处理权限代理、玩家结算和物资节点事务。领取、存入或买卖物品时，请打开物资节点，在工作台选择角色并操作。

### 多人游戏与进阶操作

GM 可在万卷阁的随机抽取窗口向在线玩家派发宝匣，并设置「抽 N 选 K」。玩家启封确认后，结果进入聊天栏，可点击卡片条目查看详情，也可拖拽其中的物品。活动 GM 刷新、离线或交接后，未领取的宝匣失效。

需要选目标的招式会进入瞄准。单选时点中即出招，按 Shift 切换多选后可用 Enter 确认，右键或 Esc 取消瞄准。支持调整的招式可用 Tab 或「调整」按钮修改本次参数。在编辑窗口按 Esc 会放弃本次修改并回到瞄准。

NPC、野兽、物资节点和战局可通过对应的 Actor 或 Item 类型直接创建。GM 也可在角色目录点击 **随机生成人物**，配置后依次点击 **生成预览**、**创建全部 NPC**，将角色保存到本次生成的独立文件夹。

GM 可在演武擂台筹备或抽签期间使用 **暗中定签**，预先指定对阵组合或随机轮空人选。暗签配置仅在 GM 界面显示，本轮抽签完成后自动清除。

演武擂台的对阵表支持滚轮缩放、左键拖拽平移、适屏总览和定位自己的场次。系统设置中的 **演武擂台演出动画** 仅控制本客户端，关闭后立即停止当前及排队演出，不影响他人观看和聊天战报。

### 更新旧世界前

请先备份世界，尤其是角色的修为、装备和有次数限制的药品记录。

系统合集内容有调整后，GM 可在侠界系统工具栏点击 **同步角色资源**，默认更新世界中的角色与 NPC。确认时可勾选 **包含所有场景中的非关联 Token**，额外同步 Token 上独立新增或修改的物品；未独立修改的物品继承角色卡更新，Token 已删除的物品不会恢复。无法安全迁移修为的资源会跳过，跳过或失败的条目可在同步报告中查看。

合集包中的服药次数、出招进度等自动化记录可在角色卡的 **计数器** 中查看和调整。旧世界需要同步角色资源或重新导入对应条目才能使用新版脚本。旧脚本的记录不会自动转入计数器，升级前请核对需要延续的长期记录，例如只能服用一次的药品。

## 视频教程

如果希望通过实际操作了解系统的安装与使用，可以观看[系统使用说明/教程（哔哩哔哩）](https://www.bilibili.com/video/BV1KF8d61EiV/)。

<p align="center">
  <img src="docs/images/hero-character-sheet.png" alt="侠界之旅系统角色卡总览" width="960">
</p>

## 主要功能

- **角色与成长**：支持玩家角色、NPC、野兽角色卡，以及修为投入、内功境界、武学招式、技艺和经脉成长。野兽特性可将攻击与豁免/对抗检定配置为一体流程（可要求命中后才发起），按检定结果自动扣血、扣资源或施加系统状态。
- **建卡向导**：引导完成角色基础信息、身世、性格、门派、属性及初始资源配置。
- **随机人物生成器**：GM 可按资源范围与成长条件预览、批量创建 NPC。
- **武学战斗**：处理实招、虚招、气招、架招、命中、看破、格挡、防御、伤害、治疗和濒死结算。绝招演出可在系统设置中按客户端开启或关闭。
- **群体对抗**：同次出招对多个目标发起相同条件的对抗时，发起方可选择共用一次投骰结果或分别投骰。各目标独立应对，分别结算胜负和后果。
- **状态与场景工具**：提供 Active Effect 管理、状态叠层、范围效果、通用伤害与治疗工具，以及可选的 1-2-2-2 方格移动规则。
- **江湖万卷阁**：浏览和筛选系统合集，支持合并同品级体系的分类随机抽取，也可导出自抽或派发宏。
- **角色资源同步**：GM 可将角色资源更新为系统合集内容，按匹配规则保留修为、装备状态、数量、图片和物品 ID，并查看、筛选及导出同步报告。
- **战局与战斗记录**：支持场地效果、支援 NPC、回合触发、战斗统计、动作记录和战斗评分。
- **演武擂台**：从场景控件的「侠界系统工具」打开。GM 可筹备名单、安排轮空、补抽和判胜，并选择按序晋级、重新抽签或循环决胜。玩家在首轮开启抽签后入场，为自己的角色抽签、查看对阵表与荣誉榜；后续重抽筹备期间可查看历史对阵。
- **物资节点**：可创建战利品、队伍仓库和商铺，处理库存、银两、修为奖励、隐藏掉落与需求投骰。
- **脚本扩展**：GM 和内容作者可以为物品、招式、特性及 Active Effect 编写事件脚本。

## 界面预览

以下截图按常见使用流程展示系统界面。

### 角色创建与成长

从建卡向导开始，完成角色背景、门派、内功、武学和经脉成长。

#### 建卡向导

![建卡向导中的门派选择界面](docs/images/character-wizard.png)

#### 内功与修为

![角色卡中的内功修炼界面](docs/images/cultivation-neigong.png)

#### 经脉与穴位

![角色卡中的经脉与穴位界面](docs/images/meridian-map.png)

### 战斗与场景

展示角色如何在棋盘场景中移动、选取目标并完成战斗操作。

#### 战斗场景

![战斗场景中的棋盘、范围效果和角色操作栏](docs/images/combat-scene.png)

### 合集、战局与物资

展示 GM 使用频率较高的内容管理工具。

#### 江湖万卷阁

![江湖万卷阁的合集浏览与筛选界面](docs/images/compendium-browser.png)

#### 战局配置

![战局配置中的支援效果界面](docs/images/encounter-support.png)

#### 战利品物资节点

![战利品节点界面，展示物品和修为奖励](docs/images/loot-node.png)

## 脚本引擎

系统支持为内功、武学招式、装备、特性和 Active Effect 添加脚本，用于参与属性计算、出招、命中、防御、资源变化和回合结算等流程。

例如，下面的 `hit` 脚本会在攻击命中后给目标添加“点穴”状态：

```javascript
if (!args.isHit || !args.target) return;

await game.xjzl.api.effects.addEffect(args.target, "dianxue");
```

GM 与内容作者可参阅[脚本引擎手册](docs/SCRIPT_ENGINE.md)，了解触发器、上下文变量、执行顺序和公共 API。

## 数据质量说明

合集包数据由 AI 辅助转换和录入，可能存在数值错误、字段遗漏、格式异常或描述偏差。跑团时请以规则原文为准；发现问题可通过下方渠道反馈。

提交问题时，建议附上 Foundry 版本、系统版本、复现步骤，以及浏览器控制台中的 `XJZL |` 日志。

## 开发与发布

源码可直接放入 Foundry VTT 的 `systems` 目录运行，无需构建。运行自动化测试或制作发布安装包需要 Node.js 22 或更高版本；首次使用或依赖锁文件变化后运行 `npm ci`。Windows 可双击根目录的 `release.cmd`，也可在项目根目录运行：

```powershell
npm run release
```

安装包生成于 `dist/xjzl-system-<版本>-<随机后缀>/xjzl-system.zip`。发布前更新 `system.json` 的版本和下载地址，关闭 Foundry 后打包，并用生成的安装目录完成实际运行验收。

模组可接入[动作计数器](docs/ACTION_TRACKER.md)和[目标选择会话](docs/TARGET_SELECTION.md)。

## 联系与反馈

- GitHub Issues：[问题与功能建议](https://github.com/wdilb/fvtt-system-xjzl-system/issues)
- [侠界交流群](https://qm.qq.com/q/mJfeP61BwQ)
- [系统反馈](https://qm.qq.com/q/GOBpPre68q)

## 致谢

感谢一气长虹与安迪亚在项目开发期间的关注、交流与测试。

## 许可与素材

项目代码采用 [MIT License](LICENSE)。规则内容、合集数据及第三方素材不因代码使用 MIT License 而自动变更其原有权利或许可条件。

系统内大部分图像素材由 AI 生成，其他图像素材由《侠界之旅》官方提供。合集抽取演出使用的音频及其许可信息见 [`assets/sounds/compendium-draw/SOURCES.md`](assets/sounds/compendium-draw/SOURCES.md)。

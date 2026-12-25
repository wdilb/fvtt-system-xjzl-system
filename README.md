# 侠界之旅系统

![Foundry VTT 14](https://img.shields.io/badge/Foundry_VTT-14-orange)
[![License: MIT](https://img.shields.io/badge/License-MIT-green)](LICENSE)

在 Foundry VTT 14 中游玩《侠界之旅》。玩家可以拜入门派、修习内功、打通经脉，在擂台上与群侠切磋。GM 可以批量生成 NPC、安排战局、派发宝匣，系统会自动处理命中、伤害和状态效果等常见结算。

**系统开发与维护：[Tiwelee](https://github.com/wdilb)**

[![侠界交流群](https://img.shields.io/badge/侠界交流群-967477288-blue)](https://qm.qq.com/q/mJfeP61BwQ)
[![系统反馈](https://img.shields.io/badge/系统反馈-818849921-blue)](https://qm.qq.com/q/GOBpPre68q)
[![联系作者](https://img.shields.io/badge/联系作者-273437679-12B7F5)](https://wpa.qq.com/msgrd?v=3&uin=273437679&site=qq&menu=yes)

[功能展示](#功能展示) · [安装](#安装) · [更新旧世界](#更新旧世界) · [脚本扩展](#脚本扩展) · [视频教程（哔哩哔哩）](https://www.bilibili.com/video/BV1KF8d61EiV/)

<p align="center">
  <img src="docs/images/hero-character-sheet.png" alt="侠界之旅系统角色卡总览" width="960">
</p>

## 功能展示

### 角色创建与成长

玩家可以在建卡向导中选择身世、性格和门派，分配初始属性。随着角色成长，玩家可以在角色卡上投入修为、提升内功境界，查看学过的招式和打通的穴位。

**建卡向导**

![建卡向导中的门派选择界面](docs/images/character-wizard.png)

**内功与修为**

修炼内功、招式和技艺篇章时，自动投入优先使用专属修为，自动返还优先退回通用修为。同一角色有多名拥有者在线时，投入和返还都需要 GM 在线。

![角色卡中的内功修炼界面](docs/images/cultivation-neigong.png)

**经脉与穴位**

![角色卡中的经脉与穴位界面](docs/images/meridian-map.png)

### 武学与战斗

实招、虚招、气招、架招各有应对。系统处理命中、看破、格挡和伤害结算，也支持状态叠加与范围效果。群体对抗时，出招方可以共用一次投骰结果或分别投骰，每个目标独立应对、判定胜负。

![战斗场景中的棋盘、范围效果和角色操作栏](docs/images/combat-scene.png)

### 江湖万卷阁

内功、武学、装备和野兽图鉴都能在万卷阁中检索和筛选。GM 还可以按类别和品级随机抽取物品，向玩家派发宝匣，让他们从中挑选奖励。

![江湖万卷阁的合集浏览与筛选界面](docs/images/compendium-browser.png)

### 战局与演武擂台

GM 可以批量生成 NPC，为战局安排援军、场地效果和回合事件。战斗记录保留了每一场的动作明细、统计和评分。

演武擂台支持抽签、轮空、晋级和循环决胜。玩家可以亲自抽签，在对阵表上查看自己的场次，赛后查阅荣誉榜。

![战局配置中的支援效果界面](docs/images/encounter-support.png)

### 战利品、仓库与商铺

队伍可以通过需求投骰分配战利品，在共享仓库存取物品和银两，也可以到商铺买卖装备。战利品还支持隐藏掉落和修为奖励。

![战利品节点界面，展示物品和修为奖励](docs/images/loot-node.png)

## 安装

本系统使用简体中文，适用于 **Foundry VTT 14**。使用 V13 时，请选择 [2.0.0 之前的版本](https://github.com/wdilb/fvtt-system-xjzl-system/releases)。

在 Foundry 的 **Setup → Game Systems → Install System** 中，将以下地址粘贴到 **Manifest URL** 输入框并确认安装。

```text
https://raw.githubusercontent.com/wdilb/fvtt-system-xjzl-system/master/system.json
```

安装 [socketlib](https://github.com/manuelVo/foundryvtt-socketlib)，并在世界中启用。物资交易和部分自动结算需要至少一名 GM 在线。

<details>
<summary>手动安装发布包或测试源码</summary>

从 [Releases](https://github.com/wdilb/fvtt-system-xjzl-system/releases) 下载 `xjzl-system.zip`，或下载目标分支的源码以测试未发布的改动。解压后将系统目录命名为 `xjzl-system`，放入 Foundry 用户数据目录的 `Data/systems/` 下，然后重启 Foundry。

</details>

**首次建卡请使用空白角色。** 建卡向导位于角色卡标题栏的「切换控件」菜单中，完成向导会重置原有物品和数据。

## 更新旧世界

**升级前请先备份世界**，并核对角色修为、装备和限次药品的使用记录。旧脚本记录不会自动转入角色卡的「计数器」，需要延续的记录可手动补录。

要让已有角色使用新版合集脚本，GM 可以重新导入相关条目，或使用「同步角色资源」批量更新角色和 NPC。同步范围可扩展到场景中的非关联 Token。系统会跳过无法安全迁移修为的条目，并在同步报告中列出跳过或失败的项目。

## 脚本扩展

GM 和内容作者可以用脚本自定义物品、招式、特性和状态效果的触发条件与结算方式，详见[脚本引擎手册](docs/SCRIPT_ENGINE.md)。

## 反馈与交流

合集数据由 AI 辅助录入，数值和描述可能有误，跑团时请以规则原文为准。

欢迎通过 [GitHub Issues](https://github.com/wdilb/fvtt-system-xjzl-system/issues) 或[系统反馈群](https://qm.qq.com/q/GOBpPre68q)提交问题和建议。报告故障时，请尽量附上 Foundry 版本、系统版本、复现步骤和浏览器控制台中的 `XJZL |` 日志。

## 致谢

感谢一气长虹与安迪亚在项目开发期间的关注、交流与测试。

## 许可与素材

项目代码采用 [MIT License](LICENSE)。规则内容、合集数据及第三方素材不因代码使用 MIT License 而自动变更其原有权利或许可条件。

系统内大部分图像素材由 AI 生成，其他图像素材由《侠界之旅》官方提供。合集抽取演出使用的音频及其许可信息见 [`assets/sounds/compendium-draw/SOURCES.md`](assets/sounds/compendium-draw/SOURCES.md)。

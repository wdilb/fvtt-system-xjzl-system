# 维护与发布

本文供系统维护者使用。玩家与 GM 请看[安装及使用说明](../README.md)，编写招式与状态脚本请看[脚本引擎手册](SCRIPT_ENGINE.md)。

## 数据从哪里来

- `system.json` 加载 `xjzl-system.mjs`。初始化时注册文档、数据模型、卡片与设置。界面、文档、战斗事件按入口的注册顺序分发到 `module/hooks/`。
- socketlib 就绪时由 `module/socket.mjs` 注册处理器。业务模块从 `module/socket-client.mjs` 获取客户端。跨用户写入先核对[执行端和权限](SOCKET.md)。
- 世界就绪时 `module/api.mjs` 安装公开接口。模组通过[动作计数](ACTION_TRACKER.md)和[目标选择](TARGET_SELECTION.md)接入，避免导入构建后可能不存在的源码路径。
- 角色与物品保存数据由文档方法写入，派生计算见 `module/data/`。合集源文件在 `data/`，修改后需重新生成对应合集。世界中已导入的物品仍须单独同步。仅在有备份的开发环境中录入和验证。

## 本地回归

运行 `npm test`。专项验证可运行 `node --experimental-vm-modules --test tests/container-transaction.test.mjs`。启动模拟比较注册与脚本行为，窗口和跨客户端更新需要另行验证。

## 构建

源码可直接放入 Foundry VTT 的 `systems` 目录运行，无需构建。运行自动化测试或制作发布安装包需要 Node.js 22 或更高版本；首次使用或依赖锁文件变化后运行 `npm ci`。Windows 可双击根目录的 `release.cmd`，也可在项目根目录运行：

```powershell
npm run release
```

安装包生成于 `dist/xjzl-system-<版本>-<随机后缀>/xjzl-system.zip`。发布前更新 `system.json` 的版本和下载地址，关闭 Foundry 后打包，并用生成的安装目录完成实际运行验收。

## 安装包验收

1. 在独立测试数据目录解压 ZIP，确认系统能加载并启用 socketlib。进入测试世界，刷新后查看控制台的 XJZL 日志。
2. 新建空白角色，分别测试向导取消与完成。核对物品、修为、面板，重新打开检查持久化。
3. 用 GM 和玩家两个独立会话核对权限、库存与余额。测试连点、余额不足、活动 GM 切换。核对聊天通知次数与最后余额。
4. 测试多目标命中与未命中、手动裁定、状态增删、回合切换和脚本例子。检查重渲染后操作按钮仍可用。

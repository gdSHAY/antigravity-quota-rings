<div align="center">

<img src="assets/hero-banner.svg" alt="反重力额度监控插件 Banner" width="100%" />

# 反重力额度监控插件

**Antigravity Quota Rings** — 专为 Google Antigravity 2.0 打造的**零依赖、无更新弹窗、不修改 `app.asar`** 的左侧边栏双半环额度与性能监控插件。

[![Version](https://img.shields.io/badge/version-1.1.0-0ea5e9?style=flat-square)](plugin.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0%20npm%20packages-10b981?style=flat-square)](#架构与工作原理)
[![Context Overhead](https://img.shields.io/badge/MCP%20context%20tokens-0-8b5cf6?style=flat-square)](#架构与工作原理)
[![Antigravity](https://img.shields.io/badge/Antigravity-2.0%20~%202.40%2B-f59e0b?style=flat-square)](#安装与使用)
[![License](https://img.shields.io/badge/license-MIT-3b82f6?style=flat-square)](LICENSE)

</div>

---

## 为什么做这个插件？

相比功能庞大但频繁提示更新的监控面板，你可能只想要一个**安静贴在左下角「设置」上方、一眼看清剩余额度、同时需要时又能点开完整测速与上下文占用**的工具：

- **无任何更新弹窗与外网检查**：纯本地运行，绝不请求 GitHub 检查更新，也不往聊天上下文注入任何 MCP 工具（`tools/list` 返回 `[]`，消耗 **0 Token**）。
- **零外部 npm 依赖**：完全基于 Node.js 22+ 原生 `fetch` 与原生 `WebSocket` 实现，克隆即用，无需 `npm install`。
- **非侵入式挂载**：不修改 Antigravity 本体 `app.asar` 与应用二进制文件，客户端自动升级后依然可用（已兼容 Antigravity `v2.40.0+` 的 `http://127.0.0.1` 窗口协议）。
- **直观「电量式」双半环**：有颜色代表**剩余可用额度**，深灰空槽代表**已消耗**；**上半环 = 5 小时限额，下半环 = 每周限额**，同时覆盖 **Gemini** 与 **Claude & GPT** 两个配额池。

---

## 实机演示截图

<table>
  <tr>
    <td align="center" width="32%">
      <img src="assets/demo-sidebar.png" alt="左侧边栏常驻双半环" />
      <br />
      <b>1. 常驻左侧「设置」上方</b>
      <br />
      <sub>左环 Gemini、右环 Claude &amp; GPT<br />上 5h / 下周限，含三级预警变色与右上角 <code>···</code></sub>
    </td>
    <td align="center" width="68%">
      <img src="assets/demo-hover.png" alt="悬停查看精确额度与重置倒计时" />
      <br />
      <b>2. 悬停弹出速览浮窗</b>
      <br />
      <sub>鼠标移入卡片即显示精确小数百分比与各自重置倒计时，左击卡片立即刷新</sub>
    </td>
  </tr>
  <tr>
    <td align="center" colspan="2">
      <img src="assets/demo-detail.png" alt="点击右上角三个点展开完整详情面板" width="460" />
      <br />
      <b>3. 点击右上角 <code>···</code> 展开完整详情面板</b>
      <br />
      <sub>四格实时测速/延迟/费用 · 10 项上下文分段进度条与精确 Token 明细 · 4 条可用额度条与会员等级</sub>
    </td>
  </tr>
</table>

---

## 图文功能详解

<img src="assets/anatomy-guide.svg" alt="反重力额度监控插件图文结构与三层交互图解" width="100%" />

### 全部功能清单

| 模块 | 功能细节 | 说明 |
| :--- | :--- | :--- |
| **双半环常驻卡片** | 紧贴左侧边栏「设置」按钮正上方 | 自动适配深色 / 浅色主题；侧边栏收起时自动隐藏；`MutationObserver` 防重绘丢失 |
| **双池双周期监控** | Gemini 池 + Claude & GPT 池 | **上半环**显示 `5h` 剩余，**下半环**显示 `周限` 剩余；环中心同步展示两行百分比数字 |
| **直观电量式着色** | 有色 = 可用剩余，空槽 = 已消耗 | 剩余 `>30%` 为天蓝 / 翠绿，`15%~30%` 变琥珀预警，`≤15%` 变红告急；兼容 Proto3 耗尽省略字段 |
| **悬停速览浮窗** | 鼠标移入卡片即弹出 | 显示精确百分比（1 位小数）与重置倒计时（如 `3小时 38分后重置`），Portal 挂载不被边栏裁切 |
| **点击即时刷新** | 点击卡片或详单内 `↻ 刷新` 按钮 | 立刻触发后台向本地 Language Server 拉取最新配额与当前会话状态 |
| **四格实时测速** | 点击右上角 `···` 展开详情 | **输出速度**（含模型短名）、**首字延迟**（含均值）、**平均速度**（有效/总步数）、**本次费用**（含累计估算美元） |
| **10 项上下文窗口** | 彩色分段进度条 + 双列精确统计 | 细分 **工具结果、模型回复、子代理通知、技能、系统工具、系统提示词、用户消息、用户规则、MCP 工具、压缩摘要** |
| **4 池可用额度条** | 账号订阅等级 + 4 条进度条 | 显示账号等级（如 `Google AI Pro`）与 4 项独立周期剩余百分比及重置时间 |
| **按需低耗轮询** | 闲置零轨迹开销 | 平时仅每 15 秒查询一次配额摘要；仅当 `···` 详情浮窗打开时才按 3.5 秒间隔读取当前会话轨迹 |
| **跨平台与版本兼容** | Windows / macOS / Linux | 同时匹配 `http://`（Antigravity `2.40.0+`）与 `https://` 本地调试页；自动发现 `hub_*.json` |

---

## 架构与工作原理

插件由一个 **0 工具 MCP 保活入口**、一个 **Node.js CDP 守护进程**、一个 **本地 Language Server RPC 客户端** 和一个 **Shadow DOM 前端组件** 组成：

```mermaid
flowchart LR
    AGY["Antigravity 宿主"] -->|"启停托管 (0 工具 MCP stdio)"| MCP["server/mcp-entry.mjs"]
    MCP -->|"拉起与守护 / SHUTDOWN_DISPOSE"| DAEMON["server/bridge-daemon.mjs"]
    DAEMON -->|"1. 查询配额与轨迹 (HTTP + CSRF)"| LS["本地 Language Server"]
    DAEMON -->|"2. 注入与状态推送 (CDP WebSocket)"| UI["server/widget.js (Shadow DOM)"]
    UI -->|"常驻双环 / 悬停速览 / ··· 详情浮窗"| SIDEBAR["左侧边栏「设置」上方"]
```

### 目录结构

```text
quota-rings/
├── plugin.json                # Antigravity 插件清单
├── mcp_config.json            # 0 工具 MCP 保活配置（quota-rings_host）
├── assets/
│   ├── logo.svg               # 插件图标
│   ├── hero-banner.svg        # 门面横幅图
│   ├── anatomy-guide.svg      # 双半环与三层交互图解
│   ├── demo-sidebar.png       # 实机截图：左侧边栏常驻双环
│   ├── demo-hover.png         # 实机截图：悬停速览浮窗
│   └── demo-detail.png        # 实机截图：点击 ··· 展开完整详单
├── server/
│   ├── mcp-entry.mjs          # 0 工具 MCP JSON-RPC 2.0 守护入口
│   ├── bridge-daemon.mjs      # DevToolsActivePort 探测与 CDP WebSocket 桥接
│   ├── quota-client.mjs       # Language Server 发现、配额归一化、测速与 10 项上下文解析
│   └── widget.js              # 自包含 Shadow DOM 双半环卡片与详单浮窗
└── test/
    └── quota-rings.test.mjs   # Node 内置测试套件（8 项单测）
```

---

## 安装与使用

### 前置条件

1. **Node.js 22+**（脚本依赖原生 `fetch` 与全局 `WebSocket`）。
2. Antigravity 启动时需开启远程调试端口参数 **`--remote-debugging-port=0`**（供本地 CDP 挂载左侧边栏组件）：
   - **Windows**：在启动 Antigravity 的快捷方式目标末尾或启动脚本（如 `Antigravity-Proxy.vbs`）中追加 `--remote-debugging-port=0`。
   - **macOS / Linux**：在启动命令或 `.desktop` 启动项中追加 `--remote-debugging-port=0`。

### 安装方式一：放在任意目录并通过 `plugins.json` 注册（推荐，不占 C 盘）

1. 将本仓库克隆到任意目录（例如 `D:\plugins\quota-rings`）：
   ```powershell
   git clone https://github.com/gdSHAY/antigravity-quota-rings.git "D:\plugins\quota-rings"
   ```
2. 编辑 `~/.gemini/config/plugins.json`（若不存在则新建），写入插件父目录路径：
   ```json
   {
     "entries": [
       {
         "path": "D:\\plugins"
       }
     ]
   }
   ```
   > **提示**：Windows 上 Antigravity 插件扫描器会跳过目录联接（Junction），使用 `plugins.json` 注册是官方支持的跨盘加载方案。

### 安装方式二：直接放入 Antigravity 默认全局插件目录

```bash
git clone https://github.com/gdSHAY/antigravity-quota-rings.git ~/.gemini/config/plugins/quota-rings
```

### 启用插件

1. 在 Antigravity 左侧边栏打开 **Customizations → Installed**，确认 **配额双环（`quota-rings`）** 处于开启状态。
2. 若 Antigravity 之前未使用 `--remote-debugging-port=0` 启动，彻底退出并带参数重新启动一次 Antigravity，左侧边栏 **「设置」上方** 即可立即出现双半环卡片。

---

## 隐私安全与测试

- **纯本地数据流**：仅访问本机 `127.0.0.1` 回环端口上的 Antigravity Language Server 与 CDP 接口，不向任何外部服务器发送账号凭证、聊天记录或遥测数据。
- **运行单元测试**：
  ```bash
  node --test test/quota-rings.test.mjs
  ```

---

## License

基于 [MIT License](LICENSE) 开源。

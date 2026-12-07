# 论文白板 · Paper Canvas

把一篇难读的论文摊成一张无限画布：长串符号化公式拆成**预生成的多步推导链**和可拖动的玩具实验，引言和相关工作压成一句话摘要，中英文在原位互换，直接在论文上手写批注，框选任意一段交给 AI 讲。

当前内置 π0.5（Physical Intelligence, arXiv 2504.16054）的完整推导包，其他论文拖入 `.tex` 源码进入通用模式。

▶ **宣传片（55 秒）**：[paper-canvas-promo.mp4](https://github.com/Annoyingwinter/paper-canvas/releases/download/v1.0.0/paper-canvas-promo.mp4)

## 免费版与进阶版

| | 免费开源版（本仓库） | 进阶版（规划中） |
|---|---|---|
| 无限画布、内容折叠、手写/荧光笔/文字批注 | ✅ | ✅ |
| `T`/`F` 原位中英互换、框选问 AI | ✅ 自带 DeepSeek Key 或用客户端 AI | ✅ 免 Key 直接用 |
| MCP 工具与 Antigravity / Claude Desktop 等接入 | ✅ | ✅ |
| 预生成推导链 + 玩具实验 | π0.5 内置推导包 | 任意 arXiv 论文一键生成，精选推导包库持续更新 |
| 部署方式 | 自己本机或 Vercel / Cloudflare 部署 | 托管在线版，打开就用 |
| 笔记 | 浏览器本地 / 本机磁盘 | 云同步、多设备、导出带推导链的 Markdown / PDF、课题组共享批注 |

**发布节奏**：新功能先在私有仓库迭代，稳定的旧版本会陆续开源到本仓库。进阶版上线后会在这里更新入口。

## 核心功能

- **纯白无限画布 + 内容压缩**：论文直接铺在画布纸面上（无内嵌滚动框），引言/相关工作/实验细节/附录默认折叠为精炼摘要，核心方法与公式直接展开。
- **预生成多步公式推导链**：挂在原文具体公式上（含行内公式），点击或拉线展开「符号表 → 带操作标注箭头的步骤卡 → 可交互玩具例子」，区分数学推导与作者设计选择。
- **纸面矢量手写与自由文字**：细笔、正片叠底荧光笔、整笔橡皮擦与任意位置点击打字；笔迹和卡片锚定到论文章节与段落，折叠章节不漂移，正文笔迹按中英文语言自动分层（页边批注常驻）。
- **DeepSeek 全文理解 + 框选提问**：整篇论文作为稳定前缀送入 DeepSeek（命中前缀缓存），按 `Q` 框选任意段落、公式或推导卡即可流式提问并多轮追问。
- **`T`/`F` 原位中英互换**：按 `T` 切换全文、悬停段落按 `F`（或点左侧 `⇄`）切换单段，阅读位置不跳动；中文模式下核心公式依然可展开推导链。
- **版权安全 & 引擎解耦**：仓库不内置论文原文；本地拖入 arXiv `.tex` 源码解析并保存在浏览器 IndexedDB。内置 `π0.5` 推导包，拖入其他 `.tex` 自动进入通用白纸模式。

## 快速开始（本机）

需要 Python 3.10+（零第三方依赖）：

```bash
cp .env.example .env
# 可选：在 .env 中填入 DEEPSEEK_API_KEY（也可以启动后在页面右上角「设置」里填写）
python server.py
```

浏览器打开：`http://127.0.0.1:8765/pi05-canvas/`

把论文的 arXiv LaTeX 源码（如 `main.tex`）直接拖进画布即可开始阅读。

### 快捷键

| 按键 | 功能 |
|---|---|
| `V` / `P` / `A` / `Q` | 切换 阅读 / 手写 / 文字 / 框选问 AI |
| `T` | 全文 原文 ⇄ 中文 原位互换 |
| `F` | 悬停段落 原文 ⇄ 中文 单段互换 |
| `Space + 拖拽` / 滚轮 | 平移画布 |
| `Ctrl + 滚轮` / 双指捏合 | 缩放画布 |
| `Ctrl + Z` / `Ctrl + Shift + Z` | 撤销 / 重做手写笔迹 |

## 部署到个人网站

前端与薄代理 `/api/chat`（[deploy/proxy-core.mjs](deploy/proxy-core.mjs)）解耦，已配好两种零运维上线方式：

### 方式 A：Vercel（最简单，连 GitHub 自动部署）
1. 登录 [Vercel](https://vercel.com/) → **Add New Project** → 导入本仓库 `paper-canvas`（无需构建命令，Framework Preset 选 `Other`）。
2. 如需给所有人免填 Key 使用，在 Vercel 项目 **Environment Variables** 中添加 `DEEPSEEK_API_KEY`（也可以留空，让访客在右上角「设置」里填自己的 Key）；建议公开部署设置 `ALLOW_CUSTOM_API_BASE=false`。
3. 点击 Deploy 即可通过 `https://<你的域名>/` 直接访问（已由 `vercel.json` 自动跳到 `/pi05-canvas/`，`/api/chat` 走 Vercel Edge Runtime 流式转发，`.vercelignore` 自动排除 `.env`、`src/`、`tests/` 与旧备份）。

### 方式 B：Cloudflare Workers（免费额度高，国内访问更稳）
```bash
# 可选：写入服务端默认 Key（不填则访客 BYOK）
npx wrangler secret put DEEPSEEK_API_KEY

# 一键部署静态资源 + /api/chat Worker
npx wrangler deploy
```
配置文件见 `wrangler.toml` 与 `cloudflare/worker.js`（默认已关闭公网自定义 Base URL，静态资源严格只打包 `pi05-canvas/` 并忽略旧备份）。

## MCP 形态（在客户端内直接用）

同一个 Node.js MCP Server（`mcp/src/server.mjs`）同时支持两种客户端形态：

1. **Antigravity MCP App（嵌入式交互白板）**：
   - 在侧边栏 `+` 菜单和左侧全局导航提供「论文白板」入口，直接嵌入完整纯白无限画布（支持手写、自由文字、推导链、中英互换、本地磁盘持久化）。
   - 在对话侧栏打开时，划选任意正文/30 秒速览/中文摘要/对比表/推导卡或按 `Q` 框选，可直接点「发给对话 AI 细讲」或「附到下条消息」（免配 API Key）；按 `T`/`F` 中英互译也支持直接用当前对话客户端 AI 自动翻译并原位写回纸面（可在设置中切换「自动 / 客户端 AI / DeepSeek」）。
2. **标准 stdio MCP 工具（Claude Desktop / Cursor / Cherry Studio / Antigravity 通用）**：
   - `open_paper_canvas`：打开或跳转论文白板（支持 `paper_hash` / `formula_id` / `section`，空参数直接打开上次阅读论文）
   - `load_arxiv_paper`：输入 arXiv ID/链接（如 `2504.16054`）自动下载并解压官方 LaTeX 源码，或读取本地 `.tex` 文件
   - `list_papers`：列出已缓存论文与笔记/笔迹统计
   - `read_paper_section`：按章节名或序号读取清洗后的正文与原始 LaTeX 公式
   - `get_derivation_chain`：查询 π0.5 内置公式推导链（`F1`–`F9`）
   - `get_untranslated_units` / `save_translations`：读取未翻译段落并由客户端模型直接写回中文译文（免 DeepSeek API Key）
   - `list_notes` / `save_note`：导出或追加阅读笔记（与白板磁盘数据实时同步）

### 安装依赖与构建单文件 UI

需要 Node.js 20+：

```bash
cd mcp
npm install
npm run build   # 生成单文件 mcp/dist/app.html（< 500 KB）
```

### 方式 1：作为 Antigravity 插件使用

将 `mcp/plugin-template/` 复制到 `~/.gemini/config/plugins/paper-viz/`，把其中的 `mcp_config.example.json` 改名为 `mcp_config.json`，并将 `<ABS_PATH_TO_PAPER_VIZ_REPO>` 替换为本仓库绝对路径（无需重启，Antigravity 自动发现）。

### 方式 2：在 Claude Desktop / Cursor / Cherry Studio 中接入

参考 `mcp/plugin-template/claude_desktop_config.example.json`，在客户端的 MCP 配置中添加：

```json
{
  "mcpServers": {
    "paper-viz": {
      "command": "node",
      "args": [
        "/绝对路径/paper-canvas/mcp/src/server.mjs",
        "--data-dir=/绝对路径/paper-viz-data"
      ]
    }
  }
}
```

## 运行测试

需要 Python 3.10+ 与 Node.js 20+（核心测试零外部依赖，MCP 集成测试需先在 `mcp/` 运行 `npm install`）：

```bash
python -m unittest discover -s tests -v
node --test tests/*.mjs
```

## 目录结构

```
server.py                   本地静态托管 + DeepSeek /api/chat 代理
deploy/proxy-core.mjs       Web / Edge / MCP 共用的安全转发内核（SSRF 防护）
api/                        Vercel Edge Functions (/api/chat, /api/health)
cloudflare/                 Cloudflare Workers 静态资源 + 代理入口
mcp/
  package.json              隔离的 MCP 依赖 (@modelcontextprotocol/sdk, ext-apps, esbuild, zod)
  build-ui.mjs              单文件 MCP App UI 打包器 -> mcp/dist/app.html
  src/
    server.mjs              双模式 stdio MCP Server (7 模型工具 + 6 应用私有工具 + ui:// 资源)
    app-entry.js            MCP Apps SDK 桥接与磁盘持久化适配器
    data-store.mjs          原子 JSON 本地磁盘持久化
    arxiv.mjs               arXiv ID 校验与安全纯 JS tar/gzip LaTeX 提取器
  plugin-template/          Antigravity 插件与 Claude Desktop/Cursor 配置模板
pi05-canvas/
  index.html                极简纯白画布入口
  styles.css                纯白工作室样式
  js/
    app.js                  画布引擎、折叠排版、推导链与 hostAdapter 注入点
    latex.js                LaTeX 宏展开、编号还原、自动折叠与摘要生成
    ink.js                  矢量手写、章节锚定与语言分层
    deepseek.js             DeepSeek 前缀缓存、SSE/JSON 问答与批量翻译
    storage.js              IndexedDB 按论文隔离持久化
    toys.js                 交互式玩具例子组件库
  papers/
    pi05.js                 π0.5 解耦论文包（不含原文）
tests/                      Python 与 Node 自动化测试
```

## 许可证

[MIT](LICENSE)。论文原文版权归原作者所有，本仓库不包含任何论文原文；内置推导包中的讲解与例子为本项目原创。

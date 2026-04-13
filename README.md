# harness_viewer

[中文](./README.md) | [English](./README.en.md)

`harness_viewer` 是一个用于研究 coding agent harness 的本地可视化工具。它把 Claude Code 或 Codex 的 API base URL 指到本地代理，截获每一次请求和响应，保存下来，再把相邻两次 payload 做 diff，可视化地展示 agent harness 在每一步到底发了什么。

## 用途

这个库的目标不是做通用 API 网关，而是帮助你透视 coding agent 的上下文工程细节，重点看这些问题：

- 每一轮 LLM call 的 payload 长什么样。
- 同一个任务推进过程中，相邻两次 call 到底改了哪些字段。
- agent 在 tool call、follow-up、继续推理时，payload 是怎么演化的。
- Claude Code 和 Codex 的请求头、请求体、响应体各自有什么特征。

如果你在研究 agent harness、context engineering、tool loop 或 prompt 编排，这个库就是一个“抓包 + diff + 浏览器可视化”的本地观察窗口。

## 界面预览

### 配置界面

![Harness Viewer setup view](./public/setup-view.png)

这张图展示的是启动后的配置区，主要用于把 agent 客户端接到本地 relay：

- 顶部的 provider 切换可在 `Claude Code` 和 `Codex` 之间切换。
- 中间会直接显示当前 provider 对应的 relay URL 和 upstream URL，方便复制和核对。
- 下方的步骤卡片给出最短接入流程：启动 viewer、替换客户端 base URL、开始使用 agent。
- 最下面的输入框用于修改真实上游地址，`Save upstream URL` 会把配置保存到本地。

### Viewer 界面

![Harness Viewer viewer view](./public/viewer-view.png)

这张图展示的是实际查看 payload 和 diff 的主工作区：

- 左侧 `Navigation` 用来按 session、turn、call 浏览已捕获的请求历史。
- 右侧 `Inspector` 是核心阅读区域，可以切换 `payload`、`headers`、`response`、`raw response`。
- Inspector 顶部的按钮用于控制 diff 行为，例如隐藏噪音字段、长行显示方式、`Changes only` / `Full text`、以及比较基准。
- 中央的大视图会高亮当前 call 相比对比目标的差异，方便观察 harness 每一步新增、删除或改写了哪些内容。

## 配置

### 环境搭建

要求：

- Node.js `>= 20.9.0`
- npm

安装依赖：

```bash
npm install
npm run dev
```

### 配置 upstream base URL

页面里的 `Relay configuration` 面板会保存两个 upstream：

- Claude 默认：`https://api.anthropic.com`
- Codex 默认：`https://api.openai.com/v1`

如果你希望转发到别的上游，也可以在页面里直接改，然后点击 `Save upstream URL`。

### 如何替换 base URL

#### Claude Code

Claude Code 官方支持通过 `ANTHROPIC_BASE_URL` 指定网关 / 代理地址，见 [Anthropic Claude Code LLM Gateway 文档](https://docs.anthropic.com/zh-CN/docs/claude-code/llm-gateway)。

把 Claude Code 的 base URL 指向本地 relay：

```bash
export ANTHROPIC_BASE_URL=http://localhost:3000/api/relay/claude
export ANTHROPIC_API_KEY=你的 key
claude
```

#### Codex

下面的 Codex 示例基于本机已验证的 `codex-cli 0.120.0` 写法；如果你是通过 SDK 接入，`baseUrl` 也会被传成 `openai_base_url` 覆盖。

Codex 可以用一次性覆盖，或者写进 `~/.codex/config.toml`。

一次性覆盖示例：

```bash
codex -c 'openai_base_url="http://localhost:3000/api/relay/codex"'
```

持久化配置示例：

```toml
model_provider = "relay"

[model_providers.relay]
name = "relay"
base_url = "http://localhost:3000/api/relay/codex"
wire_api = "responses"
env_key = "OPENAI_API_KEY"
requires_openai_auth = true
```

## 使用方法

最短流程如下：

1. 启动服务：`npm run dev`
2. 打开 `http://localhost:3000`
3. 在页面里选择 `Claude Code` 或 `Codex`
4. 检查并保存 upstream base URL
5. 复制页面里显示的 relay URL
6. 把你的 agent 客户端 base URL 改到这个 relay URL
7. 正常使用 Claude Code 或 Codex
8. 回到页面查看新增的 turns / calls 和 payload diff

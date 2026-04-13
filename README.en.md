# harness_viewer

[中文](./README.md) | [English](./README.en.md)

`harness_viewer` is a local visualization tool for studying coding agent harnesses. It points the API base URL of Claude Code or Codex to a local proxy, intercepts every request and response, saves them, and then diffs each payload against the previous one, so you can visually see what the agent harness did at each step.

## Purpose

The goal of this repository is not to be a general API gateway. Instead, it is meant to help you inspect the context engineering details of coding agents, with a focus on questions like these:

- What does the payload of each LLM call look like?
- During the progression of the same task, which fields changed between two adjacent calls?
- How does the payload evolve during tool calls, follow-ups, and continued reasoning?
- What are the respective characteristics of the request headers, request bodies, and response bodies of Claude Code and Codex?

If you are studying agent harnesses, context engineering, tool loops, or prompt orchestration, this repository is a local observation window for "packet capture + diff + browser visualization."

## Interface Preview

### Setup View

![Harness Viewer setup view](./public/setup-view.png)

This screenshot shows the configuration area after startup. It is mainly used to connect your agent client to the local relay:

- The provider switch at the top lets you switch between `Claude Code` and `Codex`.
- The middle section directly shows the relay URL and upstream URL for the current provider, so they are easy to copy and verify.
- The step cards below give the shortest onboarding flow: start the viewer, replace the client's base URL, and begin using the agent.
- The input field at the bottom is used to modify the real upstream address, and `Save upstream URL` persists the configuration locally.

### Viewer View

![Harness Viewer viewer view](./public/viewer-view.png)

This screenshot shows the main workspace for actually inspecting payloads and diffs:

- The `Navigation` panel on the left is used to browse captured request history by session, turn, and call.
- The `Inspector` on the right is the main reading area, where you can switch between `payload`, `headers`, `response`, and `raw response`.
- The buttons at the top of the Inspector control diff behavior, such as hiding noise fields, long-line display mode, `Changes only` / `Full text`, and the comparison target.
- The large central view highlights the differences between the current call and the selected comparison target, making it easier to see what the harness added, removed, or rewrote at each step.

## Configuration

### Environment Setup

Requirements:

- Node.js `>= 20.9.0`
- npm

Install dependencies:

```bash
npm install
npm run dev
```

### Configure the Upstream Base URL

The `Relay configuration` panel in the page stores two upstreams:

- Claude default: `https://api.anthropic.com`
- Codex default: `https://api.openai.com/v1`

If you want to forward to another upstream, you can also change it directly in the page and then click `Save upstream URL`.

### How to Replace the Base URL

#### Claude Code

Claude Code officially supports specifying a gateway / proxy address through `ANTHROPIC_BASE_URL`. See the [Anthropic Claude Code LLM Gateway documentation](https://docs.anthropic.com/zh-CN/docs/claude-code/llm-gateway).

Point Claude Code's base URL to the local relay:

```bash
export ANTHROPIC_BASE_URL=http://localhost:3000/api/relay/claude
export ANTHROPIC_API_KEY=your key
claude
```

#### Codex

The Codex example below is based on the verified `codex-cli 0.120.0` syntax on this machine. If you are integrating through the SDK, `baseUrl` will also be passed through as the `openai_base_url` override.

For Codex, you can either override it once or write it into `~/.codex/config.toml`.

One-time override example:

```bash
codex -c 'openai_base_url="http://localhost:3000/api/relay/codex"'
```

Persistent configuration example:

```toml
model_provider = "relay"

[model_providers.relay]
name = "relay"
base_url = "http://localhost:3000/api/relay/codex"
wire_api = "responses"
env_key = "OPENAI_API_KEY"
requires_openai_auth = true
```

## Usage

The shortest workflow is:

1. Start the service: `npm run dev`
2. Open `http://localhost:3000`
3. Select `Claude Code` or `Codex` in the page
4. Check and save the upstream base URL
5. Copy the relay URL shown in the page
6. Change your agent client's base URL to that relay URL
7. Use Claude Code or Codex normally
8. Return to the page to inspect the newly captured turns / calls and the payload diff

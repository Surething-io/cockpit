OpenCockpit supports 10 AI engines: Claude, Codex, Antigravity (Gemini), Grok Build, DeepSeek, GLM, Kimi, Ark, Bailian and local Ollama. Each Agent tab picks one, and tabs can mix engines freely. This page covers how to sign in to each, its models, and its limits.

Coming from `ANTHROPIC_BASE_URL` overrides or a gateway in front of Claude Code? [Claude Code with GLM, Kimi and DeepSeek — No Env Vars](/en/blog/claude-code-with-glm-kimi-deepseek/) compares that route with picking an engine per tab.

## Overview

| Engine | Sign in | Models | Images | Billing |
|---|---|---|---|---|
| [Claude](#claude) | `claude` CLI login | Pick per chat | ✅ | Anthropic; USD shown per session |
| [Codex](#codex) | `codex` CLI login | Pick per chat | ✅ | OpenAI subscription |
| [Antigravity](#antigravity) | Google sign-in via `agy` | Gemini models from `agy models` | Per model | Google account plan |
| [Grok Build](#grok-build) | `grok login` | Grok 4.7 / 4.6 / 4.5 | ✅ | xAI subscription |
| [DeepSeek](#deepseek) | API key | Live list | Per model | Prepaid balance |
| [GLM](#glm) | API key | Live list | Per model | Coding Plan quota or pay-as-you-go |
| [Kimi](#kimi) | API key | Live list, by plan tier | ✅ | Kimi Code subscription quota |
| [Ark](#ark) | API key | Plan's model table | Per model | Volcengine Ark Coding Plan |
| [Bailian](#bailian) | API key | Plan's model table | Per model | Alibaba Cloud Bailian Token Plan |
| [Ollama](#ollama) | Nothing | Whatever you pulled | Per model | Free, runs offline |

A new tab starts on **Claude**. Switching an existing tab to another engine starts a fresh session — each engine has its own conversation format. The Session Browser (grid icon at the top of the sidebar) lists sessions from every engine.

## Claude · Codex · Grok Build

These three are driven by their vendor's own tooling, and Cockpit reuses the login that tooling already has. There is nothing to paste into Cockpit.

### Claude

Cockpit's default engine, run through the Claude Agent SDK. Whatever you've set up for the `claude` CLI — subscription, project settings, MCP servers — applies in Cockpit too.

```bash
npm install -g @anthropic-ai/claude-code
claude   # follow the browser login once
```

- **Model:** New chats start with your last Claude model pick in this browser or app. If you haven't picked one, Cockpit reads `model` from `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`), and uses its built-in default if there is none. Existing sessions keep their own model.
- **Images:** PNG / JPEG / WEBP / GIF up to 5 MB each, several per message.
- **Cost:** tokens and the running USD total show on every message.
- **"Not logged in" on the first message** — run `claude` in a terminal and finish the login; Cockpit can only use a login that already works there.

### Codex

Cockpit runs OpenAI's `codex` CLI under the hood with your Codex / ChatGPT login. Install the CLI (see OpenAI's docs), run `codex` once to sign in, then pick **Codex** in the engine menu.

- **Model:** New chats start with your last Codex model pick in this browser or app. If you haven't picked one, Cockpit reads the top-level `model` from `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`), and uses its built-in default if there is none. Existing sessions keep their own model.
- **Images:** passed to the CLI as files.
- **Cost:** not shown — check your OpenAI dashboard.
- **"`codex` not found" or nothing happens** — the CLI isn't on your PATH (`codex --version` to check). For an expired login, run `codex` again.

### Grok Build

Cockpit ships a pinned copy of xAI's [Grok Build CLI](https://x.ai/cli) and drives it over ACP. Run `grok login` once (or `~/.grok/bin/grok login` if `grok` isn't on your PATH), then pick **Grok** in the engine menu. The subscription login is used even when `XAI_API_KEY` is set.

- **Model:** a fixed menu — Grok 4.7 (default), 4.6, 4.5 — plus a **Reasoning** level (Low / Medium / High, the default / Extra High), both saved per session.
- **Sessions:** resume, fork and turn deletion stay in sync with the CLI's own context. Display history lives under `~/.cockpit/grok/sessions`.
- **Cost:** not shown — check your xAI account.
- **"Grok subscription authentication failed"** — the login is missing or expired; run `grok login` again.

## Antigravity

Install Google's Antigravity CLI on the machine running OpenCockpit. Run `agy` in a terminal and sign in with Google. In a new Agent tab, choose **Antigravity** and select a Gemini model. OpenCockpit reuses your CLI sign-in. You do not need an API key.

Run `agy models` to check which models your account can use. If the list is empty, run `agy` again to check your sign-in.

**Use trusted projects only.** During chat turns, OpenCockpit automatically approves Antigravity tool calls, including file edits and shell commands.

## API-key engines

DeepSeek, GLM, Kimi, Ark and Bailian work the same way, and Ollama shares the same runtime. This section covers what they have in common; each engine's own section below only lists how it differs.

### Add a key

Pick the engine in a new tab's engine menu, click the **model picker in the tab header**, paste the key into **API Key** and save. The picker links straight to the provider's key page. The key is stored on your machine only, in `~/.cockpit/<engine>/credentials.json` — not in `settings.json`, and not in the global Settings modal. Then pick a model in the same picker.

### What runs them

They all run the open-source **[Pi](https://github.com/earendil-works/pi) coding agent**, embedded in Cockpit, against the provider's OpenAI-compatible endpoint. You get:

- Streaming replies, inline tool calls, [snapshots](/en/docs/agent/snapshots/), forking, turn deletion, and automatic compaction as the context fills up.
- The tools `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, plus `subagent`, which hands sub-tasks to child agents whose transcripts open from the parent's tool card.
- Sessions stored under `~/.cockpit/pi/sessions/`.

Not available: MCP servers, and web fetch or search.

### Models and thinking

Cockpit only runs models whose **contract** it knows: context window, output limit, whether it accepts images, and which thinking levels it takes. It keeps an audited table per provider; Ollama reports its own.

- **Thinking controls follow the model.** The tab header shows only the levels the selected model accepts — Off / Low / High / Max, High / Max, or none. A new session starts on High where the model offers it.
- **Images follow the model.** Sending an image to a text-only model fails the turn with *"Model … does not support images"*.
- **Unknown models fail with an explicit error** instead of running with guessed limits. A model that appears in a provider's live list before Cockpit knows it can't run until Cockpit is updated.

### Cost

Token counts always show. A USD figure appears only where Pi's model catalog has prices, and even then it's an estimate; the subscription plans have nothing per-token to total. Use the engine's balance or quota button, or the provider's console.

### Common issues

- **The picker says "Set API key"** — no key saved yet. It goes in the picker in the tab header, not the global Settings modal.
- **"Failed to load models" / 401** — bad, expired or wrong-product key. Paste it again and watch for stray whitespace.
- **"Model … does not support images"** — pick a model that accepts images, or another engine.

### DeepSeek

Get a key (`sk-…`) at [platform.deepseek.com](https://platform.deepseek.com/). Endpoint: `https://api.deepseek.com/v1`.

- **Models:** live from DeepSeek's `/v1/models`. Default **`deepseek-v4-pro`** — slower and smarter; the `flash` models are fast and cheap, and the only ones that accept images.
- **Balance:** DeepSeek is prepaid, so the tab has a **balance** button. It fetches only when clicked.

### GLM

Zhipu's models, sold through BigModel. Get a key at the [BigModel console](https://bigmodel.cn/apikey/platform); it's two dot-separated halves, `<id>.<secret>`, and you need both.

- **Models:** live from GLM's `/models`, which returns bare ids (no display names or context sizes). Cockpit can run these eleven: `glm-4.5`, `glm-4.5-air`, `glm-4.6`, `glm-4.7`, `glm-5`, `glm-5-turbo`, `glm-5.1`, `glm-5.2`, `glm-5.3`, `glm-5.3-flash`, `glm-5.3-flashx`. Default **`glm-5.3`**. Only the `glm-5.3-flash` models accept images. `glm-5.3` and its Flash variants always think (Low / High / Max); `glm-5.2` offers Off / High / Max; older models Off / On.
- **Quota:** on a Coding Plan, **Check quota** shows a rolling 5-hour window and a weekly one, e.g. `lite · 5h 1990/2000 · 1w 4980/5000`; it turns red when a window runs out. A pay-as-you-go key has no plan to report, so it says unavailable while chat keeps working. The link next to it opens [BigModel's usage page](https://bigmodel.cn/coding-plan/personal/usage).
- **HTTP 400 "模型不存在"** — that model isn't served to your account; pick one the picker lists.

#### Choose a region

GLM is served from two hosts, and the same key works on both:

| Region | Endpoint |
|---|---|
| **中国大陆** (mainland) | `https://open.bigmodel.cn/api/coding/paas/v4` |
| **International** | `https://api.z.ai/api/coding/paas/v4` |

The **Region** row in the GLM picker defaults from your UI language (English → International, anything else → mainland). Once you pick one it's remembered, and changing the UI language never re-routes it. Sessions aren't tied to a region, so switching is safe — try the other host if the connection is slow.

### Kimi

Moonshot's coding models, through **Kimi Code**. Get a key (`sk-kimi-…`) at the [Kimi Code console](https://www.kimi.com/code/console). Keys from the Kimi Open Platform (`platform.moonshot.cn`) are a different product and won't work.

- **Models:** live from `/coding/v1/models`, filtered by your membership tier. Cockpit can run `k3`, `k3-256k`, `k3.1-pro`, `k3.1-pro-highspeed`, `kimi-for-coding` and `kimi-for-coding-highspeed`. Default **`k3`**. All accept images and always think — Low / High / Max, except the legacy `kimi-for-coding-highspeed`, which is fixed On. The picker shows the context window Kimi reports for your account.
- **Quota:** **Check quota** shows the 7-day plan cycle and a rolling 5-hour window, e.g. `plan 100/100 · 5h 40/50`. If replies stop mid-day and it's red, wait for the reset shown on hover.

### Ark

Volcengine's (火山方舟) **Coding Plan**: DeepSeek, GLM, Kimi and Doubao models on one subscription. Subscribe on the [plan page](https://ark.volcengine.com/region:cn-beijing/subscription/coding-plan), then create an ordinary Ark key on the [API key page](https://ark.volcengine.com/region:cn-beijing/apikey) — the plan has no key type of its own.

- **Billing is set by the endpoint.** The same key also works on Ark's pay-as-you-go endpoint, but Cockpit only calls the plan's (`https://ark.cn-beijing.volces.com/api/coding/v3`). Without an active plan, that endpoint refuses with **400 `InvalidSubscription`** instead of billing you.
- **Usage:** there's no quota API. The link next to the model picker opens the plan page, the only place to see what's left.
- **Models:** the plan has no listing API, so the picker shows the plan's table below. Default **`deepseek-v4-pro`**. Every model offers Low / High / Max thinking, and all but `glm-5.3` and `glm-5.3-flash` can turn it Off.

| Family | Models | Images |
|---|---|---|
| DeepSeek | `deepseek-v4-pro`, `deepseek-v4-flash`, `deepseek-v4.1-flash`, `deepseek-v4.1-flash-economy` | `v4.1` only |
| GLM | `glm-5.4`, `glm-5.3`, `glm-5.3-flash` | All but `glm-5.3` |
| Kimi | `kimi-k3.1-pro`, `kimi-k2.8-preview` | ✅ |
| Doubao | `doubao-seed-evolving`, `doubao-seed-2.1-pro`, `doubao-seed-2.1-lite`, `doubao-seed-2.0-mini` | ✅ |

### Bailian

Alibaba Cloud's (百炼) **Token Plan**, personal edition: Qwen, DeepSeek and GLM models on one subscription, served from Beijing only. Subscribe on the [Token Plan page](https://bailian.console.aliyun.com/cn-beijing/subscription/token-plan/personal) and create the key on that same page — it starts with `sk-sp-`. An ordinary Bailian key doesn't work here, and a plan key doesn't work on pay-as-you-go.

- **Billing:** calls go to the plan's own endpoint (`https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`) and never fall back to pay-as-you-go. When the plan runs out, calls fail with **429 `insufficient_quota`**.
- **Usage:** credits show only on the plan page, linked next to the model picker.
- **Models:** the plan's table below, as with Ark. Default **`qwen4-max`**. Thinking levels differ by model; all but `glm-5.3` and `glm-5.4` can turn it Off.

| Family | Models | Images |
|---|---|---|
| Qwen | `qwen4-max`, `qwen3.8-max`, `qwen3.8-flash`, `qwen3.7-max`, `qwen3.7-plus`, `qwen3.6-flash` | All but `qwen3.7-max` |
| DeepSeek | `deepseek-v4.1-flash`, `deepseek-v4.1-flash-1017`, `deepseek-v4-pro`, `deepseek-v4-pro-0813`, `deepseek-v4-flash-0731` | `v4.1` only |
| GLM | `glm-5.4`, `glm-5.3`, `glm-5.2` | `glm-5.4` only |

## Ollama

The only engine that runs entirely on your machine: no key, no cloud, no per-token cost. Use it offline, for code that mustn't leave your laptop, or for custom models.

1. Install [Ollama](https://ollama.com/) and keep it running (the desktop app, or `ollama serve`). Cockpit doesn't start it for you.
2. Pull a model. Our pick for coding is **`qwen4:35b-a3b-q4_K_M`** (about a 37 GB download; needs Ollama 0.40.21 or later):

```bash
ollama pull qwen4:35b-a3b-q4_K_M
```

On a machine with less memory, use `qwen3.8:27b` instead (about an 18 GB download).

3. Give it a long context window (below). We run `qwen4:35b-a3b-q4_K_M` at **192K** on a GPU with 32 GB of memory.
4. Pick **Ollama** in a new tab's engine menu. The picker lists what you've pulled, with each model's context window and thinking levels. A new tab starts on the model you used last, else the first one listed.

Ollama shares the [API-key engines' runtime](#what-runs-them), so tools, snapshots and forking work the same, and image support and thinking controls follow what each model reports. A model Ollama doesn't report as tool-capable is refused with *"this model does not report tool support"*, since an agent can't work without tools.

### Set the context window

Unless told otherwise, Ollama serves a much smaller context than the model supports, and an agent fills a short window within a few tool calls. Cockpit uses the window Ollama actually serves — from the loaded runner, else the model's `num_ctx` — and compacts before it overflows.

To serve `qwen4:35b-a3b-q4_K_M` at 192K (196,608 tokens), set it for the whole server:

```bash
OLLAMA_CONTEXT_LENGTH=196608 ollama serve
```

or bake it into a model of its own, then pick `qwen4:35b-192k` in Cockpit:

```bash
cat > Modelfile <<'MF'
FROM qwen4:35b-a3b-q4_K_M
PARAMETER num_ctx 196608
MF
ollama create qwen4:35b-192k -f Modelfile
```

A long window costs memory on top of the weights. If the model fails to load or crawls, lower the number.

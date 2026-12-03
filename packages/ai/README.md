# @infinitum/ai

Every Infinitum backend reaches AI through this package. Google's Gemini API free-tier models are tried first (Gemma and other open-weight models are the fallback). A product calls `chat()` or `complete()`, and the router picks the model and host. Products never choose a model, and neither do their users.

## How switching works

- **Failover.** An error, timeout, rate limit, malformed tool call or empty reply sends the request straight to the next candidate.
- **Hedging.** If a candidate hasn't answered within `AI_HEDGE_MS` (default 5 s), the next one starts in parallel. The first good answer wins and the other request is cancelled.
- **Health.** A failing candidate cools down for a while:
  - Rate limits follow the host's `Retry-After`.
  - A bad key parks the whole host for 10 minutes.
  - A missing model parks that model.

  Cooled-down candidates recover on their own. Every caller in the process shares one router (`sharedRouter()`), so they all share this health state too.
- **Same format for every model.** Messages and tool calls use one neutral format. An agent can start on one model and finish on another.

## Hosts

Hosts are tried in this order. Set any subset of them; `AI_PROVIDER_ORDER=omniroute,cloudflare,...` reorders them.

| Variable | Host |
|---|---|
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | **Google Gemini API free tier, tried first.** Uses an AI Studio key on the theinfinitumcorp@gmail.com project (not Vertex AI, nothing paid). See [Google free tier](#google-free-tier). |
| `AI_BASE_URL` (+ `AI_API_KEY`, `AI_MODELS` or `AI_MODEL`) | Self-hosted vLLM / SGLang / llama.cpp |
| `OMNIROUTE_BASE_URL` and/or `OMNIROUTE_API_KEY` (+ `OMNIROUTE_SMART_MODEL`, `OMNIROUTE_FAST_MODEL`) | [OmniRoute](http://localhost:20128). Either variable turns it on; a local gateway needs no key. The default URL is `http://localhost:20128/v1` and the default model is `auto`. Name a combo to pin one. |
| `GROQ_API_KEY`, `CEREBRAS_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY`, `DEEPINFRA_API_KEY`, `OPENROUTER_API_KEY` | Hosted open models |
| `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_AI_TOKEN` | Cloudflare Workers AI |
| `OLLAMA_BASE_URL` | Local Ollama, e.g. `http://localhost:11434/v1` |

Deployed services can't reach an OmniRoute running on a laptop. In production, point `OMNIROUTE_BASE_URL` at a hosted OmniRoute and keep at least one backup host configured. Workers AI is the natural backup because every product's domain is already on Cloudflare.

## Google free tier

With `GEMINI_API_KEY` set, Google is the first host (an explicit `AI_PROVIDER_ORDER` still wins). Nobody names a model:

- The model list is fetched on first use and cached about 6 hours. Only `generateContent` chat models are kept; embedding, tts, image, audio, live, robotics and computer-use models are dropped.
- **smart (best):** `gemini-4-*`, newest Flash (stable first), newest Pro, `gemma-4-31b-it`, newest Flash-Lite, `gemma-4-26b-a4b-it`. **fast (auto):** newest Flash-Lite (stable first), `gemini-flash-lite-latest`, `gemma-4-26b-a4b-it`, `gemma-4-31b-it`, then newest Flash.
- Live-tested 3 Dec 2026: the free tier has no Pro quota, so a zero-limit 429 cools that model for 24 h; a 503 "high demand" cools it about 60 s. Gemma replies open with a `<thought>` block, which is stripped.
- A 429, 403, 404, 5xx or timeout cools down only that model; the router tries the next Google model, then the other hosts. The free quota is per Google project and shared by every product, so failover is immediate.
- Pins and fallbacks: `GEMINI_SMART_MODEL`, `GEMINI_FAST_MODEL`, `GEMINI_MODELS_JSON` (used only if the list call fails; otherwise `gemini-flash-latest`, `gemini-flash-lite-latest`).
- Clients never hold the key. They call the product's server or Worker.
- **Russia:** the Gemini API does not serve Russia. A "User location is not supported" 400 parks Google for 1 hour and the request falls to the other hosts. Nothing proxies around the block.
- **Privacy:** on the free tier Google may use prompts to improve its products. Never send end-to-end-encrypted content or keys to any model.

## Add any LLM by config

No code change: list providers in `AI_PROVIDERS_JSON` (a JSON array) or in a file named by `AI_PROVIDERS_FILE`. Entry fields:
`name`, `kind` (`openai` | `anthropic` | `gemini`), `baseUrl`, `apiKeyEnv` (the *name* of the env var holding the key), `smart` and `fast`
(a list tried in order, or `"auto"` to discover via `GET {baseUrl}/models`), `priority` (lower is earlier; default 500), `headers`, `enabled`.

- Google is priority 10; the other built-in hosts keep their order from 100 up; `AI_PROVIDER_ORDER` still overrides everything.
- Keys are read only from the env var you name. An entry with a literal key (`apiKey`, `token`, an `Authorization`/`x-api-key` header, or an `apiKeyEnv` that is not an env var name) is rejected. Keys are never logged.
- Same failover and cool-down rules as every host. A bad entry is skipped with one warning, never a crash. The router does not stream, so there is no streaming adapter.

```bash
# 1. An OpenAI-compatible host (Mistral; the same shape works for OpenRouter, Groq, Together, DeepSeek, xAI, vLLM, OmniRoute)
MISTRAL_API_KEY=...   # set as a secret
AI_PROVIDERS_JSON='[{"name":"mistral","kind":"openai","baseUrl":"https://api.mistral.ai/v1","apiKeyEnv":"MISTRAL_API_KEY","smart":["mistral-large-latest"],"fast":["mistral-small-latest"],"priority":20}]'

# 2. Anthropic (Messages API; baseUrl defaults to https://api.anthropic.com/v1, models discovered with "auto")
ANTHROPIC_API_KEY=...
AI_PROVIDERS_JSON='[{"name":"claude","kind":"anthropic","apiKeyEnv":"ANTHROPIC_API_KEY","smart":"auto","fast":"auto","priority":30}]'

# 3. A local Ollama (no key needed)
AI_PROVIDERS_JSON='[{"name":"local-ollama","kind":"openai","baseUrl":"http://localhost:11434/v1","smart":["qwen3:32b"],"fast":["qwen3:8b"],"priority":40}]'
```

## Models

These are the canonical ids, in tier order:

- **smart:** `gpt-oss-120b` (Apache-2.0), `qwen3-235b` (Apache-2.0), `deepseek-v3` (MIT), `gemma-4-31b` (Apache-2.0, Google)
- **fast:** `gpt-oss-20b` (Apache-2.0), `qwen3-32b` (Apache-2.0), `gemma-4-26b-a4b` (Apache-2.0, Google; keyless on Workers AI and Ollama)

The fallback catalog only includes OSI-licensed models (Gemini models are used through Google's free tier and are not part of it). Llama is excluded because its custom license isn't open source.

Each host's model names are listed in `src/catalog.ts`. Override or add names with `AI_MODEL_MAP='{"groq":{"gpt-oss-120b":"..."}}'`, without touching code.

## Use

```ts
import { sharedRouter } from "@infinitum/ai";
const ai = sharedRouter();
const text = await ai.complete("You are SCALVS.", "Summarize this thread…", { tier: "fast" });
const reply = await ai.chat({ system, messages, tools }); // tool calling for agents
```

For tests, import from `@infinitum/ai/testing`: `scriptedRouter`, `queuedRouter`, `textReply` and `toolReply` script the replies without any network.

## Free setup

Nothing here needs a paid plan.

- **Local:** OmniRoute routes to Ollama on the same machine. The `infinitum-open` combo lists the local models (qwen3:8b, gpt-oss:20b). Set `OMNIROUTE_BASE_URL=http://localhost:20128/v1` and `OMNIROUTE_SMART_MODEL=infinitum-open`. A local gateway needs no key.
- **Deployed on Cloudflare Workers:** declare the AI binding (`"ai": { "binding": "AI" }`) and add `workersAiProvider(env.AI)` to the router's providers. It runs Workers AI open models inside Cloudflare's free daily allowance with no token. When the allowance runs out, the router cools the host down and moves to the next one.

## SCALVS agent on OpenClaw (`@infinitum/ai/openclaw`)

`@scalvs <task>` (or `@scalus <task>`) in any product's chat, Ask or compose box hands the task to the SCALVS agent on an [OpenClaw](https://openclaw.ai) gateway and shows the answer, the same way `@conjure` works. It is off until `OPENCLAW_GATEWAY_URL` and `OPENCLAW_GATEWAY_TOKEN` are set on the product's server. The client is one dependency-free file, `src/openclaw/openclaw.mjs`, so products outside this monorepo get a synced copy (`node packages/ai/scripts/sync-openclaw.mjs <dest>`). Setup, routes and safety notes: [src/openclaw/README.md](src/openclaw/README.md).

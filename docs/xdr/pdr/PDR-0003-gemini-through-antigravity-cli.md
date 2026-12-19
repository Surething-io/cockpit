# PDR-0003 Gemini is offered through the Antigravity CLI (`agy acp`), not gemini-cli

Status: accepted · 2026-12-19

## Problem
People with a Google AI subscription wanted Gemini as a Cockpit engine, on their subscription
rather than an API key. The obvious route, `gemini --acp` from gemini-cli, no longer works for
them: signing in with a personal Google account now fails with "This client is no longer
supported for Gemini Code Assist for individuals", pointing at Antigravity instead. An API key
works, but bills per token and was the thing to avoid.

## Decision
- The engine is Google's Antigravity CLI, `agy acp`, shown as **Antigravity** (engine id `agy`).
  It reuses the terminal sign-in (`agy` once, Google login); Cockpit never asks for a key and
  strips `GEMINI_API_KEY` / `GOOGLE_API_KEY` from the child so ambient keys cannot switch billing.
- It runs like Grok: one `agy acp` process per run, the Cockpit session id is the Antigravity
  conversation id, tools are auto-approved (`--dangerously-skip-permissions`, as Grok's
  `--always-approve`), mid-run input is queued onto the same connection.
- Model and thinking level are picked per tab from what the signed-in account offers
  (`agy models`), and re-applied on every run because Antigravity forgets them on resume.
- Everything the other engines offer per turn works: fork, delete a turn, independent task,
  plan mode (Antigravity's own `plan` mode; its plan artifact is shown as the plan card),
  subagent drill-in, title suggestion.

## Rejected
- ✗ gemini-cli (`gemini --acp`): personal Google sign-in is discontinued; an API key bills per
  token.
- ✗ The generic ACP registry route (any ACP agent via npx): a list of agents nobody here uses,
  and each needs its own model/approval quirks handled anyway.

## Cost
- Antigravity is closed and changes fast; the ACP surface and the native store layout Cockpit
  edits were verified on agy 1.6.1 only (see ADR-0003).
- No approval UI: anything Antigravity would ask about runs unasked.

## Verified by
- `packages/feature/agent/src/effect/agyRunLive.test.ts`: a turn, resume, model choice, sign-in
  message, crash, plan mode, independent turn — against a mock `agy acp`.
- `packages/feature/agent/src/server/engines/agyAcp/agy.test.ts`: model list parsing, binary
  lookup, tool projection (plan card, subagent card), usage.
- `packages/feature/agent/src/server/engines/agyTitle.test.ts`: title suggestion leaves nothing
  behind.
- Every feature was also run once against the real agy 1.6.1; the UI is checked by hand.

## Revisit when
- Google restores personal sign-in for gemini-cli, or ships a supported Antigravity SDK.
- An agy release changes the ACP messages or the conversation store.

## Related
- [ADR-0003](../adr/ADR-0003-antigravity-context-edits-rebuild-native-store.md)
- [agyRunLive.ts](../../../packages/feature/agent/src/effect/agyRunLive.ts) · [engines/agy.ts](../../../packages/feature/agent/src/server/engines/agy.ts)

# PDR-0018 A new Claude or Codex chat starts on the last model picked, then on the model in the CLI's own config

Status: accepted · 2027-01-01

## Problem
Every new Claude or Codex chat started on Cockpit's built-in model. People who use another one had to
pick it again in each chat, even with that model already set in `settings.json` or `config.toml`.

## Decision
- A new chat takes, in order: the last model picked for that engine in this browser, the `model` in the
  CLI's user-level config, Cockpit's built-in default.
- Only a pick in the model menu is remembered. Claude and Codex are remembered separately.
- The first message fixes the model to the chat; later picks elsewhere do not change it.
- A config that cannot be read never blocks a message: the chat runs on the built-in default and says so.
- Cockpit only reads the CLI's config. An alias such as `opus` is passed on as written.

## Rejected
- ✗ A default-model setting in Cockpit: a third place to keep in step with the other two.
- ✗ Requiring a pick when the config cannot be read: a typo in a file would stop every new chat.
- ✗ Mapping aliases to a version ourselves: Claude Code decides that, and our guess would go stale.

## Cost
- Someone who has picked a model, or has one in their config, no longer moves to a newer built-in
  default when Cockpit changes it.
- The pick belongs to one browser: the desktop app and the phone each remember their own.
- For a model the catalogue does not know, only the efforts most models share are offered.

## Verified by
- `packages/feature/agent/src/client/useNewChatModelDefaults.test.ts::uses the seed for a new chat without a selection`
- `packages/feature/agent/src/client/useNewChatModelDefaults.test.ts::runs on the built-in model when the config cannot be read`
- `packages/feature/agent/src/client/claudeModelTraits.test.ts::offers efforts for an alias the catalogue does not know`

## Revisit when
- People stay on an old model without meaning to after a newer default ships.

## Related
- [useNewChatModelDefaults.ts](../../../packages/feature/agent/src/client/useNewChatModelDefaults.ts)

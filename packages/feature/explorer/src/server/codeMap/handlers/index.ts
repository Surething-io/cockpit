/**
 * Handler barrel — the one place every per-language handler is
 * registered. Importing it (the index and the analyses do) registers
 * them all; `getHandler(grammarId)` dispatches from then on.
 *
 * Adding a language: write `./<lang>.ts` exporting a `LanguageHandler`,
 * import it here and add a `registerHandler(...)` line. Registering the
 * same grammar id twice replaces the earlier handler.
 */
import { registerHandler } from './registry';
import {
  typescriptHandler,
  tsxHandler,
  javascriptHandler,
} from './typescript';
import { pythonHandler } from './python';
import { goHandler } from './go';
import { rustHandler } from './rust';
import { leanHandler } from './lean';

registerHandler(typescriptHandler);
registerHandler(tsxHandler);
registerHandler(javascriptHandler);
registerHandler(pythonHandler);
registerHandler(goHandler);
registerHandler(rustHandler);
registerHandler(leanHandler);

export { getHandler, tryGetHandler } from './registry';

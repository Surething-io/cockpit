import { SETTINGS_FILE } from '@cockpit/shared-utils';
import { runAgyTurn } from '../../effect/agyRunLive';
import { suggestAgyTitle } from './agyTitle';
import type { EngineSpec } from './types';

export const agySpec: EngineSpec = {
  name: 'agy',
  preflight: async () => ({ ok: true }),
  runner: { run: runAgyTurn },
  suggestTitle: (req) => suggestAgyTitle(req, { settingsPath: SETTINGS_FILE }),
};

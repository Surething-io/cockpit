'use client';

import { useTranslation } from 'react-i18next';
import { ENGINE_IDS, ENGINE_LABELS, EngineIcon, type EngineAccentId } from './engineAccents';
import { MenuSelect } from './MenuSelect';
import { useEngineModelOptions } from './engineModelOptions';

const input = 'block w-full min-w-0 mt-1 px-2 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:ring-1 focus:ring-ring';

/** Engine and optional model of a task, side by side. */
export function EngineModelFields({ engine, model, change }: {
  engine: string;
  model: string;
  change: (next: { engine: string; model: string }) => void;
}) {
  const { t } = useTranslation();
  const modelOptions = useEngineModelOptions(engine, model, t('scheduledTasks.modelDefault'));
  return (
    <div className="grid grid-cols-2 gap-3">
      <div>{t('scheduledTasks.engine')}
        <MenuSelect className={input} ariaLabel={t('scheduledTasks.engine')} value={engine as EngineAccentId}
          options={ENGINE_IDS.map(id => ({ value: id, label: ENGINE_LABELS[id], icon: <EngineIcon engine={id} /> }))}
          onChange={id => change({ engine: id, model: '' })} />
      </div>
      <div>{t('scheduledTasks.model')}
        <MenuSelect className={input} ariaLabel={t('scheduledTasks.model')} value={model} options={modelOptions}
          onChange={next => change({ engine, model: next })} />
      </div>
    </div>
  );
}

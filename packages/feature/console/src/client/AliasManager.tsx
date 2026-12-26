'use client';

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Trash2, Terminal } from 'lucide-react';
import { useEffectMutation, useEffectQuery } from '@cockpit/effect-react';
import { Button, Dialog, EmptyState, ErrorNotice, TextField, confirm } from '@cockpit/shared-ui';
import { loadAliases, saveAliases } from './effect/consoleClient';

interface AliasManagerProps {
  onClose: () => void;
  onSave: (aliases: Record<string, string>) => void;
}

export function AliasManager({ onClose, onSave }: AliasManagerProps) {
  const { t } = useTranslation();
  const formId = useId();
  const [retry, setRetry] = useState(0);
  const loaded = useEffectQuery(loadAliases(), [retry]);
  const save = useEffectMutation(saveAliases);
  const saving = save.state.status === 'loading';
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [newAlias, setNewAlias] = useState('');
  const [newCommand, setNewCommand] = useState('');
  const aliases = draft ?? (loaded.status === 'success' ? loaded.data : {});

  const canClose = () => {
    const changed = draft && loaded.status === 'success' && (
      Object.keys(draft).length !== Object.keys(loaded.data).length ||
      Object.entries(draft).some(([name, command]) => loaded.data[name] !== command)
    );
    if (!changed && !newAlias && !newCommand) return true;
    return confirm(t('aliasManager.discardConfirm'), {
      danger: true,
      confirmText: t('fileEditor.discardChanges'),
      cancelText: t('fileEditor.continueEditing'),
    });
  };

  const handleAdd = () => {
    if (saving || !newAlias.trim() || !newCommand.trim()) return;
    setDraft({ ...aliases, [newAlias.trim()]: newCommand.trim() });
    setNewAlias('');
    setNewCommand('');
  };

  const handleDelete = (name: string) => {
    const updated = { ...aliases };
    delete updated[name];
    setDraft(updated);
  };

  const handleSave = async () => {
    if (saving || loaded.status !== 'success') return;
    const exit = await save.mutate(aliases);
    if (exit._tag === 'Success') {
      onSave(aliases);
      onClose();
    }
  };

  return (
    <Dialog
      size="lg"
      title={<span className="flex items-center gap-2"><Terminal aria-hidden className="h-5 w-5" />{t('aliasManager.title')}</span>}
      onClose={onClose}
      canClose={canClose}
      pending={saving}
      footer={(requestClose) => <>
        <Button size="lg" onClick={requestClose} disabled={saving}>{t('common.cancel')}</Button>
        <Button size="lg" variant="primary" type="submit" form={formId} pending={saving} disabled={loaded.status !== 'success'}>
          {t('common.save')}
        </Button>
      </>}
    >
      <p className="mb-3 text-caption text-muted-foreground">{t('aliasManager.description')}</p>
      {loaded.status === 'loading' ? (
        <div className="flex h-32 items-center justify-center text-muted-foreground">{t('common.loading')}</div>
      ) : loaded.status === 'error' ? (
        <ErrorNotice title={t('aliasManager.loadFailed')} onRetry={() => setRetry((n) => n + 1)} />
      ) : (
        <div className="space-y-3">
          <form id={formId} className="space-y-3" onSubmit={(e) => { e.preventDefault(); void handleSave(); }}>
            {Object.entries(aliases).map(([name, command]) => (
              <div key={name} className="group flex items-start gap-2">
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
                  <TextField label={t('aliasManager.aliasPlaceholder')} hideLabel value={name} disabled className="font-mono" />
                  <TextField label={`${name} · ${t('aliasManager.fullCommandPlaceholder')}`} hideLabel
                    value={command} readOnly={saving} onChange={(e) => setDraft({ ...aliases, [name]: e.target.value })}
                    placeholder={t('aliasManager.fullCommandPlaceholder')} className="font-mono" />
                </div>
                <Button variant="text" onClick={() => handleDelete(name)} disabled={saving} aria-label={`${t('common.delete')} ${name}`}
                  className="text-destructive opacity-0 group-hover:opacity-100 focus-visible:opacity-100 touch:opacity-100">
                  <Trash2 aria-hidden className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </form>
          <form className="flex items-start gap-2 border-t border-border pt-2" onSubmit={(e) => { e.preventDefault(); handleAdd(); }}>
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
              <TextField label={t('aliasManager.aliasPlaceholder')} hideLabel placeholder={t('aliasManager.aliasPlaceholder')}
                value={newAlias} onChange={(e) => setNewAlias(e.target.value)} readOnly={saving} className="font-mono" />
              <TextField label={t('aliasManager.commandPlaceholder')} hideLabel placeholder={t('aliasManager.commandPlaceholder')}
                value={newCommand} onChange={(e) => setNewCommand(e.target.value)} readOnly={saving} className="font-mono" />
            </div>
            <Button type="submit" variant="primary" aria-label={t('aliasManager.add')}
              disabled={saving || !newAlias.trim() || !newCommand.trim()}>
              <Plus aria-hidden className="h-4 w-4" />
            </Button>
          </form>
          {save.state.status === 'error' && <ErrorNotice title={t('common.saveFailed')} detail={t('aliasManager.saveFailed')} />}
          {Object.keys(aliases).length === 0 && <EmptyState title={t('aliasManager.noAliases')} />}

          {/* Usage tips */}
          <div className="mt-4 p-3 bg-accent rounded-lg">
            <p className="text-sm text-muted-foreground">
              <strong>{t('aliasManager.usage')}</strong>{t('aliasManager.usageDesc')}
            </p>
            <div className="mt-2 space-y-1 text-xs text-muted-foreground">
              <div className="flex items-center gap-2">
                <code className="px-1.5 py-0.5 bg-background rounded">$ ll</code>
                <span>→</span>
                <code className="px-1.5 py-0.5 bg-background rounded">ls -la</code>
              </div>
              <div className="flex items-center gap-2">
                <code className="px-1.5 py-0.5 bg-background rounded">$ gs</code>
                <span>→</span>
                <code className="px-1.5 py-0.5 bg-background rounded">git status</code>
              </div>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}

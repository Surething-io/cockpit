'use client';

import { useRef, useState, type FormEvent } from 'react';
import { GitBranch, Plus } from 'lucide-react';
import { Button, Card, Dialog, EmptyState, ErrorNotice, TextArea, TextField, confirm, focusFirstInvalid, toast } from '@cockpit/shared-ui';
import { NewMark } from '../NewMark';

/** The reference for a form in a dialog. The first submit fails on purpose, the second works. */
export function NewBranchPrototype() {
  const [branches, setBranches] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  return (
    <Card className="mx-auto max-w-lg">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-title font-medium">Branches</h2>
        {branches.length > 0 && <Button icon={<Plus aria-hidden className="h-3.5 w-3.5" />} onClick={() => setOpen(true)}>New branch</Button>}
        <NewMark />
      </div>
      {branches.length === 0
        ? <EmptyState icon={<GitBranch className="h-8 w-8" />} title="No branches yet" description="Branches you create for this project appear here."
            action={<Button variant="primary" onClick={() => setOpen(true)}>Create the first branch</Button>} />
        : <ul className="mt-3 divide-y divide-border">{branches.map((name) => <li key={name} className="wrap-anywhere py-2 text-body">{name}</li>)}</ul>}
      {open && <NewBranchDialog taken={branches} onClose={() => setOpen(false)}
        onCreated={(name) => { setBranches((all) => [...all, name]); setOpen(false); toast(`Created ${name}`); }} />}
    </Card>
  );
}

function NewBranchDialog({ taken, onClose, onCreated }: { taken: string[]; onClose: () => void; onCreated: (name: string) => void }) {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const attempts = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const problem = !name.trim() ? 'Enter a branch name.' : /\s/.test(name.trim()) ? 'Use a name without spaces.' : taken.includes(name.trim()) ? 'This branch already exists. Choose another name.' : '';
    setError(problem);
    if (problem) { requestAnimationFrame(() => focusFirstInvalid(formRef.current)); return; }
    setFailed(false);
    setPending(true);
    window.setTimeout(() => {
      setPending(false);
      if (attempts.current++ === 0) setFailed(true); else onCreated(name.trim());
    }, 1200);
  };

  return (
    <Dialog title="New branch" onClose={onClose} pending={pending}
      canClose={() => !(name || note) || confirm('What you typed will be lost.', { title: 'Discard this branch?', confirmText: 'Discard', cancelText: 'Keep editing', danger: true })}
      footer={(requestClose) => <>
        <Button size="lg" onClick={requestClose} disabled={pending}>Cancel</Button>
        <Button size="lg" variant="primary" type="submit" form="new-branch" pending={pending}>{pending ? 'Creating…' : 'Create branch'}</Button>
      </>}>
      <form id="new-branch" ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
        {failed && <ErrorNotice title="The branch was not created" detail="The repository did not answer. What you typed is kept; try again." />}
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} error={error} hint="For example feature/search" readOnly={pending} autoComplete="off" />
        <TextArea label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} readOnly={pending} />
      </form>
    </Dialog>
  );
}

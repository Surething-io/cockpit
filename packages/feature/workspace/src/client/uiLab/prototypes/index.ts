import type { ComponentType } from 'react';
import { MachineRailPrototype } from './MachineRailPrototype';
import { NewBranchPrototype } from './NewBranchPrototype';
import { SessionMachinesPrototype } from './SessionMachinesPrototype';

export interface Prototype {
  /** In the address: /ui-lab?p=<slug> */
  slug: string;
  title: string;
  summary: string;
  Component: ComponentType;
}

/** Newest first. Built from the real components with made-up data; no requests. */
export const PROTOTYPES: Prototype[] = [
  { slug: 'session-machines', title: 'A session that can use another computer', summary: 'Say it in the chat, allow it once on a card.', Component: SessionMachinesPrototype },
  { slug: 'machine-rail', title: 'Several computers in the desktop app', summary: 'A rail of computers: switch, add, reorder, fold, offline, new link, first start.', Component: MachineRailPrototype },
  { slug: 'new-branch', title: 'New branch (example)', summary: 'Form in a dialog: validation, a failed submit, unsaved input.', Component: NewBranchPrototype },
];

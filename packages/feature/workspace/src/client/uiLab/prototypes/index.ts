import type { ComponentType } from 'react';
import { MachineRailPrototype } from './MachineRailPrototype';
import { NewBranchPrototype } from './NewBranchPrototype';

export interface Prototype {
  /** In the address: /ui-lab?p=<slug> */
  slug: string;
  title: string;
  summary: string;
  Component: ComponentType;
}

/** Newest first. Built from the real components with made-up data; no requests. */
export const PROTOTYPES: Prototype[] = [
  { slug: 'machine-rail', title: 'Several computers in the desktop app', summary: 'A rail of computers: switch, add, reorder, fold, own window, offline, first start.', Component: MachineRailPrototype },
  { slug: 'new-branch', title: 'New branch (example)', summary: 'Form in a dialog: validation, a failed submit, unsaved input.', Component: NewBranchPrototype },
];

import type { ComponentType } from 'react';
import { MachineRailPrototype } from './MachineRailPrototype';
import { NewBranchPrototype } from './NewBranchPrototype';
import { PhoneAppLinkPrototype } from './PhoneAppLinkPrototype';
import { PhoneAssistantPrototype } from './PhoneAssistantPrototype';
import { PhoneMachinesPrototype } from './PhoneMachinesPrototype';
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
  { slug: 'phone-assistant', title: 'The assistant bubble on the phone', summary: 'As wide as the blank strip beside the messages; drag it, tap it to open the session over the page.', Component: PhoneAssistantPrototype },
  { slug: 'phone-app-link', title: 'The phone app under Open on phone', summary: 'A link below the code to where the app is downloaded.', Component: PhoneAppLinkPrototype },
  { slug: 'phone-machines', title: 'Several computers in the phone app', summary: 'A thin bar to switch, a list, adding by code or link, offline, new link, first start.', Component: PhoneMachinesPrototype },
  { slug: 'session-machines', title: 'A session that can use another computer', summary: 'Say it in the chat, allow it once on a card.', Component: SessionMachinesPrototype },
  { slug: 'machine-rail', title: 'Several computers in the desktop app', summary: 'A rail of computers: switch, add, reorder, fold, offline, new link, first start.', Component: MachineRailPrototype },
  { slug: 'new-branch', title: 'New branch (example)', summary: 'Form in a dialog: validation, a failed submit, unsaved input.', Component: NewBranchPrototype },
];

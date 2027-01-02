import { Metadata } from 'next';
// Per-file import, not the barrel: see the note in layout.tsx.
import { TabManager } from '@cockpit/feature-workspace/app/TabManager';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

// Disable static pre-rendering; use dynamic rendering (fixes SSR hooks issues)
export const dynamic = 'force-dynamic';

interface ProjectPageProps {
  searchParams: Promise<{ cwd?: string; sessionId?: string; newChat?: string; view?: string; file?: string; bubble?: string }>;
}

export async function generateMetadata({ searchParams }: ProjectPageProps): Promise<Metadata> {
  const params = await searchParams;
  const cwd = params.cwd;
  const dirName = cwd && pathBaseName(cwd);
  return {
    // Project name only; the installed PWA window already shows the app name
    // from manifest `name` (see Workspace.tsx title update).
    title: dirName || 'Cockpit',
  };
}

export default async function ProjectPage({ searchParams }: ProjectPageProps) {
  const params = await searchParams;
  const { cwd, sessionId, newChat, view, file, bubble } = params;
  const initialView = view === 'agent' || view === 'explorer' || view === 'console' ? view : undefined;

  return <TabManager initialCwd={cwd} initialSessionId={sessionId} initialBlank={newChat === '1'} initialView={initialView} initialFile={file} initialBubble={bubble} />;
}

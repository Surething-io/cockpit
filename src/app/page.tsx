import { Metadata } from 'next';
// Per-file import, not the barrel: see the note in layout.tsx.
import { Workspace } from '@cockpit/feature-workspace/app/Workspace';

// Disable static pre-rendering; use dynamic rendering
export const dynamic = 'force-dynamic';

interface HomePageProps {
  searchParams: Promise<{ cwd?: string; sessionId?: string; newChat?: string; view?: string }>;
}

export async function generateMetadata({ searchParams }: HomePageProps): Promise<Metadata> {
  const params = await searchParams;
  const cwd = params.cwd;
  const dirName = cwd?.split('/').filter(Boolean).pop();
  return {
    // Project name only; the installed PWA window already shows the app name
    // from manifest `name` (see Workspace.tsx title update).
    title: dirName || 'Cockpit',
  };
}

export default async function Home({ searchParams }: HomePageProps) {
  const params = await searchParams;
  const { cwd, sessionId, newChat, view } = params;

  return <Workspace initialCwd={cwd} initialSessionId={sessionId} initialBlank={newChat === '1'} initialAgent={view === 'agent'} />;
}

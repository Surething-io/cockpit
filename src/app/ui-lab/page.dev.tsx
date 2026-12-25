import { Metadata } from 'next';
import { UiLab } from '@cockpit/feature-workspace/app/uiLab/UiLab';

export const metadata: Metadata = { title: 'UI lab' };

/** The base controls and the prototypes built from them (docs/UI.md). Dev only: see pageExtensions in next.config.mjs. */
export default async function UiLabPage({ searchParams }: { searchParams: Promise<{ p?: string; phone?: string }> }) {
  const { p, phone } = await searchParams;
  return <UiLab prototype={p} phone={phone === '1'} />;
}

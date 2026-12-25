import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { expect, it } from 'vitest';
import { desktopIsCurrent, installedShellHash, sameDependencies } from './install-local.mjs';

it('reuses node_modules only when no dependency changed', () => {
  const installed = { version: '1.0.0', dependencies: { a: '1', b: '2' } };
  expect(sameDependencies(installed, { version: '1.1.0', dependencies: { b: '2', a: '1' } })).toBe(true);
  expect(sameDependencies(installed, { dependencies: { a: '1', b: '3' } })).toBe(false);
  expect(sameDependencies(installed, { dependencies: { a: '1' } })).toBe(false);
  expect(sameDependencies(installed, { ...installed, overrides: { c: '1' } })).toBe(false);
});

it('skips the desktop build only for the very sources already installed', () => {
  expect(desktopIsCurrent('abc123', 'abc123')).toBe(true);
  expect(desktopIsCurrent('abc123', 'def456')).toBe(false);
  expect(desktopIsCurrent(null, 'abc123')).toBe(false);
  // The same mark can cover different uncommitted edits.
  expect(desktopIsCurrent('abc123-dirty', 'abc123-dirty')).toBe(false);
  expect(desktopIsCurrent('unknown', 'unknown')).toBe(false);
});

it('reads the fingerprint out of an installed app', () => {
  const app = mkdtempSync(join(tmpdir(), 'cockpit-shell-'));
  try {
    expect(installedShellHash(app, 'darwin')).toBeNull();
    mkdirSync(join(app, 'Contents', 'Resources'), { recursive: true });
    writeFileSync(join(app, 'Contents', 'Resources', 'app.asar'), Buffer.from('\x04\0\xff{"version":"1.0.0","shellHash": "abc123"}\0', 'latin1'));
    expect(installedShellHash(app, 'darwin')).toBe('abc123');
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

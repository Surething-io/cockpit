import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync } from 'node:zlib';

const temporary = [];
afterEach(() => { for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('Grok install-time binary preparation', () => {
  it.each([
    ['darwin', false, true], ['linux', false, false], ['win32', true, true],
  ])('extracts %s platform binaries inside the package', (platform, nested, compressed) => {
    const root = mkdtempSync(join(tmpdir(), 'cockpit grok install '));
    temporary.push(root);
    const scripts = join(root, 'scripts');
    mkdirSync(scripts);
    copyFileSync(new URL('./agentBinaries.mjs', import.meta.url), join(scripts, 'agentBinaries.mjs'));
    const cli = join(root, 'node_modules', '@xai-official', 'grok');
    const platformDir = join(nested ? join(cli, 'node_modules') : join(root, 'node_modules'), '@xai-official', `grok-${platform}-arm64`);
    mkdirSync(join(cli, 'bin'), { recursive: true });
    mkdirSync(join(platformDir, 'bin'), { recursive: true });
    writeFileSync(join(cli, 'package.json'), '{"name":"@xai-official/grok","version":"1.0.70"}');
    writeFileSync(join(platformDir, 'package.json'), '{}');
    const name = platform === 'win32' ? 'grok.exe' : 'grok';
    const source = join(platformDir, 'bin', name + (compressed ? '.br' : ''));
    writeFileSync(source, compressed ? brotliCompressSync(Buffer.from('native binary bytes')) : 'native binary bytes');
    const code = `
      import { prepareGrokBinary, bundledGrokBinary, missingAgentBinaries } from ${JSON.stringify(pathToFileURL(join(scripts, 'agentBinaries.mjs')).href)};
      Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
      Object.defineProperty(process, 'arch', { value: 'arm64' });
      prepareGrokBinary();
      prepareGrokBinary();
      console.log(JSON.stringify({ path: bundledGrokBinary(), missing: missingAgentBinaries() }));
    `;
    const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }));
    expect(result.path).toBe(compressed && platform !== 'win32'
      ? join(realpathSync(cli), 'bin', 'grok-native') : join(realpathSync(platformDir), 'bin', name));
    expect(readFileSync(result.path, 'utf8')).toBe('native binary bytes');
    expect(result.missing).not.toContain('Grok');
  });

  it('reports Grok missing when its platform package is absent', () => {
    const root = mkdtempSync(join(tmpdir(), 'cockpit grok install '));
    temporary.push(root);
    mkdirSync(join(root, 'scripts'));
    copyFileSync(new URL('./agentBinaries.mjs', import.meta.url), join(root, 'scripts', 'agentBinaries.mjs'));
    mkdirSync(join(root, 'node_modules', '@xai-official', 'grok', 'bin'), { recursive: true });
    writeFileSync(join(root, 'node_modules', '@xai-official', 'grok', 'package.json'), '{}');
    const code = `import { missingAgentBinaries } from ${JSON.stringify(pathToFileURL(join(root, 'scripts', 'agentBinaries.mjs')).href)};
      console.log(JSON.stringify(missingAgentBinaries()));`;
    expect(JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }))).toContain('Grok');
  });

  // Runs the pinned Grok's real install script, so an upgrade that changes it is caught here.
  it.each([
    ['win32', 'npm', ''],
    ['darwin', 'npm', ''],
    ['darwin', 'unified', '[cli]\nchannel = "unified"\n'],
  ])('leaves exactly one binary after the %s Grok postinstall (%s grok)', (platform, _kind, config) => {
    const root = mkdtempSync(join(tmpdir(), 'cockpit grok install '));
    temporary.push(root);
    const modules = join(root, 'node_modules');
    const installed = fileURLToPath(new URL('../node_modules/', import.meta.url));
    const cli = join(modules, '@xai-official', 'grok');
    const exe = platform === 'win32' ? '.exe' : '';
    const platformDir = join(modules, '@xai-official', `grok-${platform}-arm64`);
    const home = join(root, 'grok-home');
    for (const dir of [join(root, 'scripts'), join(cli, 'bin'), join(platformDir, 'bin'), home]) mkdirSync(dir, { recursive: true });
    copyFileSync(new URL('./agentBinaries.mjs', import.meta.url), join(root, 'scripts', 'agentBinaries.mjs'));
    for (const file of ['package.json', 'bin/postinstall.js']) copyFileSync(join(installed, '@xai-official', 'grok', file), join(cli, file));
    cpSync(join(installed, '@iarna', 'toml'), join(modules, '@iarna', 'toml'), { recursive: true });
    writeFileSync(join(cli, 'bin', 'grok'), '');
    writeFileSync(join(cli, 'bin', `grok-native${exe}`), 'left by an earlier install');
    writeFileSync(join(platformDir, 'package.json'), '{}');
    writeFileSync(join(platformDir, 'bin', `grok${exe}.br`), brotliCompressSync(Buffer.from('native binary bytes')));
    if (config) writeFileSync(join(home, 'config.toml'), config);
    const code = `
      const { prepareGrokBinary, bundledGrokBinary, missingAgentBinaries } = await import(${JSON.stringify(pathToFileURL(join(root, 'scripts', 'agentBinaries.mjs')).href)});
      Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
      Object.defineProperty(process, 'arch', { value: 'arm64' });
      prepareGrokBinary();
      process.on('exit', () => { const missing = missingAgentBinaries(); console.log(JSON.stringify({ path: bundledGrokBinary(), missing })); });
      await import(${JSON.stringify(pathToFileURL(join(cli, 'bin', 'postinstall.js')).href)});
    `;
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8',
      env: { ...process.env, GROK_HOME: home, GROK_NPM_REGISTRY: 'https://registry.npmjs.org', npm_config_global: 'true' },
    });
    const result = JSON.parse(output.trim().split('\n').pop());
    const native = join(realpathSync(cli), 'bin', `grok-native${exe}`);
    const packaged = join(realpathSync(platformDir), 'bin', `grok${exe}`);
    expect([native, packaged].filter((file) => existsSync(file))).toEqual([platform === 'win32' ? packaged : native]);
    expect([native, packaged]).toContain(result.path);
    expect(readFileSync(result.path, 'utf8')).toBe('native binary bytes');
    expect(result.missing).not.toContain('Grok');
  });
});

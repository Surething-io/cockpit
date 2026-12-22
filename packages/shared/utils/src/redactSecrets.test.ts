import { afterEach, describe, expect, it } from 'vitest';
import {
  MARK,
  redactDeep,
  redactSecrets,
  secretEnvValues,
  secretLeaves,
  setSecretValues,
} from './redactSecrets.mjs';

afterEach(() => {
  setSecretValues('test', []);
  setSecretValues('test-2', []);
});

describe('redactSecrets — known values', () => {
  it('replaces a registered value wherever it appears, in any shape', () => {
    const key = 'kimi-0123456789abcdefXYZ';
    setSecretValues('test', [key]);
    for (const text of [
      `401: invalid key ${key}`,
      `{"error":{"message":"bad key","echo":"${key}"}}`,
      `https://api.example.com/v1?x=${key}&y=1`,
      `${key}${key}`,
    ]) {
      const out = redactSecrets(text);
      expect(out).not.toContain(key);
      expect(out).toContain(MARK);
    }
  });

  it('replaces the longer of two overlapping values whole', () => {
    setSecretValues('test', ['abcdefgh12']);
    setSecretValues('test-2', ['abcdefgh12345678']);
    expect(redactSecrets('k=abcdefgh12345678.')).not.toMatch(/345678/);
  });

  it('ignores values too short to be keys, and clears a source with an empty list', () => {
    setSecretValues('test', ['short', 'longenough-1']);
    expect(redactSecrets('a short note')).toBe('a short note');
    expect(redactSecrets('value longenough-1')).toBe(`value ${MARK}`);
    setSecretValues('test', []);
    expect(redactSecrets('value longenough-1')).toBe('value longenough-1');
  });

  it('shares one registry across module copies (globalThis)', async () => {
    setSecretValues('test', ['shared-secret-value-1']);
    // A second copy of the module, as a Next route bundle would load it.
    const copy = await import(/* @vite-ignore */ `./redactSecrets.mjs?copy=${Date.now()}`);
    expect(copy.redactSecrets('x shared-secret-value-1 y')).toBe(`x ${MARK} y`);
  });
});

describe('redactSecrets — shapes', () => {
  const cases: Array<[string, string]> = [
    ['Authorization: Bearer abc123def456ghi', 'abc123def456ghi'],
    ['request failed: Bearer eyJhbGciOiJIUzI1NiJ9xyzxyzxyz', 'eyJhbGciOiJIUzI1NiJ9xyzxyzxyz'],
    ['x-api-key: 0123456789abcdef', '0123456789abcdef'],
    ['GET https://generativelanguage.googleapis.com/v1/models?key=AIzaXXXX1234&alt=sse', 'AIzaXXXX1234'],
    ['{"api_key": "abcd1234efgh"}', 'abcd1234efgh'],
    ["password='hunter2hunter2'", 'hunter2hunter2'],
    ['connect ECONNREFUSED postgres://admin:s3cr3t-pw@db.internal:5432/app', 's3cr3t-pw'],
    ['key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA leaked', 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA'],
    ['token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345', 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'],
    ['aws AKIAABCDEFGHIJKLMNOP here', 'AKIAABCDEFGHIJKLMNOP'],
    ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N', 'dozjgNryP4J3jVmNHl0w5N'],
    ['-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----', 'MIIEvQIBADANBg'],
  ];
  it.each(cases)('scrubs %s', (text, secret) => {
    const out = redactSecrets(text);
    expect(out).not.toContain(secret);
    expect(out).toContain(MARK);
  });

  it('keeps the useful part of an error readable', () => {
    expect(redactSecrets('postgres://admin:pw123456@db:5432/app refused'))
      .toBe(`postgres://admin:${MARK}@db:5432/app refused`);
    expect(redactSecrets('[HTTP 401] Authorization: Bearer abc123def456ghi — invalid'))
      .toBe(`[HTTP 401] Authorization: Bearer ${MARK} — invalid`);
  });

  it('leaves ordinary prose and URLs alone', () => {
    for (const text of [
      'Basic authentication is not supported',
      'Bearer token missing',
      'Token limit exceeded for this request',
      'see https://example.com/docs?page=2 for details',
      'git@github.com:owner/repo.git',
      'ssh://git@github.com/owner/repo',
      'Rate limit: 429 Too Many Requests',
    ]) expect(redactSecrets(text)).toBe(text);
  });

  it('passes non-strings through', () => {
    expect(redactSecrets(undefined)).toBeUndefined();
    expect(redactSecrets(42 as unknown as string)).toBe(42);
  });

  it('stays linear on long hostile input', () => {
    const hostile = `${'a://'.repeat(20000)}${'@'.repeat(20000)} ${'Bearer '.repeat(20000)}${'x'.repeat(100000)}`;
    const t = Date.now();
    redactSecrets(hostile);
    expect(Date.now() - t).toBeLessThan(1500);
  });
});

describe('redactDeep', () => {
  it('scrubs nested strings and keeps identity when nothing changed', () => {
    setSecretValues('test', ['deep-secret-123']);
    const clean = { type: 'error', error: 'plain', list: ['a', { b: 'c' }] };
    expect(redactDeep(clean)).toBe(clean);
    const dirty = { type: 'error', error: 'k=deep-secret-123', nested: { list: ['deep-secret-123'] } };
    const out = redactDeep(dirty);
    expect(JSON.stringify(out)).not.toContain('deep-secret-123');
    expect(dirty.error).toBe('k=deep-secret-123'); // input not mutated
  });
});

describe('secret sources', () => {
  it('secretLeaves takes secret-named string fields only', () => {
    expect(secretLeaves({ apiKey: 'k1', baseUrl: 'http://x', nested: { privateKey: 'p', publicKey: 'q' } }))
      .toEqual(['k1', 'p']);
  });
  it('secretEnvValues takes secret-named variables only', () => {
    expect(secretEnvValues({ ANTHROPIC_API_KEY: 'a', GITHUB_TOKEN: 'b', PATH: '/bin', HOME: '/h', DB_PASSWORD: 'c' }))
      .toEqual(['a', 'b', 'c']);
  });
});

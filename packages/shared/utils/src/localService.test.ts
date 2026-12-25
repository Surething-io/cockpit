import { describe, expect, it } from 'vitest';
import { isLoopbackHost, parseLocalServiceLink } from './localService';

describe('parseLocalServiceLink', () => {
  const phone = 'https://machine.example.net';

  it('names the port and path of a loopback link read on another device', () => {
    for (const host of ['localhost', '127.0.0.1', '127.0.0.2', '[::1]', '0.0.0.0']) {
      expect(parseLocalServiceLink(`http://${host}:5173/a/b.html?x=1#y`, phone)).toEqual({ host, port: 5173, path: '/a/b.html?x=1#y' });
    }
    expect(parseLocalServiceLink('http://localhost', phone)).toEqual({ host: 'localhost', port: 80, path: '/' });
  });

  it('leaves links alone on the machine itself, and every other link', () => {
    for (const origin of ['http://localhost:3457', 'http://127.0.0.1:3457']) {
      expect(parseLocalServiceLink('http://localhost:5173/', origin)).toBeNull();
    }
    for (const href of ['https://localhost:5173/', 'http://localhost.example.org/', 'http://192.0.2.7:5173/', 'http://128.0.0.1:5173/', 'http://127.0.0.999:5173/', '/a.md', '#top', '', 'http://']) {
      expect(parseLocalServiceLink(href, phone)).toBeNull();
    }
  });

  it('knows a loopback host by its whole address', () => {
    for (const host of ['localhost', '127.0.0.1', '127.255.255.255', '[::1]', '0.0.0.0']) expect(isLoopbackHost(host)).toBe(true);
    for (const host of ['127.0.0.999', '127.0.0.256', '127.0.1', '127.0.0.01', '::1', '', '127.0.0.1.example.org']) {
      expect(isLoopbackHost(host)).toBe(false);
    }
  });

  it('keeps the path byte for byte, on the opened port whatever it says', () => {
    const base = 'https://machine.example.net:5173';
    for (const path of ['/lab?token=own&name=a%20b+c&sig=%2f%2F', '//docs/x.html', '/a?u=http://x/#/r?y', '/\\evil.example', '/@evil.example']) {
      const target = parseLocalServiceLink(`http://localhost:5173${path}`, phone);
      expect(target?.path).toBe(path);
      expect(new URL(base + target!.path).origin).toBe(base);
    }
    for (const [rest, path] of [['?x=1', '/?x=1'], ['#y', '/#y'], ['\\@evil.example', '\\@evil.example']]) {
      const target = parseLocalServiceLink(`http://localhost:5173${rest}`, phone);
      expect(target?.path).toBe(path);
      expect(new URL(base + target!.path).origin).toBe(base);
    }
    expect(parseLocalServiceLink('http://user:pw@localhost:5173/', phone)).toBeNull();
  });
});

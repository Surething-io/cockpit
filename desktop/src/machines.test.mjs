import { describe, expect, it } from 'vitest';
import { LOCAL_ID, initialsOf, newsCount, parseOpenLink, placeMachine, reachOf, reachOfSite, readHealth, runningCount, savedMachines, siteOfLink } from './machines.mjs';

describe('parseOpenLink', () => {
  it('takes the address and token of an open link and drops the phone path', () => {
    expect(parseOpenLink(' https://studio.example.ts.net/m?token=a%2Bb ')).toEqual({
      origin: 'https://studio.example.ts.net', host: 'studio.example.ts.net', token: 'a+b', name: 'studio',
    });
  });
  it('keeps the port, and an IP address as its own name', () => {
    expect(parseOpenLink('http://100.64.0.1:3457')).toEqual({ origin: 'http://100.64.0.1:3457', host: '100.64.0.1:3457', token: null, name: '100.64.0.1' });
  });
  it('refuses what is not an http address', () => {
    for (const bad of ['', 'studio', 'file:///etc/passwd', 'javascript:alert(1)', null]) expect(parseOpenLink(bad)).toBeNull();
  });
});

it('siteOfLink keeps the whole address and the whole host', () => {
  expect(siteOfLink(' https://www.app.example.com/board?view=1#today ')).toEqual({
    origin: 'https://www.app.example.com', url: 'https://www.app.example.com/board?view=1#today', name: 'app.example.com',
  });
});

describe('readHealth', () => {
  it('knows a Cockpit, and a Cockpit that refuses', () => {
    expect(readHealth(200, '{"app":"cockpit","serverId":"s"}')).toEqual({ health: { app: 'cockpit', serverId: 's' } });
    expect(readHealth(401, '401 Unauthorized - append ?token=<token> to the URL to authenticate\n')).toEqual({ error: 'linkDenied' });
    expect(readHealth(429, '429 Too Many Requests - too many incorrect tokens. Try again later.\n')).toEqual({ error: 'linkBlocked' });
  });
  it('takes every other answer for another app, also its own refusals', () => {
    for (const [status, text] of [[200, '<html>'], [200, '{"status":"ok"}'], [200, 'null'], [401, '{"error":"unauthorized"}'], [404, ''], [429, 'slow down'], [500, ''], [0, '']]) {
      expect(readHealth(status, text)).toBeNull();
    }
  });
});

describe('savedMachines', () => {
  it('tells a first start from an emptied list', () => {
    expect(savedMachines(undefined)).toBeNull();
    expect(savedMachines([])).toEqual([]);
  });
  it('keeps the address of another web app, if it is on its origin', () => {
    const site = { id: 's', name: 'S', origin: 'https://s.example', url: 'https://s.example/app' };
    expect(savedMachines([site, { ...site, id: 'x', url: 'https://evil.example/' }, { ...site, id: 'y', url: 'javascript:1' }])).toEqual([site]);
  });
  it('drops entries it cannot use', () => {
    expect(savedMachines([
      { id: LOCAL_ID, name: '' }, { id: LOCAL_ID, name: 'again' }, null,
      { id: 'a', name: 'A', origin: 'https://a.example', theme: 'dark', language: 'zh', extra: 1 },
      { id: 'b', name: 'B', origin: 'file:///x' }, { id: 'c', name: 'C', origin: 'https://c.example/path' },
    ])).toEqual([{ id: LOCAL_ID, name: '', local: true }, { id: 'a', name: 'A', origin: 'https://a.example', theme: 'dark', language: 'zh' }]);
  });
});

describe('placeMachine', () => {
  const list = ['a', 'b', 'c'].map((id) => ({ id }));
  const ids = (l) => l.map((m) => m.id).join('');
  it('moves before and after, both ways', () => {
    expect(ids(placeMachine(list, 'a', 'c', true))).toBe('bca');
    expect(ids(placeMachine(list, 'a', 'c', false))).toBe('bac');
    expect(ids(placeMachine(list, 'c', 'a', false))).toBe('cab');
  });
  it('leaves the list alone when there is nothing to move', () => {
    expect(placeMachine(list, 'a', 'a', true)).toBe(list);
    expect(placeMachine(list, 'x', 'a', true)).toBe(list);
    expect(placeMachine(list, 'a', 'x', true)).toBe(list);
  });
});

it('initialsOf', () => {
  expect(['Windows PC', 'studio', 'build-box', '工作站', ''].map(initialsOf)).toEqual(['WP', 'ST', 'BB', '工作', '?']);
});

it('newsCount counts what the user has not seen, not everything listed', () => {
  expect(newsCount([
    { kind: 'finished', unread: true }, { kind: 'waiting', waitingFor: 'reply', unread: false },
    { kind: 'waiting', waitingFor: 'ask' }, { kind: 'running' }, { kind: 'task' }, null,
  ])).toBe(2);
  expect(newsCount({ error: 'x' })).toBe(0);
});

it('runningCount counts sessions at work, not scheduled tasks', () => {
  expect(runningCount([{ kind: 'running' }, { kind: 'running' }, { kind: 'task' }, { kind: 'finished', unread: true }, null])).toBe(2);
  expect(runningCount(null)).toBe(0);
});

it('reachOf', () => {
  expect([200, 404, 401, 502, 0].map(reachOf)).toEqual(['online', 'online', 'signin', 'offline', 'offline']);
});

it('reachOfSite leaves sign-ins and errors to the page', () => {
  expect([200, 401, 403, 429, 503, -1, 502, 504, 0].map(reachOfSite)).toEqual(['online', 'online', 'online', 'online', 'online', 'online', 'offline', 'offline', 'offline']);
});

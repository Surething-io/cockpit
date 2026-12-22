/**
 * What the `cockpit` CLI can do — the one source (ADR-0005).
 *
 * bin/cockpit.mjs routes from it, and `cockpit --help`, `--help --json` and
 * `cockpit guide` are rendered from it. constraints/cli-registry-single-source
 * checks that every endpoint named here is a real route and that the derived
 * views list exactly these domains and verbs; the other CLI constraints run
 * every `probe` against a stub server.
 *
 * Grammar (PDR-0004):
 *   cockpit <domain> <collection-verb> [args]        act on the domain
 *   cockpit <domain> <id> <instance-verb> [args]     act on one object
 * A collection verb is never a possible id: four-letter ones are reserved short
 * ids (packages/shared/utils/src/shortId.ts RESERVED_SHORT_IDS).
 *
 * Shape:
 *   Domain = { name, summary, idPattern: RegExp|null, handler?, bareVerb?, collection: Verb[], instance: Verb[] }
 *   Verb   = { verb, summary, endpoint?: { method, path }, writes: boolean, probe: string[] }
 * `handler` is the module that runs the domain (relative to bin/). `bareVerb`
 * is the verb a bare argument means (`cockpit secret "<prompt>"`). `probe` is the
 * argv after the domain name that the constraints run against a stub (stub ids,
 * localhost:1) — never shown as advice; help examples live in help/<domain>.mjs.
 */

/** Version of every `--json` document; bump on a breaking change (semver major). */
export const OUTPUT_VERSION = 1;

/** A bubble / tab short id: four letters a–z (packages/shared/utils/src/shortId.ts). */
const SHORT_ID = /^[a-z]{4}$/;

/** A well-formed session id the examples address (never a real session). */
const PROBE_SESSION = '00000000-0000-4000-8000-000000000000';

/**
 * `forwards`: the verb passes its flags to the endpoint as query parameters
 * as given (`--min-lines 8` → `minLines=8`, `@file` → the file's text) and
 * prints the answer — for analyses whose options are the endpoint's own and
 * grow with it.
 */
/**
 * `list`: the verb prints a list under the list contract (bin/cli/list.mjs):
 * `key` is the JSON field holding the items; `pages` = the server returns one
 * page and `--offset N` fetches the next; `document` = stdout is the JSON
 * document itself (forwarded analyses), not one line per item.
 */
/**
 * `writes`: the verb changes something. `page`: what it changes is the web page
 * it drives (a click, a typed value, a script, an emulation) — not anything
 * Cockpit keeps, so there is nothing on the board to come back to: it is not
 * put on the activity ledger and prints no board link (see `recorded`).
 */
const v = (verb, summary, { endpoint, writes = false, page = false, forwards = false, list, probe } = {}) => ({
  verb,
  summary,
  ...(endpoint ? { endpoint: { method: endpoint[0], path: endpoint[1] } } : {}),
  writes,
  ...(page ? { page: true } : {}),
  ...(forwards ? { forwards: true } : {}),
  ...(list ? { list } : {}),
  probe,
});

/**
 * Whether a run of `verb` goes on the activity ledger (and prints a board
 * link): a write that changes something Cockpit keeps. The one rule the
 * dispatcher, the help and the constraints all read.
 */
export function recorded(verb) {
  return !!verb?.writes && !verb.page;
}

export const DOMAINS = [
  {
    name: 'browser',
    summary: 'Open and drive Chrome tabs (with the user\'s logins) and console browser bubbles',
    idPattern: SHORT_ID,
    handler: './cock-browser.mjs',
    collection: [
      v('open', 'Open a web page as a Chrome tab, or a local HTML/file as a console bubble; prints its id',
        { endpoint: ['POST', '/api/browser/open'], writes: true, probe: ['open', 'http://localhost:1/probe'] }),
      v('tabs', 'Every open Chrome tab with its id',
        { endpoint: ['POST', '/api/browser/tabs'], list: { key: 'tabs' }, probe: ['tabs'] }),
      v('list', 'Bubbles and controlled tabs',
        { endpoint: ['POST', '/api/browser/list'], list: { key: 'browsers' }, probe: ['list'] }),
    ],
    instance: [
      v('show', 'Bring the tab to the front (real input, rendering)',
        { endpoint: ['POST', '/api/browser/show'], probe: ['abcd', 'show'] }),
      v('navigate', 'Go to a URL',
        { endpoint: ['POST', '/api/browser/navigate'], writes: true, page: true, probe: ['abcd', 'navigate', 'http://localhost:1/probe'] }),
      v('reload', 'Reload the page',
        { endpoint: ['POST', '/api/browser/reload'], writes: true, page: true, probe: ['abcd', 'reload'] }),
      v('back', 'Go back in history',
        { endpoint: ['POST', '/api/browser/back'], writes: true, page: true, probe: ['abcd', 'back'] }),
      v('forward', 'Go forward in history',
        { endpoint: ['POST', '/api/browser/forward'], writes: true, page: true, probe: ['abcd', 'forward'] }),
      v('url', 'Current URL',
        { endpoint: ['POST', '/api/browser/url'], probe: ['abcd', 'url'] }),
      v('title', 'Page title',
        { endpoint: ['POST', '/api/browser/title'], probe: ['abcd', 'title'] }),
      v('status', 'One line: url, title, last console error, last failed request, top buttons',
        { endpoint: ['POST', '/api/browser/status'], probe: ['abcd', 'status'] }),
      v('snapshot', 'Accessibility tree with element refs',
        { endpoint: ['POST', '/api/browser/snapshot'], probe: ['abcd', 'snapshot'] }),
      v('screenshot', 'PNG of the viewport, the full page or one element',
        { endpoint: ['POST', '/api/browser/screenshot'], probe: ['abcd', 'screenshot'] }),
      v('click', 'Click an element (ref, --text or --selector)',
        { endpoint: ['POST', '/api/browser/click'], writes: true, page: true, probe: ['abcd', 'click', 'e1#v1', '--skip-verify'] }),
      v('fill', "Set an input's value (React-controlled inputs too)",
        { endpoint: ['POST', '/api/browser/fill'], writes: true, page: true, probe: ['abcd', 'fill', 'e1#v1', 'x'] }),
      v('type', 'Type into an element, key by key',
        { endpoint: ['POST', '/api/browser/type'], writes: true, page: true, probe: ['abcd', 'type', 'e1#v1', 'x'] }),
      v('key', 'Press a key or chord (Enter, Ctrl+A)',
        { endpoint: ['POST', '/api/browser/key'], writes: true, page: true, probe: ['abcd', 'key', 'Enter', '--skip-verify'] }),
      v('submit', 'Submit a form (form.requestSubmit)',
        { endpoint: ['POST', '/api/browser/submit'], writes: true, page: true, probe: ['abcd', 'submit', '--skip-verify'] }),
      v('hover', 'Hover an element',
        { endpoint: ['POST', '/api/browser/hover'], probe: ['abcd', 'hover', 'e1#v1'] }),
      v('focus', 'Focus an element',
        { endpoint: ['POST', '/api/browser/focus'], probe: ['abcd', 'focus', 'e1#v1'] }),
      v('scroll', 'Scroll what a wheel there would scroll; says how far it moved',
        { endpoint: ['POST', '/api/browser/scroll'], probe: ['abcd', 'scroll', 'down'] }),
      v('drag', 'Drag an element onto another, or by --dx / --dy',
        { endpoint: ['POST', '/api/browser/drag'], writes: true, page: true, probe: ['abcd', 'drag', 'e1#v1', 'e2#v1'] }),
      v('upload', 'Put local files into a file input',
        { endpoint: ['POST', '/api/browser/upload'], writes: true, page: true, probe: ['abcd', 'upload', 'e1#v1', 'server.json'] }),
      v('dialog', 'Show or answer an alert / confirm / prompt / "Leave site?"',
        { endpoint: ['POST', '/api/browser/dialog'], probe: ['abcd', 'dialog'] }),
      v('wait', 'Wait for text, an element, a URL, network idle or a stable DOM',
        { endpoint: ['POST', '/api/browser/wait'], probe: ['abcd', 'wait', '--text', 'x'] }),
      v('assert', 'Check the page (element, text, URL, console, network, fetch); exit 1 if not',
        { endpoint: ['POST', '/api/browser/assert'], probe: ['abcd', 'assert', '--title', 'x'] }),
      v('evaluate', 'Run JavaScript in the page',
        { endpoint: ['POST', '/api/browser/evaluate'], writes: true, page: true, probe: ['abcd', 'evaluate', '1+1'] }),
      v('fetch', 'HTTP request from the page, with its logins',
        { endpoint: ['POST', '/api/browser/fetch'], probe: ['abcd', 'fetch', '/api/probe'] }),
      v('computed', 'Computed styles of an element',
        { endpoint: ['POST', '/api/browser/computed'], probe: ['abcd', 'computed', 'e1#v1'] }),
      v('bounds', 'Bounding box of an element',
        { endpoint: ['POST', '/api/browser/bounds'], probe: ['abcd', 'bounds', 'e1#v1'] }),
      v('attrs', 'Attributes of an element',
        { endpoint: ['POST', '/api/browser/attrs'], probe: ['abcd', 'attrs', 'e1#v1'] }),
      v('events', 'Event listeners of an element',
        { endpoint: ['POST', '/api/browser/events'], probe: ['abcd', 'events', 'e1#v1'] }),
      v('network', 'Requests seen since capture started',
        { endpoint: ['POST', '/api/browser/network'], probe: ['abcd', 'network'] }),
      v('network_record', 'Record request / response bodies: start | stop',
        { endpoint: ['POST', '/api/browser/network_record'], probe: ['abcd', 'network_record', 'start'] }),
      v('network_detail', 'One request with its headers and bodies',
        { endpoint: ['POST', '/api/browser/network_detail'], probe: ['abcd', 'network_detail', '1'] }),
      v('console', 'Console messages since capture started',
        { endpoint: ['POST', '/api/browser/console'], probe: ['abcd', 'console'] }),
      v('perf', 'Performance: timing, memory, resources, runtime',
        { endpoint: ['POST', '/api/browser/perf'], probe: ['abcd', 'perf', '--metric', 'timing'] }),
      v('coverage', 'How much CSS / JS was used: start | stop',
        { endpoint: ['POST', '/api/browser/coverage'], probe: ['abcd', 'coverage', 'start'] }),
      v('cookies', "The page's cookies",
        { endpoint: ['POST', '/api/browser/cookies'], probe: ['abcd', 'cookies'] }),
      v('storage', 'localStorage / sessionStorage',
        { endpoint: ['POST', '/api/browser/storage'], probe: ['abcd', 'storage'] }),
      v('set', 'Set a cookie or a storage entry',
        { endpoint: ['POST', '/api/browser/set'], writes: true, page: true, probe: ['abcd', 'set', '--type', 'local-storage', '--name', 'k', '--value', 'v'] }),
      v('reset', 'Clear cookies / storage / cache for test isolation',
        { endpoint: ['POST', '/api/browser/reset'], writes: true, page: true, probe: ['abcd', 'reset', '--storage'] }),
      v('viewport', 'Emulate a device (phone, tablet, WxH) until reset',
        { endpoint: ['POST', '/api/browser/viewport'], writes: true, page: true, probe: ['abcd', 'viewport', 'iphone'] }),
      v('emulate', 'Emulate network, CPU, blocked URLs, print, reduced motion',
        { endpoint: ['POST', '/api/browser/emulate'], writes: true, page: true, probe: ['abcd', 'emulate', '--network', 'slow-3g'] }),
      v('theme', 'Emulate prefers-color-scheme: dark | light | reset',
        { endpoint: ['POST', '/api/browser/theme'], writes: true, page: true, probe: ['abcd', 'theme', 'dark'] }),
      v('health', 'Bridge state, never blocks on the page (--deep probes it)',
        { endpoint: ['POST', '/api/browser/health'], probe: ['abcd', 'health'] }),
      v('close', 'Close a tab or bubble Cockpit opened',
        { endpoint: ['POST', '/api/browser/close'], writes: true, probe: ['abcd', 'close'] }),
      v('release', 'Hand a tab the user allowed back to them',
        { endpoint: ['POST', '/api/browser/release'], writes: true, probe: ['abcd', 'release'] }),
    ],
  },
  {
    name: 'session',
    summary: 'Start agent sessions on any engine, follow them, stop them, search past ones',
    // Claude / Codex ids are UUIDs; other engines use [A-Za-z0-9_-] ids. Requiring a
    // digit or a dash keeps every collection verb out of the id space.
    idPattern: /^(?=.*[\d-])[A-Za-z0-9_-]{8,}$/,
    handler: './cock-session.mjs',
    collection: [
      v('delegate', 'Start a new session on an engine, in a project; prints its receipt',
        { endpoint: ['POST', '/api/sessions/delegate'], writes: true,
          probe: ['delegate', '--cwd', '/', '--engine', 'claude', '--title', 'probe', '--prompt', 'probe'] }),
      v('search', "Search every past session's prompts and replies",
        { endpoint: ['GET', '/api/sessions/search'], list: { key: 'results', pages: true }, probe: ['search', 'probe'] }),
    ],
    instance: [
      v('read', 'Its conversation: prompts, replies, one line per tool call (--turns N, --before T)',
        { endpoint: ['POST', '/api/session-by-path'], probe: [PROBE_SESSION, 'read', '--turns', '2'] }),
      v('status', 'running | done | failed | incomplete, the last reply and a link',
        { endpoint: ['GET', '/api/sessions/status'], probe: [PROBE_SESSION, 'status'] }),
      v('wait', 'Wait until it is not running (bounded by --budget)',
        { endpoint: ['GET', '/api/sessions/status'], probe: [PROBE_SESSION, 'wait', '--budget', '2', '--poll-ms', '50'] }),
      v('stop', 'Stop its running turn; the session stays and can be continued',
        { endpoint: ['POST', '/api/chat/stop'], writes: true, probe: [PROBE_SESSION, 'stop'] }),
      v('send', 'One more message into an existing session, on its own engine',
        { endpoint: ['POST', '/api/sessions/delegate'], writes: true, probe: [PROBE_SESSION, 'send', '--prompt', 'probe'] }),
    ],
  },
  {
    name: 'task',
    summary: 'Scheduled tasks: run a prompt later, repeatedly or on a cron, in a session',
    // `task-<ms>-<base36>` (server/api/scheduled-tasks.ts): never a verb.
    idPattern: /^task-\d+-[a-z0-9]+$/,
    handler: './cock-task.mjs',
    collection: [
      v('list', 'Scheduled tasks, in every project or one (--cwd)',
        { endpoint: ['GET', '/api/scheduled-tasks'], list: { key: 'tasks' }, probe: ['list'] }),
      v('add', 'Schedule a prompt: --in / --every / --cron, in a session or one of its own',
        { endpoint: ['POST', '/api/scheduled-tasks'], writes: true,
          probe: ['add', '--in', '10m', '--prompt', 'probe', '--engine', 'claude', '--cwd', '/'] }),
    ],
    instance: [
      v('show', 'Its settings and its prompt in full', { endpoint: ['GET', '/api/scheduled-tasks'], probe: ['task-1-probe', 'show'] }),
      v('pause', 'Stop its schedule', { endpoint: ['PATCH', '/api/scheduled-tasks'], writes: true, probe: ['task-1-probe', 'pause'] }),
      v('resume', 'Restart its schedule', { endpoint: ['PATCH', '/api/scheduled-tasks'], writes: true, probe: ['task-1-probe', 'resume'] }),
      v('run', 'Fire it now', { endpoint: ['PATCH', '/api/scheduled-tasks'], writes: true, probe: ['task-1-probe', 'run'] }),
      v('edit', 'Change its schedule, prompt or session', { endpoint: ['PATCH', '/api/scheduled-tasks'], writes: true, probe: ['task-1-probe', 'edit', '--every', '1h'] }),
      v('read', 'Clear its unread mark', { endpoint: ['PATCH', '/api/scheduled-tasks'], writes: true, probe: ['task-1-probe', 'read'] }),
      v('rm', 'Delete it', { endpoint: ['DELETE', '/api/scheduled-tasks'], writes: true, probe: ['task-1-probe', 'rm'] }),
    ],
  },
  {
    name: 'snapshot',
    summary: 'Mark the project tree, diff between marks, put files back — uncommitted work included',
    idPattern: null,
    handler: './cock-snapshot.mjs',
    collection: [
      v('mark', 'Mark the tree as it is now; prints the hash alone',
        { endpoint: ['POST', '/api/snapshots/mark'], writes: true, probe: ['mark', 'probe', '--cwd', '/'] }),
      v('diff', 'Files changed between two marks (head: a fresh mark of now)',
        { endpoint: ['GET', '/api/snapshots/range-diff'],
          probe: ['diff', '--base', '0000000000000000000000000000000000000000', '--head', '0000000000000000000000000000000000000000', '--cwd', '/'] }),
      v('restore', 'Put the named files (or --all) back as they were at a mark',
        { endpoint: ['POST', '/api/snapshots/restore'], writes: true,
          probe: ['restore', '--base', '0000000000000000000000000000000000000000', '--file', 'probe.txt', '--cwd', '/'] }),
    ],
    instance: [],
  },
  {
    name: 'comment',
    summary: 'The comments the user left on code (Explorer → select lines → comment)',
    idPattern: null,
    handler: './cock-comment.mjs',
    collection: [
      v('list', 'file:lines, the selected text and the comment; --file for one file',
        { endpoint: ['GET', '/api/comments'], list: { key: 'comments' }, probe: ['list', '--cwd', '/'] }),
    ],
    instance: [],
  },
  {
    name: 'activity',
    summary: 'What cockpit commands changed, from any caller: when, who, what, where',
    idPattern: null,
    handler: './cock-activity.mjs',
    collection: [
      v('list', 'Newest first; --cwd / --caller to narrow, --limit N, --offset N for the next page',
        { endpoint: ['GET', '/api/activity'], list: { key: 'entries', pages: true }, probe: ['list'] }),
    ],
    instance: [],
  },
  {
    name: 'bot',
    summary: 'The Bots registered here: @name, what each is for, its directory',
    idPattern: null,
    handler: './cock-bot.mjs',
    collection: [
      v('list', 'Registered Bots', { endpoint: ['GET', '/api/bots'], list: { key: 'bots' }, probe: ['list'] }),
    ],
    instance: [],
  },
  {
    name: 'skill',
    summary: 'The skills offered here: builtin slash commands and registered skills',
    idPattern: null,
    handler: './cock-skill.mjs',
    collection: [
      v('list', 'Builtin and registered skills', { endpoint: ['GET', '/api/skills'], list: { key: 'skills' }, probe: ['list'] }),
    ],
    instance: [],
  },
  {
    name: 'terminal',
    summary: 'Start, read, wait on and answer long-running terminal bubbles',
    idPattern: SHORT_ID,
    handler: './cock-terminal.mjs',
    collection: [
      v('list', 'Terminals you may operate',
        { endpoint: ['POST', '/api/terminal/list'], list: { key: 'terminals' }, probe: ['list'] }),
      v('open', 'Start a long-running command as a bubble; prints its id',
        { endpoint: ['POST', '/api/terminal/open'], writes: true, probe: ['open', 'true'] }),
    ],
    instance: [
      v('output', 'Read buffered output (filter / context / cursor)',
        { endpoint: ['POST', '/api/terminal/output'], probe: ['abcd', 'output'] }),
      v('wait', 'Block until a pattern, idle, exit or timeout',
        { endpoint: ['POST', '/api/terminal/wait'], probe: ['abcd', 'wait', '--idle', '1'] }),
      v('send', 'Type text + Enter, or a control key',
        { endpoint: ['POST', '/api/terminal/stdin'], writes: true, probe: ['abcd', 'send', 'y'] }),
      v('close', 'Kill the command and remove its bubble',
        { endpoint: ['POST', '/api/terminal/close'], writes: true, probe: ['abcd', 'close'] }),
    ],
  },
  {
    name: 'connection',
    summary: 'Every bubble (terminal and browser) with its user-set title',
    idPattern: null,
    handler: './cock-connection.mjs',
    collection: [
      v('list', 'All bubbles of a project, TAB-separated',
        { endpoint: ['POST', '/api/connection/list'], list: { key: 'connections' }, probe: ['list'] }),
    ],
    instance: [],
  },
  {
    name: 'codegraph',
    summary: 'The project code graph: symbols, calls, co-edits, affected tests',
    idPattern: null,
    handler: './cock-codegraph.mjs',
    collection: [
      v('search', 'Find symbols by name',
        { endpoint: ['GET', '/api/projectGraph/search'], list: { key: 'symbols', pages: true }, probe: ['search', 'probe'] }),
      v('symbols', 'Export function / method symbols, optionally under a directory',
        { endpoint: ['GET', '/api/projectGraph/symbols'], list: { key: 'symbols' }, probe: ['symbols'] }),
      v('callers', 'Direct callers of a symbol',
        { endpoint: ['GET', '/api/projectGraph/callers'], list: { key: 'callers' }, probe: ['callers', 'probe'] }),
      v('callees', 'What a symbol calls',
        { endpoint: ['GET', '/api/projectGraph/callees'], list: { key: 'callees' }, probe: ['callees', 'probe'] }),
      v('impact', 'Transitive callers',
        { endpoint: ['GET', '/api/projectGraph/impact'], list: { key: 'nodes' }, probe: ['impact', 'probe'] }),
      v('file', 'Symbol tree of a file',
        { endpoint: ['GET', '/api/projectGraph/file'], list: { key: 'symbols' }, probe: ['file', 'probe.ts'] }),
      v('coedit', 'Files commonly edited alongside a file',
        { endpoint: ['GET', '/api/projectGraph/coedit'], list: { key: 'history' }, probe: ['coedit', 'probe.ts'] }),
      v('related', 'Callers, callees and frequent co-edits, ranked',
        { endpoint: ['GET', '/api/projectGraph/related'], list: { key: 'results' }, probe: ['related', 'probe'] }),
      v('affected', 'Tests that reach these files through imports',
        { endpoint: ['POST', '/api/projectGraph/affected'], list: { key: 'testFiles' }, probe: ['affected', 'probe.ts'] }),
      v('edges', 'Directory dependency edges, with the symbols that carry them',
        { endpoint: ['GET', '/api/projectGraph/edges'], forwards: true, probe: ['edges', '--path', '.'] }),
      v('maps', 'Layering, cycles and hotspots of a directory (--layers @layers.json)',
        { endpoint: ['GET', '/api/projectGraph/maps'], forwards: true, probe: ['maps', '--path', '.'] }),
      v('clones', 'Duplicated code in a directory',
        { endpoint: ['GET', '/api/projectGraph/clones'], forwards: true, list: { key: 'groups', pages: true, document: true }, probe: ['clones', '--path', '.'] }),
      v('crap', 'Per-function complexity x coverage (--coverage lcov.info)',
        { endpoint: ['GET', '/api/projectGraph/crap'], forwards: true, list: { key: 'functions', pages: true, document: true }, probe: ['crap', '--path', '.'] }),
    ],
    instance: [],
  },
  {
    name: 'secret',
    summary: 'Ask the user for a password or code; prints it to stdout (pipe it, never store it)',
    idPattern: null,
    handler: './cock-secret.mjs',
    bareVerb: 'ask',
    collection: [
      v('ask', 'Ask, and wait for the answer (`cockpit secret "<prompt>"` is the same)',
        { endpoint: ['POST', '/api/secret/request'], probe: ['ask', 'probe password'] }),
    ],
    instance: [],
  },
];

/** Top-level commands that are not domains: they run Cockpit itself rather than use it. */
export const LOCAL_COMMANDS = [
  { name: 'start', summary: 'Start the server in the background (survives closing the terminal)' },
  { name: 'stop', summary: 'Stop the background server' },
  { name: 'restart', summary: 'Restart it (--force to drop a token gate)' },
  { name: 'status', summary: 'Whether the server is running, and where' },
  { name: 'doctor', summary: 'What is missing for Cockpit to work here, and how to fix it (--json for agents)' },
  { name: 'update', summary: 'Update to the latest version' },
  { name: 'app', summary: 'Manage the desktop app: install | update | uninstall' },
  { name: 'guide', summary: 'How an agent uses this CLI (--install [--for claude|codex] adds it as a skill of an outside agent; --uninstall)' },
  { name: 'help', summary: 'This help (--json for the machine-readable form)' },
];

export const GLOBAL_OPTIONS = [
  { flag: '--json', summary: `One JSON document on stdout (output version ${OUTPUT_VERSION})` },
  { flag: '--as <name>', summary: 'Name the caller on the board (default: COCKPIT_CALLER, the agent run, or the parent process)' },
  { flag: '--port <port>', summary: 'Server port for start / foreground (default 3457)' },
  { flag: '--token <token>', summary: 'Require this token for remote access (local stays open)' },
  { flag: '--no-open', summary: "Don't open a browser after a foreground start" },
];

export const EXIT_CODES = [
  [0, 'ok'],
  [1, 'empty result, or declined'],
  [2, 'usage error, or the server rejected the request (4xx)'],
  [3, 'the server could not be reached or started, or failed (5xx)'],
];

/** Every name `cockpit <name>` treats as a command rather than a project path. */
export function commandNames() {
  return new Set([...DOMAINS.map((d) => d.name), ...LOCAL_COMMANDS.map((c) => c.name)]);
}

export function findDomain(name) {
  return DOMAINS.find((d) => d.name === name) ?? null;
}

/**
 * The verb `args` (argv after the domain name) runs: a collection verb first,
 * else `<id> <instance-verb>`. Null for help, a bare id, or a verb the
 * registry does not list (the domain module still handles those).
 */
export function findVerb(domain, args) {
  const words = args.filter((a) => !a.startsWith('-'));
  const coll = domain.collection.find((x) => x.verb === words[0]);
  if (coll) return coll;
  if (words.length >= 2 && (!domain.idPattern || domain.idPattern.test(words[0]))) {
    return domain.instance.find((x) => x.verb === words[1]) ?? null;
  }
  return null;
}

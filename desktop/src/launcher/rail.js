// The rail of computers and the start page: draws the main process's state and
// forwards clicks. All logic lives in main.mjs.
const api = window.cockpitRail;
const $ = (id) => document.getElementById(id);
const rail = $('rail');
const list = $('list');
let state = null;
/** The folded rail, a view over the machine's page; else the window's own page. */
const FLOAT = location.search === '?float';
document.documentElement.classList.toggle('float', FLOAT);
let dragged = null;

const ICONS = {
  computer: 'M3 4h18v12H3zM8 20h8M12 16v4',
  offline: 'M2 2l20 20M8.5 16.5a5 5 0 017 0M5 12.9a10 10 0 015.2-2.8M19 12.9a10 10 0 00-2-1.5M2 8.8a15 15 0 014.2-2.6M22 8.8a15 15 0 00-11.3-3.8M12 20h.01',
  signin: 'M15 7a4 4 0 11-3.5 6L7 17.5V20H4v-3l6.6-6.6A4 4 0 0115 7z',
  rename: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  access: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z',
  remove: 'M6 6l12 12M18 6L6 18',
};
const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (w, k) => (k in vars ? String(vars[k]) : w));

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

function element(tag, className, content) {
  const el = document.createElement(tag);
  el.className = className;
  if (content !== undefined) el.append(content);
  return el;
}

/** Everything the marks say, in words: for the tooltip and for a screen reader. */
function describe(m) {
  const s = state.strings;
  const notes = [
    m.reach === 'offline' && s.railOffline,
    m.reach === 'signin' && s.railSignIn,
    m.news > 0 && fill(s.railNews, { count: m.news }),
    m.running > 0 && fill(s.railRunning, { count: m.running }),
  ].filter(Boolean);
  return notes.length ? `${m.name} (${notes.join(', ')})` : m.name;
}

/** What can be done with a machine; there under the pointer or with the focus. */
function actions(m) {
  const s = state.strings;
  const box = element('span', 'actions');
  const add = (action, name, label) => {
    const button = element('button', `action ${action}`, icon(name));
    button.type = 'button';
    button.title = label;
    button.dataset.action = action;
    button.setAttribute('aria-label', `${label}: ${m.name}`);
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      api.action(m.id, action);
    });
    box.append(button);
  };
  if (m.access > 0) add('access', 'access', s.accessMenu);
  add('rename', 'rename', s.rename);
  add('remove', 'remove', s.remove);
  return box;
}

function row(m) {
  const el = element('div', `row${m.reach === 'online' ? '' : ' away'}${m.running > 0 ? ' running' : ''}`);
  el.draggable = true;
  el.dataset.id = m.id;

  const line = element('div', `line${m.selected ? ' selected' : ''}`);
  line.title = m.address === m.name ? describe(m) : `${describe(m)}\n${m.address}`;
  line.addEventListener('click', () => api.select(m.id));

  const button = element('button', 'machine');
  button.type = 'button';
  button.setAttribute('aria-label', describe(m));
  button.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
  if (m.selected) button.setAttribute('aria-current', 'page');
  button.append(element('span', 'square', m.initials ?? icon('computer')), element('span', 'name', m.name));
  // The same as dragging, for the keyboard.
  button.addEventListener('keydown', (event) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const down = event.key === 'ArrowDown';
    const next = state.machines[state.machines.findIndex((x) => x.id === m.id) + (down ? 1 : -1)];
    if (next) api.place(m.id, next.id, down);
  });
  line.append(button, actions(m));

  if (m.reach !== 'online') line.append(element('span', 'state', icon(m.reach)));
  if (m.news > 0) line.append(element('span', 'news', m.news > 99 ? '99+' : String(m.news)));
  el.append(line);

  const isAfter = (event) => {
    const box = el.getBoundingClientRect();
    return event.clientY > box.top + box.height / 2;
  };
  el.addEventListener('dragstart', (event) => {
    dragged = m.id;
    api.hold(true);
    event.dataTransfer.effectAllowed = 'move';
    el.classList.add('dragging');
  });
  el.addEventListener('dragover', (event) => {
    if (!dragged) return;
    event.preventDefault();
    clearDrop();
    if (dragged !== m.id) el.classList.add(isAfter(event) ? 'after' : 'before');
  });
  el.addEventListener('drop', (event) => {
    event.preventDefault();
    if (dragged && dragged !== m.id) api.place(dragged, m.id, isAfter(event));
  });
  el.addEventListener('dragend', () => {
    dragged = null;
    api.hold(false);
    render(); // what arrived meanwhile
  });
  return el;
}

function clearDrop() {
  for (const el of list.children) el.classList.remove('before', 'after');
}

function render() {
  const s = state.strings;
  const some = state.ready && state.machines.length > 0;
  $('waiting').hidden = FLOAT || state.ready;
  $('start').hidden = FLOAT || !state.ready || some;
  rail.hidden = !some || state.folded !== FLOAT;
  rail.inert = FLOAT && !state.floats;
  rail.classList.toggle('out', FLOAT && !state.floats);
  $('edge').hidden = !FLOAT || state.floats;
  // The rail is out of sight: its edge says that something there waits for the user.
  $('handle').classList.toggle('waits', state.machines.some((m) => m.news > 0));

  rail.setAttribute('aria-label', s.computers);
  const add = $('create');
  add.querySelector('.name').textContent = s.addComputer;
  add.title = s.addComputer;
  add.setAttribute('aria-label', s.addComputer);
  const fold = $('fold');
  fold.hidden = FLOAT && !state.canUnfold;
  fold.title = state.folded ? s.railUnfold : s.railFold;
  fold.setAttribute('aria-label', fold.title);
  if (!dragged) {
    // The rows are new elements: keep the keyboard where it was.
    const focused = document.activeElement?.closest?.('.row')?.dataset.id;
    const action = document.activeElement?.dataset?.action;
    list.replaceChildren(...state.machines.map(row));
    if (focused) {
      const again = [...list.children].find((el) => el.dataset.id === focused);
      (again?.querySelector(`[data-action="${action}"]`) ?? again?.querySelector('button'))?.focus();
    }
  }

  $('start-title').textContent = s.startTitle;
  $('local-title').textContent = s.startLocal;
  $('local-body').textContent = state.installed ? s.startLocalInstalled : s.startLocalMissing;
  $('use-local').textContent = state.installed ? s.startUseLocal : s.startInstallLocal;
  $('remote-title').textContent = s.startOther;
  $('remote-body').textContent = s.startOtherBody;
  $('use-remote').textContent = s.startConnect;
}

// A pointer on its way out of the window does not mean the rail.
let near = null;
$('edge').addEventListener('mouseenter', () => { near = setTimeout(() => api.edge(), 80); });
$('edge').addEventListener('mouseleave', () => clearTimeout(near));

$('create').addEventListener('click', () => api.add());
$('fold').addEventListener('click', () => api.fold(!state.folded));
$('use-local').addEventListener('click', () => api.addLocal());
$('use-remote').addEventListener('click', () => api.add());
api.onState((next) => {
  state = next;
  render();
});
api.ready();

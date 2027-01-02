'use client';

import { useRef, useState, type FormEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, KeyRound, Monitor, Pencil, Plus, Shield, WifiOff, X, type LucideIcon } from 'lucide-react';
import { Button, Card, Dialog, EmptyState, ErrorNotice, TextField, confirm, focusFirstInvalid, sessionNumberWash } from '@cockpit/shared-ui';

/**
 * The desktop app (macOS, Windows) with several computers: a rail on the left, one Cockpit
 * page per computer. The page inside is each computer's own Cockpit and is drawn as a
 * placeholder. Shipped: this shows what desktop/src/launcher does, so change both together.
 */
/** signin: it answers, but its access token has changed. */
type Reach = 'online' | 'offline' | 'signin';

interface Machine {
  id: string;
  name: string;
  address: string;
  reach: Reach;
  /** What its page has open: the start of the window title. */
  project: string;
  /** Sessions waiting for the user, or finished and unread. */
  news: number;
  /** Sessions with a turn under way. */
  running: number;
  /** Sessions of other computers that may use this one. */
  access: number;
  /** The computer the app runs on: one of the list, not required. */
  local?: boolean;
}

type Platform = 'mac' | 'windows';

const localMachine = (zh: boolean): Machine => ({ id: 'local', name: zh ? '本机' : 'Local', address: 'localhost:3457', reach: 'online', project: 'my-app', news: 0, running: 1, access: 0, local: true });
const several = (zh: boolean): Machine[] => [
  localMachine(zh),
  { id: 'studio', name: 'Studio', address: 'studio.example.ts.net', reach: 'online', project: 'website', news: 2, running: 1, access: 1 },
  { id: 'windows', name: 'Windows PC', address: 'windows-pc.example.ts.net', reach: 'online', project: 'game', news: 0, running: 2, access: 0 },
  { id: 'build', name: 'Build box', address: 'build-box.example.ts.net', reach: 'offline', project: 'pipeline', news: 0, running: 0, access: 0 },
  { id: 'office', name: 'Office Mac', address: 'office-mac.example.ts.net', reach: 'signin', project: 'reports', news: 0, running: 0, access: 0 },
];

const initials = (name: string) => {
  const words = name.trim().split(/[\s_-]+/).filter(Boolean);
  if (words.length === 0) return '?';
  return (words.length > 1 ? [...words[0]][0] + [...words[1]][0] : [...words[0]].slice(0, 2).join('')).toUpperCase();
};

/** The page's own title (the project), and which computer once there is a choice. */
const windowTitle = (m: Machine | undefined, count: number) =>
  [m?.reach === 'online' && m.project, m && (count > 1 || !m.local) && m.name].filter(Boolean).join(' — ') || 'OpenCockpit';

export function MachineRailPrototype() {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const l = (cn: string, en: string) => (zh ? cn : en);
  const [platform, setPlatform] = useState<Platform>('mac');
  const [machines, setMachines] = useState(() => several(zh));
  const [activeId, setActiveId] = useState('local');
  const [adding, setAdding] = useState(false);
  const [relinking, setRelinking] = useState<Machine | null>(null);
  const [renaming, setRenaming] = useState<Machine | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Folded at first: it takes no room and floats while the pointer is at the left edge.
  // The app remembers both the order and this.
  const [collapsed, setCollapsed] = useState(true);
  const [floats, setFloats] = useState(false);
  const leaving = useRef(0);
  const near = () => { window.clearTimeout(leaving.current); setFloats(true); };
  const away = () => { leaving.current = window.setTimeout(() => setFloats(false), 300); };
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  // Whether Cockpit is installed on the computer the app runs on.
  const [installed, setInstalled] = useState(true);
  const [installing, setInstalling] = useState(false);
  // None at all: the start page.
  const active = machines.find((m) => m.id === activeId) ?? machines[0];
  const hasLocal = machines.some((m) => m.local);
  const change = (id: string, next: Partial<Machine>) => setMachines((all) => all.map((m) => (m.id === id ? { ...m, ...next } : m)));

  /** Puts one computer right before or after another. */
  const place = (id: string, target: string, after: boolean) => setMachines((all) => {
    const moved = all.find((m) => m.id === id);
    if (!moved || id === target) return all;
    const rest = all.filter((m) => m.id !== id);
    rest.splice(rest.findIndex((m) => m.id === target) + (after ? 1 : 0), 0, moved);
    return rest;
  });
  const step = (id: string, by: 1 | -1) => {
    const next = machines[machines.findIndex((m) => m.id === id) + by];
    if (next) place(id, next.id, by === 1);
  };
  const reset = (list: Machine[], hasCockpit = true) => { setMachines(list); setInstalled(hasCockpit); setActiveId('local'); };
  /** Adds the computer the app runs on and shows it at once: its own page reports the install. */
  const addLocal = () => {
    setMachines((all) => [localMachine(zh), ...all]);
    setActiveId('local');
    setAdding(false);
    if (installed) return;
    setInstalling(true);
    window.setTimeout(() => { setInstalling(false); setInstalled(true); }, 2500);
  };
  const select = (m: Machine) => {
    setActiveId(m.id);
  };
  const remove = async (m: Machine) => {
    const yes = await confirm(
      m.local
        ? l('只是从列表里拿掉：本机的 Cockpit 不会停止，也不会卸载，以后可以再加回来。', 'It only leaves this list: Cockpit on this computer keeps running and stays installed, and you can add it again.')
        : l('这个 App 会退出它的登录，再次使用要重新粘贴链接。那台电脑上的 Cockpit、会话和文件不受影响。', 'This app signs out of it, and you need its link to add it again. Cockpit, sessions and files on that computer are not touched.'),
      { title: l(`移除「${m.name}」？`, `Remove ${m.name}?`), confirmText: l('移除', 'Remove'), cancelText: l('取消', 'Cancel'), danger: true });
    if (!yes) return;
    setMachines((all) => all.filter((x) => x.id !== m.id));
  };
  const endAccess = async (m: Machine) => {
    const yes = await confirm(
      l('来自 Office Mac · 发布检查，最近使用 2026/12/31 18:20。收回后，它们要重新请求。已经在那边启动的会话会继续运行。', 'From Office Mac · Release check, last used 12/31/2026, 6:20 PM. After you take it back they have to ask again. Sessions they started there keep running.'),
      { title: l(`可以操作「${m.name}」的会话：${m.access} 个`, `Sessions that can use ${m.name}: ${m.access}`), confirmText: l('收回授权', 'Take Back Access'), cancelText: l('取消', 'Cancel'), danger: true });
    if (yes) change(m.id, { access: 0 });
  };
  const retry = (id: string) => {
    setRetrying(true);
    window.setTimeout(() => { setRetrying(false); change(id, { reach: 'online' }); }, 1200);
  };
  const waiting = machines.some((m) => m.reach === 'offline' && !m.local);

  const page = (m: Machine) => (m.local && installing ? <LauncherPage title={l('正在用 npm 安装 OpenCockpit…', 'Installing OpenCockpit with npm…')} spinner />
    : m.reach === 'online' ? <MachinePage machine={m} zh={zh} />
    : <AwayPage machine={m} zh={zh} retrying={retrying} onRetry={() => retry(m.id)} onNewLink={() => setRelinking(m)} />);
  const foldLabel = collapsed ? l('固定机器栏', 'Keep computers open') : l('收起机器栏', 'Hide computers');
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => reset(several(zh))}>{l('多台机器', 'Several computers')}</Button>
        <Button size="sm" onClick={() => reset([localMachine(zh)])}>{l('只有本机', 'Only this computer')}</Button>
        <Button size="sm" onClick={() => reset([], false)}>{l('首次打开，本机没装 Cockpit', 'First start, no Cockpit here')}</Button>
        {/* The app asks every computer now and then; its page opens without a click. */}
        <Button size="sm" disabled={!waiting} onClick={() => setMachines((all) => all.map((m) => (m.reach === 'offline' && !m.local ? { ...m, reach: 'online' } : m)))}>{l('离线的机器恢复', 'The offline one comes back')}</Button>
        <Button size="sm" disabled={!hasLocal} onClick={() => { change('local', { reach: 'offline' }); setActiveId('local'); }}>{l('停止本机服务', 'Stop the local server')}</Button>
        <Button size="sm" onClick={() => setPlatform(platform === 'mac' ? 'windows' : 'mac')}>
          {platform === 'mac' ? l('换成 Windows 窗口', 'Show as Windows') : l('换成 Mac 窗口', 'Show as macOS')}
        </Button>
        {machines.length > 0 && <p className="text-caption text-muted-foreground">{l('鼠标移到窗口左边缘，机器栏会浮出来；拖动可以排序', 'Move the pointer to the left edge of the window for the rail; drag a computer to reorder')}</p>}
      </div>

      <WindowFrame platform={platform} title={windowTitle(active, machines.length)}>
        {/* Shown for one computer too: it is where the next one is added. */}
        {machines.length > 0 && (
          <>
          {collapsed && (
            <div onMouseEnter={near} onMouseLeave={away} className="absolute inset-y-0 left-0 z-10 flex w-2 items-center">
              {/* Orange when a session somewhere waits for the user: the rail itself is out of sight. */}
              <span className={`ml-0.5 h-11 w-1 rounded-full ${machines.some((m) => m.id !== active?.id && m.news > 0) ? 'bg-orange-11' : 'bg-muted-foreground/50'}`} />
            </div>
          )}
          {/* Width, header and fold button are those of the project sidebar (ProjectSidebar.tsx). */}
          <nav aria-label={l('机器', 'Computers')} onMouseEnter={near} onMouseLeave={away} inert={collapsed && !floats}
            className={`flex w-56 flex-shrink-0 flex-col border-r border-border bg-card ${collapsed ? `absolute inset-y-0 left-0 z-20 transition-transform duration-150 motion-reduce:transition-none ${floats ? 'shadow-lv3' : '-translate-x-full'}` : ''}`}>
            <div className="group relative border-b border-border p-2">
              <button type="button" onClick={() => setAdding(true)} aria-label={l('添加机器', 'Add computer')}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
                <Plus aria-hidden className="h-5 w-5 flex-shrink-0" />
                <span className="truncate text-body">{l('添加机器', 'Add computer')}</span>
              </button>
              <button type="button" onClick={() => { setCollapsed(!collapsed); setFloats(false); }} title={foldLabel} aria-label={foldLabel}
                className="absolute z-10 rounded-lg bg-popover p-2 text-foreground opacity-0 shadow-lv1 transition focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100 right-2 top-1/2 -translate-y-1/2">
                <ChevronLeft aria-hidden className={`h-5 w-5 flex-shrink-0 ${collapsed ? 'rotate-180' : ''}`} />
              </button>
            </div>
            <div className="flex-1 space-y-1 overflow-y-auto p-2">
              {machines.map((m) => (
                <RailItem key={m.id} machine={m} zh={zh} selected={m.id === active?.id} onSelect={() => select(m)}
                  onStep={(by) => step(m.id, by)} actions={[
                    ...(m.access > 0 ? [{ label: l('会话授权', 'Sessions with access'), Icon: Shield, run: () => { void endAccess(m); } }] : []),
                    { label: l('重命名', 'Rename'), Icon: Pencil, run: () => setRenaming(m) },
                    { label: l('移除', 'Remove'), Icon: X, run: () => { void remove(m); }, danger: true },
                  ]}
                  dragging={dragged === m.id} dropAt={drop?.id === m.id && dragged !== m.id ? (drop.after ? 'after' : 'before') : null}
                  onDragStart={() => setDragged(m.id)}
                  onDragOver={(after) => { if (dragged && (drop?.id !== m.id || drop.after !== after)) setDrop({ id: m.id, after }); }}
                  onDrop={() => { if (dragged && drop) place(dragged, drop.id, drop.after); }}
                  onDragEnd={() => { setDragged(null); setDrop(null); }} />
              ))}
            </div>
          </nav>
          </>
        )}
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          {!active ? <StartPage zh={zh} installed={installed} onLocal={addLocal} onConnect={() => setAdding(true)} /> : page(active)}
        </div>
      </WindowFrame>

      {adding && <LinkDialog zh={zh} taken={machines} local={hasLocal ? null : { installed, onAdd: addLocal }} onClose={() => setAdding(false)} onAdded={(m) => {
        setMachines((all) => [...all, m]); setActiveId(m.id); setAdding(false);
      }} />}
      {relinking && <LinkDialog zh={zh} machine={relinking} taken={machines.filter((m) => m.id !== relinking.id)} local={null} onClose={() => setRelinking(null)} onAdded={({ address }) => {
        change(relinking.id, { address, reach: 'online' }); setRelinking(null);
      }} />}
      {renaming && <RenameDialog zh={zh} machine={renaming} onClose={() => setRenaming(null)} onRenamed={(name) => { change(renaming.id, { name }); setRenaming(null); }} />}
    </div>
  );
}

interface RailItemProps {
  machine: Machine;
  zh: boolean;
  selected: boolean;
  dragging: boolean;
  dropAt: 'before' | 'after' | null;
  onSelect: () => void;
  onStep: (by: 1 | -1) => void;
  actions: { label: string; Icon: LucideIcon; run: () => void; danger?: boolean }[];
  onDragStart: () => void;
  onDragOver: (after: boolean) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}

function RailItem({ machine, zh, selected, dragging, dropAt, onSelect, onStep, actions, onDragStart, onDragOver, onDrop, onDragEnd }: RailItemProps) {
  // Of the one in front the page itself says it.
  const news = selected ? 0 : machine.news;
  const running = selected ? 0 : machine.running;
  const state = [
    machine.reach === 'offline' && (zh ? '离线' : 'offline'),
    machine.reach === 'signin' && (zh ? '需要新的链接' : 'needs a new link'),
    news > 0 && (zh ? `${news} 个会话等你看` : `${news} sessions to look at`),
    running > 0 && (zh ? `${running} 个正在运行` : `${running} running`),
  ].filter(Boolean).join(', ');
  const label = state ? `${machine.name} (${state})` : machine.name;
  // The same as dragging, for the keyboard.
  const onKeyDown = (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    onStep(e.key === 'ArrowDown' ? 1 : -1);
  };
  const over = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    onDragOver(e.clientY > box.top + box.height / 2);
  };
  const StateIcon = machine.reach === 'offline' ? WifiOff : machine.reach === 'signin' ? KeyRound : null;
  return (
    <div draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; onDragStart(); }} onDragOver={over}
      onDrop={(e) => { e.preventDefault(); onDrop(); }} onDragEnd={onDragEnd} className={`relative ${dragging ? 'opacity-50' : ''}`}>
      {dropAt && <span aria-hidden className={`absolute inset-x-0 z-10 h-0.5 rounded-full bg-brand ${dropAt === 'before' ? '-top-1' : '-bottom-1'}`} />}
      <div data-tooltip={`${label}\n${machine.address}`} onClick={onSelect}
        className={`group flex w-full cursor-pointer items-center gap-2 rounded-lg py-1 px-2 transition-colors ${selected ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}>
        <button type="button" aria-label={label} aria-current={selected ? 'page' : undefined} onKeyDown={onKeyDown} className="flex min-w-0 flex-1 items-center gap-2 text-left">
        <span className="relative flex-shrink-0">
          {/* As a project's number: selected, at work, or neither. */}
          <span className={`flex h-6 w-6 items-center justify-center rounded-md border text-micro font-medium ${sessionNumberWash(running > 0 ? 'loading' : 'normal', selected)} ${running > 0 ? 'square-running [--square-radius:6px]' : ''} ${machine.reach === 'online' ? '' : 'opacity-60'}`}>
            {machine.local ? <Monitor aria-hidden className="h-3.5 w-3.5" /> : initials(machine.name)}
          </span>
        </span>
        <span className={`min-w-0 flex-1 truncate text-body ${selected ? 'text-brand' : ''}`}>{machine.name}</span>
        </button>
          {/* As a project's note and close buttons: in the row, and in place of the marks, which the tooltip repeats. */}
          <span className="hidden flex-shrink-0 items-center group-hover:flex group-has-[:focus-visible]:flex touch:flex">
            {actions.map(({ label: name, Icon, run, danger }) => (
              <button key={name} type="button" aria-label={`${name}: ${machine.name}`} data-tooltip={name} onClick={(e) => { e.stopPropagation(); run(); }}
                className={`rounded-sm p-1 text-muted-foreground hover:bg-hover ${danger ? 'hover:text-red-11' : 'hover:text-foreground'}`}><Icon aria-hidden className="h-3.5 w-3.5" /></button>
            ))}
          </span>
          <span className="flex flex-shrink-0 items-center gap-2 empty:hidden group-hover:hidden group-has-[:focus-visible]:hidden touch:flex">
            {StateIcon && <StateIcon aria-hidden className="h-3.5 w-3.5 flex-shrink-0" />}
            {news > 0 && <NewsCount count={news} />}
          </span>
      </div>
    </div>
  );
}

/** The unread count of the project sidebar (GlobalSessionMonitor.tsx). */
function NewsCount({ count }: { count: number }) {
  return <span className="flex h-[18px] min-w-[18px] flex-shrink-0 items-center justify-center rounded-full bg-orange-11/15 px-1 text-caption font-medium text-orange-11">{count > 99 ? '99+' : count}</span>;
}

function WindowFrame({ platform, title, children }: { platform: Platform; title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="overflow-hidden rounded-xl border border-border bg-background shadow-lv2">
      <div className="flex h-9 items-center gap-2 border-b border-border bg-muted px-3">
        {platform === 'mac' && <WindowDots />}
        <p className="min-w-0 flex-1 truncate text-center text-caption text-muted-foreground">{title}</p>
        {platform === 'windows' && <WindowDots />}
      </div>
      <div className="relative flex h-[26rem] overflow-hidden">{children}</div>
    </section>
  );
}

function WindowDots() {
  return <span aria-hidden className="flex gap-1.5">{[0, 1, 2].map((n) => <span key={n} className="h-2.5 w-2.5 rounded-full border border-input" />)}</span>;
}

function MachinePage({ machine, zh }: { machine: Machine; zh: boolean }) {
  return <EmptyState icon={<Monitor className="h-8 w-8" />} title={machine.name}
    description={<>{machine.address}<br />{zh ? '这里是那台电脑自己的 Cockpit 页面，和现在一样，不改动。' : 'The Cockpit page of that computer goes here, unchanged.'}</>} />;
}

/** The app's own page in place of a computer's (launcher.html). */
function LauncherPage({ title, body, note, spinner = false, actions }: { title: string; body?: string; note?: string; spinner?: boolean; actions?: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center px-6 text-center">
      <img src="/icons/icon-192x192.png" alt="" className="mb-4 h-[72px] w-[72px]" />
      {spinner && <span aria-hidden className="mb-4 h-6 w-6 animate-spin rounded-full border-2 border-border border-t-brand motion-reduce:animate-none" />}
      <h2 className="mb-2 text-title font-semibold">{title}</h2>
      {body && <p className="mb-2 text-body text-muted-foreground">{body}</p>}
      {note && <p className="mb-2 text-body">{note}</p>}
      {actions && <div className="mt-5 flex gap-2">{actions}</div>}
    </div>
  );
}

function AwayPage({ machine, zh, retrying, onRetry, onNewLink }: { machine: Machine; zh: boolean; retrying: boolean; onRetry: () => void; onNewLink: () => void }) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  if (machine.local) {
    return <LauncherPage title={l('OpenCockpit 服务未运行。', 'The OpenCockpit server is not running.')} actions={<>
      <Button variant="primary" onClick={onRetry} disabled={retrying}>{l('启动服务', 'Start server')}</Button>
      <Button disabled={retrying}>{l('打开日志目录', 'Open logs folder')}</Button>
    </>} />;
  }
  const offline = machine.reach === 'offline';
  const again = <Button key="again" variant={offline ? 'primary' : undefined} onClick={onRetry} disabled={retrying}>{l('重试', 'Try again')}</Button>;
  const link = <Button key="link" variant={offline ? undefined : 'primary'} onClick={onNewLink} disabled={retrying}>{l('使用新链接', 'Use a new link')}</Button>;
  return offline
    ? <LauncherPage title={l(`连不上「${machine.name}」`, `Cannot reach ${machine.name}`)} note={machine.address} actions={[again, link]}
        body={l('检查它是否开机、Cockpit 是否在运行，以及两台电脑是否都连上了 Tailscale。恢复后会自动打开。', 'Check that it is on, that Cockpit runs there, and that both computers are connected to Tailscale. It opens by itself once it answers.')} />
    : <LauncherPage title={l(`「${machine.name}」需要新的链接`, `${machine.name} needs a new link`)} note={machine.address} actions={[link, again]}
        body={l('它的登录 token 已更换。请在那台电脑上重新复制打开链接：设置 → 远程访问。', 'Its access token has changed. Copy a new open link there: Settings → Remote access.')} />;
}

/** No computer in the list: a first start without Cockpit here, or all were removed. */
function StartPage({ zh, installed, onLocal, onConnect }: { zh: boolean; installed: boolean; onLocal: () => void; onConnect: () => void }) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  return (
    <div className="mx-auto flex w-full max-w-[608px] flex-col gap-5 p-6">
      <h2 className="text-center text-title font-semibold">{l('你想用哪台电脑上的 Cockpit？', 'Which computer runs your Cockpit?')}</h2>
      <div className="grid grid-cols-2 gap-3">
        <Card className="flex flex-col gap-2">
          <h3 className="text-body font-semibold">{l('这台电脑', 'This computer')}</h3>
          <p className="flex-1 text-caption text-muted-foreground">{installed
            ? l('这台电脑已经装好 Cockpit。', 'Cockpit is installed on this computer.')
            : l('在这台电脑上安装 Cockpit，项目和 AI 都在本机运行。', 'Install Cockpit here. Your projects and the AI run on this computer.')}</p>
          <Button variant="primary" onClick={onLocal}>{installed ? l('使用本机', 'Use this computer') : l('在本机安装', 'Install here')}</Button>
        </Card>
        <Card className="flex flex-col gap-2">
          <h3 className="text-body font-semibold">{l('其他电脑', 'Another computer')}</h3>
          <p className="flex-1 text-caption text-muted-foreground">{l('用打开链接连接已经在运行 Cockpit 的电脑，本机不用安装。', 'Connect with its open link to a computer that already runs Cockpit. Nothing is installed here.')}</p>
          <Button onClick={onConnect}>{l('连接其他电脑', 'Connect to another computer')}</Button>
        </Card>
      </div>
    </div>
  );
}

/** What the app says when a link does not connect; each try here shows the next one, then it works. */
const linkFailures = (zh: boolean) => (zh ? [
  '没有连上那台电脑。检查它是否开机、Cockpit 是否在运行、是否已开启远程访问。填写的内容还在，可以再试一次。',
  '那台电脑不接受链接里的 token。请在那边重新复制链接，填写的内容还在。',
  '错误的 token 次数太多，那台电脑暂时拒绝了连接。请等 10 分钟，再用新链接重试。',
  '这个地址有回应，但不是 Cockpit。请检查链接。',
] : [
  'Could not connect to that computer. Check that it is on, that Cockpit runs there and that remote access is enabled. What you typed is kept; try again.',
  'That computer did not accept the token in this link. Copy a new link there; what you typed is kept.',
  'That computer blocked this one after too many wrong tokens. Wait 10 minutes, then use a new link.',
  'Something answered at this address, but it is not Cockpit. Check the link.',
]);

/** Adds a computer, or gives `machine` a new link. */
function LinkDialog({ zh, machine, taken, local, onClose, onAdded }: { zh: boolean; machine?: Machine; taken: Machine[]; local: { installed: boolean; onAdd: () => void } | null; onClose: () => void; onAdded: (m: Machine) => void }) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  const title = machine ? l('用新链接连接', 'Connect with a new link') : l('添加机器', 'Add computer');
  const action = machine ? l('使用新链接', 'Use a new link') : l('添加机器', 'Add computer');
  const [link, setLink] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [failure, setFailure] = useState('');
  const [pending, setPending] = useState(false);
  const attempts = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    let url: URL | null = null;
    try { url = new URL(link.trim()); } catch { /* said below */ }
    const problem = !url || !/^https?:$/.test(url.protocol)
      ? l('粘贴以 http:// 或 https:// 开头的完整链接。', 'Paste the whole link, starting with http:// or https://.')
      : taken.some((m) => m.address === url.host) ? l('这台机器已经在列表里了。', 'This computer is already in the list.') : '';
    setError(problem);
    if (problem || !url) { requestAnimationFrame(() => focusFirstInvalid(formRef.current)); return; }
    const { host, hostname } = url;
    setFailure('');
    setPending(true);
    window.setTimeout(() => {
      setPending(false);
      const problem = linkFailures(zh)[attempts.current++];
      if (problem) { setFailure(problem); return; }
      onAdded({ id: host, name: name.trim() || hostname.split('.')[0], address: host, reach: 'online', project: 'my-app', news: 0, running: 0, access: 0 });
    }, 1200);
  };

  return (
    <Dialog title={title} onClose={onClose} pending={pending}
      canClose={() => !(link || name) || confirm(l('填写的内容会丢失。', 'What you typed will be lost.'), { title: l('放弃填写的内容？', 'Discard what you typed?'), confirmText: l('放弃', 'Discard'), cancelText: l('继续填写', 'Keep editing'), danger: true })}
      footer={(requestClose) => <>
        <Button size="lg" onClick={requestClose} disabled={pending}>{l('取消', 'Cancel')}</Button>
        <Button size="lg" variant="primary" type="submit" form="add-machine" pending={pending}>{pending ? l('正在连接…', 'Connecting…') : action}</Button>
      </>}>
      {local && (
        <div className="mb-4 flex items-center gap-3 border-b border-border pb-4">
          <div className="min-w-0 flex-1">
            <p className="text-body">{l('本机', 'Local')}</p>
            <p className="text-caption text-muted-foreground">{local.installed ? l('已经装好 Cockpit', 'Cockpit is installed') : l('还没有安装 Cockpit', 'Cockpit is not installed yet')}</p>
          </div>
          <Button onClick={local.onAdd} disabled={pending}>
            {local.installed ? l('添加本机', 'Add this computer') : l('安装并添加', 'Install and add')}
          </Button>
        </div>
      )}
      <form id="add-machine" ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
        {failure && <ErrorNotice title={failure} />}
        <TextField autoFocus label={l('打开链接', 'Open link')} value={link} onChange={(e) => setLink(e.target.value)} error={error} readOnly={pending} autoComplete="off" spellCheck={false}
          placeholder="https://my-computer.example.ts.net/?token=…"
          hint={l('在那台电脑的 Cockpit 里打开 设置 → 远程访问，点「复制打开链接」。链接里带有登录 token，请像密码一样保管。', 'On that computer, open Settings → Remote access in Cockpit and choose Copy open link. The link holds the access token, so treat it like a password.')} />
        {!machine && <TextField label={l('名称（可选）', 'Name (optional)')} value={name} onChange={(e) => setName(e.target.value)} readOnly={pending} autoComplete="off"
          hint={l('不填就用那台电脑的名字。', 'Left empty, the name of that computer is used.')} />}
      </form>
    </Dialog>
  );
}

function RenameDialog({ zh, machine, onClose, onRenamed }: { zh: boolean; machine: Machine; onClose: () => void; onRenamed: (name: string) => void }) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  const [name, setName] = useState(machine.name);
  const [error, setError] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) { onRenamed(name.trim()); return; }
    setError(l('请输入名称。', 'Enter a name.'));
    requestAnimationFrame(() => focusFirstInvalid(formRef.current));
  };
  return (
    <Dialog title={l('重命名机器', 'Rename computer')} size="sm" onClose={onClose}
      footer={(requestClose) => <>
        <Button size="lg" onClick={requestClose}>{l('取消', 'Cancel')}</Button>
        <Button size="lg" variant="primary" type="submit" form="rename-machine">{l('保存名称', 'Save name')}</Button>
      </>}>
      <form id="rename-machine" ref={formRef} onSubmit={submit} noValidate>
        <TextField label={l('名称', 'Name')} value={name} onChange={(e) => setName(e.target.value)} error={error} autoComplete="off"
          hint={l('只改这个 App 里的显示，不影响那台电脑。', 'Only changes what this app shows, nothing on that computer.')} />
      </form>
    </Dialog>
  );
}

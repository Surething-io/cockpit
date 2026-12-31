'use client';

import { useEffect, useRef, useState, type FormEvent, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AppWindow, ChevronLeft, Link2, Monitor, Plus, WifiOff } from 'lucide-react';
import { Button, Card, Dialog, EmptyState, ErrorNotice, TextField, confirm, focusFirstInvalid, toast } from '@cockpit/shared-ui';
import { NewMark } from '../NewMark';

/**
 * The desktop app (macOS, Windows) with several computers: a rail on the left, one Cockpit
 * page per computer. Only the rail and what the app itself shows are new; the page inside
 * is each computer's own Cockpit and is drawn as a placeholder.
 */
interface Machine {
  id: string;
  name: string;
  address: string;
  online: boolean;
  /** Sessions waiting for the user, or finished and unread. */
  news: number;
  /** The computer the app runs on: one of the list, not required. */
  local?: boolean;
  /** Shown in a window of its own instead of the main one. */
  detached?: boolean;
}

type Platform = 'mac' | 'windows';

const localMachine = (zh: boolean): Machine => ({ id: 'local', name: zh ? '本机' : 'This computer', address: 'localhost:3457', online: true, news: 0, local: true });
const several = (zh: boolean): Machine[] => [
  localMachine(zh),
  { id: 'studio', name: 'Studio', address: 'studio.example.ts.net', online: true, news: 2 },
  { id: 'windows', name: 'Windows PC', address: 'windows-pc.example.ts.net', online: true, news: 0 },
  { id: 'build', name: 'Build box', address: 'build-box.example.ts.net', online: false, news: 0 },
];

const initials = (name: string) => {
  const words = name.trim().split(/\s+/);
  return (words.length > 1 ? words[0][0] + words[1][0] : [...name.trim()].slice(0, 2).join('')).toUpperCase();
};

export function MachineRailPrototype() {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const l = (cn: string, en: string) => (zh ? cn : en);
  const [platform, setPlatform] = useState<Platform>('mac');
  const [machines, setMachines] = useState(() => several(zh));
  const [activeId, setActiveId] = useState('local');
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Machine | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [retrying, setRetrying] = useState(false);
  // The app remembers both the order and this.
  const [collapsed, setCollapsed] = useState(false);
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  // Whether Cockpit is installed on the computer the app runs on.
  const [installed, setInstalled] = useState(true);
  const [installing, setInstalling] = useState(false);
  const inMain = machines.filter((m) => !m.detached);
  // None at all: the start page.
  const active = inMain.find((m) => m.id === activeId) ?? inMain[0];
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
  const reset = (list: Machine[], hasCockpit = true) => { setMachines(list); setInstalled(hasCockpit); setActiveId('local'); setMenu(null); };
  /** Adds the computer the app runs on, installing Cockpit there first if it has none. */
  const addLocal = () => {
    const add = () => { setMachines((all) => [localMachine(zh), ...all]); setActiveId('local'); setAdding(false); };
    if (installed) { add(); return; }
    setInstalling(true);
    window.setTimeout(() => { setInstalling(false); setInstalled(true); add(); }, 1500);
  };
  const select = (m: Machine) => {
    if (m.detached) { toast(l(`切到「${m.name}」的独立窗口`, `Brought the ${m.name} window to the front`), 'info'); return; }
    setActiveId(m.id);
    // Opening it is what clears the badge; the page itself then shows which session.
    change(m.id, { news: 0 });
  };
  const detach = (m: Machine) => {
    change(m.id, { detached: true, news: 0 });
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
  const retry = (id: string) => {
    setRetrying(true);
    window.setTimeout(() => { setRetrying(false); change(id, { online: true }); }, 1200);
  };

  const target = machines.find((m) => m.id === menu?.id);
  const foldLabel = collapsed ? l('展开机器栏', 'Expand computers') : l('折叠机器栏', 'Collapse computers');
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => reset(several(zh))}>{l('多台机器', 'Several computers')}</Button>
        <Button size="sm" onClick={() => reset([localMachine(zh)])}>{l('只有本机', 'Only this computer')}</Button>
        <Button size="sm" onClick={() => reset([], false)}>{l('首次打开，本机没装 Cockpit', 'First start, no Cockpit here')}</Button>
        <Button size="sm" onClick={() => setPlatform(platform === 'mac' ? 'windows' : 'mac')}>
          {platform === 'mac' ? l('换成 Windows 窗口', 'Show as Windows') : l('换成 Mac 窗口', 'Show as macOS')}
        </Button>
        {machines.length > 0 && <p className="text-caption text-muted-foreground">{l('拖动图标可以排序，右键打开菜单', 'Drag a computer to reorder, right-click for its menu')}</p>}
      </div>

      <WindowFrame platform={platform} title={active && (machines.length > 1 || !active.local) ? `${active.name} — OpenCockpit` : 'OpenCockpit'}>
        {/* Shown for one computer too: it is where the next one is added. */}
        {machines.length > 0 && (
          // Widths, header and fold button are those of the project sidebar (ProjectSidebar.tsx).
          <nav aria-label={l('机器', 'Computers')} className={`flex flex-shrink-0 flex-col border-r border-border bg-card transition-all duration-200 ${collapsed ? 'w-12' : 'w-56'}`}>
            <div className="group relative border-b border-border p-2">
              <button type="button" onClick={() => setAdding(true)} aria-label={l('添加机器', 'Add computer')}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground ${collapsed ? 'justify-center' : ''}`}>
                <Plus aria-hidden className="h-5 w-5 flex-shrink-0" />
                {!collapsed && <span className="truncate text-body">{l('添加机器', 'Add computer')}</span>}
              </button>
              <button type="button" onClick={() => setCollapsed(!collapsed)} title={foldLabel} aria-label={foldLabel}
                className={`absolute z-10 rounded-lg bg-popover p-2 text-foreground opacity-0 shadow-lv1 transition focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100 ${collapsed ? 'inset-0 m-2 flex items-center justify-center' : 'right-2 top-1/2 -translate-y-1/2'}`}>
                <ChevronLeft aria-hidden className={`h-5 w-5 flex-shrink-0 ${collapsed ? 'rotate-180' : ''}`} />
              </button>
            </div>
            <div className="flex-1 space-y-1 overflow-y-auto p-2">
              {machines.map((m) => (
                <RailItem key={m.id} machine={m} zh={zh} collapsed={collapsed} selected={m.id === active?.id} onSelect={() => select(m)}
                  onMenu={(x, y) => setMenu({ id: m.id, x, y })}
                  dragging={dragged === m.id} dropAt={drop?.id === m.id && dragged !== m.id ? (drop.after ? 'after' : 'before') : null}
                  onDragStart={() => setDragged(m.id)}
                  onDragOver={(after) => { if (dragged && (drop?.id !== m.id || drop.after !== after)) setDrop({ id: m.id, after }); }}
                  onDrop={() => { if (dragged && drop) place(dragged, drop.id, drop.after); }}
                  onDragEnd={() => { setDragged(null); setDrop(null); }} />
              ))}
            </div>
            <div className="p-2 text-center"><NewMark /></div>
          </nav>
        )}
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          {!active ? <StartPage zh={zh} installed={installed} installing={installing} onLocal={addLocal} onConnect={() => setAdding(true)} /> : active.online ? <MachinePage machine={active} zh={zh} /> : (
            <div className="mx-auto w-full max-w-md px-4">
              <EmptyState icon={<WifiOff className="h-8 w-8" />} title={l(`连不上「${active.name}」`, `Cannot reach ${active.name}`)} description={active.address} />
              <ErrorNotice title={l('那台电脑没有回应', 'That computer did not answer')} retrying={retrying} onRetry={() => retry(active.id)}
                detail={l('检查它是否开机、Cockpit 是否在运行，以及两台电脑是否都连上了 Tailscale。其他机器不受影响。', 'Check that it is on, that Cockpit runs there, and that both computers are connected to Tailscale. Your other computers are not affected.')} />
            </div>
          )}
        </div>
      </WindowFrame>

      {machines.filter((m) => m.detached).map((m) => (
        <WindowFrame key={m.id} platform={platform} title={`${m.name} — OpenCockpit`} small>
          <div className="flex min-w-0 flex-1 flex-col justify-center"><MachinePage machine={m} zh={zh} /></div>
        </WindowFrame>
      ))}

      {menu && target && (
        <RailMenu x={menu.x} y={menu.y} label={target.name} onClose={() => setMenu(null)} items={[
          ...(target.detached
            ? [{ label: l('放回主窗口', 'Move back to the main window'), run: () => { change(target.id, { detached: false }); setActiveId(target.id); } }]
            : target.online && !target.local && inMain.length > 1 ? [{ label: l('在独立窗口中打开', 'Open in its own window'), run: () => detach(target) }] : []),
          // The same as dragging, for the keyboard.
          ...(target.id !== machines[0].id ? [{ label: l('上移', 'Move up'), run: () => step(target.id, -1) }] : []),
          ...(target.id !== machines[machines.length - 1].id ? [{ label: l('下移', 'Move down'), run: () => step(target.id, 1) }] : []),
          { label: l('重命名…', 'Rename…'), run: () => setRenaming(target) },
          { label: l('移除…', 'Remove…'), run: () => { void remove(target); }, danger: true },
        ]} />
      )}
      {adding && <AddDialog zh={zh} taken={machines} local={hasLocal ? null : { installed, installing, onAdd: addLocal }} onClose={() => setAdding(false)} onAdded={(m) => {
        setMachines((all) => [...all, m]); setActiveId(m.id); setAdding(false); toast(l(`已添加「${m.name}」`, `Added ${m.name}`));
      }} />}
      {renaming && <RenameDialog zh={zh} machine={renaming} onClose={() => setRenaming(null)} onRenamed={(name) => { change(renaming.id, { name }); setRenaming(null); }} />}
    </div>
  );
}

interface RailItemProps {
  machine: Machine;
  zh: boolean;
  collapsed: boolean;
  selected: boolean;
  dragging: boolean;
  dropAt: 'before' | 'after' | null;
  onSelect: () => void;
  onMenu: (x: number, y: number) => void;
  onDragStart: () => void;
  onDragOver: (after: boolean) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}

function RailItem({ machine, zh, collapsed, selected, dragging, dropAt, onSelect, onMenu, onDragStart, onDragOver, onDrop, onDragEnd }: RailItemProps) {
  const state = [
    !machine.online && (zh ? '离线' : 'offline'),
    machine.detached && (zh ? '在独立窗口中' : 'in its own window'),
    machine.news > 0 && (zh ? `${machine.news} 个会话等你看` : `${machine.news} sessions need you`),
  ].filter(Boolean).join(zh ? '，' : ', ');
  const label = state ? `${machine.name} (${state})` : machine.name;
  const openMenu = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    onMenu(box.right + 4, box.top);
  };
  const over = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    onDragOver(e.clientY > box.top + box.height / 2);
  };
  const StateIcon = !machine.online ? WifiOff : machine.detached ? AppWindow : null;
  return (
    <div draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; onDragStart(); }} onDragOver={over}
      onDrop={(e) => { e.preventDefault(); onDrop(); }} onDragEnd={onDragEnd} className={`relative ${dragging ? 'opacity-50' : ''}`}>
      {dropAt && <span aria-hidden className={`absolute inset-x-0 z-10 h-0.5 rounded-full bg-brand ${dropAt === 'before' ? '-top-1' : '-bottom-1'}`} />}
      <button type="button" aria-label={label} aria-current={selected ? 'page' : undefined} data-tooltip={collapsed ? label : machine.address}
        onClick={onSelect} onContextMenu={openMenu}
        className={`flex w-full items-center gap-2 rounded-lg py-1 transition-colors ${collapsed ? 'justify-center' : 'px-2'} ${selected ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}>
        <span className="relative flex-shrink-0">
          <span className={`flex h-6 w-6 items-center justify-center rounded-md border text-micro font-medium ${selected ? 'border-brand bg-brand text-on-brand' : 'border-border bg-secondary'} ${machine.online ? '' : 'opacity-60'}`}>
            {machine.local ? <Monitor aria-hidden className="h-3.5 w-3.5" /> : initials(machine.name)}
          </span>
          {/* Folded, there is no room beside the name: the marks sit on the square. */}
          {collapsed && machine.news > 0 && <span className="absolute -right-1.5 -top-1.5 min-w-4 rounded-full bg-destructive px-1 text-center text-micro font-medium text-on-brand">{machine.news}</span>}
          {collapsed && StateIcon && <span className="absolute -bottom-1 -right-1 rounded-full border border-border bg-card p-0.5"><StateIcon className="h-2.5 w-2.5" /></span>}
        </span>
        {!collapsed && <>
          <span className={`min-w-0 flex-1 truncate text-left text-body ${selected ? 'text-brand' : ''}`}>{machine.name}</span>
          {StateIcon && <StateIcon aria-hidden className="h-3.5 w-3.5 flex-shrink-0" />}
          {machine.news > 0 && <span className="min-w-4 flex-shrink-0 rounded-full bg-destructive px-1 text-center text-micro font-medium text-on-brand">{machine.news}</span>}
        </>}
      </button>
    </div>
  );
}

/** Stands in for the system's own menu, which the app will use. */
function RailMenu({ x, y, label, items, onClose }: { x: number; y: number; label: string; items: { label: string; run: () => void; danger?: boolean }[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector('button')?.focus(); }, []);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { onClose(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...(ref.current?.querySelectorAll('button') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
  };
  return (
    <>
      <div className="fixed inset-0 z-[60]" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div ref={ref} role="menu" aria-label={label} onKeyDown={onKeyDown} style={{ left: x, top: y }}
        className="fixed z-[60] min-w-44 rounded-lg border border-border bg-popover p-1 shadow-lv2">
        {items.map((item) => (
          <button key={item.label} type="button" role="menuitem" onClick={() => { onClose(); item.run(); }}
            className={`block w-full rounded-md px-2.5 py-1.5 text-left text-body hover:bg-hover active:bg-active ${item.danger ? 'text-red-11' : 'text-foreground'}`}>{item.label}</button>
        ))}
      </div>
    </>
  );
}

function WindowFrame({ platform, title, small = false, children }: { platform: Platform; title: string; small?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title} className="overflow-hidden rounded-xl border border-border bg-background shadow-lv2">
      <div className="flex h-9 items-center gap-2 border-b border-border bg-muted px-3">
        {platform === 'mac' && <WindowDots />}
        <p className="min-w-0 flex-1 truncate text-center text-caption text-muted-foreground">{title}</p>
        {platform === 'windows' && <WindowDots />}
      </div>
      <div className={`flex ${small ? 'h-56' : 'h-[26rem]'}`}>{children}</div>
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

/** No computer in the list: a first start without Cockpit here, or all were removed. */
function StartPage({ zh, installed, installing, onLocal, onConnect }: { zh: boolean; installed: boolean; installing: boolean; onLocal: () => void; onConnect: () => void }) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4">
      <h2 className="flex items-center justify-center gap-2 text-heading font-medium">{l('你想用哪台电脑上的 Cockpit？', 'Which computer runs your Cockpit?')}<NewMark /></h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Card className="flex flex-col gap-2">
          <h3 className="flex items-center gap-2 text-title font-medium"><Monitor aria-hidden className="h-4 w-4" />{l('这台电脑', 'This computer')}</h3>
          <p className="flex-1 text-caption text-muted-foreground">{installed
            ? l('这台电脑已经装好 Cockpit。', 'Cockpit is installed on this computer.')
            : l('在这台电脑上安装 Cockpit，项目和 AI 都在本机运行。', 'Install Cockpit here. Your projects and the AI run on this computer.')}</p>
          <Button variant="primary" onClick={onLocal} pending={installing}>{installed ? l('使用本机', 'Use this computer') : installing ? l('正在安装…', 'Installing…') : l('在本机安装', 'Install here')}</Button>
        </Card>
        <Card className="flex flex-col gap-2">
          <h3 className="flex items-center gap-2 text-title font-medium"><Link2 aria-hidden className="h-4 w-4" />{l('其他电脑', 'Another computer')}</h3>
          <p className="flex-1 text-caption text-muted-foreground">{l('用打开链接连接已经在运行 Cockpit 的电脑，本机不用安装。', 'Connect with its open link to a computer that already runs Cockpit. Nothing is installed here.')}</p>
          <Button onClick={onConnect} disabled={installing}>{l('连接其他电脑', 'Connect to another computer')}</Button>
        </Card>
      </div>
    </div>
  );
}

/** The first connection fails on purpose, the second works. */
function AddDialog({ zh, taken, local, onClose, onAdded }: { zh: boolean; taken: Machine[]; local: { installed: boolean; installing: boolean; onAdd: () => void } | null; onClose: () => void; onAdded: (m: Machine) => void }) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  const [link, setLink] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [failed, setFailed] = useState(false);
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
    setFailed(false);
    setPending(true);
    window.setTimeout(() => {
      setPending(false);
      if (attempts.current++ === 0) { setFailed(true); return; }
      onAdded({ id: host, name: name.trim() || hostname.split('.')[0], address: host, online: true, news: 0 });
    }, 1200);
  };

  return (
    <Dialog title={<span className="flex items-center gap-2">{l('添加机器', 'Add computer')}<NewMark /></span>} onClose={onClose} pending={pending || local?.installing}
      canClose={() => !(link || name) || confirm(l('填写的内容会丢失。', 'What you typed will be lost.'), { title: l('放弃添加？', 'Stop adding this computer?'), confirmText: l('放弃', 'Discard'), cancelText: l('继续填写', 'Keep editing'), danger: true })}
      footer={(requestClose) => <>
        <Button size="lg" onClick={requestClose} disabled={pending}>{l('取消', 'Cancel')}</Button>
        <Button size="lg" variant="primary" type="submit" form="add-machine" pending={pending}>{pending ? l('正在连接…', 'Connecting…') : l('添加机器', 'Add computer')}</Button>
      </>}>
      {local && (
        <div className="mb-4 flex items-center gap-3 border-b border-border pb-4">
          <Monitor aria-hidden className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="text-body">{l('本机', 'This computer')}</p>
            <p className="text-caption text-muted-foreground">{local.installed ? l('已经装好 Cockpit', 'Cockpit is installed') : l('还没有安装 Cockpit', 'Cockpit is not installed yet')}</p>
          </div>
          <Button onClick={local.onAdd} pending={local.installing} disabled={pending}>
            {local.installed ? l('添加本机', 'Add this computer') : local.installing ? l('正在安装…', 'Installing…') : l('安装并添加', 'Install and add')}
          </Button>
        </div>
      )}
      <form id="add-machine" ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
        {failed && <ErrorNotice title={l('没有连上这台机器', 'Could not connect to this computer')}
          detail={l('检查它是否开机、是否已开启远程访问。填写的内容还在，可以再试一次。', 'Check that it is on and that remote access is enabled there. What you typed is kept; try again.')} />}
        <TextField autoFocus label={l('打开链接', 'Open link')} value={link} onChange={(e) => setLink(e.target.value)} error={error} readOnly={pending} autoComplete="off" spellCheck={false}
          placeholder="https://my-computer.example.ts.net/?token=…"
          hint={l('在那台电脑的 Cockpit 里打开 设置 → 远程访问，点「复制打开链接」。链接里带有登录 token，请像密码一样保管。', 'On that computer, open Settings → Remote access in Cockpit and choose Copy open link. The link holds the access token, so treat it like a password.')} />
        <TextField label={l('名称（可选）', 'Name (optional)')} value={name} onChange={(e) => setName(e.target.value)} readOnly={pending} autoComplete="off"
          hint={l('不填就用那台电脑的名字。', 'Left empty, the name of that computer is used.')} />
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

'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, CameraOff, ChevronDown, ChevronLeft, ChevronRight, Download, KeyRound, Link2, MoreHorizontal, Pencil, Plus, QrCode, Trash2, WifiOff } from 'lucide-react';
import { Button, EmptyState, ErrorNotice, TextField, confirm, focusFirstInvalid, sessionNumberWash, toast } from '@cockpit/shared-ui';
import { NewMark } from '../NewMark';

/**
 * The phone app (Android, iOS) with several computers. The app draws the thin bar on top, the
 * list, adding one and what shows while a computer is away; below the bar is that computer's own
 * /m, drawn as a placeholder. Words and marks follow the desktop app's rail.
 */
type Reach = 'online' | 'offline' | 'signin';
interface Machine {
  id: string;
  name: string;
  address: string;
  reach: Reach;
  /** Sessions waiting for the user, or finished and unread. */
  news: number;
  running: number;
}
type Screen = 'page' | 'list' | 'add' | 'scan' | 'rename' | 'relink';
type L = (cn: string, en: string) => string;

const STUDIO: Machine = { id: 'studio', name: 'Studio', address: 'studio.example.ts.net', reach: 'online', news: 0, running: 1 };
const SEVERAL: Machine[] = [
  STUDIO,
  { id: 'windows', name: 'Windows PC', address: 'windows-pc.example.ts.net', reach: 'online', news: 2, running: 1 },
  { id: 'build', name: 'Build box', address: 'build-box.example.ts.net', reach: 'offline', news: 0, running: 0 },
  { id: 'office', name: 'Office Mac', address: 'office-mac.example.ts.net', reach: 'signin', news: 0, running: 0 },
];

const initials = (name: string) => {
  const words = name.trim().split(/[\s_-]+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : [...name.trim()].slice(0, 2).join('')).toUpperCase();
};

const ROW = 'flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-body active:bg-active';
const ICON_BUTTON = 'flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground active:bg-active';

export function PhoneMachinesPrototype() {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const l: L = (cn, en) => (zh ? cn : en);
  const [machines, setMachines] = useState(SEVERAL);
  const [activeId, setActiveId] = useState('studio');
  const [screen, setScreen] = useState<Screen>('page');
  /** The one the menu, the rename or the new link is about. */
  const [aboutId, setAboutId] = useState('');
  const [menu, setMenu] = useState(false);
  const [camera, setCamera] = useState(true);
  const [update, setUpdate] = useState(false);
  const active = machines.find((m) => m.id === activeId) ?? machines[0];
  const about = machines.find((m) => m.id === aboutId);
  const change = (id: string, next: Partial<Machine>) => setMachines((all) => all.map((m) => (m.id === id ? { ...m, ...next } : m)));

  const start = (list: Machine[], at: Screen = 'page') => { setMachines(list); setActiveId(list[0]?.id ?? ''); setMenu(false); setScreen(at); };
  const open = (id: string) => { setActiveId(id); setScreen('page'); };
  const add = (name: string, address: string) => {
    const id = `m${Date.now()}`;
    setMachines((all) => [...all, { id, name, address, reach: 'online', news: 0, running: 0 }]);
    open(id);
  };
  const move = (id: string, by: 1 | -1) => setMachines((all) => {
    const from = all.findIndex((m) => m.id === id);
    const next = [...all];
    next.splice(from + by, 0, ...next.splice(from, 1));
    return next;
  });
  const remove = async (m: Machine) => {
    setMenu(false);
    const yes = await confirm(
      l('这个 App 会退出它的登录，再次使用要重新扫码或粘贴链接。那台电脑上的 Cockpit、会话和文件不受影响。', 'This app signs out of it, and you need its code or link to add it again. Cockpit, sessions and files on that computer are not touched.'),
      { title: l(`移除「${m.name}」？`, `Remove ${m.name}?`), confirmText: l('移除', 'Remove'), cancelText: l('取消', 'Cancel'), danger: true });
    if (yes) setMachines((all) => all.filter((x) => x.id !== m.id));
  };

  // What the system Back does on Android; iOS has the arrows in the headers.
  const back = () => {
    if (menu) setMenu(false);
    else if (screen === 'page') setScreen('list');
    else if (screen === 'scan') setScreen('add');
    else if (screen !== 'list') setScreen('list');
    else toast(l('再按一次会离开 App', 'Back from here leaves the app'));
  };

  const body = () => {
    if (machines.length === 0 && screen !== 'add' && screen !== 'scan') return <FirstStart l={l} onScan={() => setScreen('scan')} onPaste={() => setScreen('add')} />;
    if (screen === 'add') return <LinkForm l={l} taken={machines} onBack={() => setScreen('list')} onScan={() => setScreen('scan')} onDone={add} />;
    if (screen === 'scan') return <Scan l={l} camera={camera} onBack={() => setScreen('add')} onFound={() => add('Mac mini', 'mac-mini.example.ts.net')} />;
    if (screen === 'relink' && about) return <LinkForm l={l} machine={about} taken={[]} onBack={() => setScreen('list')} onDone={() => { change(about.id, { reach: 'online' }); open(about.id); }} />;
    if (screen === 'rename' && about) return <Rename l={l} machine={about} onBack={() => setScreen('list')} onSave={(name) => { change(about.id, { name }); setScreen('list'); }} />;
    if (screen === 'list') return <List l={l} update={update} machines={machines} activeId={active.id} onOpen={open} onAdd={() => setScreen('add')} onMore={(id) => { setAboutId(id); setMenu(true); }} />;
    return (
      <>
        <Bar l={l} machine={active} others={machines.filter((m) => m.id !== active.id)} onClick={() => setScreen('list')} />
        {active.reach === 'online' ? <PagePlaceholder l={l} name={active.name} />
          : <Away l={l} machine={active} onBack={() => change(active.id, { reach: 'online' })} onNewLink={() => { setAboutId(active.id); setScreen('relink'); }} />}
      </>
    );
  };

  const index = machines.findIndex((m) => m.id === aboutId);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => start(SEVERAL)}>{l('多台机器', 'Several computers')}</Button>
        <Button size="sm" onClick={() => start([STUDIO])}>{l('只有一台', 'Only one')}</Button>
        <Button size="sm" onClick={() => start([])}>{l('首次打开', 'First start')}</Button>
        <Button size="sm" onClick={() => setCamera(!camera)}>{camera ? l('不给相机权限', 'Deny the camera') : l('允许相机', 'Allow the camera')}</Button>
        <Button size="sm" onClick={() => { setUpdate(!update); if (machines.length) setScreen('list'); }}>{update ? l('没有新版本', 'No newer version') : l('有新版本', 'A newer version')}</Button>
        <Button size="sm" onClick={back}>{l('按系统返回键', 'Press system Back')}</Button>
      </div>
      <div className="relative mx-auto flex h-[720px] w-full max-w-[360px] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-lv2">
        <div aria-hidden className="flex h-8 flex-shrink-0 items-center justify-between bg-card px-5 text-caption text-muted-foreground"><span>9:41</span><span>5G</span></div>
        <div className="flex min-h-0 flex-1 flex-col">{body()}</div>
        {menu && about && (
          <div className="absolute inset-0 z-40 flex flex-col justify-end">
            <button type="button" aria-label={l('关闭菜单', 'Close menu')} className="absolute inset-0 bg-black/40" onClick={() => setMenu(false)} />{/* ui-check-ignore: a scrim is dark in both themes */}
            <div role="menu" aria-label={about.name} className="relative rounded-t-xl border-t border-border bg-popover pb-4 shadow-lv3">
              <div className="truncate px-4 py-3 text-title font-medium">{about.name}</div>
              <button type="button" role="menuitem" className={ROW} onClick={() => { setMenu(false); setScreen('rename'); }}><Pencil aria-hidden className="h-4 w-4" />{l('重命名', 'Rename')}</button>
              <button type="button" role="menuitem" className={ROW} onClick={() => { setMenu(false); setScreen('relink'); }}><Link2 aria-hidden className="h-4 w-4" />{l('使用新链接', 'Use a new link')}</button>
              {index > 0 && <button type="button" role="menuitem" className={ROW} onClick={() => move(about.id, -1)}><ArrowUp aria-hidden className="h-4 w-4" />{l('上移', 'Move up')}</button>}
              {index < machines.length - 1 && <button type="button" role="menuitem" className={ROW} onClick={() => move(about.id, 1)}><ArrowDown aria-hidden className="h-4 w-4" />{l('下移', 'Move down')}</button>}
              <button type="button" role="menuitem" className={`${ROW} text-red-11`} onClick={() => void remove(about)}><Trash2 aria-hidden className="h-4 w-4" />{l('移除', 'Remove')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Which computer this is, and the way to the others. The dot: another one has something to look at. */
function Bar({ l, machine, others, onClick }: { l: L; machine: Machine; others: Machine[]; onClick: () => void }) {
  const news = others.reduce((sum, m) => sum + m.news, 0);
  return (
    <div className="relative flex-shrink-0 border-b border-border bg-card">
      <button type="button" onClick={onClick} className="flex h-8 w-full items-center justify-center gap-1.5 px-4 text-caption text-muted-foreground active:bg-active"
        aria-label={`${l('切换机器', 'Switch computer')}: ${machine.name}${news ? `, ${l(`其他机器有 ${news} 个会话等你看`, `${news} sessions to look at on others`)}` : ''}`}>
        <span className="truncate font-medium text-foreground">{machine.name}</span>
        <ChevronDown aria-hidden className="h-3.5 w-3.5 flex-shrink-0" />
        {news > 0 && <span aria-hidden className="h-2 w-2 flex-shrink-0 rounded-full bg-orange-11" />}
      </button>
    </div>
  );
}

function Header({ l, title, onBack, children }: { l: L; title: string; onBack?: () => void; children?: ReactNode }) {
  return (
    <div className="flex h-12 flex-shrink-0 items-center border-b border-border bg-card px-1">
      {onBack && <button type="button" aria-label={l('返回', 'Back')} onClick={onBack} className={ICON_BUTTON}><ChevronLeft aria-hidden className="h-5 w-5" /></button>}
      <h2 className={`min-w-0 flex-1 truncate text-title font-medium ${onBack ? '' : 'pl-3'}`}>{title}</h2>
      {children}
    </div>
  );
}

function List({ l, update, machines, activeId, onOpen, onAdd, onMore }: { l: L; update: boolean; machines: Machine[]; activeId: string; onOpen: (id: string) => void; onAdd: () => void; onMore: (id: string) => void }) {
  const note = (m: Machine) => {
    if (m.reach === 'offline') return l('离线', 'offline');
    if (m.reach === 'signin') return l('需要新的链接', 'needs a new link');
    return [m.news > 0 && l(`${m.news} 个会话等你看`, `${m.news} sessions to look at`), m.running > 0 && l(`${m.running} 个正在运行`, `${m.running} running`)].filter(Boolean).join(' · ') || l('在线', 'online');
  };
  return (
    <>
      <Header l={l} title={l('机器', 'Computers')}>
        <button type="button" aria-label={l('添加机器', 'Add computer')} onClick={onAdd} className={ICON_BUTTON}><Plus aria-hidden className="h-5 w-5" /></button>
      </Header>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {machines.map((m) => {
          const current = m.id === activeId;
          const Mark = m.reach === 'offline' ? WifiOff : m.reach === 'signin' ? KeyRound : null;
          return (
            <li key={m.id} className="flex items-center border-b border-border pr-1">
              <button type="button" aria-current={current ? 'page' : undefined} onClick={() => onOpen(m.id)} className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left active:bg-active">
                <span aria-hidden className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md border text-caption font-medium ${sessionNumberWash(m.running > 0 ? 'loading' : 'normal', current)} ${m.running > 0 ? 'square-running [--square-radius:6px]' : ''} ${m.reach === 'online' ? '' : 'opacity-60'}`}>{initials(m.name)}</span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-title ${current ? 'font-medium text-brand' : ''}`}>{m.name}</span>
                  <span className="block truncate text-caption text-muted-foreground">{note(m)}</span>
                </span>
                {Mark && <Mark aria-hidden className="h-4 w-4 flex-shrink-0 text-muted-foreground" />}
                {m.news > 0 && <span aria-hidden className="flex h-5 min-w-5 flex-shrink-0 items-center justify-center rounded-full bg-orange-11/15 px-1.5 text-micro font-medium text-orange-11">{m.news > 99 ? '99+' : m.news}</span>}
              </button>
              <button type="button" aria-label={`${l('更多操作', 'More actions')}: ${m.name}`} onClick={() => onMore(m.id)} className={ICON_BUTTON}><MoreHorizontal aria-hidden className="h-5 w-5" /></button>
            </li>
          );
        })}
      </ul>
      <Version l={l} update={update} />
    </>
  );
}

/** The app's own version; a tap asks for a newer one (every second try fails here). Android only: there is no iOS file to download. */
function Version({ l, update }: { l: L; update: boolean }) {
  const [check, setCheck] = useState<'idle' | 'pending' | 'latest' | 'failed'>('idle');
  const [misses, setMisses] = useState(false);
  const ask = () => {
    setCheck('pending');
    setMisses(!misses);
    window.setTimeout(() => setCheck(misses ? 'failed' : 'latest'), 900);
  };
  const said = { idle: '', pending: l('正在检查更新…', 'Checking for updates…'), latest: l('已是最新', 'up to date'), failed: l('无法检查更新，请检查网络后重试', 'could not check for updates, check the network and try again') }[check];
  if (!update) return (
    <button type="button" aria-live="polite" disabled={check === 'pending'} onClick={ask} className="flex min-h-11 flex-shrink-0 items-center justify-center gap-2 px-4 py-2 text-caption text-muted-foreground active:bg-active">
      <span>OpenCockpit 1.1.26{said && ` · ${said}`}</span><NewMark />
    </button>
  );
  return (
    <button type="button" onClick={() => toast(l('（原型：打开浏览器下载安装包）', '(Prototype: the browser downloads the file)'))} className="flex min-h-11 flex-shrink-0 items-center gap-3 border-t border-border bg-card px-4 py-2 text-left active:bg-active">
      <Download aria-hidden className="h-4 w-4 flex-shrink-0 text-brand" />
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium text-brand">{l('下载新版本 1.1.27', 'Download version 1.1.27')}</span>
        <span className="block text-caption text-muted-foreground">{l('当前是 1.1.26，下载后点开安装', 'You have 1.1.26. Open the file to install it')}</span>
      </span>
      <NewMark />
    </button>
  );
}

function FirstStart({ l, onScan, onPaste }: { l: L; onScan: () => void; onPaste: () => void }) {
  return (
    <div className="flex flex-1 flex-col justify-center gap-4 p-6">
      <h2 className="text-heading font-medium">{l('连接运行 Cockpit 的电脑', 'Connect to the computer that runs Cockpit')}</h2>
      <p className="text-body text-muted-foreground">{l('在那台电脑的 Cockpit 顶栏点「在手机上打开」，然后扫描屏幕上的二维码。手机和电脑要在同一网络，或都连上 Tailscale。', 'In the top bar of Cockpit on that computer choose Open on phone, then scan the code it shows. Both need to be on the same network or on Tailscale.')}</p>
      <Button size="lg" variant="primary" icon={<QrCode aria-hidden className="h-4 w-4" />} onClick={onScan}>{l('扫描二维码', 'Scan the code')}</Button>
      <Button size="lg" variant="text" onClick={onPaste}>{l('粘贴打开链接', 'Paste an open link')}</Button>
    </div>
  );
}

/** Adding one, or a new link for one whose token changed. `bad` and `off` in the link show the failures. */
function LinkForm({ l, machine, taken, onBack, onScan, onDone }: { l: L; machine?: Machine; taken: Machine[]; onBack: () => void; onScan?: () => void; onDone: (name: string, address: string) => void }) {
  const [link, setLink] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [failure, setFailure] = useState('');
  const [pending, setPending] = useState(false);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    let host = '';
    try { const url = new URL(link.trim()); if (/^https?:$/.test(url.protocol)) host = url.host; } catch { /* said below */ }
    const wrong = !host ? l('粘贴以 http:// 或 https:// 开头的完整链接。', 'Paste the whole link, starting with http:// or https://.')
      : taken.some((m) => m.address === host) ? l('这台机器已经在列表里了。', 'This computer is already in the list.') : '';
    setError(wrong);
    setFailure('');
    if (wrong) { requestAnimationFrame(() => focusFirstInvalid(form)); return; }
    setPending(true);
    window.setTimeout(() => {
      setPending(false);
      if (link.includes('bad')) setFailure(l('那台电脑不接受链接里的 token。请在那边重新复制链接，填写的内容还在。', 'That computer did not accept the token in this link. Copy a new link there; what you typed is kept.'));
      else if (link.includes('off')) setFailure(l('没有连上那台电脑。检查它是否开机、Cockpit 是否在运行、手机是否连上了同一网络或 Tailscale。填写的内容还在，可以再试一次。', 'Could not connect to that computer. Check that it is on, that Cockpit runs there, and that the phone is on the same network or Tailscale. What you typed is kept; try again.'));
      else onDone(name.trim() || host.split('.')[0], host);
    }, 900);
  };
  return (
    <>
      <Header l={l} title={machine ? l(`「${machine.name}」的新链接`, `New link for ${machine.name}`) : l('添加机器', 'Add computer')} onBack={onBack} />
      <form noValidate onSubmit={submit} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {onScan && (
          <button type="button" onClick={onScan} className="flex items-center gap-3 rounded-lg border border-border bg-card p-3 text-left active:bg-active">
            <QrCode aria-hidden className="h-5 w-5 flex-shrink-0 text-brand" />
            <span className="min-w-0 flex-1"><span className="block text-body font-medium">{l('扫描二维码', 'Scan the code')}</span><span className="block text-caption text-muted-foreground">{l('电脑上 Cockpit 顶栏的「在手机上打开」', 'Open on phone, in the top bar of Cockpit')}</span></span>
            <ChevronRight aria-hidden className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
          </button>
        )}
        {failure && <ErrorNotice title={failure} />}
        <TextField label={l('打开链接', 'Open link')} value={link} onChange={(e) => { setLink(e.target.value); setError(''); }} error={error} readOnly={pending} className="min-h-11" inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false}
          placeholder="https://…/m?token=…" hint={l('在那台电脑的 Cockpit 里打开 设置 → 远程访问，点「复制打开链接」。链接里带有登录 token，请像密码一样保管。', 'On that computer, open Settings → Remote access in Cockpit and choose Copy open link. The link holds the access token, so treat it like a password.')} />
        {!machine && <TextField label={l('名称（可选）', 'Name (optional)')} value={name} onChange={(e) => setName(e.target.value)} readOnly={pending} className="min-h-11" maxLength={60} hint={l('不填就用那台电脑的名字。', 'Left empty, the name of that computer is used.')} />}
        <Button size="lg" variant="primary" type="submit" pending={pending}>{pending ? l('正在连接…', 'Connecting…') : machine ? l('使用新链接', 'Use a new link') : l('添加机器', 'Add computer')}</Button>
      </form>
    </>
  );
}

function Scan({ l, camera, onBack, onFound }: { l: L; camera: boolean; onBack: () => void; onFound: () => void }) {
  return (
    <>
      <Header l={l} title={l('扫描二维码', 'Scan the code')} onBack={onBack} />
      {camera ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-muted p-6 text-center">
          <button type="button" onClick={onFound} className="flex h-56 w-56 flex-col items-center justify-center gap-2 rounded-xl border-2 border-brand text-caption text-muted-foreground">
            <QrCode aria-hidden className="h-16 w-16" />{l('（原型：点这里当作扫到了）', '(Prototype: tap as if scanned)')}
          </button>
          <p className="text-body">{l('对准电脑上「在手机上打开」的二维码', 'Point at the Open on phone code on the computer')}</p>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState icon={<CameraOff aria-hidden className="h-6 w-6" />} title={l('没有相机权限', 'No access to the camera')} description={l('在系统设置里允许 OpenCockpit 使用相机，或者返回后粘贴打开链接。', 'Allow the camera for OpenCockpit in the system settings, or go back and paste the open link.')}
            action={<Button onClick={onBack}>{l('改为粘贴链接', 'Paste the link instead')}</Button>} />
        </div>
      )}
    </>
  );
}

function Rename({ l, machine, onBack, onSave }: { l: L; machine: Machine; onBack: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(machine.name);
  const [error, setError] = useState('');
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (name.trim()) { onSave(name.trim()); return; }
    const form = e.currentTarget;
    setError(l('请输入名称。', 'Enter a name.'));
    requestAnimationFrame(() => focusFirstInvalid(form));
  };
  return (
    <>
      <Header l={l} title={l('重命名机器', 'Rename computer')} onBack={onBack} />
      <form noValidate onSubmit={submit} className="flex flex-col gap-4 p-4">
        <TextField label={l('名称', 'Name')} value={name} maxLength={60} className="min-h-11" onChange={(e) => { setName(e.target.value); setError(''); }} error={error} hint={l('只改这个 App 里的显示，不影响那台电脑。', 'Only changes what this app shows, nothing on that computer.')} />
        <Button size="lg" variant="primary" type="submit">{l('保存名称', 'Save name')}</Button>
      </form>
    </>
  );
}

/** In place of the page while it cannot be shown. */
function Away({ l, machine, onBack, onNewLink }: { l: L; machine: Machine; onBack: () => void; onNewLink: () => void }) {
  const [retrying, setRetrying] = useState(false);
  const offline = machine.reach === 'offline';
  const Icon = offline ? WifiOff : KeyRound;
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <EmptyState icon={<Icon aria-hidden className="h-6 w-6" />}
        title={offline ? l(`连不上「${machine.name}」`, `Cannot reach ${machine.name}`) : l(`「${machine.name}」需要新的链接`, `${machine.name} needs a new link`)}
        description={offline
          ? l('检查它是否开机、Cockpit 是否在运行，以及手机是否连上了同一网络或 Tailscale。恢复后会自动打开。', 'Check that it is on, that Cockpit runs there, and that the phone is on the same network or Tailscale. It opens by itself once it answers.')
          : l('它的登录 token 已更换。请在那台电脑上重新复制打开链接：设置 → 远程访问。', 'Its access token has changed. Copy a new open link there: Settings → Remote access.')}
        action={offline
          ? <div className="flex gap-2"><Button variant="primary" pending={retrying} onClick={() => { setRetrying(true); window.setTimeout(onBack, 1000); }}>{l('重试', 'Try again')}</Button><Button disabled={retrying} onClick={onNewLink}>{l('使用新链接', 'Use a new link')}</Button></div>
          : <Button variant="primary" onClick={onNewLink}>{l('使用新链接', 'Use a new link')}</Button>} />
    </div>
  );
}

/** Stands for the computer's own /m, which does not change. */
function PagePlaceholder({ l, name }: { l: L; name: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-card">
      <div className="flex flex-shrink-0 gap-2 border-b border-border px-3 pt-2 text-body font-medium">
        <span className="flex-1 border-b-2 border-brand pb-2 text-center text-brand">{l('最近会话', 'Recent')}</span>
        <span className="flex-1 pb-2 text-center text-muted-foreground">{l('收藏会话', 'Favorites')}</span>
      </div>
      <div aria-hidden className="flex flex-col">
        {[64, 48, 72, 56, 40].map((width, i) => (
          <div key={i} className="flex flex-col gap-2 border-b border-border px-4 py-4">
            <span className="h-2.5 rounded-full bg-accent" style={{ width: `${width / 2}%` }} />
            <span className="h-2 rounded-full bg-muted" style={{ width: `${width}%` }} />
          </div>
        ))}
      </div>
      <p className="p-4 text-center text-caption text-muted-foreground">{l(`「${name}」自己的 /m，不变`, `${name}'s own /m, unchanged`)}</p>
    </div>
  );
}

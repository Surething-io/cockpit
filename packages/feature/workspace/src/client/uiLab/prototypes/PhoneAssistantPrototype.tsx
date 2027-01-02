'use client';

import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDownToLine, ArrowUpToLine, ChevronLeft, ExternalLink, History, Minus, Plus, SendHorizontal, Terminal } from 'lucide-react';
import { ASSISTANT_BUBBLE, AssistantBubbleMark, AssistantIcon } from '@cockpit/feature-agent';
import { Button, toast } from '@cockpit/shared-ui';
import { NewMark } from '../NewMark';

/**
 * The assistant on the phone as the desktop's floating bubble, instead of a row above the list.
 *
 * It is as wide as the blank strip right of the messages, so at rest it covers no text. It follows
 * the finger anywhere and, let go, settles in that strip at the same height; the jump buttons live
 * there too, so it stops beside them. A tap opens the session over the page being read.
 */
type State = 'idle' | 'running' | 'asking' | 'unread';
type Page = 'chat' | 'list';
type L = (cn: string, en: string) => string;

/** The strip is 32px (`px-8` of MessageList at the phone's 16px root): the bubble and a gap to the edge. */
const SIZE = 28;
const EDGE = 4;
const MARGIN = 8;
/** A press that moves less than this is a tap. */
const DRAG_THRESHOLD = 5;
const ICON_BUTTON = 'flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-active';

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max));

export function PhoneAssistantPrototype() {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const l: L = (cn, en) => (zh ? cn : en);
  const [state, setState] = useState<State>('idle');
  const [page, setPage] = useState<Page>('chat');
  const [open, setOpen] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const show = (next: Page) => { setPage(next); setOpen(false); };
  const states: Array<[State, string]> = [
    ['idle', l('空闲', 'Idle')], ['running', l('运行中', 'Running')], ['asking', l('等你回答', 'Asking')], ['unread', l('有新回复', 'New reply')],
  ];
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex flex-wrap items-center justify-center gap-2">
        {states.map(([id, name]) => <Button key={id} size="sm" aria-pressed={state === id} onClick={() => setState(id)}>{name}</Button>)}
        <Button size="sm" onClick={() => show(page === 'chat' ? 'list' : 'chat')}>{page === 'chat' ? l('看列表页', 'Show the list') : l('看聊天页', 'Show the chat')}</Button>
      </div>
      <p className="flex items-center gap-2 text-caption text-muted-foreground"><NewMark />{l('右侧的气泡：点开，或按住拖动', 'The bubble on the right: tap it, or press and drag')}</p>
      {/* data-mobile-app: the phone's own text size, so the strip has its real width. */}
      <div data-mobile-app className="relative flex h-[700px] w-full max-w-[390px] flex-col overflow-hidden rounded-xl border border-border bg-background">
        {page === 'chat' ? <ChatHeader onBack={() => show('list')} /> : <div className="border-b border-border px-4 py-3 text-body font-medium">{l('最近会话', 'Recent Sessions')}</div>}
        <div ref={area} className="relative min-h-0 flex-1">
          {page === 'chat' ? <Messages l={l} railRef={rail} /> : <Sessions l={l} onOpen={() => show('chat')} />}
          <Bubble key={page} l={l} state={state} hidden={open} area={area} avoid={rail} onOpen={() => { setOpen(true); if (state === 'unread') setState('idle'); }} />
        </div>
        {page === 'chat' && <Composer l={l} />}
        {open && <AssistantSheet l={l} state={state} onClose={() => setOpen(false)} />}
      </div>
    </div>
  );
}

/** The nearest height that is inside the page and clear of the jump buttons. */
function settle(wanted: number, area: HTMLElement, avoid: HTMLElement | null): number {
  const box = area.getBoundingClientRect();
  const max = box.height - SIZE - MARGIN;
  const at = clamp(wanted, MARGIN, max);
  if (!avoid) return at;
  const taken = avoid.getBoundingClientRect();
  const above = taken.top - box.top - SIZE - MARGIN;
  const below = taken.bottom - box.top + MARGIN;
  if (at <= above || at >= below) return at;
  return at - above < below - at ? Math.max(above, MARGIN) : Math.min(below, max);
}

function Bubble({ l, state, hidden, area, avoid, onOpen }: {
  l: L; state: State; hidden: boolean; area: RefObject<HTMLDivElement | null>; avoid: RefObject<HTMLDivElement | null>; onOpen: () => void;
}) {
  const [top, setTop] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ left: number; top: number } | null>(null);
  const press = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  // After mount, not in a layout effect: the page around it gets its ref later than this does.
  useEffect(() => { setTop(settle(Infinity, area.current!, avoid.current)); }, [area, avoid]);

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    suppressClick.current = false;
    press.current = { x: e.clientX, y: e.clientY, left: e.currentTarget.offsetLeft, top: e.currentTarget.offsetTop, moved: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (!p) return;
    const [dx, dy] = [e.clientX - p.x, e.clientY - p.y];
    if (!p.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    p.moved = true;
    const box = area.current!;
    setDrag({ left: clamp(p.left + dx, EDGE, box.clientWidth - SIZE - EDGE), top: clamp(p.top + dy, MARGIN, box.clientHeight - SIZE - MARGIN) });
  };
  const onPointerEnd = () => {
    const moved = press.current?.moved;
    press.current = null;
    if (!moved || !drag) return;
    suppressClick.current = true;
    setTop(settle(drag.top, area.current!, avoid.current));
    setDrag(null);
  };
  const names: Record<State, string> = { idle: '', running: l('运行中', 'running'), asking: l('在等你回答', 'waiting for your answer'), unread: l('有新回复', 'new reply') };
  if (hidden) return null;
  return (
    <button
      type="button"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClick={() => { if (suppressClick.current) suppressClick.current = false; else onOpen(); }}
      aria-label={[l('助手', 'Assistant'), names[state]].filter(Boolean).join(' · ')}
      style={{ width: SIZE, height: SIZE, top: drag?.top ?? top ?? 0, left: drag?.left ?? `calc(100% - ${SIZE + EDGE}px)` }}
      // The press area is taller than the circle, not wider: beside it is text to tap and select.
      className={`${ASSISTANT_BUBBLE} absolute z-20 before:absolute before:-inset-y-2 before:inset-x-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${drag ? 'scale-125' : 'transition-all duration-200'} ${top === null ? 'invisible' : ''}`}
    >
      <AssistantBubbleMark small state={state === 'idle' ? null : state} />
    </button>
  );
}

/** Over the whole page like the Console, so the draft and the place in the transcript are still there after. */
function AssistantSheet({ l, state, onClose }: { l: L; state: State; onClose: () => void }) {
  return (
    <div role="dialog" aria-modal="true" aria-label={l('助手', 'Assistant')} className="absolute inset-0 z-50 flex flex-col bg-card">
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-border px-3 py-1.5">
        <AssistantIcon className="mr-1 h-5 w-5 flex-shrink-0 text-brand" />
        <div className="min-w-0 flex-1 truncate text-body font-medium">{l('助手', 'Assistant')}</div>
        <button type="button" aria-label={l('跳转到原会话', 'Go to its session')} onClick={() => toast(l('（原型：切换到助手自己的会话页）', '(Prototype: opens the session as the page)'))} className={ICON_BUTTON}><ExternalLink aria-hidden className="h-5 w-5" /></button>
        <button type="button" aria-label={l('收起', 'Fold')} onClick={onClose} className={ICON_BUTTON}><Minus aria-hidden className="h-5 w-5" /></button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 text-body">
        <Mine text={l('/cc 有什么在等我？', '/cc what is waiting for me?')} />
        <p>{l('有两件：「修复登录」在等你确认方案；「升级依赖」已经跑完，还没看。', 'Two things: "Fix sign-in" waits for you to confirm the plan, and "Upgrade dependencies" is done and not read yet.')}</p>
        {state === 'asking' && <div className="rounded-lg border border-border bg-background p-3">{l('要我现在打开「修复登录」吗？', 'Shall I open "Fix sign-in" now?')}</div>}
        {state === 'running' && <p className="text-muted-foreground">{l('思考中…', 'Thinking…')}</p>}
      </div>
      <Composer l={l} />
    </div>
  );
}

function ChatHeader({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex flex-shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
      <button type="button" aria-label="Back" onClick={onBack} className={ICON_BUTTON}><ChevronLeft aria-hidden className="h-6 w-6" /></button>
      <div className="min-w-0 flex-1"><div className="truncate text-body font-medium">Fix sign-in</div><div className="truncate text-caption text-muted-foreground">web-shop</div></div>
      {[Terminal, History, Plus].map((Icon, i) => <span key={i} className={ICON_BUTTON}><Icon aria-hidden className="h-5 w-5" /></span>)}
    </div>
  );
}

const Mine = ({ text }: { text: string }) => <div className="ml-auto max-w-[80%] rounded-2xl rounded-br-md border border-brand/40 bg-muted px-3 py-2">{text}</div>;

function Messages({ l, railRef }: { l: L; railRef: RefObject<HTMLDivElement | null> }) {
  const reply = l('登录失败是因为会话过期后没有刷新令牌。我改了请求层：遇到过期先刷新一次，再重试原来的请求；刷新也失败才回到登录页。', 'Sign-in failed because the token was not refreshed after the session expired. The request layer now refreshes once and retries; only when that fails too does it go back to the sign-in page.');
  return (
    <>
      <div className="h-full overflow-y-auto px-8 py-4 text-body phone:pl-3">
        <div className="flex flex-col gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex flex-col gap-4">
              <Mine text={i % 2 ? l('再补一个测试', 'Add a test as well') : l('登录偶尔会失败，帮我查一下原因', 'Sign-in fails now and then, find out why')} />
              <p className="phone:pl-1 phone:pr-2">{reply}</p>
            </div>
          ))}
        </div>
      </div>
      {/* The jump buttons as they are today (MessageList). */}
      <div ref={railRef} className="absolute right-2 top-1/2 z-10 flex -translate-y-1/2 flex-col items-center gap-2 text-muted-foreground">
        <span className="flex h-7 w-7 items-center justify-center"><ArrowUpToLine aria-hidden className="h-4 w-4" /></span>
        {[0, 1, 2, 3].map((i) => <span key={i} className="flex h-3 w-7 items-center justify-center"><span className={`h-0.5 rounded-full ${i === 3 ? 'w-4 bg-foreground' : 'w-3 bg-foreground/20'}`} /></span>)}
        <span className="flex h-7 w-7 items-center justify-center"><ArrowDownToLine aria-hidden className="h-4 w-4" /></span>
      </div>
    </>
  );
}

function Sessions({ l, onOpen }: { l: L; onOpen: () => void }) {
  const titles = [l('修复登录', 'Fix sign-in'), l('升级依赖', 'Upgrade dependencies'), l('订单导出', 'Order export'), l('首页改版', 'New home page'), l('支付回调', 'Payment callback'), l('清理日志', 'Clean up logs')];
  return (
    <div className="h-full overflow-y-auto">
      {titles.map((title, i) => (
        <button key={title} type="button" onClick={onOpen} className="flex w-full flex-col gap-1 border-b border-border px-4 py-3 text-left active:bg-active">
          <span className="flex w-full justify-between gap-2 text-caption text-muted-foreground"><span>web-shop</span><span>{l(`${i * 7 + 2} 分钟前`, `${i * 7 + 2}m ago`)}</span></span>
          <span className="text-body">{title}</span>
        </button>
      ))}
    </div>
  );
}

function Composer({ l }: { l: L }) {
  return (
    <div className="flex flex-shrink-0 items-center gap-2 border-t border-border p-2">
      <div className="min-w-0 flex-1 rounded-2xl border border-border px-3 py-2 text-title text-muted-foreground">{l('输入消息…', 'Message…')}</div>
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-brand text-on-brand"><SendHorizontal aria-hidden className="h-5 w-5" /></span>
    </div>
  );
}

'use client';

import { useCallback, useEffect, useReducer, useRef, useState, type MouseEvent } from 'react';
import { X } from 'lucide-react';
import {
  Button, Card, FileContextMenu, FileIcon, FloatingToolbar, ImagePreview, MODAL_CARD_GRID_CLASS, MODAL_SHELL_CLASS,
  MarkdownRenderer, MenuContainerProvider, Portal, SessionLinkChip, TocSidebar, rehypeSourceLines, toast,
  useEscToClose, useOverlayDismiss,
} from '@cockpit/shared-ui';
import { buildSessionLink } from '@cockpit/shared-utils/sessionLink';

/**
 * Overview cells for components that work on a file, a session or a selection.
 * The data is made up and every action only reports itself in a toast.
 */
type DemoProps = { zh: boolean };

const SAMPLE_CWD = '/path/to/project';
const SAMPLE_FILE = 'src/app/page.tsx';
const report = (label: string) => toast(label, 'info');

// Module-level: a new array on each render would rebuild the whole document.
const REHYPE_PLUGINS = [rehypeSourceLines];

const DOC_ZH = `# 发布说明

这一版改进了**会话列表**，也修正了几处显示问题。

## 新增

- 列表可以按项目筛选
- 命令行加了 \`--json\`

## 用法

\`\`\`ts
const sessions = await list({ project: 'demo' });
console.log(sessions.length);
\`\`\`

## 对照

| 功能 | 之前 | 现在 |
| --- | --- | --- |
| 筛选 | 没有 | 按项目 |
| 输出 | 文字 | 文字、JSON |

## 已知问题

> 会话很多时，第一次打开会慢一些。
`;

const DOC_EN = `# Release notes

This version improves the **session list** and fixes a few display problems.

## Added

- Filter the list by project
- A \`--json\` option on the command line

## Usage

\`\`\`ts
const sessions = await list({ project: 'demo' });
console.log(sessions.length);
\`\`\`

## Compared

| Feature | Before | Now |
| --- | --- | --- |
| Filter | None | By project |
| Output | Text | Text, JSON |

## Known issues

> With many sessions the first opening takes longer.
`;

export function MarkdownDemo({ zh }: DemoProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const content = zh ? DOC_ZH : DOC_EN;
  return (
    <div className="flex h-72 overflow-hidden rounded-md border border-border">
      <TocSidebar content={content} containerRef={scrollRef} width="w-28 sm:w-44" />
      <div ref={scrollRef} className="min-w-0 flex-1 overflow-auto p-4">
        <MarkdownRenderer content={content} rehypePlugins={REHYPE_PLUGINS} />
      </div>
    </div>
  );
}

export function FileMenuDemo({ zh }: DemoProps) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  const [area, setArea] = useState<HTMLDivElement | null>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const close = useCallback(() => setAt(null), []);
  const openAt = (e: MouseEvent) => {
    e.preventDefault();
    setAt({ x: e.clientX, y: e.clientY });
  };
  return (
    // isolate: the menu's z-index must not climb over the page's own overlays.
    <div ref={setArea} className="relative isolate h-96 rounded-md border border-border p-2">
      <div onContextMenu={openAt} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-body hover:bg-hover">
        <FileIcon name="page.tsx" size={16} />
        <span className="min-w-0 flex-1 truncate">{SAMPLE_FILE}</span>
        <Button size="sm" onClick={openAt}>{l('打开菜单', 'Open menu')}</Button>
      </div>
      <MenuContainerProvider container={area}>
        {at && (
          <FileContextMenu x={at.x} y={at.y} path={SAMPLE_FILE} cwd={SAMPLE_CWD} isDirectory={false} onClose={close}
            onExplain={() => report(l('点了：解释', 'Chosen: explain'))}
            onCreateFile={() => report(l('点了：新建文件', 'Chosen: new file'))}
            onCopyFile={() => report(l('点了：复制文件', 'Chosen: copy file'))}
            onPaste={() => report(l('点了：粘贴', 'Chosen: paste'))}
            onDelete={() => report(l('点了：删除（没有删除任何文件）', 'Chosen: delete (no file was deleted)'))} />
        )}
      </MenuContainerProvider>
    </div>
  );
}

export function ToolbarDemo({ zh }: DemoProps) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  const [area, setArea] = useState<HTMLDivElement | null>(null);
  // The toolbar takes window coordinates, so they are read again whenever the page moves.
  const [, moved] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    document.addEventListener('scroll', moved, true);
    window.addEventListener('resize', moved);
    return () => {
      document.removeEventListener('scroll', moved, true);
      window.removeEventListener('resize', moved);
    };
  }, []);
  const rect = area?.getBoundingClientRect();
  return (
    <div ref={setArea} className="relative isolate h-96 rounded-md border border-border px-3 pt-16">
      <p className="text-body">
        {l('假设选中了', 'Suppose you selected ')}<mark className="rounded bg-brand/20 text-foreground">{l('这几个字', 'these words')}</mark>
        {l('，工具条就出现在上方。', ', the toolbar appears above them.')}
      </p>
      {area && rect && (
        <FloatingToolbar x={rect.left + 4} y={rect.top + 52} visible container={area}
          onAddComment={() => report(l('点了：添加评论', 'Chosen: add comment'))}
          onSendToAI={() => report(l('点了：发送给 AI（没有发送）', 'Chosen: send to AI (nothing was sent)'))}
          onExplain={() => report(l('点了：解释', 'Chosen: explain'))}
          onSearch={() => report(l('点了：搜索', 'Chosen: search'))}
          onQuickReply={(_target, text) => report(l(`点了：${text}`, `Chosen: ${text}`))} />
      )}
    </div>
  );
}

export function BoardDemo({ zh }: DemoProps) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div>
      <Button onClick={() => setOpen(true)}>{l('打开列表弹窗', 'Open the board')}</Button>
      {open && <Board zh={zh} onClose={close} />}
    </div>
  );
}

function Board({ zh, onClose }: DemoProps & { onClose: () => void }) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  const overlayRef = useRef<HTMLDivElement>(null);
  useEscToClose(onClose);
  useOverlayDismiss(overlayRef, onClose);
  return (
    <Portal>
      <div ref={overlayRef} className="fixed inset-0 z-50 flex items-center justify-center">
        <div className="absolute inset-0 bg-scrim" onClick={onClose} />
        <div role="dialog" aria-modal="true" aria-label={l('示例列表', 'Sample board')} className={MODAL_SHELL_CLASS}>
          <div className="flex flex-shrink-0 items-center justify-between border-b border-border px-4 py-3">
            <h2 className="text-title font-medium">{l('示例列表', 'Sample board')}</h2>
            <Button variant="text" size="sm" aria-label={l('关闭', 'Close')} onClick={onClose} icon={<X aria-hidden className="h-4 w-4" />} />
          </div>
          <div className="flex-1 overflow-y-auto p-4">
            <div className={MODAL_CARD_GRID_CLASS}>
              {Array.from({ length: 24 }, (_, i) => (
                <Card key={i}>
                  <p className="text-body font-medium">{l('项目', 'Project')} {i + 1}</p>
                  <p className="text-caption text-muted-foreground">{l('卡片列数随宽度变化', 'The number of columns follows the width')}</p>
                </Card>
              ))}
            </div>
          </div>
        </div>
      </div>
    </Portal>
  );
}

const SAMPLE_IMAGES = [{ id: 'sample', data: '', preview: '/icons/icon-512x512.png', media_type: 'image/png' as const }];

export function ImageDemo({ zh }: DemoProps) {
  const [images, setImages] = useState(SAMPLE_IMAGES);
  if (images.length === 0) {
    return <div><Button onClick={() => setImages(SAMPLE_IMAGES)}>{zh ? '放回图片' : 'Put the image back'}</Button></div>;
  }
  return <ImagePreview images={images} onRemove={() => setImages([])} />;
}

const SAMPLE_SESSION = { cwd: SAMPLE_CWD, sessionId: '1a2b3c4d-0000-4000-8000-000000000000' };

export function SessionLinkDemo({ zh }: DemoProps) {
  return (
    <p className="text-body">
      {zh ? '接着这个会话做：' : 'Continue from this session: '}
      <SessionLinkChip href={buildSessionLink(SAMPLE_SESSION.cwd, SAMPLE_SESSION.sessionId)} target={SAMPLE_SESSION}
        onClick={(e) => { e.preventDefault(); report(zh ? '点了会话链接（示例，不会跳转）' : 'Session link chosen (a sample, it opens nothing)'); }} />
    </p>
  );
}

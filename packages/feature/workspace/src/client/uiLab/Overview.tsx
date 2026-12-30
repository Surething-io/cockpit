'use client';

import { useState, type ReactNode } from 'react';
import { Inbox, ListChecks, Plus, Search } from 'lucide-react';
import { MenuSelect, OptionToggle } from '@cockpit/feature-agent';
import {
  BoardSearch, Button, Card, CardButton, ChangeClassChip, Dialog, EmptyState, ErrorNotice, FileIcon, FolderIcon,
  ProjectNumberChip, SessionNumberChip, TextArea, TextField, Tooltip, ZoomableImage, confirm, sessionNumberRing, sessionNumberWash, toast,
} from '@cockpit/shared-ui';
import { BoardDemo, FileMenuDemo, ImageDemo, MarkdownDemo, SessionLinkDemo, ToolbarDemo } from './demos';
import { PROTOTYPES } from './prototypes';

const LONG = 'averylongnamewithoutanyspaces'.repeat(4);

// Class names are written out: Tailwind never sees an assembled one.
const FILLS = [
  ['bg-background', '页面底', 'Ground'], ['bg-card', '面板、卡片', 'Panel, card'], ['bg-popover', '菜单、浮层', 'Menu, overlay'],
  ['bg-muted', '最浅填充', 'Quiet fill'], ['bg-accent', '选中区域', 'Selected region'], ['bg-secondary', '工具栏', 'Toolbar'],
  ['bg-hover', '悬停', 'Hover'], ['bg-active', '按下', 'Pressed'], ['bg-brand', '品牌色', 'Brand'], ['bg-destructive', '危险操作', 'Danger'],
] as const;
const TEXTS = [
  ['text-foreground', '正文', 'Main'], ['text-muted-foreground', '次要', 'Secondary'], ['text-foreground-subtle', '更弱', 'Faint'],
  ['text-brand', '品牌、链接', 'Brand, link'], ['text-green-11', '成功', 'Good'], ['text-red-11', '错误', 'Bad'], ['text-amber-11', '警告', 'Warning'],
] as const;
const SIZES = [
  ['text-heading', '页面标题', 'Page title'], ['text-title', '弹窗、区块标题', 'Section title'], ['text-body', '正文、输入框', 'Body, fields'],
  ['text-caption', '标签、说明', 'Labels, hints'], ['text-micro', '角标', 'Badges'],
] as const;
const SHAPES = [
  ['rounded', 'rounded'], ['rounded-md', 'rounded-md'], ['rounded-lg', 'rounded-lg'], ['rounded-xl', 'rounded-xl'],
  ['rounded-lg shadow-lv1', 'shadow-lv1'], ['rounded-lg shadow-lv2', 'shadow-lv2'], ['rounded-lg shadow-lv3', 'shadow-lv3'],
] as const;

/** Shared, but only useful with the page around them: name, file, purpose, where to look. */
const SEEN_IN_PLACE = [
  ['ResizableSidebar', 'ResizableSidebar.tsx', '可拖宽的侧栏', 'Sidebar with a drag handle', '提交详情左侧的文件列表', 'The file list on the left of a commit'],
  ['JsonSearchBar', 'useJsonSearch.ts', 'JSON 搜索条', 'Search bar for JSON', '打开 .json 文件的预览，按 Cmd/Ctrl+F', 'Preview a .json file and press Cmd/Ctrl+F'],
] as const;

/** Every shared component with what it is for, live. The rules are in docs/UI.md. */
export function Overview({ zh }: { zh: boolean }) {
  const l = (cn: string, en: string) => (zh ? cn : en);
  const [chosen, setChosen] = useState('one');
  const [engine, setEngine] = useState('claude');
  const [plan, setPlan] = useState(true);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);

  const sections: { id: string; title: string; body: ReactNode }[] = [
    { id: 'tokens', title: l('颜色、字号、形状', 'Colour, type, shape'), body: <>
      <Cell name={l('底色', 'Fills')} wide>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {FILLS.map(([cls, cn, en]) => <div key={cls} className="min-w-0"><div className={`h-10 rounded-md border border-border ${cls}`} />
            <p className="mt-1 text-caption">{l(cn, en)}</p><Code>{cls}</Code></div>)}
        </div>
      </Cell>
      <Cell name={l('文字颜色', 'Text colours')}>
        {TEXTS.map(([cls, cn, en]) => <p key={cls} className="flex items-baseline gap-2"><span className={`flex-1 text-body ${cls}`}>{l(cn, en)}</span><Code>{cls}</Code></p>)}
      </Cell>
      <Cell name={l('字号', 'Type sizes')}>
        {SIZES.map(([cls, cn, en]) => <p key={cls} className="flex items-baseline gap-2"><span className={`flex-1 ${cls}`}>{l(cn, en)}</span><Code>{cls}</Code></p>)}
      </Cell>
      <Cell name={l('圆角和阴影', 'Radius and shadow')} wide>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {SHAPES.map(([cls, name]) => <div key={name} className={`border border-border bg-popover p-3 ${cls}`}><Code>{name}</Code></div>)}
        </div>
      </Cell>
    </> },
    { id: 'buttons', title: l('按钮', 'Buttons'), body: <>
      <Cell name="Button" file="shared/ui/src/Button.tsx" note={l('四种样式、三种尺寸；提交中用 pending，不用 disabled', 'Four styles, three sizes. While an action runs use pending, not disabled')} wide>
        {(['primary', 'secondary', 'text', 'danger'] as const).map((variant) => (
          <div key={variant} className="flex flex-wrap items-center gap-2">
            {(['sm', 'md', 'lg'] as const).map((size) => <Button key={size} variant={variant} size={size}>{variant} {size}</Button>)}
            <Button variant={variant} icon={<Plus aria-hidden className="h-3.5 w-3.5" />}>{l('带图标', 'With icon')}</Button>
            <Button variant={variant} disabled>{l('不可用', 'Disabled')}</Button>
            <Button variant={variant} pending>{l('保存中…', 'Saving…')}</Button>
          </div>
        ))}
      </Cell>
    </> },
    { id: 'inputs', title: l('输入和选择', 'Input and choice'), body: <>
      <Cell name="TextField" file="shared/ui/src/TextField.tsx" note={l('标签、说明和错误都与输入框关联', 'Label, hint and error are tied to the field')}>
        <TextField label={l('默认', 'Default')} placeholder={l('占位文字', 'Placeholder')} hint={l('输入框下方的说明', 'A hint under the field')} />
        <TextField label={l('出错', 'With an error')} defaultValue="main main" error={l('名称里不能有空格', 'Use a name without spaces')} />
        <TextField label={l('只读', 'Read-only')} defaultValue="v1.1.22" readOnly />
        <TextField label={l('不可用', 'Disabled')} defaultValue="v1.1.22" disabled />
      </Cell>
      <Cell name="TextArea" file="shared/ui/src/TextField.tsx" note={l('多行输入', 'Several lines')}><TextArea label={l('备注', 'Note')} defaultValue={LONG} /></Cell>
      <Cell name="MenuSelect" file="feature/agent/src/client/MenuSelect.tsx" note={l('从固定选项里选一个；选项多时加 searchable', 'One value out of a fixed list; searchable for a long one')}>
        <MenuSelect ariaLabel="Engine" value={engine} onChange={setEngine} searchable className="w-full rounded-md border border-input bg-card px-2.5 py-1.5 text-body"
          options={['claude', 'codex', 'kimi', 'deepseek'].map((value) => ({ value, label: value }))} />
      </Cell>
      <Cell name="OptionToggle" file="feature/agent/src/client/OptionToggle.tsx" note={l('立即生效的开关', 'A switch that takes effect right away')}>
        <OptionToggle testId="overview-toggle" icon={ListChecks} label={l('计划模式', 'Plan mode')} description={l('先出计划，不改文件', 'Plan first, change nothing')} checked={plan} onChange={setPlan} />
      </Cell>
      <Cell name="BoardSearch" file="shared/ui/src/BoardSearch.tsx" note={l('列表上方的搜索框', 'The search box above a list')}><BoardSearch value={query} onChange={setQuery} placeholder={l('搜索会话', 'Search sessions')} /></Cell>
      <Cell name="ZoomableImage" file="shared/ui/src/ZoomableImage.tsx" note={l('全屏看图：双指或滚轮缩放，放大后单指或鼠标拖动', 'Full-screen image: pinch or wheel to zoom, then drag with a finger or the mouse')}>
        <div className="relative h-40 rounded-lg bg-muted"><ZoomableImage src="/icons/icon-72x72.png" alt="Cockpit" /></div>
      </Cell>
      <Cell name="CardButton" file="shared/ui/src/Card.tsx" note={l('整张卡片可点，可作单选', 'A card that is one button, or one choice')}>
        {['one', 'two'].map((id) => <CardButton key={id} selected={chosen === id} onClick={() => setChosen(id)}><span className="text-body">{id === 'one' ? l('方案一', 'Choice one') : l('方案二', 'Choice two')}</span></CardButton>)}
      </Cell>
    </> },
    { id: 'overlays', title: l('弹窗和提示', 'Dialogs and messages'), body: <>
      <Cell name="Dialog" file="shared/ui/src/Dialog.tsx" note={l('表单或简短详情', 'A form or a short detail')}>
        <div><Button onClick={() => setOpen(true)}>{l('打开弹窗', 'Open dialog')}</Button></div>
        {open && <Dialog title={l('很长的内容', 'Long content')} onClose={() => setOpen(false)}>
          {Array.from({ length: 60 }, (_, i) => <p key={i} className="py-1">{l('第', 'Line')} {i + 1} {l('行', '')}</p>)}
        </Dialog>}
      </Cell>
      <Cell name="confirm()" file="shared/ui/src/Toast.tsx" note={l('是或否的确认；写清后果，按钮写具体动作', 'A yes/no question. State the consequence, name the action')}>
        <div><Button onClick={() => void confirm(l('分支和其中的提交会被删除。', 'The branch and its commits are removed.'), { title: l('删除分支？', 'Delete branch?'), confirmText: l('删除分支', 'Delete branch'), danger: true })}>{l('删除分支', 'Delete branch')}</Button></div>
      </Cell>
      <Cell name="toast()" file="shared/ui/src/Toast.tsx" note={l('简短的结果提示', 'A short result')}>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => toast(l('已保存', 'Saved'))}>{l('成功', 'Success')}</Button>
          <Button onClick={() => toast(l('没有保存：磁盘已满', 'Not saved: the disk is full'), 'error')}>{l('失败', 'Error')}</Button>
          <Button onClick={() => toast(l('已在列表中', 'Already in the list'), 'info')}>{l('说明', 'Info')}</Button>
        </div>
      </Cell>
      <Cell name="Tooltip" file="shared/ui/src/Tooltip.tsx" note={l('补充说明，内容在别处也要能看到', 'An extra explanation that is also available elsewhere')}>
        <div><Tooltip content={l('重新读取会话列表', 'Reads the session list again')}><Button>{l('把鼠标移上来', 'Point here')}</Button></Tooltip></div>
      </Cell>
      <Cell name="modalShell" file="shared/ui/src/modalShell.ts" note={l('整屏列表弹窗的外壳，用于会话、技能这类列表', 'Shell of the full-height boards, such as sessions and skills')}><BoardDemo zh={zh} /></Cell>
      <Cell name="FileContextMenu" file="shared/ui/src/FileContextMenu.tsx" note={l('右键文件名。这里的操作只弹提示；“复制路径”会真的写入剪贴板', 'Right-click the file name. Actions only show a message here; the copy-path items do write to the clipboard')}><FileMenuDemo zh={zh} /></Cell>
      <Cell name="FloatingToolbar" file="shared/ui/src/FloatingToolbar.tsx" note={l('选中文字后出现；鼠标停在前两个按钮上会展开快捷回复', 'Appears on selected text. Point at the first two buttons for quick replies')}><ToolbarDemo zh={zh} /></Cell>
    </> },
    { id: 'states', title: l('内容和状态', 'Content and states'), body: <>
      <Cell name="MarkdownRenderer, TocSidebar" file="shared/ui/src/MarkdownRenderer.tsx" note={l('Markdown 正文和目录；点目录跳到对应标题', 'Markdown text with its contents; choose an entry to jump to that heading')} wide><MarkdownDemo zh={zh} /></Cell>
      <Cell name="ImagePreview" file="shared/ui/src/ImagePreview.tsx" note={l('输入框里的图片：点开放大，右上角移除', 'Images in the composer: choose one to enlarge, remove it at its corner')}><ImageDemo zh={zh} /></Cell>
      <Cell name="SessionLinkChip" file="shared/ui/src/SessionLinkChip.tsx" note={l('正文里指向某个会话的链接', 'A link to a session inside text')}><SessionLinkDemo zh={zh} /></Cell>
      <Cell name="EmptyState" file="shared/ui/src/StateNotice.tsx" note={l('没有内容，但不是出错', 'Nothing to show, and that is not an error')} wide>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <EmptyState icon={<Inbox className="h-8 w-8" />} title={l('还没有笔记', 'No notes yet')} description={l('这个项目的笔记会放在这里', 'Notes you keep for this project appear here')} action={<Button variant="primary">{l('写第一条笔记', 'Write a note')}</Button>} />
          <EmptyState icon={<Search className="h-8 w-8" />} title={l(`没有找到「${LONG}」`, `Nothing found for “${LONG}”`)} action={<Button>{l('清空搜索', 'Clear search')}</Button>} />
        </div>
      </Cell>
      <Cell name="ErrorNotice" file="shared/ui/src/StateNotice.tsx" note={l('出错了：发生什么、怎么办', 'Something failed: what, and what to do')} wide>
        <ErrorNotice title={l('笔记没有加载出来', 'The notes were not loaded')} detail={l('文件读取失败，请确认它还在。', 'The file could not be read. Check that it still exists.')} onRetry={() => {}} />
        <ErrorNotice title={l('笔记没有加载出来', 'The notes were not loaded')} onRetry={() => {}} retrying />
      </Cell>
      <Cell name="Card" file="shared/ui/src/Card.tsx" note={l('把内容归成一组', 'Groups content')}><Card><p className="text-body">{LONG}</p></Card></Cell>
      <Cell name="SessionNumberChip" file="shared/ui/src/SessionNumberChip.tsx" note={l('会话编号：普通、当前、运行中、未读、Bot', 'Session number: idle, current, running, unread, bot')}>
        <div className="flex items-center gap-3">
          <SessionNumberChip wash={sessionNumberWash('normal', false)}>1</SessionNumberChip>
          <SessionNumberChip wash={sessionNumberWash('normal', true)}>2</SessionNumberChip>
          <SessionNumberChip wash={sessionNumberWash('loading', false)} ring={sessionNumberRing('loading')}>3</SessionNumberChip>
          <SessionNumberChip wash={sessionNumberWash('unread', false)}>4</SessionNumberChip>
          <SessionNumberChip wash={sessionNumberWash('normal', true)} bot="reviewer">5</SessionNumberChip>
        </div>
      </Cell>
      <Cell name="ProjectNumberChip" file="shared/ui/src/ProjectNumberChip.tsx" note={l('项目编号：普通、当前、收藏、运行中', 'Project number: idle, current, starred, running')}>
        <div className="flex items-center gap-3"><ProjectNumberChip number={1} /><ProjectNumberChip number={2} isActive /><ProjectNumberChip number={3} starred /><ProjectNumberChip number={4} status="loading" /></div>
      </Cell>
      <Cell name="ChangeClassChip" file="shared/ui/src/ChangeClassChip.tsx" note={l('只改了测试或文档', 'A test-only or docs-only change')}><div className="flex gap-2"><ChangeClassChip cls="test" /><ChangeClassChip cls="docs" /></div></Cell>
      <Cell name="FileIcon, FolderIcon" file="shared/ui/src/FileIcon.tsx" note={l('按扩展名显示图标', 'Icon by file extension')}>
        <div className="flex flex-wrap items-center gap-3">{['a.ts', 'a.jsx', 'a.py', 'a.json', 'a.md', 'a.css', 'a.png'].map((name) => <FileIcon key={name} name={name} size={20} />)}<FolderIcon size={20} /><FolderIcon size={20} isOpen /></div>
      </Cell>
    </> },
    { id: 'others', title: l('在对应页面里看', 'Seen in place'), body: SEEN_IN_PLACE.map(([name, file, cn, en, whereCn, whereEn]) => (
      <Cell key={name} name={name} file={`shared/ui/src/${file}`} note={l(cn, en)}><p className="text-body">{l(whereCn, whereEn)}</p></Cell>
    )) },
    { id: 'prototypes', title: l('原型', 'Prototypes'), body: PROTOTYPES.map((p) => (
      <Cell key={p.slug} name={p.title} note={p.summary}><a href={`/ui-lab?p=${p.slug}`} className="text-body text-brand underline-offset-2 hover:underline">{l('打开原型', 'Open prototype')}</a></Cell>
    )) },
  ];

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 md:flex-row">
      <nav aria-label={l('目录', 'Contents')} className="flex-shrink-0 md:sticky md:top-6 md:w-40 md:self-start">
        <ul className="flex flex-wrap gap-1 md:flex-col">
          {sections.map((s) => <li key={s.id}><a href={`#${s.id}`} className="block rounded-md px-2 py-1.5 text-body text-muted-foreground hover:bg-hover hover:text-foreground active:bg-active">{s.title}</a></li>)}
        </ul>
      </nav>
      <div className="flex min-w-0 flex-1 flex-col gap-10">
        {sections.map((s) => (
          <section key={s.id} id={s.id} className="scroll-mt-6">
            <h2 className="mb-3 text-title font-medium">{s.title}</h2>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{s.body}</div>
          </section>
        ))}
      </div>
    </div>
  );
}

function Code({ children }: { children: ReactNode }) {
  return <code className="font-mono text-micro text-muted-foreground wrap-anywhere">{children}</code>;
}

function Cell({ name, file, note, wide = false, children }: { name: string; file?: string; note?: string; wide?: boolean; children: ReactNode }) {
  return (
    <Card className={wide ? 'lg:col-span-2' : ''}>
      <h3 className="text-body font-medium">{name}</h3>
      {note && <p className="text-caption text-muted-foreground">{note}</p>}
      {file && <Code>packages/{file}</Code>}
      <div className="mt-3 flex flex-col gap-3">{children}</div>
    </Card>
  );
}

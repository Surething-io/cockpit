'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldQuestion } from 'lucide-react';
import { Button } from '@cockpit/shared-ui';
import { NewMark } from '../NewMark';

type Answer = 'pending' | 'allowed' | 'denied';

/**
 * A chat session using another computer. The user only says so in the chat; the agent's first
 * command there brings up the approval card Cockpit already has (UserRequestCard), and the
 * answer holds for this session. Taking it back is on the computer's row in the rail. The conversation is a stand-in.
 */
export function SessionMachinesPrototype() {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const l = (cn: string, en: string) => (zh ? cn : en);
  const [answer, setAnswer] = useState<Answer>('pending');
  const status = {
    pending: '',
    allowed: l('已允许这个会话', 'Allowed for this session'),
    denied: l('未允许', 'Not allowed'),
  }[answer];
  const reply = {
    pending: '',
    allowed: l('已经在 Studio 上开始跑测试，有结果就告诉你。', 'The tests are running on Studio. I will report back when they finish.'),
    denied: l('好的，我不会操作 Studio。', 'All right, I will not use Studio.'),
  }[answer];
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
      <p className="ml-auto max-w-[80%] rounded-lg bg-brand/10 px-3 py-2 text-body">{l('在 Studio 上跑一遍测试，把失败的告诉我。', 'Run the tests on Studio and tell me what fails.')}</p>
      <section aria-label={l('操作其他机器的请求', 'Request to use another computer')} className="overflow-hidden rounded-lg border border-brand/40">
        <div className="flex items-center gap-1.5 border-b border-border bg-brand/10 px-3 py-1.5">
          <ShieldQuestion aria-hidden className="h-3.5 w-3.5 flex-shrink-0 text-brand" />
          <h2 className="text-caption font-medium">{l('允许这个会话操作 Studio？', 'Let this session use Studio?')}</h2>
          <NewMark />
          <span role="status" className="ml-auto text-caption text-muted-foreground">{status}</span>
        </div>
        {answer === 'pending' && (
          <div className="flex flex-col gap-2 px-3 py-2">
            {/* The name is the user's own; the address shows which computer it really is. */}
            <p className="wrap-anywhere text-caption text-muted-foreground">studio.example.ts.net</p>
            <p className="text-body">{l('它将能在那台电脑上执行命令、修改文件。', 'It will be able to run commands and change files on that computer.')}</p>
            <div className="flex gap-2">
              <Button size="sm" variant="primary" onClick={() => setAnswer('allowed')}>{l('允许', 'Allow')}</Button>
              <Button size="sm" onClick={() => setAnswer('denied')}>{l('不允许', 'Do not allow')}</Button>
            </div>
          </div>
        )}
      </section>
      {reply && <p className="text-body">{reply}</p>}
      {answer !== 'pending' && <Button size="sm" className="self-start" onClick={() => setAnswer('pending')}>{l('重新演示', 'Start over')}</Button>}
    </div>
  );
}

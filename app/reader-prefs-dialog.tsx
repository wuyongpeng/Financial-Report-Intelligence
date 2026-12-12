'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { AccountWorkspace } from '@/components/account-access';
import {
  getAccountView,
  openAccountDialog,
  refreshAccount,
  subscribeAccount,
  type AccountView,
} from '@/lib/account-client';
import { clearHomeChatTurns } from '@/lib/chat-surface';
import { formatCredit } from '@/lib/credit';
import { type ReaderMemory } from '@/lib/reader-memory';
import { READER_MEMORY_EVENT, addReaderMemory, clearReaderMemory, deleteReaderNote, readReaderMemory } from '@/lib/reader-memory-client';
import {
  notifyConversationDeleted,
  notifyMemoryCleared,
  readReaderPrefs,
  updateReaderPrefs,
} from '@/lib/reader-prefs-client';
import {
  READING_LEVELS,
  READING_LEVEL_COPY,
  SPEECH_RATES,
  type ReaderPrefs,
  type ReadingLevel,
} from '@/lib/reader-prefs';
import { OwnLlmPanel } from '@/app/own-llm-panel';
import { VoiceModelPanel } from '@/app/voice-model-panel';
import './reader-prefs-dialog.css';

type PrefsTab = 'account' | 'general' | 'model' | 'voice' | 'profile' | 'cache';

const TABS: Array<{ id: PrefsTab; label: string }> = [
  { id: 'account', label: '账户' },
  { id: 'general', label: '常规' },
  { id: 'model', label: '模型' },
  { id: 'voice', label: '语音' },
  { id: 'profile', label: '记忆' },
  { id: 'cache', label: '缓存' },
];

type MemoryRow = { id: string; title: string; updated_at: string };

function creditSummary(quota: AccountView['quota']) {
  if (!quota) return '';
  if (quota.customLlmConfigured) return '正在使用你自己的模型，不扣 Eva 积分。';
  if (quota.unlimited || quota.creditRemaining == null) return '积分不限。';
  return `今日积分 ${formatCredit(quota.creditRemaining)} / ${formatCredit(quota.dailyCredit ?? 0)}，当天有效，按模型实际用量扣除。`;
}

export default function ReaderPrefsDialog({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  const [tab, setTab] = useState<PrefsTab>('account');
  const [account, setAccount] = useState<AccountView>(() => getAccountView());
  const [workspace, setWorkspace] = useState<'history' | 'delete' | 'password' | 'usage' | null>(null);
  const [prefs, setPrefs] = useState<ReaderPrefs>(() => readReaderPrefs());
  const [memories, setMemories] = useState<MemoryRow[] | null>(null);
  const [memoryError, setMemoryError] = useState('');
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [habit, setHabit] = useState<ReaderMemory>(() => readReaderMemory());
  const [confirmHabitClear, setConfirmHabitClear] = useState(false);
  const [notice, setNotice] = useState<{ text: string; at: number } | null>(null);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (workspace) {
        setWorkspace(null);
        return;
      }
      onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, workspace]);

  useEffect(() => subscribeAccount(() => setAccount(getAccountView())), []);

  // Credits drop with every answer, so read the current balance when the dialog opens.
  useEffect(() => { void refreshAccount(); }, []);

  useEffect(() => {
    if (!account.ready || account.role === 'user') return;
    openAccountDialog('login');
    onClose();
  }, [account.ready, account.role, onClose]);

  async function checkIn() {
    try {
      const response = await fetch('/api/me/checkin', { method: 'POST', credentials: 'same-origin' });
      const payload = await response.json().catch(() => ({})) as { claimed?: boolean; credits?: number; error?: string };
      if (!response.ok) throw new Error(payload.error || '签到失败');
      setNotice({ text: payload.claimed ? `签到成功，今日积分增加 ${payload.credits ?? 0}` : '今天已经签到过了', at: Date.now() });
      await refreshAccount();
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : '签到失败', at: Date.now() });
    }
  }

  useEffect(() => {
    if (tab !== 'cache') return;
    let cancel = false;
    setMemoryError('');
    fetch('/api/conversations', { cache: 'no-store', credentials: 'same-origin' })
      .then(async (response) => {
        if (!response.ok) throw new Error('会话暂时读不到');
        return response.json() as Promise<{ conversations?: MemoryRow[] }>;
      })
      .then((body) => {
        if (cancel) return;
        setMemories(Array.isArray(body.conversations) ? body.conversations : []);
      })
      .catch(() => {
        if (!cancel) setMemoryError('会话暂时读不到');
      });
    return () => { cancel = true; };
  }, [tab]);

  useEffect(() => {
    const sync = () => setHabit(readReaderMemory());
    window.addEventListener(READER_MEMORY_EVENT, sync);
    return () => window.removeEventListener(READER_MEMORY_EVENT, sync);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function patch(next: Partial<ReaderPrefs>, text?: string) {
    setPrefs(updateReaderPrefs(next));
    if ('memory' in next) setConfirmClear(false);
    if (text) setNotice({ text, at: Date.now() });
  }

  async function deleteOne(id: string) {
    setMemoryBusy(true);
    setMemoryError('');
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!response.ok) throw new Error('删除失败');
      setMemories((rows) => rows?.filter((row) => row.id !== id) ?? []);
      notifyConversationDeleted(id);
    } catch {
      setMemoryError('这条会话没有删掉，请重试');
    } finally {
      setMemoryBusy(false);
    }
  }

  async function clearAll() {
    setMemoryBusy(true);
    setMemoryError('');
    try {
      const response = await fetch('/api/conversations', { method: 'DELETE', credentials: 'same-origin' });
      if (!response.ok) throw new Error('清除失败');
      clearHomeChatTurns();
      notifyMemoryCleared();
      setMemories([]);
      setConfirmClear(false);
    } catch {
      setMemoryError('缓存没有清除，请重试');
    } finally {
      setMemoryBusy(false);
    }
  }

  return (
    <div className="prefs-backdrop" onClick={onClose}>
      <div
        className="prefs-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <nav className="prefs-nav" aria-label="账号设置分组">
          <p className="prefs-kicker" id={titleId}>设置</p>
          <div className="prefs-tabs" role="tablist" aria-orientation="vertical">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                className="prefs-tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </nav>
        <section className="prefs-main" role="tabpanel">
          <button type="button" className="prefs-close" aria-label="关闭" onClick={onClose}>×</button>
          {tab === 'account' ? (
            <>
              <h3>账户</h3>
              {account.role !== 'user' ? (
                <>
                  <p className="prefs-lead">登录或注册后，可以查看对话历史，或注销账号。</p>
                  <div className="prefs-account-actions">
                    <button type="button" className="prefs-account-btn" onClick={() => openAccountDialog('login')}>登录</button>
                    <button type="button" className="prefs-account-btn primary" onClick={() => openAccountDialog('register')}>立即注册</button>
                  </div>
                </>
              ) : (
                <>
                  <p className="prefs-lead">管理密码、对话历史和账号。</p>
                  <p className="prefs-hint">{creditSummary(account.quota)}</p>
                  <div className="prefs-account-list">
                    <button type="button" onClick={() => setWorkspace('password')}>修改密码</button>
                    <button type="button" onClick={() => setWorkspace('history')}>对话历史</button>
                    <button type="button" onClick={() => setWorkspace('usage')}>我的用量</button>
                    <button type="button" onClick={() => void checkIn()}>签到领积分</button>
                    <button type="button" onClick={() => setWorkspace('delete')}>注销账号</button>
                  </div>
                </>
              )}
            </>
          ) : null}
          {tab === 'general' ? (

            <>
              <h3>解读风格</h3>
              <p className="prefs-lead">调整表述风格，数据和引用来源保持不变。</p>
              <div className="prefs-choices" role="radiogroup" aria-label="解读风格">
                {READING_LEVELS.map((level) => (
                  <LevelChoice
                    key={level}
                    level={level}
                    checked={prefs.readingLevel === level}
                    onSelect={() => {
                      if (prefs.readingLevel === level) return;
                      patch({ readingLevel: level }, `解读风格已改为「${READING_LEVEL_COPY[level].label}」`);
                    }}
                  />
                ))}
              </div>
            </>
          ) : null}
          {tab === 'model' ? <OwnLlmPanel /> : null}
          {tab === 'voice' ? (
            <>
              <h3>语音</h3>
              <PrefsSwitch
                on={prefs.welcome}
                label="启用欢迎语"
                hint="开麦后先说一句「我是 Eva，你的财报智能分析助手。」"
                onChange={(welcome) => patch({ welcome }, welcome ? '已开启欢迎语' : '已关闭欢迎语')}
              />
              <PrefsSwitch
                on={prefs.voiceCiteJump}
                label="语音回答自动跳原文并高亮"
                tip="有多条出处时，默认跳转到第一个证据页"
                onChange={(voiceCiteJump) => patch({ voiceCiteJump }, voiceCiteJump ? '已开启语音回答自动跳原文' : '已关闭语音回答自动跳原文')}
              />
              <p className="prefs-label">语速</p>
              <div className="prefs-segment" role="radiogroup" aria-label="语速">
                {SPEECH_RATES.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    role="radio"
                    aria-checked={prefs.speechRate === item.value}
                    className={prefs.speechRate === item.value ? 'on' : ''}
                    onClick={() => {
                      if (prefs.speechRate === item.value) return;
                      patch({ speechRate: item.value }, `语速已改为「${item.label}」`);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <VoiceModelPanel />
            </>
          ) : null}
          {tab === 'profile' ? (
            <HabitPanel
              habit={habit}
              confirmClear={confirmHabitClear}
              onAskClear={() => setConfirmHabitClear(true)}
              onCancelClear={() => setConfirmHabitClear(false)}
              onAdd={(text) => setHabit(addReaderMemory(text))}
              onDelete={(id) => setHabit(deleteReaderNote(id))}
              onClear={() => {
                setHabit(clearReaderMemory());
                setConfirmHabitClear(false);
              }}
            />
          ) : null}
          {tab === 'cache' ? (
            <>
              <h3>缓存</h3>
              <PrefsSwitch
                on={prefs.memory}
                label="会话缓存"
                hint="开启后，追问会带上这次会话里已经问过的内容。"
                onChange={(memory) => patch({ memory }, memory ? '已开启会话缓存' : '已关闭会话缓存')}
              />
              <div className="prefs-memory-head">
                <p className="prefs-label">会话缓存管理</p>
                {confirmClear ? (
                  <span className="prefs-confirm">
                    <button type="button" className="prefs-text" disabled={memoryBusy} onClick={() => setConfirmClear(false)}>取消</button>
                    <button type="button" className="prefs-text danger" disabled={memoryBusy} onClick={() => void clearAll()}>确认清除</button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="prefs-text danger"
                    disabled={memoryBusy || !memories?.length}
                    onClick={() => setConfirmClear(true)}
                  >
                    清除缓存
                  </button>
                )}
              </div>
              {memoryError ? <p className="prefs-error">{memoryError}</p> : null}
              {memories === null && !memoryError ? <p className="prefs-hint">正在读取已保存的会话…</p> : null}
              {memories?.length === 0 ? <p className="prefs-hint">还没有保存的追问会话。</p> : null}
              {memories && memories.length > 0 ? (
                <ul className="prefs-memory-list">
                  {memories.map((row) => (
                    <li key={row.id}>
                      <div>
                        <b>{row.title || '未命名会话'}</b>
                        <span>{formatWhen(row.updated_at)}</span>
                      </div>
                      <button type="button" disabled={memoryBusy} onClick={() => void deleteOne(row.id)}>删除</button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
        </section>
      </div>
      {notice ? (
        <div key={notice.at} className="prefs-toast" role="status" aria-live="polite" onClick={(event) => event.stopPropagation()}>{notice.text}</div>
      ) : null}
      {workspace ? <AccountWorkspace panel={workspace} onClose={() => setWorkspace(null)} /> : null}
    </div>
  );
}

function HabitPanel({
  habit,
  confirmClear,
  onAskClear,
  onCancelClear,
  onAdd,
  onDelete,
  onClear,
}: {
  habit: ReaderMemory;
  confirmClear: boolean;
  onAskClear: () => void;
  onCancelClear: () => void;
  onAdd: (text: string) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
}) {
  const [draft, setDraft] = useState('');
  function add(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (text.length < 2) return;
    onAdd(text);
    setDraft('');
  }
  return (
    <>
      <h3>记忆</h3>
      <p className="prefs-lead">只保存在这台浏览器里。写在下面，或在对话里说「记住……」「我主要关注……」「回答简短一点」。普通提问不会记下来。</p>
      <form className="prefs-memory-add" onSubmit={add}>
        <input
          value={draft}
          maxLength={80}
          placeholder="添加一条，例如：回答请简短"
          aria-label="添加记忆"
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" disabled={draft.trim().length < 2}>添加</button>
      </form>
      {habit.notes.length === 0 ? (
        <p className="prefs-hint">还没有记忆。写在上面，或在对话里说「记住……」。</p>
      ) : (
        <ul className="prefs-notes">
          {habit.notes.map((note) => (
            <li key={note.id}>
              <div>
                <p>{note.text}</p>
                <small>保存在本机</small>
              </div>
              <button type="button" onClick={() => onDelete(note.id)}>删除</button>
            </li>
          ))}
        </ul>
      )}
      {habit.notes.length > 0 ? (
        <div className="prefs-memory-head">
          {confirmClear ? (
            <span className="prefs-confirm">
              <button type="button" className="prefs-text" onClick={onCancelClear}>取消</button>
              <button type="button" className="prefs-text danger" onClick={onClear}>确认清除</button>
            </span>
          ) : (
            <button type="button" className="prefs-text danger" onClick={onAskClear}>全部清除</button>
          )}
        </div>
      ) : null}
    </>
  );
}

function LevelChoice({
  level,
  checked,
  onSelect,
}: {
  level: ReadingLevel;
  checked: boolean;
  onSelect: () => void;
}) {
  const copy = READING_LEVEL_COPY[level];
  return (
    <button type="button" role="radio" className="prefs-choice" aria-checked={checked} onClick={onSelect}>
      <b>{copy.label}</b>
      <span>{copy.hint}</span>
    </button>
  );
}

function PrefsSwitch({
  on,
  label,
  hint,
  tip,
  onChange,
}: {
  on: boolean;
  label: string;
  hint?: string;
  tip?: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="prefs-row">
      <div>
        <div className="prefs-row-label">
          {label}
          {tip ? (
            <span className="prefs-help" tabIndex={0} aria-label={tip}>?
              <span role="tooltip">{tip}</span>
            </span>
          ) : null}
        </div>
        {hint ? <p className="prefs-hint">{hint}</p> : null}
      </div>
      <button type="button" role="switch" aria-checked={on} aria-label={label} className={on ? 'prefs-switch on' : 'prefs-switch'} onClick={() => onChange(!on)}>
        <span />
      </button>
    </div>
  );
}

function formatWhen(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

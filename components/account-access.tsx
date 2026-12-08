'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { PasswordInput } from '@/components/password-input';
import {
  closeAccountDialog,
  getAccountView,
  openAccountDialog,
  refreshAccount,
  requestLoginForRestricted,
  submitLogin,
  submitLogout,
  submitRegister,
  subscribeAccount,
  type AccountView,
} from '@/lib/account-client';
import { requestHomeMenuAction } from '@/lib/home-menu-actions';
import './account-access.css';

function useAccountView() {
  const [state, setState] = useState<AccountView>(getAccountView());
  useEffect(() => subscribeAccount(() => setState(getAccountView())), []);
  return state;
}

function isAdminPath(pathname: string | null) {
  return Boolean(pathname?.startsWith('/admin'));
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const hidden = isAdminPath(pathname);
  const account = useAccountView();

  useEffect(() => {
    if (hidden) return;
    void refreshAccount();
  }, [hidden]);

  return (
    <>
      {children}
      {!hidden ? <AccountDialogs account={account} /> : null}
    </>
  );
}

function quotaCaption(account: AccountView, guest: boolean) {
  if (account.quota?.adminSession || account.quota?.unlimited) return '系统 AI 次数不限';
  if (guest) return '可浏览财报；注册或登录后才能使用 AI';
  const custom = account.quota?.customLlmConfigured ? ' · 已配置自己的模型' : ' · 未配置自己的模型';
  if (account.quota?.remaining != null) {
    return `系统 AI 今日剩余 ${account.quota.remaining} 次${custom}`;
  }
  return `可使用系统 AI（每天最多 10 次）${custom}`;
}

export function AccountMenu() {
  const pathname = usePathname();
  const account = useAccountView();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const hidden = isAdminPath(pathname);
  const guest = account.role !== 'user';

  useEffect(() => {
    if (!open) return;
    function onDoc(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (hidden) return null;

  const remaining = quotaCaption(account, guest);

  function closeMenu() {
    setOpen(false);
  }

  return (
    <div className="acc-menu" ref={rootRef}>
      <button
        type="button"
        className={`acc-avatar ${guest ? 'is-guest' : 'is-user'}`}
        aria-label={guest ? '访客模式' : account.username || '已登录'}
        title={guest ? '访客模式' : account.username || '已登录'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((value) => !value)}
      >
        {guest ? <GuestAvatarIcon /> : <span>{(account.username || '用').slice(0, 1)}</span>}
      </button>
      {open ? (
        <div className="acc-panel" id={menuId} role="menu" aria-label={guest ? '访客模式' : '账户'}>
          <div className="acc-panel-head">
            <h2>{guest ? '访客模式' : account.username}</h2>
            <p>{remaining}</p>
          </div>
          <button type="button" role="menuitem" className="acc-item" onClick={() => { closeMenu(); requestHomeMenuAction('prefs'); }}>账号设置</button>
          {!guest ? (
            <button type="button" role="menuitem" className="acc-item" onClick={() => { closeMenu(); openAccountDialog('model'); }}>模型设置</button>
          ) : null}
          <button type="button" role="menuitem" className="acc-item" onClick={() => { closeMenu(); requestHomeMenuAction('feedback'); }}>发送反馈</button>
          <Link role="menuitem" className="acc-item" href="/docs" target="_blank" rel="noopener noreferrer" onClick={closeMenu}>帮助中心</Link>
          <Link role="menuitem" className="acc-item" href="/legal" onClick={closeMenu}>服务条款</Link>
          <button type="button" role="menuitem" className="acc-item" onClick={() => { closeMenu(); requestHomeMenuAction('about'); }}>关于Eva</button>
          {guest ? (
            <div className="acc-panel-auth">
              <button type="button" role="menuitem" className="acc-item" onClick={() => { closeMenu(); openAccountDialog('login'); }}>登录</button>
            </div>
          ) : (
            <div className="acc-panel-auth">
              <button type="button" role="menuitem" className="acc-item" onClick={() => { closeMenu(); void submitLogout(); }}>退出登录</button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}


type HistoryItem = {
  id: string;
  report_id: string;
  title: string;
  code: string | null;
  company_name: string | null;
  period: string | null;
};

export function AccountWorkspace({ panel, onClose }: { panel: 'history' | 'delete' | 'password'; onClose: () => void }) {
  const router = useRouter();
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [loading, setLoading] = useState(panel === 'history');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    let active = true;
    if (panel === 'history') {
      void (async () => {
        try {
          const response = await fetch('/api/me/conversations', { cache: 'no-store', credentials: 'same-origin' });
          const payload = await response.json().catch(() => ({})) as { conversations?: HistoryItem[]; error?: string };
          if (!active) return;
          if (!response.ok) {
            setError(payload.error || '对话历史暂时无法读取');
            setLoading(false);
            return;
          }
          setItems(payload.conversations ?? []);
        } catch {
          if (active) setError('对话历史暂时无法读取');
        } finally {
          if (active) setLoading(false);
        }
      })();
    }
    return () => { active = false; };
  }, [panel]);

  async function deleteAccount() {
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/auth/account', {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) {
        setError(payload.error || '注销失败');
        return;
      }
      await refreshAccount();
      onClose();
    } catch {
      setError('注销失败，请稍后重试');
    } finally {
      setPending(false);
    }
  }

  async function changePassword() {
    setPending(true);
    setError('');
    setSuccess('');
    try {
      const response = await fetch('/api/auth/account', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string; message?: string };
      if (!response.ok) {
        setError(payload.error || '密码未能更新');
        return;
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccess(payload.message || '密码已更新');
    } catch {
      setError('密码未能更新，请稍后重试');
    } finally {
      setPending(false);
    }
  }

  const title = panel === 'history' ? '对话历史' : panel === 'password' ? '修改密码' : '注销账号';

  return (
    <div className="acc-backdrop" onClick={() => { if (!pending) onClose(); }}>
      <div className="acc-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <h2>{title}</h2>
        {panel === 'history' ? (
          <>
            <p>换设备后也可以继续查看已保存的追问。</p>
            {loading ? <p>正在读取…</p> : null}
            {error ? <p className="acc-error">{error}</p> : null}
            {!loading && !error && items.length === 0 ? <p>还没有保存的对话。</p> : null}
            {items.length ? (
              <ul className="acc-history">
                {items.map((item) => {
                  const href = item.code
                    ? `/${item.code}?${new URLSearchParams({
                        ...(item.period ? { period: item.period } : {}),
                        ...(item.report_id ? { report: item.report_id } : {}),
                        conversation: item.id,
                      }).toString()}`
                    : `/`;
                  const label = [item.company_name, item.code, item.period].filter(Boolean).join(' · ') || '未关联报告';
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className="acc-history-item"
                        onClick={() => { onClose(); router.push(href); }}
                      >
                        <strong>{item.title || '未命名对话'}</strong>
                        <span>{label}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <div className="acc-dialog-actions">
              <button type="button" className="acc-btn-ghost" onClick={onClose}>关闭</button>
            </div>
          </>
        ) : null}
        {panel === 'password' ? (
          <>
            <p>请输入当前密码，并设置新密码。</p>
            <label className="acc-label" htmlFor="acc-password-current">当前密码</label>
            <PasswordInput id="acc-password-current" className="acc-input" value={currentPassword} autoComplete="current-password" disabled={pending} onChange={(event) => setCurrentPassword(event.target.value)} />
            <label className="acc-label" htmlFor="acc-password-new">新密码</label>
            <PasswordInput id="acc-password-new" className="acc-input" value={newPassword} autoComplete="new-password" disabled={pending} onChange={(event) => setNewPassword(event.target.value)} />
            <label className="acc-label" htmlFor="acc-password-new-confirm">再次输入新密码</label>
            <PasswordInput id="acc-password-new-confirm" className="acc-input" value={confirmPassword} autoComplete="new-password" disabled={pending} onChange={(event) => setConfirmPassword(event.target.value)} />
            {error ? <p className="acc-error">{error}</p> : null}
            {success ? <p className="acc-error">{success}</p> : null}
            <div className="acc-dialog-actions">
              <button type="button" className="acc-btn-ghost" disabled={pending} onClick={onClose}>关闭</button>
              <button type="button" className="acc-btn-primary" disabled={pending || !currentPassword || !newPassword || !confirmPassword} onClick={() => void changePassword()}>{pending ? '提交中…' : '更新密码'}</button>
            </div>
          </>
        ) : null}
        {panel === 'delete' ? (
          <>
            <p>注销后将删除该账号的自选、对话、通知和账号本身，已公开分享的答案也会移除。公开公告数据不会删除。此操作不可恢复。</p>
            <label className="acc-label" htmlFor="acc-delete-password">输入密码以确认</label>
            <PasswordInput id="acc-delete-password" className="acc-input" value={password} autoComplete="current-password" disabled={pending} onChange={(event) => setPassword(event.target.value)} />
            {error ? <p className="acc-error">{error}</p> : null}
            <div className="acc-dialog-actions">
              <button type="button" className="acc-btn-ghost" disabled={pending} onClick={onClose}>取消</button>
              <button type="button" className="acc-btn-secondary" disabled={pending || !password} onClick={() => void deleteAccount()}>{pending ? '注销中…' : '确认注销'}</button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function AccountDialogs({ account }: { account: AccountView }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [success, setSuccess] = useState('');

  useEffect(() => {
    if (account.dialog === 'login' || account.dialog === 'register') {
      setUsername('');
      setPassword('');
      setConfirmPassword('');
      setSuccess('');
    }
  }, [account.dialog]);

  if (!account.dialog && !success) return null;
  if (account.dialog === 'model') return <ModelSettingsDialog account={account} />;

  async function onLogin() {
    setPending(true);
    try { await submitLogin(username, password); }
    finally { setPending(false); }
  }

  async function onRegister() {
    setPending(true);
    try {
      const message = await submitRegister(username, password, confirmPassword);
      if (message) setSuccess(typeof message === 'string' ? message : '注册成功');
    } finally { setPending(false); }
  }

  const title = success
    ? '注册成功'
    : account.dialog === 'login'
      ? '登录'
      : account.dialog === 'register'
        ? '注册'
        : account.dialog === 'suggest'
          ? '建议注册'
          : account.dialog === 'quota'
            ? '超过限额'
            : '请先登录';

  return (
    <div className="acc-backdrop" onClick={() => { if (!pending && !success) closeAccountDialog(); }}>
      <div className="acc-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        {success ? (
          <>
            <h2>注册成功</h2>
            <p>账号已创建，正在以该账号继续使用。</p>
            <div className="acc-dialog-actions">
              <button type="button" className="acc-btn-primary" onClick={() => { setSuccess(''); closeAccountDialog(); }}>好的</button>
            </div>
          </>
        ) : account.dialog === 'login' || account.dialog === 'register' || account.dialog === 'restricted' ? (
          <>
            <h2>{account.dialog === 'restricted' ? '请先登录' : title}</h2>
            {account.dialog === 'restricted' ? <p>注册或登录后才能使用 AI。浏览财报不需要登录。</p> : null}
            <label className="acc-label" htmlFor="acc-username">用户名</label>
            <input id="acc-username" className="acc-input" value={username} autoComplete="username" disabled={pending} onChange={(event) => setUsername(event.target.value)} />
            <label className="acc-label" htmlFor="acc-password">密码</label>
            <PasswordInput id="acc-password" className="acc-input" value={password} autoComplete={account.dialog === 'register' ? 'new-password' : 'current-password'} disabled={pending} onChange={(event) => setPassword(event.target.value)} />
            {account.dialog === 'register' ? (
              <>
                <label className="acc-label" htmlFor="acc-password-confirm">再次输入密码</label>
                <PasswordInput id="acc-password-confirm" className="acc-input" value={confirmPassword} autoComplete="new-password" disabled={pending} onChange={(event) => setConfirmPassword(event.target.value)} />
              </>
            ) : null}
            {account.error ? <p className="acc-error">{account.error}</p> : null}
            <div className="acc-dialog-actions">
              <button type="button" className="acc-btn-ghost" disabled={pending} onClick={() => closeAccountDialog()}>关闭</button>
              {account.dialog === 'register' ? (
                <button type="button" className="acc-btn-primary" disabled={pending} onClick={() => void onRegister()}>{pending ? '提交中…' : '确认'}</button>
              ) : account.dialog === 'login' ? (
                <button type="button" className="acc-btn-primary" disabled={pending} onClick={() => void onLogin()}>{pending ? '登录中…' : '登录'}</button>
              ) : (
                <>
                  <button type="button" className="acc-btn-secondary" disabled={pending} onClick={() => openAccountDialog('login')}>登录</button>
                  <button type="button" className="acc-btn-primary" disabled={pending} onClick={() => openAccountDialog('register')}>注册</button>
                </>
              )}
            </div>
            {account.dialog === 'login' ? (
              <button type="button" className="acc-switch is-link" disabled={pending} onClick={() => openAccountDialog('register')}>没有账号？去注册</button>
            ) : account.dialog === 'register' ? (
              <button type="button" className="acc-switch" disabled={pending} onClick={() => openAccountDialog('login')}>已有账号？去登录</button>
            ) : null}
          </>
        ) : account.dialog === 'suggest' ? (
          <>
            <h2>建议注册</h2>
            <p>注册后可保存对话并获得更多次数。不想注册也可以关闭此窗口，继续以访客身份使用。</p>
            <div className="acc-dialog-actions">
              <button type="button" className="acc-btn-ghost" onClick={() => closeAccountDialog()}>关闭</button>
              <button type="button" className="acc-btn-primary" onClick={() => openAccountDialog('register')}>去注册</button>
            </div>
          </>
        ) : (
          <>
            <h2>超过限额</h2>
            <p>{account.quota?.role === 'guest'
              ? '注册或登录后才能使用 AI。浏览财报不限次数。'
              : '今天使用系统配置 AI 的次数已用完。若已配置自己的模型，可改用自己的接口。'}</p>
            <div className="acc-dialog-actions">
              <button type="button" className="acc-btn-ghost" onClick={() => closeAccountDialog()}>关闭</button>
              {account.role === 'guest' ? (
                <button type="button" className="acc-btn-primary" onClick={() => openAccountDialog('register')}>去注册</button>
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}


function ModelSettingsDialog({ account }: { account: AccountView }) {
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [configured, setConfigured] = useState(false);
  const [keyConfigured, setKeyConfigured] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch('/api/me/llm', { credentials: 'same-origin', cache: 'no-store' });
        const body = await response.json().catch(() => ({})) as { configured?: boolean; baseUrl?: string; model?: string; keyConfigured?: boolean; error?: string };
        if (!active) return;
        if (!response.ok) {
          setError(body.error || '模型配置读取失败');
          return;
        }
        setConfigured(Boolean(body.configured));
        setKeyConfigured(Boolean(body.keyConfigured));
        setBaseUrl(body.baseUrl || '');
        setModel(body.model || '');
        setApiKey('');
      } catch {
        if (active) setError('模型配置读取失败');
      }
    })();
    return () => { active = false; };
  }, []);

  async function save() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/me/llm', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ baseUrl, model, apiKey }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string; configured?: boolean; keyConfigured?: boolean; baseUrl?: string; model?: string };
      if (!response.ok) {
        setError(body.error || '保存失败');
        return;
      }
      setConfigured(Boolean(body.configured));
      setKeyConfigured(Boolean(body.keyConfigured));
      setBaseUrl(body.baseUrl || '');
      setModel(body.model || '');
      setApiKey('');
      setMessage('已保存。未配置自己的模型时仍可使用系统 AI（每天最多 10 次）。');
      await refreshAccount();
    } catch {
      setError('保存失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="acc-backdrop" onClick={() => { if (!busy) closeAccountDialog(); }}>
      <div className="acc-dialog" role="dialog" aria-modal="true" aria-label="模型设置" onClick={(event) => event.stopPropagation()}>
        <h2>模型设置</h2>
        {!configured ? (
          <>
            <p>模型未配置</p>
            <p>填上接口地址、模型名和密钥。密钥只留在服务端。</p>
          </>
        ) : (
          <p>已配置自己的模型。密钥只留在服务端；再次打开时密钥框为空，留空保存表示保留已有密钥。</p>
        )}
        <label className="acc-label" htmlFor="acc-llm-base">接口地址</label>
        <input id="acc-llm-base" className="acc-input" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://网关主机/v1" autoComplete="off" />
        <label className="acc-label" htmlFor="acc-llm-model">模型名</label>
        <input id="acc-llm-model" className="acc-input" value={model} onChange={(e) => setModel(e.target.value)} placeholder="例如 gpt-4.1-mini" autoComplete="off" />
        <label className="acc-label" htmlFor="acc-llm-key">密钥</label>
        <PasswordInput id="acc-llm-key" className="acc-input" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={keyConfigured ? '留空则保留已有密钥' : '必填'} autoComplete="off" />
        {error ? <p className="acc-error">{error}</p> : null}
        {message ? <p className="acc-success">{message}</p> : null}
        <div className="acc-dialog-actions">
          <button type="button" className="acc-btn-ghost" disabled={busy} onClick={() => closeAccountDialog()}>关闭</button>
          <button type="button" className="acc-btn-primary" disabled={busy || !baseUrl.trim() || !model.trim() || (!apiKey.trim() && !keyConfigured)} onClick={() => void save()}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </div>
    </div>
  );
}

function GuestAvatarIcon() {
  return (
    <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
      <circle cx="16" cy="16" r="14.5" fill="none" stroke="#8b93a0" strokeWidth="1.5" strokeDasharray="3 2.4" />
      <circle cx="16" cy="12.2" r="3.6" fill="none" stroke="#8b93a0" strokeWidth="1.5" />
      <path d="M8.2 24.2c1.7-3.8 4.4-5.6 7.8-5.6s6.1 1.8 7.8 5.6" fill="none" stroke="#8b93a0" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Call from future save / export / share actions. Returns true when the guest was blocked. */
export function requireAccountForRestricted() {
  return requestLoginForRestricted();
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { AdminHeader, AdminMain, adminStyles as s } from '../_components/admin-shell';

type Overview = {
  gateway: { reachable: boolean; authorized: boolean };
  today: { calls: number; credits: number; activeUsers: number; logins: number; failedLogins: number; users: number };
  models: Array<{ model: string; calls: number; credits: number }>;
  days: Array<{ day: string; calls: number; credits: number }>;
  topUsers: Array<{ username: string; credits: number }>;
  recentLogins: Array<{ username: string; event: string; success: boolean; createdAt: string }>;
};

const EVENT: Record<string, string> = {
  login: '登录', register: '注册', logout: '退出', admin_login: '管理员登录', github_login: 'GitHub 登录',
};

function time(iso: string) {
  return new Date(iso).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
}

function credit(value: number) {
  return Math.round(value * 10) / 10;
}

export function OverviewAdminClient() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const response = await fetch('/api/admin/overview', { cache: 'no-store', credentials: 'same-origin' });
      const body = await response.json().catch(() => ({})) as Partial<Overview> & { error?: string };
      if (!response.ok) throw new Error(body.error || '加载失败');
      setData(body as Overview);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const today = data?.today;
  const cards = [
    ['今日调用', today?.calls ?? 0],
    ['今日消耗积分', credit(today?.credits ?? 0)],
    ['今日上游费用（元）', credit((today?.credits ?? 0) / 1000)],
    ['今日活跃用户', today?.activeUsers ?? 0],
    ['注册用户', today?.users ?? 0],
    ['今日登录 / 失败', `${today?.logins ?? 0} / ${today?.failedLogins ?? 0}`],
  ];

  return (
    <AdminMain>
      <AdminHeader title="概览" activeHref="/admin/overview" />
      {error ? <p style={s.err}>{error}</p> : null}
      <p style={{ ...s.muted, margin: '0 0 12px' }}>
        {data && !data.gateway.reachable
          ? '暂时连不上模型网关。'
          : data && !data.gateway.authorized
            ? '已连上模型网关，但它没有接受 Eva 的内部密钥。'
            : '1000 积分对应 1 元的上游模型费用。'}
      </p>
      <div style={s.cardRow}>
        {cards.map(([label, value]) => (
          <div key={label} style={s.card}>
            <p style={s.cardLabel}>{label}</p>
            <p style={s.cardValue}>{value}</p>
          </div>
        ))}
      </div>

      <h2 style={s.h1}>数据看板</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
        <section>
          <h3 style={s.muted}>最近 7 天</h3>
          <div style={s.tableWrap}>
            <table style={s.table}>
              <thead><tr><th style={s.th}>日期</th><th style={s.th}>调用</th><th style={s.th}>积分</th></tr></thead>
              <tbody>
                {(data?.days ?? []).map((row) => (
                  <tr key={row.day}><td style={s.td}>{row.day}</td><td style={s.td}>{row.calls}</td><td style={s.td}>{credit(row.credits)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section>
          <h3 style={s.muted}>今日各模型</h3>
          <div style={s.tableWrap}>
            <table style={s.table}>
              <thead><tr><th style={s.th}>模型</th><th style={s.th}>调用</th><th style={s.th}>积分</th></tr></thead>
              <tbody>
                {(data?.models ?? []).map((row) => (
                  <tr key={row.model}><td style={s.td}>{row.model}</td><td style={s.td}>{row.calls}</td><td style={s.td}>{credit(row.credits)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section>
          <h3 style={s.muted}>今日用量最多的用户</h3>
          <div style={s.tableWrap}>
            <table style={s.table}>
              <thead><tr><th style={s.th}>用户</th><th style={s.th}>积分</th></tr></thead>
              <tbody>
                {(data?.topUsers ?? []).map((row) => (
                  <tr key={row.username}><td style={s.td}>{row.username}</td><td style={s.td}>{credit(row.credits)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section>
          <h3 style={s.muted}>最近的登录记录</h3>
          <div style={s.tableWrap}>
            <table style={s.table}>
              <thead><tr><th style={s.th}>时间</th><th style={s.th}>用户</th><th style={s.th}>事件</th><th style={s.th}>结果</th></tr></thead>
              <tbody>
                {(data?.recentLogins ?? []).map((row) => (
                  <tr key={`${row.createdAt}-${row.username}`}>
                    <td style={s.td}>{time(row.createdAt)}</td>
                    <td style={s.td}>{row.username}</td>
                    <td style={s.td}>{EVENT[row.event] ?? row.event}</td>
                    <td style={{ ...s.td, color: row.success ? '#15803d' : '#b91c1c' }}>{row.success ? '成功' : '失败'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </AdminMain>
  );
}

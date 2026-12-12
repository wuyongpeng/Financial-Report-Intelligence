'use client';

import { useEffect, useState } from 'react';
import { AdminHeader, AdminMain, adminStyles as s } from './admin-shell';

type Row = { bucket: string; calls: number; credits: number; tokens: number };
type ModelRow = { model: string; calls: number; credits: number; tokens: number };
type LoginRow = { username: string; event: string; success: boolean; createdAt: string };
type Dashboard = {
  range: string;
  gateway: { reachable: boolean; authorized: boolean };
  totals: { calls: number; credits: number; users: number; tokens: number; promptTokens: number; completionTokens: number };
  series: Row[];
  models: ModelRow[];
  topUsers: Array<{ username: string; credits: number }>;
  today: { logins: number; failedLogins: number; registeredUsers: number };
  recentLogins: LoginRow[];
};

const RANGES = [['today', '今日'], ['7d', '近 7 天'], ['30d', '近 30 天']] as const;
const EVENT: Record<string, string> = {
  login: '登录', register: '注册', logout: '退出', admin_login: '管理员登录', github_login: 'GitHub 登录',
};

function num(value: number, digits = 0) {
  return value.toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}
const credit = (value: number) => num(value, Number.isInteger(Math.round(value * 10) / 10) ? 0 : 1);

function useDashboard() {
  const [range, setRange] = useState<string>('today');
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch(`/api/admin/overview?range=${range}`, { cache: 'no-store', credentials: 'same-origin' });
        const body = await response.json().catch(() => ({})) as Partial<Dashboard> & { error?: string };
        if (!active) return;
        if (!response.ok) throw new Error(body.error || '加载失败');
        setData(body as Dashboard);
        setError('');
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : '加载失败');
      }
    })();
    return () => { active = false; };
  }, [range]);
  return { range, setRange, data, error };
}

/** Statistic tile: a label, the figure and a line of context underneath. */
function StatCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div style={tile}>
      <p style={{ ...s.cardLabel, margin: 0 }}>{label}</p>
      <p style={{ ...s.cardValue, fontSize: 26, margin: '6px 0 2px', lineHeight: 1.15 }}>{value}</p>
      <p style={{ ...s.cardLabel, margin: 0, color: '#8b97a9' }}>{hint}</p>
    </div>
  );
}

function Panel({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section style={tile}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 8 }}>
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 650, color: '#203047' }}>{title}</h2>
        {hint ? <span style={{ ...s.cardLabel, margin: 0 }}>{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

type TrendProps = {
  rows: Row[];
  keys: Array<'credits' | 'calls' | 'tokens'>;
  colors: string[];
  kind?: 'line' | 'bar';
};

/** Line or bar chart drawn as SVG, so the dashboard needs no chart library. */
export function TrendChart({ rows, keys, colors, kind = 'line' }: TrendProps) {
  const width = 720;
  const height = 230;
  const left = 52;
  const right = 16;
  const top = 12;
  const bottom = 28;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const max = Math.max(1, ...rows.flatMap((row) => keys.map((key) => row[key])));
  const x = (index: number) => left + (rows.length <= 1 ? plotW / 2 : (index * plotW) / (rows.length - 1));
  const y = (value: number) => top + plotH - (value / max) * plotH;
  const labelEvery = Math.max(1, Math.ceil(rows.length / 8));
  const groupWidth = rows.length > 1 ? plotW / (rows.length - 1) : plotW;
  const barWidth = Math.max(4, Math.min(26, (groupWidth * 0.7) / keys.length));
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" style={{ display: 'block', width: '100%', height: 'auto' }}>
      {[0, 0.5, 1].map((part) => (
        <g key={part}>
          <line x1={left} x2={width - right} y1={top + plotH * (1 - part)} y2={top + plotH * (1 - part)} stroke="#eef1f5" />
          <text x={left - 8} y={top + plotH * (1 - part) + 4} textAnchor="end" fontSize="11" fill="#8b97a9">{num(Math.round(max * part))}</text>
        </g>
      ))}
      {kind === 'bar'
        ? rows.map((row, index) => keys.map((key, keyIndex) => {
          const value = row[key];
          const barX = x(index) - (barWidth * keys.length) / 2 + keyIndex * barWidth;
          return value > 0 ? (
            <rect key={`${index}-${key}`} x={barX + 1} y={y(value)} width={barWidth - 2} height={top + plotH - y(value)} rx="3" fill={colors[keyIndex]} />
          ) : null;
        }))
        : keys.map((key, keyIndex) => {
          const points = rows.map((row, index) => `${x(index)},${y(row[key])}`).join(' ');
          const first = keys.length === 1 && keyIndex === 0;
          return (
            <g key={key}>
              {first ? <polygon points={`${left},${top + plotH} ${points} ${rows.length ? x(rows.length - 1) : left},${top + plotH}`} fill="${colors[keyIndex]}14" /> : null}
              <polyline points={points} fill="none" stroke={colors[keyIndex]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
            </g>
          );
        })}
      {rows.map((row, index) => index % labelEvery === 0 ? (
        <text key={row.bucket} x={x(index)} y={height - 8} textAnchor="middle" fontSize="11" fill="#8b97a9">{row.bucket}</text>
      ) : null)}
    </svg>
  );
}

function Legend({ labels, colors }: { labels: string[]; colors: string[] }) {
  return (
    <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 4 }}>
      {labels.map((label, index) => (
        <span key={label} style={{ ...s.cardLabel, margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, background: colors[index] }} />
          {label}
        </span>
      ))}
    </div>
  );
}

function ModelTable({ rows }: { rows: ModelRow[] }) {
  const total = rows.reduce((sum, row) => sum + row.credits, 0);
  return (
    <table style={s.table}>
      <thead>
        <tr>
          <th style={s.th}>模型</th><th style={s.th}>请求</th><th style={s.th}>Tokens</th>
          <th style={s.th}>消耗积分</th><th style={{ ...s.th, width: 180 }}>占比</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.model}>
            <td style={s.td}>{row.model}</td>
            <td style={s.td}>{num(row.calls)}</td>
            <td style={s.td}>{num(row.tokens)}</td>
            <td style={s.td}>{credit(row.credits)}</td>
            <td style={s.td}>
              <div style={{ background: '#eef1f5', borderRadius: 999, height: 8, overflow: 'hidden' }}>
                <div style={{ width: `${total ? Math.max(2, (row.credits / total) * 100) : 0}%`, height: '100%', background: '#3064db', borderRadius: 999 }} />
              </div>
              <span style={{ ...s.cardLabel, margin: '2px 0 0' }}>{total ? Math.round((row.credits / total) * 100) : 0}%</span>
            </td>
          </tr>
        ))}
        {rows.length === 0 ? <tr><td style={{ ...s.td, color: '#8b97a9' }} colSpan={5}>所选时间内没有调用</td></tr> : null}
      </tbody>
    </table>
  );
}

const grid = { display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' } as const;
const tiles = { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', margin: '0 0 16px' } as const;
const tile = { border: '1px solid #e5eaf1', borderRadius: 12, background: '#fff', padding: '14px 16px', minWidth: 0 } as const;

/**
 * The overview and the dashboard share one layout: a time range, statistic tiles,
 * trend charts and tables. They differ in which figures lead.
 */
export function DashboardPage({ title, href, mode }: { title: string; href: string; mode: 'overview' | 'dashboard' }) {
  const { range, setRange, data, error } = useDashboard();
  const totals = data?.totals;
  const lead: Array<[string, string, string]> = mode === 'overview'
    ? [
        ['消耗积分', credit(totals?.credits ?? 0), `约 ${num((totals?.credits ?? 0) / 1000, 2)} 元上游费用`],
        ['请求次数', num(totals?.calls ?? 0), `活跃用户 ${num(totals?.users ?? 0)}`],
        ['Token 用量', num(totals?.tokens ?? 0), `输入 ${num(totals?.promptTokens ?? 0)} · 输出 ${num(totals?.completionTokens ?? 0)}`],
        ['今日登录', num(data?.today.logins ?? 0), `失败 ${data?.today.failedLogins ?? 0} 次`],
        ['注册用户', num(data?.today.registeredUsers ?? 0), '累计'],
      ]
    : [
        ['请求次数', num(totals?.calls ?? 0), `活跃用户 ${num(totals?.users ?? 0)}`],
        ['平均每次积分', credit(totals?.calls ? totals.credits / totals.calls : 0), '所选时间内的平均值'],
        ['输入 Token', num(totals?.promptTokens ?? 0), '随提示词发送'],
        ['输出 Token', num(totals?.completionTokens ?? 0), '模型生成'],
        ['消耗积分', credit(totals?.credits ?? 0), `约 ${num((totals?.credits ?? 0) / 1000, 2)} 元上游费用`],
      ];
  return (
    <AdminMain>
      <AdminHeader title={title} activeHref={href} />
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <div style={{ display: 'inline-flex', border: '1px solid #d5dde8', borderRadius: 8, overflow: 'hidden' }}>
          {RANGES.map(([value, label]) => (
            <button key={value} type="button" onClick={() => setRange(value)}
              style={{ border: 0, borderRight: '1px solid #d5dde8', padding: '5px 14px', fontSize: 13, cursor: 'pointer',
                background: range === value ? '#3064db' : '#fff', color: range === value ? '#fff' : '#44566d' }}>
              {label}
            </button>
          ))}
        </div>
        <span style={s.muted}>
          {data && !data.gateway.reachable ? '暂时连不上模型网关' : '1000 积分对应 1 元的上游模型费用'}
        </span>
      </div>
      {error ? <p style={s.err}>{error}</p> : null}
      <div style={tiles}>
        {lead.map(([label, value, hint]) => <StatCard key={label} label={label} value={value} hint={hint} />)}
      </div>
      <div style={grid}>
        <Panel title="消耗趋势" hint="积分"><TrendChart rows={data?.series ?? []} keys={['credits']} colors={['#3064db']} /><Legend labels={['积分']} colors={['#3064db']} /></Panel>
        <Panel title="请求趋势" hint="次数"><TrendChart rows={data?.series ?? []} keys={['calls']} colors={['#22a06b']} kind="bar" /><Legend labels={['请求']} colors={['#22a06b']} /></Panel>
        <Panel title="Token 用量趋势"><TrendChart rows={data?.series ?? []} keys={['tokens']} colors={['#e08a1e']} /><Legend labels={['Tokens']} colors={['#e08a1e']} /></Panel>
        <Panel title="模型消耗分布" hint="按积分"><ModelTable rows={data?.models ?? []} /></Panel>
        <Panel title="用量最多的用户" hint="所选时间内">
          <table style={s.table}>
            <thead><tr><th style={s.th}>用户</th><th style={s.th}>积分</th></tr></thead>
            <tbody>
              {(data?.topUsers ?? []).map((row) => (
                <tr key={row.username}><td style={s.td}>{row.username}</td><td style={s.td}>{credit(row.credits)}</td></tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title="最近的登录记录">
          <table style={s.table}>
            <thead><tr><th style={s.th}>时间</th><th style={s.th}>用户</th><th style={s.th}>事件</th><th style={s.th}>结果</th></tr></thead>
            <tbody>
              {(data?.recentLogins ?? []).map((row) => (
                <tr key={`${row.createdAt}-${row.username}`}>
                  <td style={{ ...s.td, whiteSpace: 'nowrap' }}>{new Date(row.createdAt).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })}</td>
                  <td style={s.td}>{row.username}</td>
                  <td style={s.td}>{EVENT[row.event] ?? row.event}</td>
                  <td style={{ ...s.td, color: row.success ? '#15803d' : '#b91c1c' }}>{row.success ? '成功' : '失败'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>
    </AdminMain>
  );
}

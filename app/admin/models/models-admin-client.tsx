'use client';

import { AdminHeader, AdminMain } from '../_components/admin-shell';

export type GatewayStatus = {
  reachable: boolean;
  /** False once the gateway runs but nobody has created its administrator account yet. */
  setup: boolean | null;
};

function statusText(status: GatewayStatus) {
  if (!status.reachable) return '暂时连不上模型网关。';
  if (status.setup === false) return '模型网关已启动，还没有创建管理员账号。';
  return '模型网关运行中。';
}

/** The new-api console. It keeps its own login and its own address. */
export function ModelsAdminClient({ consoleUrl, embed, status }: { consoleUrl: string; embed: boolean; status: GatewayStatus }) {
  return (
    <AdminMain style={{ maxWidth: 'none' }}>
      <AdminHeader title="模型管理" activeHref="/admin/models" />
      <p style={hint}>
        {statusText(status)}
        {' '}
        <a href={consoleUrl} target="_blank" rel="noreferrer" style={link}>在新窗口打开控制台</a>
      </p>
      {embed ? (
        <iframe src={consoleUrl} title="模型网关控制台" style={frame} />
      ) : (
        <div style={panel}>
          <p style={{ ...hint, margin: 0 }}>
            Eva 通过 HTTPS 访问，浏览器不允许在页面内显示 HTTP 的控制台。
            请在新窗口中打开，或为控制台配置 HTTPS 地址后写入 AI_GATEWAY_CONSOLE_URL，之后会改为在页面内显示。
          </p>
          <a href={consoleUrl} target="_blank" rel="noreferrer" style={button}>打开网关控制台</a>
        </div>
      )}
    </AdminMain>
  );
}

const hint = { margin: '0 0 8px', fontSize: 12, color: '#6b7a8d' } as const;
const link = { color: '#1f4fad' } as const;
const panel = {
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16,
  border: '1px solid #e5eaf1', borderRadius: 12, background: '#fff', padding: '20px 16px',
} as const;
const button = {
  display: 'inline-block', borderRadius: 8, background: '#3064db', color: '#fff',
  padding: '8px 14px', fontSize: 13, fontWeight: 600, textDecoration: 'none',
} as const;
const frame = {
  display: 'block', width: '100%', height: 'calc(100vh - 190px)', minHeight: 560,
  border: '1px solid #e5eaf1', borderRadius: 12, background: '#fff',
} as const;

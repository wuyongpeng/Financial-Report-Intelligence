'use client';

import { AdminHeader, AdminMain } from '../_components/admin-shell';

/** The new-api console embedded as is. It keeps its own login and its own address. */
export function ModelsAdminClient({ consoleUrl }: { consoleUrl: string }) {
  return (
    <AdminMain style={{ maxWidth: 'none' }}>
      <AdminHeader title="模型管理" activeHref="/admin/models" />
      <p style={hint}>
        模型网关控制台，使用网关自己的管理员账号登录。
        {' '}
        <a href={consoleUrl} target="_blank" rel="noreferrer" style={link}>在新窗口打开</a>
      </p>
      <iframe src={consoleUrl} title="模型网关控制台" style={frame} />
    </AdminMain>
  );
}

const hint = { margin: '0 0 8px', fontSize: 12, color: '#6b7a8d' } as const;
const link = { color: '#1f4fad' } as const;
const frame = {
  display: 'block', width: '100%', height: 'calc(100vh - 190px)', minHeight: 560,
  border: '1px solid #e5eaf1', borderRadius: 12, background: '#fff',
} as const;

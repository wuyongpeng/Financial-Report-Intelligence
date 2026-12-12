import { checkinBonusCredits, registrationOpen } from '@/lib/app-account';
import { readGatewayModels } from '@/lib/ai-gateway';
import { AdminHeader, AdminMain, adminStyles as s } from '../_components/admin-shell';

export const dynamic = 'force-dynamic';

export default async function AdminSystemPage() {
  const gateway = await readGatewayModels();
  const github = Boolean(process.env.GITHUB_OAUTH_CLIENT_ID && process.env.GITHUB_OAUTH_CLIENT_SECRET);
  const database = process.env.DATABASE_URL?.startsWith('postgres') ? 'PostgreSQL' : '未配置';
  const rows: Array<[string, string]> = [
    ['模型网关', gateway.reachable ? (gateway.authorized ? '运行中' : '运行中，内部密钥未被接受') : '连不上'],
    ['可用模型数', String(gateway.models.length)],
    ['新用户注册', registrationOpen() ? '开放' : '已关闭'],
    ['GitHub 登录', github ? '已启用' : '未配置'],
    ['签到奖励', `每天 ${checkinBonusCredits()} 积分`],
    ['业务数据库', database],
    ['应用进程运行时长', `${Math.max(1, Math.round(process.uptime() / 60))} 分钟`],
  ];
  return (
    <AdminMain>
      <AdminHeader title="系统信息" activeHref="/admin/system" />
      <div style={s.tableWrap}>
        <table style={s.table}>
          <tbody>
            {rows.map(([name, value]) => (
              <tr key={name}>
                <td style={{ ...s.td, width: 220, color: '#5b6d86' }}>{name}</td>
                <td style={s.td}>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminMain>
  );
}

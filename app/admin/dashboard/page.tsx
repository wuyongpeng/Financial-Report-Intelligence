import { DashboardPage } from '../_components/dashboard-page';

export const dynamic = 'force-dynamic';

export default function AdminDashboardPage() {
  return <DashboardPage title="数据看板" href="/admin/dashboard" mode="dashboard" />;
}

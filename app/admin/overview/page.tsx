import { DashboardPage } from '../_components/dashboard-page';

export const dynamic = 'force-dynamic';

export default function AdminOverviewPage() {
  return <DashboardPage title="概览" href="/admin/overview" mode="overview" />;
}

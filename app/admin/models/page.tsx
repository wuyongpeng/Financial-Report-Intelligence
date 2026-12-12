import { ModelsAdminClient } from './models-admin-client';

export const dynamic = 'force-dynamic';

export default function AdminModelsPage() {
  // The client reads /api/admin/models, which merges the gateway's model list with prices.
  return <ModelsAdminClient />;
}

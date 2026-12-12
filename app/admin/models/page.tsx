import { headers } from 'next/headers';
import { ModelsAdminClient } from './models-admin-client';

export const dynamic = 'force-dynamic';

/** Port the ai-gateway console is published on when AI_GATEWAY_CONSOLE_URL is not set. */
export const CONSOLE_PORT = '8888';

function validConsoleUrl(value: string | undefined) {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export default async function AdminModelsPage() {
  const configured = validConsoleUrl(process.env.AI_GATEWAY_CONSOLE_URL);
  const requestHeaders = await headers();
  // The console is a separate site on its own port, so default to the hostname Eva was opened with.
  const hostname = requestHeaders.get('host')?.split(':')[0] ?? 'localhost';
  return <ModelsAdminClient consoleUrl={configured ?? `http://${hostname}:${CONSOLE_PORT}`} />;
}

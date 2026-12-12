import { headers } from 'next/headers';
import { ModelsAdminClient, type GatewayStatus } from './models-admin-client';

export const dynamic = 'force-dynamic';

/** Port the ai-gateway console is published on when AI_GATEWAY_CONSOLE_URL is not set. */
const CONSOLE_PORT = '8888';
/** Reachable from app on the compose network, whatever the public console address is. */
const GATEWAY_STATUS_URL = process.env.AI_GATEWAY_STATUS_URL ?? 'http://ai-gateway:3000/api/status';

function validConsoleUrl(value: string | undefined) {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

async function gatewayStatus(): Promise<GatewayStatus> {
  try {
    const response = await fetch(GATEWAY_STATUS_URL, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
    if (!response.ok) return { reachable: false, setup: null };
    const body = await response.json() as { success?: boolean; data?: { setup?: unknown } };
    return {
      reachable: body.success === true,
      setup: typeof body.data?.setup === 'boolean' ? body.data.setup : null,
    };
  } catch {
    return { reachable: false, setup: null };
  }
}

export default async function AdminModelsPage() {
  const requestHeaders = await headers();
  // The console is a separate site on its own port, so default to the hostname Eva was opened with.
  const hostname = requestHeaders.get('host')?.split(':')[0] ?? 'localhost';
  const consoleUrl = validConsoleUrl(process.env.AI_GATEWAY_CONSOLE_URL) ?? `http://${hostname}:${CONSOLE_PORT}`;
  // Browsers block an HTTP page inside an HTTPS one, so an HTTP console can only open in a new tab.
  const embed = consoleUrl.startsWith('https://') || requestHeaders.get('x-forwarded-proto') !== 'https';
  return (
    <ModelsAdminClient
      consoleUrl={consoleUrl}
      embed={embed}
      status={await gatewayStatus()}
    />
  );
}

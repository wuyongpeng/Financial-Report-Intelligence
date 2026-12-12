/** Models Eva's gateway can serve. The gateway is only reachable from Eva's backend. */
export async function readGatewayModels() {
  const base = process.env.AI_GATEWAY_URL ?? 'http://ai-gateway:3000';
  const request = { cache: 'no-store', signal: AbortSignal.timeout(3000) } as const;
  try {
    const [health, models] = await Promise.all([
      fetch(`${base}/healthz`, request),
      fetch(`${base}/v1/models`, { ...request, headers: { authorization: `Bearer ${process.env.EVA_GATEWAY_KEY ?? ''}` } }),
    ]);
    const list = models.ok ? ((await models.json()) as { data?: Array<{ id: string }> }).data ?? [] : [];
    return { reachable: health.ok, authorized: models.ok, models: list.map((item) => item.id) };
  } catch {
    return { reachable: false, authorized: false, models: [] as string[] };
  }
}

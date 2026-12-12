import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

test('global listen and detail barge-in both end speech from waveform silence', () => {
  const provider = readFileSync('components/voice-session-provider.tsx', 'utf8');
  const detail = readFileSync('app/company-detail.tsx', 'utf8');
  assert.ok(provider.includes("createSilenceEndpoint"));
  assert.ok(detail.includes("createSilenceEndpoint"));
  assert.ok(provider.includes("onSpeechResume"));
  assert.ok(detail.includes("armBargeSend"));
  // Old transcript-stability endpoint must not remain the send trigger.
  assert.ok(!provider.includes("VOICE_ENDPOINT_MS"));
  assert.ok(!detail.includes("VOICE_ENDPOINT_MS"));
  assert.ok(!detail.includes("scheduleEndpoint"));
  assert.ok(!provider.includes("ev.text !== prev || voiceEndpointTimerRef.current == null"));
});

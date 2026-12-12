import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { clipSpokenAnswer, SPOKEN_ANSWER_MAX_CHARS } from '../lib/answer';
import { admitVoiceConnection, clipVoiceTtsText } from '../lib/voice/ws-proxy.mjs';

test('spoken answers are clipped to 200 characters at a sentence boundary', () => {
  assert.equal(SPOKEN_ANSWER_MAX_CHARS, 200);
  const short = '营收约907亿元，同比增1.5%。';
  assert.equal(clipSpokenAnswer(short), short);
  const sentence = '这是一句完整结论。';
  const long = sentence.repeat(30);
  const clipped = clipSpokenAnswer(long);
  assert.ok(Array.from(clipped).length <= 200);
  assert.ok(clipped.endsWith('。'));
  const noStop = '字'.repeat(260);
  assert.equal(Array.from(clipSpokenAnswer(noStop)).length, 200);
});

test('non-admin TTS text is capped per connection, admin is not', () => {
  const first = clipVoiceTtsText('字'.repeat(40), 0, false);
  assert.equal(Array.from(first.text).length, 40);
  const overflow = clipVoiceTtsText('字'.repeat(900), first.used, false);
  assert.equal(Array.from(overflow.text).length, 860);
  const admin = clipVoiceTtsText('字'.repeat(1200), 0, true);
  assert.equal(Array.from(admin.text).length, 1200);
});

test('registered users get one TTS connection at a time; admin is unlimited', async () => {
  const user = { allowed: true, admin: false, username: 'limit-user' };
  const first = await admitVoiceConnection(user, 'tts');
  assert.equal(first.ok, true);
  const second = await admitVoiceConnection(user, 'tts');
  assert.equal(second.ok, false);
  first.release?.();
  const third = await admitVoiceConnection(user, 'tts');
  assert.equal(third.ok, true);
  third.release?.();

  const admin = { allowed: true, admin: true, username: '' };
  const a = await admitVoiceConnection(admin, 'tts');
  const b = await admitVoiceConnection(admin, 'tts');
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
});

test('follow-up and home prompt generation skip the credit check and are still charged by use', () => {
  for (const file of ['app/api/chat/followups/route.ts', 'app/api/home/prompts/route.ts']) {
    const source = readFileSync(file, 'utf8');
    assert.match(source, /authorizeProductAsk\(request, \{ enforceLimit: false \}\)/);
  }
  const assistant = readFileSync('app/api/assistant/turn/route.ts', 'utf8');
  assert.match(assistant, /authorizeProductAsk\(request\)/);
  assert.match(readFileSync('lib/app-account.ts', 'utf8'), /meteredSystemProviders\(creditMeterFor\(key, username\), username\)/);
  assert.match(assistant, /result\.kind === 'conversation'/);
});

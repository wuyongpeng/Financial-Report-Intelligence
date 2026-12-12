import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSilenceEndpoint,
  VOICE_SILENCE_LEVEL,
  VOICE_SPEECH_LEVEL,
} from '../lib/voice/silence-endpoint';
import { VOICE_ENDPOINT_MS, VOICE_SEND_COUNTDOWN_MS } from '../lib/voice/timing';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('silence endpoint waits for speech then flat waveform before firing', async () => {
  let mic = 0;
  let tts = 0;
  let silences = 0;
  let resumes = 0;
  const ep = createSilenceEndpoint({
    silenceMs: 80,
    pollMs: 20,
    getLevels: () => ({ mic, tts }),
    onSilence: () => { silences += 1; },
    onSpeechResume: () => { resumes += 1; },
  });
  ep.start();
  ep.setHasTranscript(true);
  await delay(120);
  assert.equal(silences, 0, 'no speech yet');
  mic = VOICE_SPEECH_LEVEL + 0.1;
  await delay(50);
  mic = 0;
  await delay(40);
  assert.equal(silences, 0, 'silence window not finished');
  await delay(80);
  assert.equal(silences, 1);
  ep.reset();
  assert.equal(resumes, 0);
});

test('silence endpoint ignores flat waveform until transcript exists', async () => {
  let mic = VOICE_SPEECH_LEVEL + 0.2;
  let silences = 0;
  const ep = createSilenceEndpoint({
    silenceMs: 60,
    pollMs: 15,
    getLevels: () => ({ mic, tts: 0 }),
    onSilence: () => { silences += 1; },
  });
  ep.start();
  await delay(40);
  mic = 0;
  await delay(100);
  assert.equal(silences, 0);
  ep.setHasTranscript(true);
  await delay(100);
  assert.equal(silences, 1);
  ep.reset();
});

test('speech during silence notification resumes and can fire again', async () => {
  let mic = VOICE_SPEECH_LEVEL + 0.2;
  let silences = 0;
  let resumes = 0;
  const ep = createSilenceEndpoint({
    silenceMs: 50,
    pollMs: 15,
    getLevels: () => ({ mic, tts: 0 }),
    onSilence: () => { silences += 1; },
    onSpeechResume: () => { resumes += 1; },
  });
  ep.start();
  ep.setHasTranscript(true);
  await delay(30);
  mic = VOICE_SILENCE_LEVEL;
  await delay(80);
  assert.equal(silences, 1);
  mic = VOICE_SPEECH_LEVEL + 0.15;
  await delay(40);
  assert.equal(resumes, 1);
  mic = 0;
  await delay(80);
  assert.equal(silences, 2);
  ep.reset();
});

test('echo-aware mode ignores mic that only tracks TTS playback', async () => {
  let mic = 0.2;
  let tts = 0.18;
  let silences = 0;
  const ep = createSilenceEndpoint({
    silenceMs: 50,
    pollMs: 15,
    echoAware: true,
    getLevels: () => ({ mic, tts }),
    onSilence: () => { silences += 1; },
  });
  ep.start();
  ep.setHasTranscript(true);
  await delay(40);
  // Mic follows TTS → not real speech, so silence must not arm from "speech".
  tts = 0;
  mic = 0;
  await delay(100);
  assert.equal(silences, 0);
  mic = VOICE_SPEECH_LEVEL + 0.2;
  tts = 0;
  await delay(40);
  mic = 0;
  await delay(80);
  assert.equal(silences, 1);
  ep.reset();
});

test('timing constants stay near prior UX', () => {
  assert.equal(VOICE_ENDPOINT_MS, 1600);
  assert.equal(VOICE_SEND_COUNTDOWN_MS, 1000);
  assert.ok(VOICE_SPEECH_LEVEL > VOICE_SILENCE_LEVEL);
});

test('barge markSpeechStarted with flat mic and transcript still arms', async () => {
  let mic = 0;
  let silences = 0;
  const ep = createSilenceEndpoint({
    silenceMs: 50,
    pollMs: 15,
    getLevels: () => ({ mic, tts: 0 }),
    onSilence: () => { silences += 1; },
  });
  ep.start();
  // Mic already flat at takeover; explicit speech mark + transcript.
  ep.markSpeechStarted();
  ep.setHasTranscript(true);
  await delay(90);
  assert.equal(silences, 1);
  ep.reset();
});

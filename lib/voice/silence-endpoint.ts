/** End-of-speech from mic waveform silence after the user has started talking. */
import { getVoiceLevels } from './client-level';
import { VOICE_ENDPOINT_MS } from './timing';

/** Mic display level (0..1) that counts as speech / waveform movement. */
export const VOICE_SPEECH_LEVEL = 0.06;
/** Below this after speech → treat as flat waveform (hysteresis under speech). */
export const VOICE_SILENCE_LEVEL = 0.03;
export const VOICE_LEVEL_POLL_MS = 50;
/**
 * When TTS telemetry is active, mic must clear this margin above the TTS level
 * before it counts as user speech (playback echo on the mic).
 */
export const VOICE_ECHO_MARGIN = 0.05;

export type SilenceEndpointOptions = {
  onSilence: () => void;
  /** Waveform moved again after a silence notification (cancel armed send). */
  onSpeechResume?: () => void;
  silenceMs?: number;
  speechLevel?: number;
  silenceLevel?: number;
  pollMs?: number;
  /** Subtract TTS bleed so loudspeaker echo does not look like ongoing speech. */
  echoAware?: boolean;
  getLevels?: () => { mic: number; tts: number };
  now?: () => number;
};

export type SilenceEndpoint = {
  setHasTranscript: (has: boolean) => void;
  /** Barge-in takeover (or equivalent) when speech already happened. */
  markSpeechStarted: () => void;
  start: () => void;
  stop: () => void;
  reset: () => void;
};

function effectiveMic(
  mic: number,
  tts: number,
  echoAware: boolean,
  speechLevel: number,
): number {
  if (!echoAware || !(tts > 0)) return mic;
  // Echo: only credit mic energy clearly above playback.
  if (mic < speechLevel || mic < tts + VOICE_ECHO_MARGIN) return 0;
  return mic;
}

/**
 * Poll mic (and optional TTS) levels. After speech has been heard, sustained
 * silence with a non-empty transcript fires onSilence once; new movement calls
 * onSpeechResume so a send countdown can cancel.
 */
export function createSilenceEndpoint(opts: SilenceEndpointOptions): SilenceEndpoint {
  const silenceMs = opts.silenceMs ?? VOICE_ENDPOINT_MS;
  const speechLevel = opts.speechLevel ?? VOICE_SPEECH_LEVEL;
  const silenceLevel = opts.silenceLevel ?? VOICE_SILENCE_LEVEL;
  const pollMs = opts.pollMs ?? VOICE_LEVEL_POLL_MS;
  const echoAware = Boolean(opts.echoAware);
  const getLevels = opts.getLevels ?? getVoiceLevels;
  const now = opts.now ?? (() => Date.now());

  let hasTranscript = false;
  let speechStarted = false;
  let silenceNotified = false;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let silenceSince: number | null = null;

  const clearSilenceTimer = () => {
    if (silenceTimer != null) {
      clearTimeout(silenceTimer);
      silenceTimer = undefined;
    }
    silenceSince = null;
  };

  const evaluate = () => {
    const levels = getLevels();
    const mic = effectiveMic(levels.mic, levels.tts, echoAware, speechLevel);
    const moving = mic >= speechLevel;
    const flat = mic <= silenceLevel;

    if (moving) {
      const wasNotified = silenceNotified;
      speechStarted = true;
      silenceNotified = false;
      clearSilenceTimer();
      if (wasNotified) opts.onSpeechResume?.();
      return;
    }

    if (!speechStarted || !flat) {
      // Mid band or not started — do not advance silence.
      if (!flat) clearSilenceTimer();
      return;
    }

    if (!hasTranscript || silenceNotified) return;

    if (silenceTimer == null) {
      silenceSince = now();
      silenceTimer = setTimeout(() => {
        silenceTimer = undefined;
        if (!speechStarted || !hasTranscript || silenceNotified) return;
        const levelsNow = getLevels();
        const micNow = effectiveMic(levelsNow.mic, levelsNow.tts, echoAware, speechLevel);
        if (micNow > silenceLevel) return;
        silenceNotified = true;
        silenceSince = null;
        opts.onSilence();
      }, silenceMs);
    }
  };

  return {
    setHasTranscript(has: boolean) {
      hasTranscript = Boolean(has);
      if (pollTimer != null) evaluate();
    },
    markSpeechStarted() {
      speechStarted = true;
      if (pollTimer != null) evaluate();
    },
    start() {
      if (pollTimer != null) return;
      pollTimer = setInterval(evaluate, pollMs);
      evaluate();
    },
    stop() {
      if (pollTimer != null) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
      clearSilenceTimer();
    },
    reset() {
      this.stop();
      hasTranscript = false;
      speechStarted = false;
      silenceNotified = false;
    },
  };
}

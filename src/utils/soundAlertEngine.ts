// Synthesized Web Audio Alert Engine (محرك التنبيهات الصوتية الفورية بدون ملفات خارجية)
// Generates distinct, pleasant, non-intrusive tones for trades, profits, trailing stops, and whale alerts.

export type SoundAlertKind =
  | 'trade_entry'
  | 'profit_tp'
  | 'trailing_sl'
  | 'warning_veto'
  | 'whale_alert';

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  try {
    return new Ctx();
  } catch {
    return null;
  }
}

function scheduleTone(
  ctx: AudioContext,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  type: OscillatorType,
  volume: number
) {
  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.linearRampToValueAtTime(volume, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationSec + 0.02);
}

export function playSmartAlertSound(kind: SoundAlertKind, enabled: boolean = true): boolean {
  if (!enabled) return false;
  const ctx = getAudioContext();
  if (!ctx) return false;

  try {
    switch (kind) {
      case 'trade_entry':
        // Crisp ascending major fifth chime
        scheduleTone(ctx, 523.25, 0, 0.16, 'triangle', 0.16);
        scheduleTone(ctx, 783.99, 0.12, 0.24, 'triangle', 0.18);
        break;
      case 'profit_tp':
        // Uplifting 3-note major arpeggio
        scheduleTone(ctx, 587.33, 0, 0.14, 'sine', 0.16);
        scheduleTone(ctx, 739.99, 0.1, 0.14, 'sine', 0.17);
        scheduleTone(ctx, 880.0, 0.2, 0.28, 'sine', 0.18);
        break;
      case 'trailing_sl':
        // Subtle lock-in double click
        scheduleTone(ctx, 659.25, 0, 0.09, 'sine', 0.12);
        scheduleTone(ctx, 659.25, 0.11, 0.11, 'sine', 0.14);
        break;
      case 'warning_veto':
        // Low descending warning pulse
        scheduleTone(ctx, 392.0, 0, 0.18, 'sawtooth', 0.08);
        scheduleTone(ctx, 311.13, 0.16, 0.24, 'sawtooth', 0.08);
        break;
      case 'whale_alert':
        // Deep resonant sonar ping
        scheduleTone(ctx, 440.0, 0, 0.22, 'sine', 0.18);
        scheduleTone(ctx, 660.0, 0.18, 0.34, 'triangle', 0.15);
        break;
    }
    setTimeout(() => {
      try {
        ctx.close();
      } catch {
        // ignore close errors
      }
    }, 850);
    return true;
  } catch {
    return false;
  }
}

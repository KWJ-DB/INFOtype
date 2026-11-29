const NO_SOUND = true;
let audioContext: AudioContext | null = null;

/** Create/resume the audio context from a real button press to satisfy browser autoplay rules. */
export async function unlockScanSound() {
  try {
    const Context = window.AudioContext;
    if (!Context) return;
    audioContext ??= new Context();
    if (audioContext.state === 'suspended') await audioContext.resume();
  } catch {
    // Visual scan confirmation remains available when audio is unavailable.
  }
}

/** A short two-note confirmation chime, played on the station that decodes the barcode. */
export function playScanSound() {
  // no sounds anywhere (the phone's own notifications are enough)
  if (NO_SOUND) return;
  try {
    const Context = window.AudioContext;
    if (!Context) return;
    audioContext ??= new Context();
    const ctx = audioContext;
    if (ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.16, now + 0.012);
    master.gain.setValueAtTime(0.16, now + 0.09);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    master.connect(ctx.destination);

    for (const [offset, frequency] of [[0, 880], [0.095, 1174.66]] as const) {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(frequency, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(1, now + offset + 0.008);
      gain.gain.setValueAtTime(1, now + offset + 0.055);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.085);
      oscillator.connect(gain);
      gain.connect(master);
      oscillator.start(now + offset);
      oscillator.stop(now + offset + 0.09);
    }
    window.setTimeout(() => master.disconnect(), 260);
  } catch {
    // A device without audio output should still complete the scan.
  }
}

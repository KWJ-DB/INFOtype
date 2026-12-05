import { useEffect, useState } from 'react';

/**
 * 소음 around the kiosk: the microphone's level, read twice a second, shown as an approximate dB (an iPad microphone is
 * not a sound meter, so it is a guide, not a measurement). Nothing is recorded or sent anywhere.
 */
export function useNoise(on = true) {
  const [db, setDb] = useState<number | null>(null);
  useEffect(() => {
    if (!on || !navigator.mediaDevices?.getUserMedia) return;
    let stop = false, timer = 0, stream: MediaStream | null = null, ctx: AudioContext | null = null;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
        if (stop) { stream.getTracks().forEach((t) => t.stop()); return; }
        ctx = new AudioContext();
        const src = ctx.createMediaStreamSource(stream);
        const an = ctx.createAnalyser();
        an.fftSize = 2048;
        src.connect(an);
        const buf = new Float32Array(an.fftSize);
        let smooth = 0;
        const read = () => {
          an.getFloatTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
          const rms = Math.sqrt(sum / buf.length);
          const v = Math.max(25, Math.min(100, 20 * Math.log10(Math.max(rms, 1e-6)) + 94));
          smooth = smooth ? smooth * 0.7 + v * 0.3 : v;
          setDb(Math.round(smooth));
        };
        timer = window.setInterval(read, 500);
      } catch { setDb(null); }
    })();
    return () => { stop = true; window.clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); void ctx?.close().catch(() => undefined); };
  }, [on]);
  return db;
}

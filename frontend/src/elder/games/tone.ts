/** Тихий тон при подсветке плитки (ТЗ 8.4.1). Без AudioContext (старый браузер, тесты) — тишина. */
let context: AudioContext | null = null;

export function playTone(index: number): void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    context ??= new Ctor();
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.frequency.value = 392 + index * 40;
    gain.gain.value = 0.04;
    osc.connect(gain).connect(context.destination);
    osc.start();
    osc.stop(context.currentTime + 0.25);
  } catch {
    // звук не обязателен
  }
}

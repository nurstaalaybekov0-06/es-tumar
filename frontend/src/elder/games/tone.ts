/** Тихий тон при подсветке плитки (ТЗ 8.4.1). Без AudioContext (старый браузер, тесты) — тишина. */
let context: AudioContext | null = null;

/** На мобильных AudioContext нужно запустить прямо из обработчика нажатия. */
export function unlockTone(): void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    context ??= new Ctor();
    if (context.state === "suspended") void context.resume().catch(() => undefined);
  } catch {
    // Нет доступного аудиовыхода.
  }
}

export function playTone(index: number): (() => void) | undefined {
  if (context?.state !== "running") return undefined;
  try {
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.frequency.value = 392 + index * 40;
    gain.gain.value = 0.04;
    osc.connect(gain).connect(context.destination);
    let ended = false;
    osc.onended = () => {
      ended = true;
      osc.disconnect();
      gain.disconnect();
    };
    osc.start();
    osc.stop(context.currentTime + 0.25);
    return () => {
      if (!ended) osc.stop();
    };
  } catch {
    return undefined;
  }
}

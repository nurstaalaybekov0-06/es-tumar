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

/** Громкий прерывистый сигнал тревоги (ТЗ 8.9.3). Возвращает «выключить». */
export function playAlarm({ frequency, gain: volume, beepMs, pauseMs }: { frequency: number; gain: number; beepMs: number; pauseMs: number }): () => void {
  if (context?.state !== "running") return () => undefined;
  const ctx = context;
  let stopped = false;
  let current: OscillatorNode | null = null;
  let timer: number | undefined;
  const beep = () => {
    if (stopped) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.value = frequency;
      gain.gain.value = volume;
      osc.connect(gain).connect(ctx.destination);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
        if (current === osc) current = null;
      };
      current = osc;
      osc.start();
      osc.stop(ctx.currentTime + beepMs / 1000);
    } catch {
      return;
    }
    timer = window.setTimeout(beep, beepMs + pauseMs);
  };
  beep();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    try {
      current?.stop();
    } catch {
      // уже остановлен
    }
  };
}

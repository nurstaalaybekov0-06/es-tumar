/** Подключение детектора к датчику телефона (ТЗ 8.9.3). Без React — чтобы покрыть тестами. */
import type { Schemas } from "@/api/client";

import { FALL_CONFIG } from "./fallConfig";
import { createFallDetector, type FallEvent } from "./fallDetector";

export type FallSensor = NonNullable<Schemas["HeartbeatIn"]["fall_sensor"]>;

/** Разрешение на датчики на iPhone уже давали — его можно молча обновить первым касанием. */
export const MOTION_GRANTED_KEY = "es.motionGranted";

export type MotionApi = { requestPermission?: () => Promise<"granted" | "denied"> };

export interface FallDetectionDeps {
  target: Pick<Window, "addEventListener" | "removeEventListener" | "setTimeout" | "clearTimeout">;
  /** `DeviceMotionEvent` или `undefined`, если браузер его не знает. */
  motion: MotionApi | undefined;
  wasGranted: () => boolean;
  onFall: (event: FallEvent) => void;
  onSensor: (status: FallSensor) => void;
}

interface MotionLike {
  accelerationIncludingGravity: { x: number | null; y: number | null; z: number | null } | null;
  timeStamp: number;
}

export function startFallDetection(deps: FallDetectionDeps): () => void {
  if (!deps.motion) {
    deps.onSensor("unavailable");
    return () => undefined;
  }
  const motion = deps.motion;
  const detector = createFallDetector();
  let reported: FallSensor | null = null;
  const report = (status: FallSensor) => {
    if (status === reported) return;
    reported = status;
    deps.onSensor(status);
  };

  const onMotion = (raw: Event) => {
    const { accelerationIncludingGravity: a, timeStamp } = raw as unknown as MotionLike;
    if (!a || a.x === null || a.y === null || a.z === null) return;
    report("available");
    const event = detector.push({ t: timeStamp, ax: a.x, ay: a.y, az: a.z });
    if (event) deps.onFall(event);
  };
  deps.target.addEventListener("devicemotion", onMotion);

  // iPhone: разрешение — только по касанию. Если его уже давали, обновляем молча первым касанием.
  const needsPermission = typeof motion.requestPermission === "function";
  const onTap = () => {
    deps.target.removeEventListener("click", onTap, true);
    void motion.requestPermission?.().catch(() => "denied");
  };
  if (needsPermission && deps.wasGranted()) deps.target.addEventListener("click", onTap, true);

  const probe = deps.target.setTimeout(() => {
    if (reported === null) report(needsPermission ? "no_permission" : "unavailable");
  }, FALL_CONFIG.sensorProbeMs);

  return () => {
    deps.target.clearTimeout(probe);
    deps.target.removeEventListener("devicemotion", onMotion);
    deps.target.removeEventListener("click", onTap, true);
  };
}

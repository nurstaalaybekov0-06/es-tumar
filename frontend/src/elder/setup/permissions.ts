import { MOTION_GRANTED_KEY } from "@/features/safety/motionSensor";

/** Разрешения телефона для `/app/setup` (ТЗ 4.3): узнать статус и попросить (только по нажатию). */
export type PermissionKey = "notifications" | "geolocation" | "motion" | "camera" | "microphone";
export type PermissionStatus = "granted" | "denied" | "prompt" | "unsupported" | "failed";

export const PERMISSIONS: readonly PermissionKey[] = ["notifications", "geolocation", "motion", "camera", "microphone"];

type MotionWithPermission = typeof DeviceMotionEvent & { requestPermission?: () => Promise<"granted" | "denied"> };
let motionGranted = false;

/** Детектор падения молча обновит разрешение первым касанием в следующий раз (ТЗ 8.9.3, 14.2). */
function rememberMotionGranted() {
  try {
    localStorage.setItem(MOTION_GRANTED_KEY, "1");
  } catch {
    // приватный режим
  }
}

function motionApi(): MotionWithPermission | null {
  return typeof DeviceMotionEvent === "undefined" ? null : (DeviceMotionEvent as MotionWithPermission);
}

async function queryPermission(name: string): Promise<PermissionStatus> {
  try {
    const result = await navigator.permissions.query({ name } as PermissionDescriptor);
    return result.state === "granted" ? "granted" : result.state === "denied" ? "denied" : "prompt";
  } catch {
    return "prompt"; // браузер не умеет спрашивать статус — узнаем по нажатию
  }
}

export async function permissionStatus(key: PermissionKey): Promise<PermissionStatus> {
  switch (key) {
    case "notifications":
      if (typeof Notification === "undefined" || typeof Notification.requestPermission !== "function") return "unsupported";
      return Notification.permission === "default" ? "prompt" : Notification.permission;
    case "geolocation":
      return navigator.geolocation ? queryPermission("geolocation") : "unsupported";
    case "motion": {
      const motion = motionApi();
      if (!motion) return "unsupported";
      // iOS спрашивает разрешение только по нажатию; остальные телефоны дают датчики сразу.
      return typeof motion.requestPermission === "function" && !motionGranted ? "prompt" : "granted";
    }
    case "camera":
    case "microphone":
      return typeof navigator.mediaDevices?.getUserMedia === "function" ? queryPermission(key) : "unsupported";
  }
}

async function media(constraints: MediaStreamConstraints): Promise<PermissionStatus> {
  if (typeof navigator.mediaDevices?.getUserMedia !== "function") return "unsupported";
  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    for (const track of stream.getTracks()) track.stop();
    return "granted";
  } catch (error) {
    if (error instanceof DOMException) {
      if (error.name === "NotAllowedError" || error.name === "SecurityError") return "denied";
      if (error.name === "NotFoundError") return "unsupported";
    }
    return "failed";
  }
}

/** Вызывать только из обработчика нажатия: иначе iOS откажет без вопроса. */
export async function requestPermission(key: PermissionKey): Promise<PermissionStatus> {
  switch (key) {
    case "notifications": {
      if (typeof Notification === "undefined" || typeof Notification.requestPermission !== "function") return "unsupported";
      try {
        const result = await Notification.requestPermission();
        return result === "default" ? "prompt" : result;
      } catch {
        return "failed";
      }
    }
    case "geolocation": {
      const geolocation = navigator.geolocation;
      if (!geolocation) return "unsupported";
      return new Promise((resolve) => {
        try {
          geolocation.getCurrentPosition(
            () => resolve("granted"),
            (error) => resolve(error.code === error.PERMISSION_DENIED ? "denied" : "failed"),
            { timeout: 15000 },
          );
        } catch {
          resolve("failed");
        }
      });
    }
    case "motion": {
      const motion = motionApi();
      if (!motion) return "unsupported";
      if (typeof motion.requestPermission !== "function") return "granted";
      try {
        motionGranted = (await motion.requestPermission()) === "granted";
        if (motionGranted) rememberMotionGranted();
        return motionGranted ? "granted" : "denied";
      } catch {
        return "failed";
      }
    }
    case "camera":
      return media({ video: true });
    case "microphone":
      return media({ audio: true });
  }
}

/** Разрешения телефона для `/app/setup` (ТЗ 4.3): узнать статус и попросить (только по нажатию). */
export type PermissionKey = "notifications" | "geolocation" | "motion" | "camera" | "microphone";
export type PermissionStatus = "granted" | "denied" | "prompt" | "unsupported";

export const PERMISSIONS: readonly PermissionKey[] = ["notifications", "geolocation", "motion", "camera", "microphone"];

type MotionWithPermission = typeof DeviceMotionEvent & { requestPermission?: () => Promise<"granted" | "denied"> };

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
      if (typeof Notification === "undefined") return "unsupported";
      return Notification.permission === "default" ? "prompt" : Notification.permission;
    case "geolocation":
      return "geolocation" in navigator ? queryPermission("geolocation") : "unsupported";
    case "motion": {
      const motion = motionApi();
      if (!motion) return "unsupported";
      // iOS спрашивает разрешение только по нажатию; остальные телефоны дают датчики сразу.
      return typeof motion.requestPermission === "function" ? "prompt" : "granted";
    }
    case "camera":
    case "microphone":
      return typeof navigator.mediaDevices?.getUserMedia === "function" ? queryPermission(key) : "unsupported";
  }
}

async function media(constraints: MediaStreamConstraints): Promise<PermissionStatus> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    for (const track of stream.getTracks()) track.stop();
    return "granted";
  } catch (error) {
    return error instanceof DOMException && error.name === "NotAllowedError" ? "denied" : "unsupported";
  }
}

/** Вызывать только из обработчика нажатия: иначе iOS откажет без вопроса. */
export async function requestPermission(key: PermissionKey): Promise<PermissionStatus> {
  switch (key) {
    case "notifications": {
      if (typeof Notification === "undefined") return "unsupported";
      const result = await Notification.requestPermission();
      return result === "default" ? "prompt" : result;
    }
    case "geolocation":
      return new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(
          () => resolve("granted"),
          (error) => resolve(error.code === error.PERMISSION_DENIED ? "denied" : "prompt"),
          { enableHighAccuracy: true, timeout: 15000 },
        );
      });
    case "motion": {
      const motion = motionApi();
      if (!motion) return "unsupported";
      if (typeof motion.requestPermission !== "function") return "granted";
      try {
        return (await motion.requestPermission()) === "granted" ? "granted" : "denied";
      } catch {
        return "denied";
      }
    }
    case "camera":
      return media({ video: true });
    case "microphone":
      return media({ audio: true });
  }
}

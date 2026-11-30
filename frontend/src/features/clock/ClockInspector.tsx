import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";

import { ClockOverlay, type Detected } from "./ClockOverlay";
import { ClockReplay } from "./ClockReplay";
import { OVERLAY_LAYERS, type OverlayLayer } from "./config";
import type { ClockInput } from "./types";

interface Props {
  input: ClockInput;
  detected?: Detected | null;
  className?: string;
}

export function ClockInspector({ input, detected, className }: Props) {
  const { t } = useTranslation();
  const [overlay, setOverlay] = useState(true);
  const [layers, setLayers] = useState<Record<OverlayLayer, boolean>>({
    circle: true,
    expected: true,
    numbers: true,
    missing: true,
    hands: true,
  });

  return (
    <div className={cn("flex flex-col gap-4", className)}>
      <ClockReplay input={input} overlay={overlay && detected?.circle && <ClockOverlay detected={detected} layers={layers} />} />
      {detected?.circle && (
        <div className="flex flex-col gap-2">
          <Button variant="neutral" size="compact" aria-pressed={overlay} className="self-start" onClick={() => setOverlay((v) => !v)}>
            {t("clock.inspect.overlay")}
          </Button>
          {overlay && (
            <div role="group" aria-label={t("clock.inspect.layersLabel")} className="grid grid-cols-2 gap-2">
              {OVERLAY_LAYERS.map((layer) => (
                <button
                  key={layer}
                  type="button"
                  aria-pressed={layers[layer]}
                  onClick={() => setLayers((v) => ({ ...v, [layer]: !v[layer] }))}
                  className={cn(
                    "min-h-control-small rounded-sm border px-2 py-1 text-sm font-semibold motion-safe:transition-colors motion-safe:duration-150",
                    layers[layer] ? "border-lake bg-lake-soft text-lake hover:border-ink" : "border-control-line bg-paper text-ink-muted hover:bg-sage",
                  )}
                >
                  {t(`clock.inspect.layers.${layer}`)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import type { Schemas } from "@/api/client";

/** Типы рисунка — только из сгенерированной схемы API (CLAUDE.md). */
export type ClockInput = Schemas["ClockInput"];
export type StrokeIn = Schemas["StrokeIn"];
export type PhaseTiming = Schemas["PhaseTiming"];
export type ClockEvent = Schemas["EventIn"];
export type PhaseName = StrokeIn["phase"];
export type Point = StrokeIn["points"][number];

export const PHASES = ["contour", "numbers", "hands"] as const satisfies readonly PhaseName[];

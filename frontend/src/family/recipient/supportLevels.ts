import type { Schemas } from "@/api/client";

export type SupportLevel = Schemas["RecipientOut"]["support_level"];
export const SUPPORT_LEVELS = ["independent", "supported", "supervised"] as const satisfies readonly SupportLevel[];

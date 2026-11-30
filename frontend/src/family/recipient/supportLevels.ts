export const SUPPORT_LEVELS = ["independent", "supported", "supervised"] as const;
export type SupportLevel = (typeof SUPPORT_LEVELS)[number];

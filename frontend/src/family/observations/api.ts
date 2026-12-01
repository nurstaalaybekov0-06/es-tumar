import { useQuery } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";

export const IQCODE_KEYS = Array.from({ length: 16 }, (_, i) => String(i + 1));
export const IQCODE_ANSWERS = ["1", "2", "3", "4", "5", "dk"] as const;
export const IADL_AREAS = ["phone", "shopping", "cooking", "housekeeping", "laundry", "transport", "medication", "money"] as const;
export const IADL_ANSWERS = ["self", "light_help", "full_help", "not_doing", "never"] as const;
export const JOURNAL_KINDS = [
  "repeats_questions", "not_recognized", "got_lost", "left_stove_gas", "medication_error", "lost_things",
  "day_night", "mood_change", "unusual_behavior", "fall", "sudden_confusion", "other",
] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];

export function questionnairesKey(rid: string, kind: "iqcode16" | "iadl8") {
  return ["questionnaires", rid, kind] as const;
}

export function useQuestionnaires(rid: string, kind: "iqcode16" | "iadl8") {
  return useQuery({
    queryKey: questionnairesKey(rid, kind),
    queryFn: async (): Promise<Schemas["QuestionnaireOut"][]> => {
      const { data, error } = await api.GET("/api/recipients/{rid}/questionnaires", { params: { path: { rid }, query: { kind } } });
      if (error || !data) throw new Error("questionnaires");
      return data;
    },
  });
}

export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/me");
      if (error || !data) throw new Error("me");
      return data;
    },
  });
}

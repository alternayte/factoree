import { z } from "zod";
import { isTimeZone, RETRO_SCHEDULES, type RetroSchedule } from "~/domain/retro/retro-settings.js";

/** docs/specs/qa-sweep.md. The sweep settings of one product. They stand apart, because a workflow cannot load their imports. */
export interface QaSettings {
  productId: string;
  tenantId: string;
  schedule: RetroSchedule;
  weekday: number;
  hour: number;
  timeZone: string;
  costCapUsd: number;
  dailyIssueCap: number;
  excludedRepositories: string[];
}

export const defaultQaSettings = (tenantId: string, productId: string): QaSettings => ({
  productId,
  tenantId,
  schedule: "off",
  weekday: 1,
  hour: 2,
  timeZone: "UTC",
  costCapUsd: 10,
  dailyIssueCap: 5,
  excludedRepositories: [],
});

export const qaSettingsInputSchema = z
  .object({
    schedule: z.enum(RETRO_SCHEDULES),
    weekday: z.number().int().min(1).max(7),
    hour: z.number().int().min(0).max(23),
    timeZone: z.string().min(1).refine(isTimeZone, "not an IANA time zone"),
    costCapUsd: z.number().min(1).max(1_000),
    dailyIssueCap: z.number().int().min(0).max(100),
    excludedRepositories: z.array(z.string().min(1).max(200)).max(200),
  })
  .strict();
export type QaSettingsInput = z.infer<typeof qaSettingsInputSchema>;

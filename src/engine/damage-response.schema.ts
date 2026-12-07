import { z } from 'zod';
import type { DamageApiIssue, DamageResponse } from '../models/damage-api.models.js';

const damageRangeSchema = z.object({
  min: z.number().nullable(),
  avg: z.number(),
  max: z.number().nullable(),
});

const damageSpellResultSchema = z.object({
  id: z.number(),
  name: z.string(),
  raw: damageRangeSchema,
  effective: z.object({ avg: z.number() }),
});

/**
 * Schema of a successful `POST /damage` response.
 *
 * `raw.min`/`raw.max` are nullable because the API sends `null` for auto-attack and
 * other entries without a fixed range. Unknown extra fields are stripped.
 */
export const damageResponseSchema: z.ZodType<DamageResponse> = z.object({
  summary: z.object({
    effectiveDamagePerTurn: z.number(),
    effectiveDamagePerHit: z.number(),
    damageFromCharms: z.number(),
  }),
  spells: z.array(damageSpellResultSchema),
});

const damageApiIssueSchema: z.ZodType<DamageApiIssue> = z.object({
  field: z.string(),
  message: z.string(),
});

/** Error body sent by the API (`TT/src/lib/api/http.ts` `apiError`): `{ error: { status, message, issues? } }`. */
export const damageApiErrorBodySchema = z.object({
  error: z.object({
    status: z.number().optional(),
    message: z.string(),
    issues: z.array(damageApiIssueSchema).optional(),
  }),
});

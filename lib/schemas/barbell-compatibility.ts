import { z } from 'zod';

export const BARBELL_FAMILIES = ['large', 'small'] as const;
export type BarbellFamily = (typeof BARBELL_FAMILIES)[number];

const mass = z.number().min(0.1).max(500).transform((kg) => Math.round(kg * 100) / 100);
const family = z.object({
  barsKg: z.array(mass).max(20).transform((bars) => [...new Set(bars)].sort((a, b) => a - b)),
  plates: z.array(z.object({
    kg: mass,
    // Count physical plates, not pairs. Unknown retains unbounded loading.
    quantity: z.number().int().min(0).max(100).nullable(),
  })).max(30).superRefine((plates, ctx) => {
    if (new Set(plates.map(({ kg }) => kg)).size !== plates.length) {
      ctx.addIssue({ code: 'custom', message: 'A plate weight must occur once per family.' });
    }
  }).transform((plates) => plates.sort((a, b) => b.kg - a.kg)),
});

export const barbellCompatibilitySchema = z.object({ large: family, small: family }).refine(
  ({ large, small }) => large.barsKg.length + small.barsKg.length > 0,
  'Enter at least one bar, or use the shared inventory.',
);

export type BarbellCompatibility = z.infer<typeof barbellCompatibilitySchema>;

export function readBarbellCompatibility(value: unknown): BarbellCompatibility | null {
  const parsed = barbellCompatibilitySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

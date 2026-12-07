// Request bounds and choices of "Plan today for me" (issue #539). Shared by
// the route schema (lib/schemas/today-workout.ts) and the card that asks for
// them, which imports this file alone so no schema code enters its bundle.

export const TODAY_MINUTES_MIN = 10;
export const TODAY_MINUTES_MAX = 180;

// Session lengths the UI offers. The route accepts any whole number in range.
export const TODAY_MINUTES_OPTIONS = [20, 30, 45, 60, 90] as const;
export const TODAY_DEFAULT_MINUTES = 45;

// What the lifter wants to train. Omitted: the freshest muscle groups decide.
export const TODAY_FOCUS_VALUES = ['FULL_BODY', 'UPPER', 'LOWER', 'PUSH', 'PULL'] as const;
export type TodayFocus = (typeof TODAY_FOCUS_VALUES)[number];

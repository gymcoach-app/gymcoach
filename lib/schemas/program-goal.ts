// Longest program goal the generator accepts (issue #601: raised from 2000 so
// a self-hoster can list equipment, preferences and schedule in one goal).
// Shared by the route schema and the textarea. At about 4 characters per
// token, 5000 characters is about 1250 tokens of a generation request.
export const PROGRAM_GOAL_MAX_LENGTH = 5000;
export const PROGRAM_GOAL_MIN_LENGTH = 10;

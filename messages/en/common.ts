export const common = {
  // The program "Plan today for me" saves its sessions in (issue #611),
  // and a session of it whose workout was pruned.
  generatedSessionsProgram: 'Generated sessions',
  generatedSession: 'Generated session',
  metadata: {
    description: 'Strength training tracker and personal AI coach.',
  },
  actions: {
    add: 'Add',
    apply: 'Apply',
    back: 'Back',
    cancel: 'Cancel',
    close: 'Close',
    confirm: 'Confirm',
    continue: 'Continue',
    create: 'Create',
    delete: 'Delete',
    download: 'Download',
    edit: 'Edit',
    finish: 'Finish',
    generate: 'Generate',
    import: 'Import',
    loading: 'Loading...',
    refresh: 'Refresh',
    remove: 'Remove',
    resume: 'Resume',
    retry: 'Retry',
    save: 'Save',
    saving: 'Saving...',
    start: 'Start',
    upload: 'Upload',
    view: 'View',
  },
  fields: {
    description: 'Description',
    email: 'Email',
    name: 'Name',
    notes: 'Notes',
    password: 'Password',
  },
  states: {
    active: 'Active',
    completed: 'Completed',
    empty: 'empty',
    inactive: 'Inactive',
    no: 'No',
    optional: 'Optional',
    yes: 'Yes',
  },
  counts: {
    exercises: '{count, plural, =0 {No exercises} one {# exercise} other {# exercises}}',
    pending: '{count, plural, one {# pending} other {# pending}}',
    sessions: '{count, plural, =0 {No sessions} one {# session} other {# sessions}}',
    sets: '{count, plural, =0 {No sets} one {# set} other {# sets}}',
    workouts: '{count, plural, =0 {No workouts} one {# workout} other {# workouts}}',
  },
  days: {
    monday: 'Monday',
    tuesday: 'Tuesday',
    wednesday: 'Wednesday',
    thursday: 'Thursday',
    friday: 'Friday',
    saturday: 'Saturday',
    sunday: 'Sunday',
  },
  language: {
    label: 'Language',
    change: 'Change language',
    description: 'Choose the language used by the GymCoach interface.',
    english: 'English',
    french: 'French',
    russian: 'Russian',
    german: 'German',
    spanish: 'Spanish',
    portuguese: 'Portuguese',
    italian: 'Italian',
    dutch: 'Dutch',
    polish: 'Polish',
    turkish: 'Turkish',
    chinese: 'Simplified Chinese',
    error: 'Could not change the language.',
  },
  units: {
    bpm: '{value} bpm',
    incline: '{value} incline',
    level: 'level {value}',
  },
  theme: {
    dark: 'Dark',
    light: 'Light',
    system: 'System',
    switchToDark: 'Switch to dark mode',
    switchToLight: 'Switch to light mode',
  },
  offline: {
    offline: 'Offline',
    syncNow: 'Sync now',
    syncing: 'Syncing {count}...',
    pending: 'Offline · {count, plural, one {# pending} other {# pending}}',
    // Legacy sets the sync stopped sending for this account (issue #496).
    unsentTitle: 'Sets that could not be sent',
    unsentDescription:
      'Sets saved on this device could not be sent ({count}): their workout was not found in your account. If someone else uses GymCoach on this device, the sets may be theirs, and are sent when that person signs in. Discard them only if nobody needs them.',
    unsentKeep: 'Keep',
    unsentDiscard: 'Discard',
    unsentDiscardError: 'Could not discard the sets. Please try again.',
  },
  errors: {
    generic: 'Something went wrong. Please try again.',
  },
  // A failed AI provider call, by class (issue #571). {variable} is the name
  // of an environment variable, never its value.
  aiErrors: {
    invalidKey: 'The AI provider rejected the API key. Check {variable} in your .env and restart.',
    quota:
      'The AI provider refused the request: rate limit reached or credits used up. Wait a moment and retry, or check the credits of your provider account.',
    model:
      'The AI provider rejected the request. Check the model name in {variable}, or pick another model.',
    invalidOutput:
      'The AI model answered, but the answer could not be used (not valid JSON, or values outside the allowed ranges). Try again, or pick a more capable model.',
    outage: 'The AI provider is unavailable right now. Try again later.',
    timeout: 'The AI provider did not answer in time. Try again.',
    timeoutWithVariable:
      'The AI provider did not answer in time. Try again; a slow model may need a longer timeout: raise {variable} (milliseconds).',
    timeoutUpstream:
      'A gateway or proxy in front of the AI model gave up waiting for the answer. Try again, or raise the timeout of that gateway or of the model server.',
    connection:
      'The AI provider could not be reached. Check that the model server is running and that its address is reachable from the app.',
    truncated:
      'The AI answer was cut off: the model ran out of output tokens. Raise {variable} or try again.',
    notConfigured:
      'The AI provider is not configured correctly. Check {variable} in your .env and restart.',
    unknown: 'The AI request failed. Try again; if it keeps failing, check the server log.',
    detailStatus: 'Provider status: HTTP {status}.',
    detailField: 'Invalid field: {field} (rule: {rule}).',
    detailRule: 'Rule: {rule}.',
  },
};

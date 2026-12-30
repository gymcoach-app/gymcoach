import { common as english } from '../en/common';
import type { MessageShape } from '@/i18n/message-types';

export const common = {
  generatedSessionsProgram: 'Wygenerowane sesje',
  generatedSession: 'Wygenerowana sesja',
  metadata: {
    description: 'Dziennik treningu siłowego i osobisty trener AI.',
  },
  actions: {
    add: 'Dodaj',
    apply: 'Zastosuj',
    back: 'Wstecz',
    cancel: 'Anuluj',
    close: 'Zamknij',
    confirm: 'Potwierdź',
    continue: 'Dalej',
    create: 'Utwórz',
    delete: 'Usuń',
    download: 'Pobierz',
    edit: 'Edytuj',
    finish: 'Zakończ',
    generate: 'Generuj',
    import: 'Importuj',
    loading: 'Ładowanie...',
    refresh: 'Odśwież',
    remove: 'Usuń',
    resume: 'Wznów',
    retry: 'Spróbuj ponownie',
    save: 'Zapisz',
    saving: 'Zapisywanie...',
    start: 'Rozpocznij',
    upload: 'Prześlij',
    view: 'Zobacz',
  },
  fields: {
    description: 'Opis',
    email: 'E-mail',
    name: 'Nazwa',
    notes: 'Notatki',
    password: 'Hasło',
  },
  states: {
    active: 'Aktywny',
    completed: 'Ukończony',
    empty: 'bez ćwiczeń',
    inactive: 'Nieaktywny',
    no: 'Nie',
    optional: 'Opcjonalnie',
    yes: 'Tak',
  },
  counts: {
    exercises:
      '{count, plural, =0 {Brak ćwiczeń} one {# ćwiczenie} few {# ćwiczenia} many {# ćwiczeń} other {# ćwiczenia}}',
    pending:
      '{count, plural, one {# oczekuje} few {# oczekują} many {# oczekuje} other {# oczekuje}}',
    sessions:
      '{count, plural, =0 {Brak sesji} one {# sesja} few {# sesje} many {# sesji} other {# sesji}}',
    sets: '{count, plural, =0 {Brak serii} one {# seria} few {# serie} many {# serii} other {# serii}}',
    workouts:
      '{count, plural, =0 {Brak treningów} one {# trening} few {# treningi} many {# treningów} other {# treningu}}',
  },
  days: {
    monday: 'Poniedziałek',
    tuesday: 'Wtorek',
    wednesday: 'Środa',
    thursday: 'Czwartek',
    friday: 'Piątek',
    saturday: 'Sobota',
    sunday: 'Niedziela',
  },
  language: {
    label: 'Język',
    change: 'Zmień język',
    description: 'Wybierz język interfejsu GymCoach.',
    english: 'Angielski',
    french: 'Francuski',
    russian: 'Rosyjski',
    german: 'Niemiecki',
    spanish: 'Hiszpański',
    portuguese: 'Portugalski',
    italian: 'Włoski',
    dutch: 'Niderlandzki',
    polish: 'Polski',
    turkish: 'Turecki',
    error: 'Nie udało się zmienić języka.',

    chinese: 'Chiński uproszczony',
    japanese: 'Japoński',
  },
  units: {
    bpm: '{value} ud./min',
    incline: 'nachylenie {value}',
    level: 'poziom {value}',
  },
  theme: {
    dark: 'Ciemny',
    light: 'Jasny',
    system: 'Systemowy',
    switchToDark: 'Przełącz na tryb ciemny',
    switchToLight: 'Przełącz na tryb jasny',
  },
  offline: {
    offline: 'Offline',
    syncNow: 'Synchronizuj teraz',
    syncing: 'Synchronizacja ({count})...',
    pending:
      'Offline · {count, plural, one {# oczekuje} few {# oczekują} many {# oczekuje} other {# oczekuje}}',
    // Legacy sets the sync stopped sending for this account (issue #496).
    unsentTitle: 'Serie, których nie udało się wysłać',
    unsentDescription:
      'Serii zapisanych na tym urządzeniu nie udało się wysłać ({count}): ich treningu nie znaleziono na Twoim koncie. Jeśli ktoś inny korzysta z GymCoach na tym urządzeniu, mogą należeć do tej osoby i zostaną wysłane, gdy się zaloguje. Odrzuć je tylko wtedy, gdy nikt ich nie potrzebuje.',
    unsentKeep: 'Zachowaj',
    unsentDiscard: 'Odrzuć',
    unsentDiscardError: 'Nie udało się odrzucić serii. Spróbuj ponownie.',
  },
  errors: {
    generic: 'Coś poszło nie tak. Spróbuj ponownie.',
  },
  // A failed AI provider call, by class (issue #571). {variable} is the name
  // of an environment variable, never its value.
  aiErrors: {
    invalidKey:
      'Dostawca AI odrzucił klucz API. Sprawdź {variable} w pliku .env i uruchom ponownie.',
    quota:
      'Dostawca AI odrzucił żądanie: osiągnięto limit lub wyczerpano środki. Odczekaj chwilę i spróbuj ponownie albo sprawdź środki na koncie u dostawcy.',
    model:
      'Dostawca AI odrzucił żądanie. Sprawdź nazwę modelu w {variable} albo wybierz inny model.',
    invalidOutput:
      'Model AI odpowiedział, ale odpowiedzi nie dało się użyć (niepoprawny JSON lub wartości spoza dozwolonych zakresów). Spróbuj ponownie albo wybierz mocniejszy model.',
    outage: 'Dostawca AI jest teraz niedostępny. Spróbuj ponownie później.',
    timeout: 'Dostawca AI nie odpowiedział na czas. Spróbuj ponownie.',
    timeoutWithVariable:
      'Dostawca AI nie odpowiedział na czas. Spróbuj ponownie; wolny model może potrzebować więcej czasu: zwiększ {variable} (milisekundy).',
    timeoutUpstream:
      'Brama lub proxy przed modelem AI przestały czekać na odpowiedź. Spróbuj ponownie albo zwiększ limit czasu tej bramy lub serwera modelu.',
    connection:
      'Nie udało się połączyć z dostawcą AI. Sprawdź, czy serwer modelu działa i czy jego adres jest osiągalny z aplikacji.',
    truncated:
      'Odpowiedź AI została ucięta: modelowi zabrakło tokenów wyjściowych. Zwiększ {variable} albo spróbuj ponownie.',
    notConfigured:
      'Dostawca AI nie jest poprawnie skonfigurowany. Sprawdź {variable} w pliku .env i uruchom ponownie.',
    unknown:
      'Żądanie do AI nie powiodło się. Spróbuj ponownie; jeśli błąd się powtarza, sprawdź log serwera.',
    detailStatus: 'Status dostawcy: HTTP {status}.',
    detailField: 'Niepoprawne pole: {field} (reguła: {rule}).',
    detailRule: 'Reguła: {rule}.',
  },
} satisfies MessageShape<typeof english>;

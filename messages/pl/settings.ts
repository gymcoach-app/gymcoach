import { settings as english } from '../en/settings';
import type { MessageShape } from '@/i18n/message-types';

export const settings = {
  title: 'Ustawienia',
  account: 'Konto',
  appearance: 'Wygląd',
  session: 'Sesja',
  deviceOnly: 'Te preferencje są zapisywane tylko na tym urządzeniu.',
  vibration: 'Wibracje',
  vibrationDescription: 'Przy zapisie serii i na koniec odliczania.',
  timerSound: 'Sygnał na koniec odliczania',
  timerSoundDescription: 'Krótki sygnał 880 Hz na koniec przerwy.',
  restFlash: 'Mignij ekranem po zakończeniu przerwy',
  restFlashDescription:
    'Ekran miga na koniec przerwy, przydatne na głośnej siłowni. Przy włączonym ograniczeniu ruchu ekran zmienia kolor bez migania.',
  readiness: 'Pozwól, by gotowość i zakwasy zmieniały proponowane ciężary',
  readinessDescription:
    'Gdy włączone, niedawny check-in gotowości może utrzymać albo obniżyć proponowany ciężar. Gdy wyłączone, propozycje wynikają wyłącznie z zaplanowanej progresji.',
  plateCalculator: 'Kalkulator talerzy',
  plateCalculatorDescription:
    'Ciężar gryfu i dostępne talerze na stronę, używane przez kalkulator talerzy w trakcie treningu, gdy nie jest aktywna żadna zapisana siłownia. Podaj wartości w jednostce, w której trenujesz.',
  equipment: 'Sprzęt ({unit})',
  barWeight: 'Ciężar gryfu ({unit})',
  platesPerSide: 'Talerze na stronę ({unit})',
  platesPlaceholder: 'np. 25, 20, 15, 10, 5, 2,5, 1,25',
  platesHint: 'Oddziel talerze przecinkiem i spacją.',
  gyms: {
    separateBarbellInventory: "Oddzielne zestawy talerzy",
    largeBarbell: "Duża średnica",
    smallBarbell: "Mała średnica",
    plateWeight: "Masa talerza (kg)",
    plateQuantity: "Łączna liczba talerzy",
    addPlate: "Dodaj talerz",
    removePlate: "Usuń talerz",
    invalidBarbellInventory: "Wpisz co najmniej jeden gryf i prawidłowe masy talerzy.",
    barbellInventoryDescription: "Podaj łączną liczbę talerzy. Zostaw puste pole, jeśli jej nie znasz. Wspólna lista jest zachowana.",
    title: 'Siłownie i sprzęt',
    description:
      'Zapisz kilka siłowni. Propozycje ciężarów korzystają ze sprzętu zapisanego przy sesji treningowej.',
    savedGyms: 'Zapisane siłownie',
    newGym: 'Dodaj siłownię',
    active: 'aktywna',
    name: 'Nazwa siłowni',
    namePlaceholder: 'np. Siłownia w piwnicy',
    dumbbells: 'Hantle (kg)',
    plates: 'Dostępne talerze (kg, na stronę)',
    bars: 'Ciężary gryfów (kg)',
    exerciseAvailability: 'Ćwiczenia i maszyny',
    exerciseAvailabilityDescription:
      'Oznacz brakujący sprzęt. Dla maszyn i wyciągów możesz podać każdy dostępny ciężar stosu.',
    searchExercises: 'Szukaj ćwiczeń',
    available: 'Dostępne',
    machineWeights: 'Dostępne ciężary (kg)',
    makeActive: 'Używaj tej siłowni',
    saved: 'Siłownia zapisana.',
    saveError: 'Nie udało się zapisać siłowni.',
    activated: 'Zmieniono aktywną siłownię.',
    activateError: 'Nie udało się zmienić aktywnej siłowni.',
    deleted: 'Siłownia usunięta.',
    deleteError: 'Nie udało się usunąć siłowni.',
    deleteTitle: 'Usunąć tę siłownię?',
    deleteDescription:
      'Siłownia {name} zostanie usunięta. Istniejące sesje zachowają historię treningów.',
  },
  profile: {
    title: 'Profil',
    description:
      'Profil pozwala trenerowi AI dopasować porady. Masa ciała służy też do liczenia efektywnego tonażu ćwiczeń z masą ciała; jej zmiana przelicza historię.',
    displayName: 'Wyświetlana nazwa',
    namePlaceholder: 'Twoje imię',
    bodyweight: 'Masa ciała',
    bodyweightLabel: 'Masa ciała (kg)',
    bodyweightRange: 'Od 20 do 300 kg.',
    sex: 'Płeć',
    height: 'Wzrost',
    heightLabel: 'Wzrost (cm)',
    heightRange: 'Od 100 do 250 cm.',
    goal: 'Cel',
    weeklyFrequency: 'Dni treningowe w tygodniu',
    weeklyFrequencyLabel: 'Sesje / tydzień',
    weeklyFrequencyRange: 'Od 1 do 14.',
    unit: 'Jednostka ciężaru',
    unitDescription:
      'Zmienia sposób wyświetlania i wpisywania ciężarów. Dane są zawsze zapisywane w kg, więc zmiana nigdy nie wpływa na wcześniejsze sesje.',
    effortScale: 'Skala wysiłku',
    effortScaleDescription:
      'Zmienia sposób wyświetlania i wpisywania wysiłku. Serie zawsze zapisują powtórzenia w zapasie (RPE = 10 - RIR), więc zmiana nigdy nie wpływa na wcześniejsze sesje.',
    effortRir: 'RIR (powtórzenia w zapasie)',
    effortRpe: 'RPE (odczuwany wysiłek)',
    notSet: 'Nie ustawiono',
    fixFields: 'Popraw zaznaczone pola.',
    saved: 'Profil zaktualizowany.',
    saveError: 'Nie udało się zapisać profilu.',
    male: 'Mężczyzna',
    female: 'Kobieta',
    other: 'Inna',
    strength: 'Siła',
    hypertrophy: 'Hipertrofia',
    fatLoss: 'Redukcja tkanki tłuszczowej',
    recomp: 'Rekompozycja',
    generalFitness: 'Ogólna sprawność',
    kilograms: 'Kilogramy (kg)',
    pounds: 'Funty (lb)',
    distanceUnit: 'Jednostka dystansu',
    distanceUnitDescription:
      'Zmienia sposób wyświetlania i wpisywania dystansu, tempa i prędkości w cardio. Dystanse są zawsze zapisywane w metrach, więc zmiana nigdy nie wpływa na wcześniejsze sesje. Tryb automatyczny podąża za jednostką ciężaru: mile przy funtach, kilometry przy kilogramach.',
    distanceAuto: 'Automatycznie (zgodnie z jednostką ciężaru)',
    kilometers: 'Kilometry (km)',
    miles: 'Mile (mi)',
  },
  backup: {
    title: 'Dane',
    description: 'Lokalna kopia zapasowa albo przywracanie z pliku JSON.',
    export: 'Eksportuj wszystkie moje dane (JSON)',
    exportDone: 'Eksport pobrany.',
    exportError: 'Eksport nie powiódł się.',
    import: 'Importuj kopię zapasową',
    invalidJson: 'Nieprawidłowy plik JSON.',
    importDone: 'Import zakończony. Dotychczasowe dane zostały zastąpione.',
    importError: 'Import nie powiódł się.',
    confirmTitle: 'Potwierdź import',
    confirmDescription:
      'Plik {file} zastąpi wszystkie Twoje obecne dane (programy, sesje, serie, cele, historię masy ciała, check-iny, rozmowy z trenerem). Tej operacji nie można cofnąć.',
    replace: 'Tak, zastąp',
  },
  imports: {
    title: 'Importuj historię treningów',
    description: 'Importuj treningi wyeksportowane z innej aplikacji treningowej.',
    source: 'Aplikacja źródłowa',
    strongUnit: 'Jednostka ciężaru w Strong',
    chooseFile: 'Wybierz plik {kind}',
    chooseFitFiles: 'Wybierz pliki FIT',
    fileTooLarge: 'Plik jest za duży: limit to 5 MB na plik.',
    fitLimit:
      'Najwyżej {count, plural, one {# plik FIT} few {# pliki FIT} many {# plików FIT} other {# pliku FIT}} naraz.',
    previewFailed: 'Podgląd nie powiódł się.',
    importFailed: 'Import nie powiódł się.',
    confirm: 'Potwierdź import',
    previewOf: 'Podgląd pliku {file}',
    cardioTitle: 'Importuj aktywność {kind}',
    appTitle: 'Importuj z {app}',
    cardioDescription: 'Dodaj trening cardio: {hint}. Sprawdź podgląd tutaj, a potem potwierdź.',
    appDescription:
      'Przenieś historię treningów z aplikacji {app}: {hint}. Sprawdź podgląd tutaj, a potem potwierdź.',
    activitiesSummary:
      '{count, plural, one {# aktywność} few {# aktywności} many {# aktywności} other {# aktywności}} do importu{skipped, plural, =0 {} other { · pominięte: #}}',
    possibleDuplicate: 'możliwy duplikat',
    fileSkipped: 'Pominięto plik {index}: {error}',
    importSessions:
      'Importuj {count, plural, one {# sesję} few {# sesje} many {# sesji} other {# sesji}}',
    cardioSession: '1 sesja cardio ({sport}) w dniu {date}',
    loggedAs: 'zapisana jako {name}',
    duplicateWarning:
      'Możliwy duplikat: masz już sesję rozpoczętą w ciągu 2 minut od tej aktywności.',
    strengthSummary:
      '{sessions, plural, one {# sesja} few {# sesje} many {# sesji} other {# sesji}}, {sets, plural, one {# seria} few {# serie} many {# serii} other {# serii}} do importu',
    newExercises:
      '{count, plural, one {Zostanie utworzone # nowe ćwiczenie} few {Zostaną utworzone # nowe ćwiczenia} many {Zostanie utworzonych # nowych ćwiczeń} other {Zostanie utworzone # nowego ćwiczenia}}: {names}',
    duplicatesSkipped:
      '{count, plural, one {# dokładny duplikat zostanie pominięty} few {# dokładne duplikaty zostaną pominięte} many {# dokładnych duplikatów zostanie pominiętych} other {# dokładnego duplikatu zostanie pominięte}}',
    cardioIncluded:
      'Uwzględniono {count, plural, one {# serię cardio} few {# serie cardio} many {# serii cardio} other {# serii cardio}} (czas/dystans)',
    cardioSkipped:
      '{count, plural, one {# wiersz cardio bez użytecznego czasu zostanie pominięty} few {# wiersze cardio bez użytecznego czasu zostaną pominięte} many {# wierszy cardio bez użytecznego czasu zostanie pominiętych} other {# wiersza cardio bez użytecznego czasu zostanie pominięte}}',
    nonSetRowsSkipped:
      '{count, plural, one {# wiersz minutnika przerwy lub notatki (to nie seria) zostanie pominięty} few {# wiersze minutnika przerwy lub notatki (to nie serie) zostaną pominięte} many {# wierszy minutnika przerwy lub notatki (to nie serie) zostanie pominiętych} other {# wiersza minutnika przerwy lub notatki (to nie serie) zostanie pominięte}}',
    existingDates: 'Masz już sesje w dniach: {dates}',
    unreadable:
      '{count, plural, one {Nie udało się odczytać # wiersza; zostanie pominięty:} few {Nie udało się odczytać # wierszy; zostaną pominięte:} many {Nie udało się odczytać # wierszy; zostaną pominięte:} other {Nie udało się odczytać # wiersza; zostanie pominięty:}}',
    lineError: 'Wiersz {line}: {reason}',
    moreErrors: '... i {count} więcej',
    importDone:
      'Zaimportowano: {sessions, plural, one {# sesja} few {# sesje} many {# sesji} other {# sesji}}, {sets, plural, one {# seria} few {# serie} many {# serii} other {# serii}}{exercises, plural, =0 {} one {, # nowe ćwiczenie} few {, # nowe ćwiczenia} many {, # nowych ćwiczeń} other {, # nowego ćwiczenia}}.',
    fitImportDone:
      'Zaimportowano: {sessions, plural, one {# sesja} few {# sesje} many {# sesji} other {# sesji}}{exercises, plural, =0 {} one {, # nowe ćwiczenie} few {, # nowe ćwiczenia} many {, # nowych ćwiczeń} other {, # nowego ćwiczenia}}{skipped, plural, =0 {.} one { (pominięto # plik).} few { (pominięto # pliki).} many { (pominięto # plików).} other { (pominięto # pliku).}}',

    file: 'Plik {format}',
    exportHints: {
      strong: 'wyeksportuj dane jako CSV (Settings, następnie Export data)',
      hevy: 'wyeksportuj dane jako CSV (Settings, następnie Export & Import Data)',
      gymcoach:
        'użyj pliku CSV wyeksportowanego ze strony historii lub arkusza z tymi samymi kolumnami (session_date, workout, exercise, set_number, external_load_kg, reps, ...)',
      tcx: 'wyeksportuj aktywność jako TCX z platformy zegarka (Garmin Connect, Polar Flow, ...); zostanie dodana jako jeden trening cardio z czasem trwania, dystansem i tętnem',
      gpx: 'wyeksportuj trasę jako GPX ze Strava, Komoot lub Apple Fitness; zostanie dodana jako jeden trening cardio z czasem trwania, dystansem i tętnem',
      fit: 'wyeksportuj aktywność jako plik FIT z zegarka Garmin (lub innego); zostanie dodana jako jeden trening cardio z czasem trwania, dystansem i tętnem',
      appleHealth:
        'w aplikacji Zdrowie stuknij swoje zdjęcie profilowe, potem Eksportuj wszystkie dane zdrowotne, i wybierz utworzony plik export.zip (albo znajdujący się w nim export.xml)',
      strava:
        'na strava.com otwórz Ustawienia, Moje konto, potem Rozpocznij w sekcji Pobierz lub usuń swoje konto, zamów archiwum i wybierz plik zip, który Strava wyśle Ci e-mailem',
    },
    appleHealth: {
      description:
        'Przenieś treningi cardio z Apple Zdrowie: {hint}. Sprawdź tutaj podgląd, a potem potwierdź.',
      chooseFile: 'Wybierz export.zip',
      privacy:
        'Eksport jest odczytywany na tym urządzeniu, bez względu na rozmiar: na Twój serwer GymCoach trafiają tylko podsumowania treningów (rodzaj, data, czas, dystans, tętno) i pomiary masy ciała. Treningi siłowe są pomijane, a treningi, które już są w Twojej historii, nie są importowane drugi raz.',
      reading: 'Odczytywanie eksportu: {read} z {total} MB',
      sending: 'Wysyłanie partii {done} z {total}',
      waiting: 'Osiągnięto limit importu, ciąg dalszy za {seconds} s',
      nothingFound: 'W tym pliku nie znaleziono treningów ani pomiarów masy ciała.',
      noExportXml:
        'To archiwum nie zawiera pliku export.xml. Wybierz plik export.zip utworzony przez aplikację Zdrowie.',
      unreadable: 'Nie udało się odczytać tego pliku.',
      tooManyFiles: 'To archiwum zawiera ponad {limit, number} plików i nie można go tutaj odczytać.',
      tooLarge:
        'Ten eksport jest zbyt duży, aby go tutaj odczytać: po rozpakowaniu jego dane zajmują ponad {limit} GB.',
      workouts:
        '{count, plural, one {# trening cardio} few {# treningi cardio} many {# treningów cardio} other {# treningu cardio}} do zaimportowania',
      byType: '{name}: {count}',
      duplicates:
        '{count, plural, one {# trening, który już jest w Twojej historii, zostanie pominięty} few {# treningi, które już są w Twojej historii, zostaną pominięte} many {# treningów, które już są w Twojej historii, zostanie pominiętych} other {# treningu, który już jest w Twojej historii, zostanie pominięte}}',
      strengthSkipped:
        '{count, plural, one {# trening siłowy zostanie pominięty} few {# treningi siłowe zostaną pominięte} many {# treningów siłowych zostanie pominiętych} other {# treningu siłowego zostanie pominięte}}',
      invalidSkipped:
        '{count, plural, one {# trening bez użytecznej daty lub czasu trwania zostanie pominięty} few {# treningi bez użytecznej daty lub czasu trwania zostaną pominięte} many {# treningów bez użytecznej daty lub czasu trwania zostanie pominiętych} other {# treningu bez użytecznej daty lub czasu trwania zostanie pominięte}}',
      conflicts:
        '{count, plural, one {# treningu nie można zaimportować} few {# treningów nie można zaimportować} many {# treningów nie można zaimportować} other {# treningu nie można zaimportować}}: jedno z Twoich ćwiczeń innych niż cardio ma już taką nazwę',
      bodyMass:
        'Zaimportuj też {count, plural, one {# pomiar masy ciała} few {# pomiary masy ciała} many {# pomiarów masy ciała} other {# pomiaru masy ciała}}',
      bodyMassDuplicates:
        '{count, plural, one {# pomiar masy ciała z dnia, który ma już wpis, zostanie pominięty} few {# pomiary masy ciała z dni, które mają już wpis, zostaną pominięte} many {# pomiarów masy ciała z dni, które mają już wpis, zostanie pominiętych} other {# pomiaru masy ciała z dni, które mają już wpis, zostanie pominięte}}',
      done:
        'Zaimportowano: {sessions, plural, one {# trening} few {# treningi} many {# treningów} other {# treningu}}{weights, plural, =0 {} one {, # pomiar masy ciała} few {, # pomiary masy ciała} many {, # pomiarów masy ciała} other {, # pomiaru masy ciała}}{skipped, plural, =0 {.} other { (pominięto: #).}}',
    },
    strava: {
      description:
        'Przenieś swoje aktywności ze Stravy: {hint}. Sprawdź tutaj podgląd, a potem potwierdź.',
      chooseFile: 'Wybierz archiwum Stravy',
      privacy:
        'Archiwum jest rozpakowywane na tym urządzeniu: na Twój serwer GymCoach trafiają tylko pliki aktywności (FIT, GPX, TCX); zdjęcia i cała reszta nie są nigdy odczytywane. Import jest ograniczony do 10 żądań na minutę, więc długa historia trochę potrwa: nie zamykaj tej karty. Aktywności, które już są w Twojej historii, nie są importowane drugi raz.',
      checking:
        'Sprawdzanie archiwum: {read} z {total} MB, sprawdzono: {count, plural, one {# aktywność} few {# aktywności} many {# aktywności} other {# aktywności}}',
      importing:
        'Importowanie: {read} z {total} MB, wysłano: {count, plural, one {# aktywność} few {# aktywności} many {# aktywności} other {# aktywności}}',
      waiting: 'Osiągnięto limit importu, ciąg dalszy za {seconds} s',
      cancelled: 'Import anulowany. Nic nie zostało zaimportowane.',
      cancelledAfterStart:
        'Import anulowany. Aktywności już zaimportowane zostają w Twojej historii.',
      notZip: 'Ten plik nie jest archiwum zip. Wybierz plik zip, który Strava wysłała Ci e-mailem.',
      notStrava:
        'To archiwum nie zawiera pliku activities.csv ani folderu activities. Wybierz plik zip, który Strava wysłała Ci e-mailem.',
      unreadable: 'Nie udało się odczytać tego archiwum.',
      tooManyFiles: 'To archiwum zawiera ponad {limit, number} plików i nie można go tutaj odczytać.',
      activities:
        '{count, plural, one {# aktywność} few {# aktywności} many {# aktywności} other {# aktywności}} do zaimportowania',
      byType: '{name}: {count}',
      duplicates:
        '{count, plural, one {# aktywność, która już jest w Twojej historii, zostanie pominięta} few {# aktywności, które już są w Twojej historii, zostaną pominięte} many {# aktywności, które już są w Twojej historii, zostanie pominiętych} other {# aktywności, które już są w Twojej historii, zostanie pominięte}}',
      withoutFile:
        '{count, plural, one {# aktywność bez pliku (wpisana ręcznie w Stravie) zostanie pominięta} few {# aktywności bez pliku (wpisane ręcznie w Stravie) zostaną pominięte} many {# aktywności bez pliku (wpisanych ręcznie w Stravie) zostanie pominiętych} other {# aktywności bez pliku (wpisanej ręcznie w Stravie) zostanie pominięte}}',
      unsupported:
        '{count, plural, one {# plik w formacie, którego GymCoach nie odczytuje, zostanie pominięty} few {# pliki w formacie, którego GymCoach nie odczytuje, zostaną pominięte} many {# plików w formacie, którego GymCoach nie odczytuje, zostanie pominiętych} other {# pliku w formacie, którego GymCoach nie odczytuje, zostanie pominięte}}',
      tooLarge:
        '{count, plural, one {# plik większy niż 5 MB zostanie pominięty} few {# pliki większe niż 5 MB zostaną pominięte} many {# plików większych niż 5 MB zostanie pominiętych} other {# pliku większego niż 5 MB zostanie pominięte}}',
      unreadableFiles:
        '{count, plural, one {# plik, którego nie udało się odczytać, zostanie pominięty} few {# pliki, których nie udało się odczytać, zostaną pominięte} many {# plików, których nie udało się odczytać, zostanie pominiętych} other {# pliku, którego nie udało się odczytać, zostanie pominięte}}',
      skippedFiles: 'Pliki, które zostaną pominięte',
      done:
        'Zaimportowano: {sessions, plural, one {# aktywność} few {# aktywności} many {# aktywności} other {# aktywności}}{skipped, plural, =0 {.} other { (pominięto: #).}}',
    },
  },
  mcp: {
    title: 'ChatGPT i MCP',
    description:
      'Połącz zewnętrznego agenta AI z danymi GymCoach. Tokeny możesz unieważnić w każdej chwili.',
    keyName: 'Nazwa połączenia',
    create: 'Utwórz połączenie',
    created: 'Połączenie MCP utworzone.',
    createError: 'Nie udało się utworzyć połączenia MCP.',
    permissions: 'Uprawnienia do zmiany zapisanych danych',
    permissionsDescription:
      'Odczyt jest zawsze dozwolony. Włącz tylko to, co to połączenie może zmieniać; agent i tak najpierw pokaże każdą zmianę do potwierdzenia. Uprawnień nie można później edytować: utwórz nowe połączenie.',
    scopes: {
      programsWrite: {
        name: 'Programy',
        description:
          'Tworzenie i edycja programów, ich treningów i ćwiczeń oraz aktywowanie programu.',
      },
      equipmentWrite: {
        name: 'Sprzęt siłowni',
        description:
          'Aktualizacja wolnych ciężarów, sprzętu i jego zdjęć oraz sprzętu zapisanego przy wcześniejszych seriach.',
      },
      profileWrite: {
        name: 'Profil',
        description:
          'Aktualizacja właściwości profilu, np. aktualnej masy ciała.',
      },
      sessionsWrite: {
        name: 'Historia treningów',
        description:
          'Zapisywanie minionych treningów z ich ćwiczeniami i seriami. Zapisane sesje nigdy nie są zmieniane ani usuwane. Zapisane serie liczą się do Twoich rekordów, celów i porad trenera.',
      },
    },
    readyTitle: 'Adres URL konektora ChatGPT jest gotowy',
    readyDescription:
      'Skopiuj go teraz. Część tajna jest pokazywana tylko raz. W ChatGPT wybierz brak uwierzytelniania, bo adres URL zawiera już prywatny token.',
    copied: 'Adres URL konektora skopiowany.',
    copy: 'Kopiuj adres URL konektora',
    activeKeys: 'Aktywne połączenia',
    noKeys: 'Brak połączeń MCP.',
    grants: 'Może zmieniać: {scopes}',
    readOnly: 'Tylko odczyt',
    lastUsed: 'użyte {date}',
    revoke: 'Unieważnij połączenie',
    revoked: 'Połączenie MCP unieważnione.',
    revokeError: 'Nie udało się unieważnić połączenia MCP.',
    activity: {
      show: 'Ostatnie wywołania',
      hide: 'Ukryj ostatnie wywołania',
      title: 'Ostatnie wywołania zapisu tego połączenia',
      loading: 'Wczytywanie...',
      empty: 'Brak wywołań zapisu.',
      error: 'Nie udało się wczytać ostatnich wywołań.',
      outcome: {
        ok: 'Wykonano',
        refused: 'Odrzucono',
        error: 'Błąd',
      },
    },
  },
} satisfies MessageShape<typeof english>;

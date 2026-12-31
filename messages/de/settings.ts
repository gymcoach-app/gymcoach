import { settings as english } from '../en/settings';
import type { MessageShape } from '@/i18n/message-types';

export const settings = {
  title: 'Einstellungen',
  account: 'Konto',
  appearance: 'Erscheinungsbild',
  session: 'Einheit',
  deviceOnly: 'Diese Einstellungen werden nur auf diesem Gerät gespeichert.',
  vibration: 'Vibration',
  vibrationDescription: 'Loggen von Sätzen und Ende des Timers.',
  timerSound: 'Timer-Endesignal',
  timerSoundDescription: 'Spielt einen kurzen 880-Hz-Ton am Ende der Pause.',
  restFlash: 'Bildschirm blinken, wenn Pause vorbei ist',
  restFlashDescription:
    'Blinkt den Bildschirm am Ende der Pause, für ein lautes Gym. Bei reduzierter Bewegung ändert der Bildschirm die Farbe ohne zu blinken.',
  readiness: 'Bereitschaft/Kater meine vorgeschlagenen Gewichte anpassen lassen',
  readinessDescription:
    'Wenn an, kann ein aktueller Bereitschafts-Check-in das vorgeschlagene Gewicht halten oder senken. Wenn aus, folgen Vorschläge reiner programmierter Progression.',
  plateCalculator: 'Scheiben-Rechner',
  plateCalculatorDescription:
    'Stangengewicht und verfügbare Scheiben pro Seite, verwendet vom Workout-Scheiben-Rechner, wenn kein gespeichertes Gym aktiv ist. Setze die Werte für die Einheit, in der du trainierst.',
  equipment: 'Ausrüstung ({unit})',
  barWeight: 'Stangengewicht ({unit})',
  platesPerSide: 'Scheiben pro Seite ({unit})',
  platesPlaceholder: 'z.B. 25, 20, 15, 10, 5, 2,5, 1,25',
  platesHint: 'Trenne die Scheiben durch Komma und Leerzeichen.',
  gyms: {
    separateBarbellInventory: "Getrennte Hantelscheibenbestände",
    largeBarbell: "Große Aufnahme",
    smallBarbell: "Kleine Aufnahme",
    plateWeight: "Scheibengewicht (kg)",
    plateQuantity: "Anzahl Scheiben",
    addPlate: "Scheibe hinzufügen",
    removePlate: "Scheibe entfernen",
    invalidBarbellInventory: "Gib mindestens eine Stange und gültige Scheibengewichte an.",
    barbellInventoryDescription: "Gib die Gesamtzahl der Scheiben an. Bei unbekannter Anzahl lass das Feld leer. Die gemeinsame Liste bleibt erhalten.",
    title: 'Gyms und Ausrüstung',
    description:
      'Speichere mehrere Gyms. Gewichtsvorschläge nutzen das Inventar, das beim Workout eingefroren ist.',
    savedGyms: 'Gespeicherte Gyms',
    newGym: 'Gym hinzufügen',
    active: 'aktiv',
    name: 'Gym-Name',
    namePlaceholder: 'z.B. Keller-Gym',
    dumbbells: 'Kurzhanteln (kg)',
    plates: 'Verfügbare Scheiben (kg, pro Seite)',
    bars: 'Stangengewichte (kg)',
    exerciseAvailability: 'Übungen und Maschinen',
    exerciseAvailabilityDescription:
      'Markiere fehlende Ausrüstung. Für Maschinen und Kabel optional jedes wählbare Stapelgewicht eingeben.',
    searchExercises: 'Übungen suchen',
    available: 'Verfügbar',
    machineWeights: 'Wählbare Gewichte (kg)',
    makeActive: 'Dieses Gym verwenden',
    saved: 'Gym gespeichert.',
    saveError: 'Gym konnte nicht gespeichert werden.',
    activated: 'Aktives Gym geändert.',
    activateError: 'Aktives Gym konnte nicht geändert werden.',
    deleted: 'Gym gelöscht.',
    deleteError: 'Gym konnte nicht gelöscht werden.',
    deleteTitle: 'Dieses Gym löschen?',
    deleteDescription:
      '{name} wird entfernt. Bestehende Einheiten behalten ihre Trainingshistorie.',
  },
  profile: {
    title: 'Profil',
    description:
      'Dein Profil passt den AI-Coach an. Körpergewicht wird auch verwendet, um das effektive Volumen für Bodyweight-Übungen zu berechnen; eine Änderung berechnet vergangene Historie neu.',
    displayName: 'Anzeigename',
    namePlaceholder: 'Dein Name',
    bodyweight: 'Körpergewicht',
    bodyweightLabel: 'Körpergewicht (kg)',
    bodyweightRange: 'Zwischen 20 und 300 kg.',
    sex: 'Geschlecht',
    height: 'Größe',
    heightLabel: 'Größe (cm)',
    heightRange: 'Zwischen 100 und 250 cm.',
    goal: 'Ziel',
    weeklyFrequency: 'Trainingstage pro Woche',
    weeklyFrequencyLabel: 'Einheiten / Woche',
    weeklyFrequencyRange: 'Zwischen 1 und 14.',
    unit: 'Gewichtseinheit',
    unitDescription:
      'Ändert, wie Gewichte angezeigt und eingegeben werden. Deine Daten werden immer in kg gespeichert, daher verändert ein Wechsel niemals vergangene Einheiten.',
    effortScale: 'Anstrengungsskala',
    effortScaleDescription:
      'Ändert, wie die Anstrengung angezeigt und eingegeben wird. Sätze speichern immer die Wiederholungen in Reserve (RPE = 10 - RIR), daher verändert ein Wechsel niemals vergangene Einheiten.',
    effortRir: 'RIR (Wiederholungen in Reserve)',
    effortRpe: 'RPE (empfundene Anstrengung)',
    notSet: 'Nicht gesetzt',
    fixFields: 'Bitte korrigiere die markierten Felder.',
    saved: 'Profil aktualisiert.',
    saveError: 'Profil konnte nicht gespeichert werden.',
    male: 'Männlich',
    female: 'Weiblich',
    other: 'Andere',
    strength: 'Kraft',
    hypertrophy: 'Hypertrophie',
    fatLoss: 'Fettabbau',
    recomp: 'Rekomposition',
    generalFitness: 'Allgemeine Fitness',
    kilograms: 'Kilogramm (kg)',
    pounds: 'Pfund (lb)',
    distanceUnit: 'Distanzeinheit',
    distanceUnitDescription:
      'Ändert, wie Distanz, Tempo und Geschwindigkeit beim Cardio angezeigt und eingegeben werden. Distanzen werden immer in Metern gespeichert, daher verändert ein Wechsel niemals vergangene Einheiten. Automatisch folgt der Gewichtseinheit: Meilen bei Pfund, Kilometer bei Kilogramm.',
    distanceAuto: 'Automatisch (folgt der Gewichtseinheit)',
    kilometers: 'Kilometer (km)',
    miles: 'Meilen (mi)',
  },
  backup: {
    title: 'Daten',
    description: 'Lokales Backup oder Wiederherstellung aus einer JSON-Datei.',
    export: 'Alle meine Daten exportieren (JSON)',
    exportDone: 'Export heruntergeladen.',
    exportError: 'Export fehlgeschlagen.',
    import: 'Backup importieren',
    invalidJson: 'Ungültige JSON-Datei.',
    importDone: 'Import abgeschlossen. Bestehende Daten wurden ersetzt.',
    importError: 'Import fehlgeschlagen.',
    confirmTitle: 'Import bestätigen',
    confirmDescription:
      'Die Datei {file} wird alle deine aktuellen Daten ersetzen (Programme, Einheiten, Sätze, Ziele, Körpergewichtsverlauf, Check-ins, Coach-Gespräche). Diese Aktion kann nicht rückgängig gemacht werden.',
    replace: 'Ja, ersetzen',
  },
  imports: {
    title: 'Trainingsverlauf importieren',
    description: 'Importiere Workouts, die aus einer anderen Trainings-App exportiert wurden.',
    source: 'Quell-App',
    strongUnit: 'Strong Gewichtseinheit',
    chooseFile: '{kind}-Datei wählen',
    chooseFitFiles: 'FIT-Dateien wählen',
    fileTooLarge: 'Eine Datei ist zu groß: das Limit beträgt 5 MB pro Datei.',
    fitLimit: 'Bis zu {count} FIT-Dateien auf einmal.',
    previewFailed: 'Vorschau fehlgeschlagen.',
    importFailed: 'Import fehlgeschlagen.',
    confirm: 'Import bestätigen',
    previewOf: 'Vorschau von {file}',
    cardioTitle: '{kind}-Aktivität importieren',
    appTitle: 'Von {app} importieren',
    cardioDescription:
      'Bring ein Kardio-Workout: {hint}. Zeige es hier in der Vorschau, dann bestätige.',
    appDescription:
      'Bring deinen Trainingsverlauf aus der {app}-App: {hint}, zeige ihn hier in der Vorschau, dann bestätige.',
    activitiesSummary:
      '{count, plural, one {# Aktivität} other {# Aktivitäten}} zu importieren{skipped, plural, =0 {} other { · # übersprungen}}',
    possibleDuplicate: 'mögliches Duplikat',
    fileSkipped: 'Datei {index} übersprungen: {error}',
    importSessions: '{count, plural, one {# Einheit} other {# Einheiten}} importieren',
    cardioSession: '1 Kardio-Einheit ({sport}) am {date}',
    loggedAs: 'geloggt als {name}',
    duplicateWarning:
      'Mögliches Duplikat: du hast bereits eine Einheit, die innerhalb von 2 Minuten dieser Aktivität startet.',
    strengthSummary:
      '{sessions, plural, one {# Einheit} other {# Einheiten}}, {sets, plural, one {# Satz} other {# Sätze}} zu importieren',
    newExercises:
      '{count, plural, one {# neue Übung} other {# neue Übungen}} werden erstellt: {names}',
    duplicatesSkipped:
      '{count, plural, one {# exaktes Duplikat} other {# exakte Duplikate}} werden übersprungen',
    cardioIncluded:
      '{count, plural, one {# Kardio-Satz} other {# Kardio-Sätze}} (Dauer/Distanz) enthalten',
    cardioSkipped:
      '{count, plural, one {# Kardio-Zeile} other {# Kardio-Zeilen}} ohne nutzbare Dauer werden übersprungen',
    nonSetRowsSkipped:
      '{count, plural, one {# Pausentimer- oder Notizzeile (kein Satz) wird} other {# Pausentimer- oder Notizzeilen (keine Sätze) werden}} übersprungen',
    existingDates: 'Du hast bereits Einheiten an: {dates}',
    unreadable:
      '{count, plural, one {# Zeile konnte} other {# Zeilen konnten}} nicht gelesen werden und werden übersprungen:',
    lineError: 'Zeile {line}: {reason}',
    moreErrors: '... und {count} mehr',
    importDone:
      '{sessions, plural, one {# Einheit} other {# Einheiten}} importiert, {sets, plural, one {# Satz} other {# Sätze}}{exercises, plural, =0 {} one {, # neue Übung} other {, # neue Übungen}}.',
    fitImportDone:
      '{sessions, plural, one {# Einheit} other {# Einheiten}} importiert{exercises, plural, =0 {} one {, # neue Übung} other {, # neue Übungen}}{skipped, plural, =0 {.} one { (# Datei übersprungen).} other { (# Dateien übersprungen).}}',
    file: '{format}-Datei',
    exportHints: {
      strong: 'exportiere als CSV (Settings, dann Export data)',
      hevy: 'exportiere als CSV (Settings, dann Export & Import Data)',
      gymcoach:
        'verwende die CSV aus dem Trainingsverlauf oder eine Tabelle mit denselben Spalten (session_date, workout, exercise, set_number, external_load_kg, reps, ...)',
      tcx: 'exportiere die Aktivität als TCX von deiner Uhrenplattform (Garmin Connect, Polar Flow, ...), um eine Cardioeinheit mit Dauer, Distanz und Herzfrequenz zu importieren',
      gpx: 'exportiere die Route als GPX aus Strava, Komoot oder Apple Fitness, um eine Cardioeinheit mit Dauer, Distanz und Herzfrequenz zu importieren',
      fit: 'exportiere die Aktivität als FIT von deiner Garmin oder anderen Uhr, um eine Cardioeinheit mit Dauer, Distanz und Herzfrequenz zu importieren',
      appleHealth:
        'tippe in der Health-App auf dein Profilbild, dann auf Alle Gesundheitsdaten exportieren, und wähle die erstellte export.zip (oder die darin enthaltene export.xml)',
      strava:
        'öffne auf strava.com Einstellungen, Mein Konto, dann Erste Schritte unter Lade dein Konto herunter oder lösche es, fordere dein Archiv an und wähle die ZIP-Datei, die Strava dir per E-Mail schickt',
    },
    appleHealth: {
      description:
        'Hol deine Kardio-Einheiten aus Apple Health: {hint}. Prüfe hier die Vorschau und bestätige dann.',
      chooseFile: 'export.zip auswählen',
      privacy:
        'Der Export wird auf diesem Gerät gelesen, egal wie groß er ist: Nur Zusammenfassungen der Einheiten (Art, Datum, Dauer, Distanz, Herzfrequenz) und Körpergewichtseinträge werden an deinen GymCoach-Server gesendet. Krafteinheiten werden übersprungen, und Einheiten, die schon in deinem Verlauf stehen, werden nicht doppelt importiert.',
      reading: 'Export wird gelesen: {read} von {total} MB',
      sending: 'Paket {done} von {total} wird gesendet',
      waiting: 'Importlimit erreicht, weiter in {seconds} s',
      nothingFound:
        'In dieser Datei wurde keine Einheit und kein Körpergewichtseintrag gefunden.',
      noExportXml:
        'Dieses Archiv enthält keine export.xml. Wähle die export.zip, die die Health-App erstellt hat.',
      unreadable: 'Diese Datei konnte nicht gelesen werden.',
      tooManyFiles:
        'Dieses Archiv enthält mehr als {limit, number} Dateien und kann hier nicht gelesen werden.',
      tooLarge:
        'Dieser Export ist zu groß, um hier gelesen zu werden: Entpackt umfassen seine Daten mehr als {limit} GB.',
      workouts:
        '{count, plural, one {# Kardio-Einheit} other {# Kardio-Einheiten}} zu importieren',
      byType: '{name}: {count}',
      duplicates:
        '{count, plural, one {# Einheit, die schon in deinem Verlauf steht, wird übersprungen} other {# Einheiten, die schon in deinem Verlauf stehen, werden übersprungen}}',
      strengthSkipped:
        '{count, plural, one {# Krafteinheit wird übersprungen} other {# Krafteinheiten werden übersprungen}}',
      invalidSkipped:
        '{count, plural, one {# Einheit ohne brauchbares Datum oder brauchbare Dauer wird übersprungen} other {# Einheiten ohne brauchbares Datum oder brauchbare Dauer werden übersprungen}}',
      conflicts:
        '{count, plural, one {# Einheit kann nicht importiert werden} other {# Einheiten können nicht importiert werden}}: Eine deiner Übungen, die kein Kardio ist, trägt bereits diesen Namen',
      bodyMass:
        'Auch {count, plural, one {# Körpergewichtseintrag} other {# Körpergewichtseinträge}} importieren',
      bodyMassDuplicates:
        '{count, plural, one {# Körpergewichtseintrag an einem bereits erfassten Tag wird übersprungen} other {# Körpergewichtseinträge an bereits erfassten Tagen werden übersprungen}}',
      done:
        '{sessions, plural, one {# Einheit} other {# Einheiten}} importiert{weights, plural, =0 {} one {, # Körpergewichtseintrag} other {, # Körpergewichtseinträge}}{skipped, plural, =0 {.} other { (# übersprungen).}}',
    },
    strava: {
      description:
        'Übernimm deine Aktivitäten aus Strava: {hint}. Prüfe hier die Vorschau und bestätige dann.',
      chooseFile: 'Strava-Archiv auswählen',
      privacy:
        'Das Archiv wird auf diesem Gerät entpackt: Nur die Aktivitätsdateien (FIT, GPX, TCX) werden an deinen GymCoach-Server gesendet; Fotos und alles andere werden nie gelesen. Importe sind auf 10 Anfragen pro Minute begrenzt, ein langer Verlauf dauert daher eine Weile: Lass diesen Tab geöffnet. Aktivitäten, die schon in deinem Verlauf sind, werden nicht doppelt importiert.',
      checking:
        'Archiv wird geprüft: {read} von {total} MB, {count, plural, one {# Aktivität} other {# Aktivitäten}} geprüft',
      importing:
        'Import läuft: {read} von {total} MB, {count, plural, one {# Aktivität} other {# Aktivitäten}} gesendet',
      waiting: 'Importlimit erreicht, weiter in {seconds} s',
      cancelled: 'Import abgebrochen. Es wurde nichts importiert.',
      cancelledAfterStart:
        'Import abgebrochen. Die bereits importierten Aktivitäten bleiben in deinem Verlauf.',
      notZip:
        'Diese Datei ist kein ZIP-Archiv. Wähle die ZIP-Datei, die Strava dir per E-Mail geschickt hat.',
      notStrava:
        'Dieses Archiv enthält weder activities.csv noch einen Ordner activities. Wähle die ZIP-Datei, die Strava dir per E-Mail geschickt hat.',
      unreadable: 'Dieses Archiv konnte nicht gelesen werden.',
      tooManyFiles:
        'Dieses Archiv enthält mehr als {limit, number} Dateien und kann hier nicht gelesen werden.',
      activities:
        '{count, plural, one {# Aktivität wird importiert} other {# Aktivitäten werden importiert}}',
      byType: '{name}: {count}',
      duplicates:
        '{count, plural, one {# Aktivität ist schon in deinem Verlauf und wird übersprungen} other {# Aktivitäten sind schon in deinem Verlauf und werden übersprungen}}',
      withoutFile:
        '{count, plural, one {# Aktivität ohne Datei (bei Strava von Hand eingetragen) wird übersprungen} other {# Aktivitäten ohne Datei (bei Strava von Hand eingetragen) werden übersprungen}}',
      unsupported:
        '{count, plural, one {# Datei in einem Format, das GymCoach nicht liest, wird übersprungen} other {# Dateien in einem Format, das GymCoach nicht liest, werden übersprungen}}',
      tooLarge:
        '{count, plural, one {# Datei über 5 MB wird übersprungen} other {# Dateien über 5 MB werden übersprungen}}',
      unreadableFiles:
        '{count, plural, one {# Datei konnte nicht gelesen werden und wird übersprungen} other {# Dateien konnten nicht gelesen werden und werden übersprungen}}',
      skippedFiles: 'Dateien, die übersprungen werden',
      done:
        '{sessions, plural, one {# Aktivität importiert} other {# Aktivitäten importiert}}{skipped, plural, =0 {.} other { (# übersprungen).}}',
    },
  },
  mcp: {
    title: 'ChatGPT und MCP',
    description:
      'Verbinde einen externen AI-Agenten mit deinen GymCoach-Daten. Tokens können jederzeit widerrufen werden.',
    keyName: 'Verbindungsname',
    create: 'Verbindung erstellen',
    created: 'MCP-Verbindung erstellt.',
    createError: 'MCP-Verbindung konnte nicht erstellt werden.',
    permissions: 'Berechtigungen zum Ändern gespeicherter Daten',
    permissionsDescription:
      'Lesen ist immer erlaubt. Aktiviere nur, was diese Verbindung ändern darf; der Agent zeigt jede Änderung trotzdem zuerst zur Bestätigung an. Berechtigungen lassen sich später nicht ändern: Erstelle stattdessen eine neue Verbindung.',
    scopes: {
      programsWrite: {
        name: 'Programme',
        description:
          'Programme, ihre Workouts und Übungen erstellen und bearbeiten sowie ein Programm aktivieren.',
      },
      equipmentWrite: {
        name: 'Gym-Ausrüstung',
        description:
          'Freihanteln, Ausrüstung und ihre Fotos sowie die bei vergangenen Sätzen aufgezeichnete Ausrüstung aktualisieren.',
      },
      profileWrite: {
        name: 'Profil',
        description:
          'Profileigenschaften wie dein aktuelles Körpergewicht aktualisieren.',
      },
      sessionsWrite: {
        name: 'Trainingsverlauf',
        description:
          'Vergangene Workouts mit ihren Übungen und Sätzen eintragen. Gespeicherte Einheiten werden nie geändert oder gelöscht. Eingetragene Sätze zählen für deine Rekorde, Ziele und die Empfehlungen des Coachs.',
      },
    },
    readyTitle: 'ChatGPT-Connector-URL ist fertig',
    readyDescription:
      'Kopiere sie jetzt. Der geheime Teil wird nur einmal angezeigt. Wähle in ChatGPT keine Authentifizierung, da die URL bereits ein privates Token enthält.',
    copied: 'Connector-URL kopiert.',
    copy: 'Connector-URL kopieren',
    activeKeys: 'Aktive Verbindungen',
    noKeys: 'Noch keine MCP-Verbindungen.',
    grants: 'Darf ändern: {scopes}',
    readOnly: 'Nur lesen',
    lastUsed: 'verwendet {date}',
    revoke: 'Verbindung widerrufen',
    revoked: 'MCP-Verbindung widerrufen.',
    revokeError: 'MCP-Verbindung konnte nicht widerrufen werden.',
    activity: {
      show: 'Letzte Aufrufe',
      hide: 'Letzte Aufrufe ausblenden',
      title: 'Letzte Schreibaufrufe dieser Verbindung',
      loading: 'Wird geladen...',
      empty: 'Noch keine Schreibaufrufe.',
      error: 'Die letzten Aufrufe konnten nicht geladen werden.',
      outcome: {
        ok: 'Ausgeführt',
        refused: 'Abgelehnt',
        error: 'Fehlgeschlagen',
      },
    },
  },
} satisfies MessageShape<typeof english>;

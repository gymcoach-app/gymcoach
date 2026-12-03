import { exercises as english } from '../en/exercises';
import type { MessageShape } from '@/i18n/message-types';

export const exercises = {
  title: 'Oefeningen',
  savedCount:
    '{count, plural, =0 {Geen oefeningen opgeslagen.} one {# oefening opgeslagen.} other {# oefeningen opgeslagen.}}',
  search: 'Oefeningen zoeken op naam',
  emptyTitle: 'Geen oefeningen',
  emptyDescription:
    'De catalogus is leeg. Voeg je eerste oefening toe om die in een programma te gebruiken.',
  noMatchTitle: 'Geen oefeningen gevonden',
  noMatchDescription:
    'Geen oefening heeft een naam die overeenkomt met “{query}”. Probeer een andere zoekterm.',
  restSeconds: 'rust {seconds}s',
  editTitle: 'Oefening bewerken',
  addTitle: 'Oefening toevoegen',
  formDescription: 'Vul de naam, spiergroep en categorie in.',
  muscleGroup: 'Spiergroep',
  category: 'Categorie',
  equipmentType: 'Soort materiaal',
  defaultRest: 'Standaardrust (seconden)',
  bodyweight: 'Oefening met lichaamsgewicht',
  bodyweightDescription:
    'Bij optrekken, dips en push-ups telt je lichaamsgewicht mee in de effectieve tonnage. Vul alleen het extra gewicht in; gebruik een negatieve waarde voor ondersteuning.',
  notes: 'Notities / instructies (optioneel)',
  created: 'Oefening aangemaakt.',
  updated: 'Oefening bijgewerkt.',
  deleted: 'Oefening verwijderd.',
  saveError: 'Kon de oefening niet opslaan.',
  deleteError: 'Kon de oefening niet verwijderen.',
  favorites: 'Favorieten',
  favorite: '{name} toevoegen aan favorieten',
  unfavorite: '{name} verwijderen uit favorieten',
  favoriteError: 'Kon je favorieten niet bijwerken.',
  deleteTitle: 'Deze oefening verwijderen?',
  deleteDescription:
    '{name} wordt uit de catalogus verwijderd. Dat kan niet zolang de oefening in een programma of in je trainingsgeschiedenis staat.',
  deleting: 'Verwijderen...',
  media: {
    button: 'Techniek',
    open: 'Techniek van {name} bekijken',
    description:
      'De begin- en eindpositie wisselen automatisch af. Pauzeer om een positie rustig te bekijken.',
    start: 'Begin',
    finish: 'Eind',
    startAlt: '{name} beginpositie',
    finishAlt: '{name} eindpositie',
    showStart: 'Beginpositie tonen',
    showFinish: 'Eindpositie tonen',
    play: 'Animatie afspelen',
    pause: 'Animatie pauzeren',
    similarVariant: 'Vergelijkbare variant',
    equipment: 'Materiaal',
    equipmentDescription:
      'Benodigd materiaal: {equipment}. De beelden laten ook zien hoe het materiaal of de machine eruit moet zien en moet staan.',
    disclaimer:
      'Gebruik de beelden als visuele referentie, niet als vervanging van een trainer. Stop als de beweging scherpe pijn doet.',
    source: 'Bron: {source} · {license}',
    missing:
      'Er is nog geen gecontroleerd lokaal beeldmateriaal gekoppeld aan deze eigen oefening.',
    searchCommons: 'Zoeken op Wikimedia Commons',
    unavailable:
      'Deze afbeelding kon niet worden geladen. Afbeeldingen die je al online hebt bekeken, blijven offline beschikbaar.',
  },
  detail: {
    back: 'Terug naar oefeningen',
    backToSession: 'Terug naar training',
    information: 'Over deze oefening',
    muscle: 'Primaire spiergroep',
    equipment: 'Materiaal',
    defaultRest: 'Standaardrust',
    seconds: 'sec',
    history: 'Trainingsgeschiedenis',
    openChart: 'Voortgangsgrafiek',
    noHistory: 'Nog geen voltooide sets voor deze oefening.',
    openSession: 'Training openen',
  },
  // Catalog filters (issue #402).
  filters: {
    title: 'Filters',
    muscles: '{count, plural, =0 {Spieren} other {Spieren (#)}}',
    muscleListLabel: 'Filteren op spiergroep',
    muscleHint: 'Tik op een spier in de figuur of kies hem in de lijst.',
    otherHint: 'Cardio en niet-ingedeelde oefeningen staan onder Overig.',
    gymOnly: 'Alleen wat mijn sportschool heeft',
    gymSelect: 'Sportschool',
    gymRule:
      'Vergeleken met het materiaal dat voor {gym} is opgeslagen. Oefeningen met dumbbells en met een barbell worden verborgen als de sportschool die gewichten niet heeft, net als elke oefening die voor deze sportschool als niet beschikbaar is gemarkeerd. Oefeningen met lichaamsgewicht, op machines, aan de kabel en cardio, en oefeningen zonder vast materiaaltype, blijven in de lijst.',
    gymEmpty:
      'Voor {gym} is nog geen materiaal opgeslagen. Daarom worden oefeningen met dumbbells en met een barbell verborgen, net als elke oefening die voor deze sportschool als niet beschikbaar is gemarkeerd. Oefeningen met lichaamsgewicht, op machines, aan de kabel en cardio, en oefeningen zonder vast materiaaltype, blijven in de lijst.',
    noGym:
      'Sla een sportschool met het materiaal op om alleen de oefeningen te zien die je daar kunt doen.',
    manageGyms: 'Sportscholen en materiaal',
    clear: 'Filters wissen',
    noResultsTitle: 'Geen oefeningen voor deze filters',
    noResultsDescription:
      'Niets in de catalogus past tegelijk bij de zoekopdracht, de spieren en het materiaal van de sportschool.',
    resultCount:
      '{count, plural, =0 {Geen oefeningen getoond.} one {# oefening getoond.} other {# oefeningen getoond.}}',
  },
  muscleGroups: {
    chest: 'Borst',
    backWidth: 'Rug (breedte)',
    backThickness: 'Rug (dikte)',
    shouldersFront: 'Voorkant schouders',
    shouldersLateral: 'Zijkant schouders',
    shouldersRear: 'Achterkant schouders',
    biceps: 'Biceps',
    triceps: 'Triceps',
    forearms: 'Onderarmen',
    quads: 'Quadriceps',
    hamstrings: 'Hamstrings',
    glutes: 'Bilspieren',
    calves: 'Kuiten',
    abs: 'Buikspieren',
    lowerBack: 'Onderrug',
    other: 'Overig',
  },
  categories: {
    compound: 'Samengesteld',
    isolation: 'Isolatie',
    cardio: 'Cardio',
  },
  equipmentTypes: {
    dumbbell: 'Dumbbells',
    barbell: 'Barbell',
    machine: 'Machine',
    cable: 'Kabelstation',
    bodyweight: 'Lichaamsgewicht',
    cardio: 'Cardioapparatuur',
    other: 'Overig / onbeperkt',
  },
  equipmentTypesShort: {
    dumbbell: 'Dumbbells',
    barbell: 'Barbell',
    machine: 'Machine',
    cable: 'Kabel',
    bodyweight: 'Lichaamsgewicht',
    cardio: 'Cardioapparaat',
    other: 'Elk materiaal',
  },
} satisfies MessageShape<typeof english>;

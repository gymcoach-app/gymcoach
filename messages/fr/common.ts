import { common as english } from '../en/common';
import type { MessageShape } from '@/i18n/message-types';

export const common = {
  generatedSessionsProgram: 'Séances générées',
  generatedSession: 'Séance générée',
  metadata: {
    description: 'Suivi de musculation et coach IA personnel.',
  },
  actions: {
    add: 'Ajouter',
    apply: 'Appliquer',
    back: 'Retour',
    cancel: 'Annuler',
    close: 'Fermer',
    confirm: 'Confirmer',
    continue: 'Continuer',
    create: 'Créer',
    delete: 'Supprimer',
    download: 'Télécharger',
    edit: 'Modifier',
    finish: 'Terminer',
    generate: 'Générer',
    import: 'Importer',
    loading: 'Chargement...',
    refresh: 'Actualiser',
    remove: 'Retirer',
    resume: 'Reprendre',
    retry: 'Réessayer',
    save: 'Enregistrer',
    saving: 'Enregistrement...',
    start: 'Démarrer',
    upload: 'Envoyer',
    view: 'Voir',
  },
  fields: {
    description: 'Description',
    email: 'Email',
    name: 'Nom',
    notes: 'Notes',
    password: 'Mot de passe',
  },
  states: {
    active: 'Actif',
    completed: 'Terminé',
    empty: 'vide',
    inactive: 'Inactif',
    no: 'Non',
    optional: 'Facultatif',
    yes: 'Oui',
  },
  counts: {
    exercises: '{count, plural, =0 {Aucun exercice} one {# exercice} other {# exercices}}',
    pending: '{count, plural, one {# en attente} other {# en attente}}',
    sessions: '{count, plural, =0 {Aucune séance} one {# séance} other {# séances}}',
    sets: '{count, plural, =0 {Aucune série} one {# série} other {# séries}}',
    workouts: '{count, plural, =0 {Aucune séance} one {# séance} other {# séances}}',
  },
  days: {
    monday: 'Lundi',
    tuesday: 'Mardi',
    wednesday: 'Mercredi',
    thursday: 'Jeudi',
    friday: 'Vendredi',
    saturday: 'Samedi',
    sunday: 'Dimanche',
  },
  language: {
    label: 'Langue',
    change: 'Changer de langue',
    description: 'Choisissez la langue de l’interface GymCoach.',
    english: 'Anglais',
    french: 'Français',
    russian: 'Russe',
    german: 'Allemand',
    spanish: 'Espagnol',
    portuguese: 'Portugais',
    italian: 'Italien',
    dutch: 'Néerlandais',
    polish: 'Polonais',
    turkish: 'Turc',
    chinese: 'Chinois simplifié',
    japanese: 'Japonais',
    error: 'Impossible de changer la langue.',
  },
  units: {
    bpm: '{value} bpm',
    incline: 'pente {value}',
    level: 'niveau {value}',
  },
  theme: {
    dark: 'Sombre',
    light: 'Clair',
    system: 'Système',
    switchToDark: 'Passer en mode sombre',
    switchToLight: 'Passer en mode clair',
  },
  offline: {
    offline: 'Hors ligne',
    syncNow: 'Synchroniser maintenant',
    syncing: 'Synchronisation de {count}...',
    pending: 'Hors ligne · {count, plural, one {# en attente} other {# en attente}}',
    // Legacy sets the sync stopped sending for this account (issue #496).
    unsentTitle: "Séries qui n'ont pas pu être envoyées",
    unsentDescription:
      "Des séries enregistrées sur cet appareil n'ont pas pu être envoyées ({count}) : leur séance est introuvable dans votre compte. Si quelqu'un d'autre utilise GymCoach sur cet appareil, elles sont peut-être les siennes et seront envoyées quand cette personne se connectera. Ne les supprimez que si personne n'en a besoin.",
    unsentKeep: 'Conserver',
    unsentDiscard: 'Supprimer',
    unsentDiscardError: 'Impossible de supprimer les séries. Veuillez réessayer.',
  },
  errors: {
    generic: 'Une erreur est survenue. Veuillez réessayer.',
  },
  // A failed AI provider call, by class (issue #571). {variable} is the name
  // of an environment variable, never its value.
  aiErrors: {
    invalidKey:
      "Le fournisseur d'IA a refusé la clé API. Vérifiez {variable} dans votre .env et redémarrez.",
    quota:
      "Le fournisseur d'IA a refusé la requête : limite de débit atteinte ou crédits épuisés. Patientez un instant et réessayez, ou vérifiez les crédits de votre compte fournisseur.",
    model:
      "Le fournisseur d'IA a refusé la requête. Vérifiez le nom du modèle dans {variable}, ou choisissez un autre modèle.",
    invalidOutput:
      "Le modèle d'IA a répondu, mais la réponse est inutilisable (JSON invalide, ou valeurs hors des plages autorisées). Réessayez, ou choisissez un modèle plus performant.",
    outage: "Le fournisseur d'IA est indisponible pour le moment. Réessayez plus tard.",
    timeout: "Le fournisseur d'IA n'a pas répondu à temps. Réessayez.",
    timeoutWithVariable:
      "Le fournisseur d'IA n'a pas répondu à temps. Réessayez ; un modèle lent peut demander un délai plus long : augmentez {variable} (millisecondes).",
    timeoutUpstream:
      "Une passerelle ou un proxy devant le modèle d'IA a cessé d'attendre la réponse. Réessayez, ou augmentez le délai d'attente de cette passerelle ou du serveur du modèle.",
    connection:
      "Le fournisseur d'IA est injoignable. Vérifiez que le serveur du modèle tourne et que son adresse est accessible depuis l'application.",
    truncated:
      "La réponse de l'IA a été coupée : le modèle a épuisé ses jetons de sortie. Augmentez {variable} ou réessayez.",
    notConfigured:
      "Le fournisseur d'IA est mal configuré. Vérifiez {variable} dans votre .env et redémarrez.",
    unknown:
      "La requête à l'IA a échoué. Réessayez ; si le problème persiste, consultez le journal du serveur.",
    detailStatus: 'Statut du fournisseur : HTTP {status}.',
    detailField: 'Champ invalide : {field} (règle : {rule}).',
    detailRule: 'Règle : {rule}.',
  },
} satisfies MessageShape<typeof english>;

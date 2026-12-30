# Japanese localization

## Language selection

Select Japanese in the language menu on the sign-in screen or in Settings.
The browser remembers the selection and defaults to English when no preference is saved.

Japanese covers sign-in and registration, Home, workout logging, history, progress,
exercises, programs, Coach, Settings, and the import interface. The built-in
dictionaries provide display names for standard exercises, recognized exercise
imports, program presets, and generated day or week names. Unrecognized names
are displayed as entered.

AI prompts and responses, external service names, server errors displayed directly
by the interface, and imported source data may appear in their original language.

## Files

| Path | Responsibility |
| --- | --- |
| `i18n/config.ts` | Registers locale `ja` with the native label `日本語`. |
| `i18n/messages.ts`, `messages/ja/` | Load the Japanese messages with the same keys as the English messages. |
| `components/shared/language-selector.tsx`, `messages/*/common.ts` | Provide the language option and its display label. |
| `i18n/request.ts`, `app/layout.tsx` | Resolve the locale from the cookie and use it for translations and HTML `lang`. |
| `i18n/exercise-names.ts`, `i18n/training-names.ts` | Translate recognized exercise and training names for display. |
| `lib/home-insight.ts` | Select the messages for personal records and deload guidance on Home. |
| `lib/i18n.test.ts`, `lib/locale-route.test.ts` | Cover message keys, ICU variables and branches, and the locale endpoint. |
| `lib/exercise-names.test.ts`, `lib/training-names.test.ts` | Cover translated built-in names and preserve custom names. |

## Locale endpoint

`POST /api/locale` accepts `{"locale":"ja"}`, returns HTTP 200 with
`{"locale":"ja"}`, and sets the site-wide `gymcoach.locale=ja` cookie for one year.
The endpoint follows the existing origin check and cookie settings. An unsupported
locale returns HTTP 400.

Changing the language from the interface clears the relevant page cache and reloads
the page. The database schema, stored names, API identifiers, and CSV headers are unchanged.

## Updating translations

Add new English message keys to the Japanese messages as well. Preserve ICU
variables, select option identifiers, and exact-number branches like `=0`.
Japanese quantities use the `other` plural branch.

Run the locale checks with:

```sh
npm test -- lib/i18n.test.ts lib/locale-route.test.ts lib/exercise-names.test.ts lib/training-names.test.ts
```

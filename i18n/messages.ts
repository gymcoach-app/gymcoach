import type { Locale } from './config';
import type englishMessages from '@/messages/en';

type AppMessages = typeof englishMessages;

const loaders = {
  en: () => import('@/messages/en').then((module) => module.default),
  fr: () => import('@/messages/fr').then((module) => module.default),
  ru: () => import('@/messages/ru').then((module) => module.default),
  de: () => import('@/messages/de').then((module) => module.default),
  es: () => import('@/messages/es').then((module) => module.default),
  pt: () => import('@/messages/pt').then((module) => module.default),
  it: () => import('@/messages/it').then((module) => module.default),
  nl: () => import('@/messages/nl').then((module) => module.default),
  pl: () => import('@/messages/pl').then((module) => module.default),
  tr: () => import('@/messages/tr').then((module) => module.default),
  'zh-CN': () => import('@/messages/zh-CN').then((module) => module.default),
  ja: () => import('@/messages/ja').then((module) => module.default),
} satisfies Record<Locale, () => Promise<AppMessages>>;

export async function loadMessages(locale: Locale): Promise<AppMessages> {
  return loaders[locale]();
}

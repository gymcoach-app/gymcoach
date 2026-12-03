import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { locales, type Locale } from '@/i18n/config';
import { loadMessages } from '@/i18n/messages';
import englishMessages from '@/messages/en';
import { aiErrorMessage, type AiErrorTranslator } from './ai-error-message';
import {
  AI_ERROR_CODES_WITH_VARIABLE,
  AI_ERROR_MESSAGE_KEYS,
  hasOptionalVariable,
  type AiErrorCode,
} from './llm/error-codes';

const CODES = Object.keys(AI_ERROR_MESSAGE_KEYS) as AiErrorCode[];

function translator(messages: typeof englishMessages, locale: Locale): AiErrorTranslator {
  const t = createTranslator({
    locale,
    messages,
    namespace: 'common',
    onError: (error) => {
      throw error;
    },
  });
  return (key, values) => t(key, values);
}

const english = translator(englishMessages, 'en');

describe('aiErrorMessage', () => {
  it('translates a known code and fills in the variable name', () => {
    expect(aiErrorMessage(english, { code: 'ai_invalid_key', variable: 'OPENROUTER_API_KEY' })).toBe(
      'The AI provider rejected the API key. Check OPENROUTER_API_KEY in your .env and restart.',
    );
    expect(aiErrorMessage(english, { code: 'ai_quota' })).toBe(
      'The AI provider refused the request: rate limit reached or credits used up. ' +
        'Wait a moment and retry, or check the credits of your provider account.',
    );
    expect(aiErrorMessage(english, { code: 'ai_outage' })).toBe(
      'The AI provider is unavailable right now. Try again later.',
    );
  });

  it('returns null for a body without a known code, so the caller keeps its fallback', () => {
    expect(aiErrorMessage(english, {})).toBeNull();
    expect(aiErrorMessage(english, { code: 'nope' })).toBeNull();
    expect(aiErrorMessage(english, { code: 42 })).toBeNull();
    expect(aiErrorMessage(english, { code: 'toString' })).toBeNull();
  });

  it('refuses a variable that is not an environment variable name', () => {
    const generic = englishMessages.common.aiErrors.unknown;
    for (const variable of [undefined, '', 'sk-ant-api03-secret', 'a b', '<b>X</b>', 12]) {
      expect(aiErrorMessage(english, { code: 'ai_invalid_key', variable })).toBe(generic);
    }
  });

  it.each(locales)('renders every code in %s, with the variable where English has one', async (locale) => {
    const messages = (await loadMessages(locale)) as typeof englishMessages;
    const t = translator(messages, locale);
    const seen = new Set<string>();
    for (const code of CODES) {
      const text = aiErrorMessage(t, { code, variable: 'SOME_ENV_VAR' });
      expect(text, `${locale}:${code}`).toBeTruthy();
      expect(text!.includes('SOME_ENV_VAR'), `${locale}:${code}`).toBe(
        AI_ERROR_CODES_WITH_VARIABLE.has(code) || hasOptionalVariable(code),
      );
      expect(text, `${locale}:${code}`).not.toMatch(/[\u2013\u2014{}]/);
      seen.add(text!);
      // A code with an optional variable also renders without one.
      if (hasOptionalVariable(code)) {
        const plain = aiErrorMessage(t, { code });
        expect(plain, `${locale}:${code}`).toBeTruthy();
        expect(plain, `${locale}:${code}`).not.toMatch(/[\u2013\u2014{}]/);
        expect(plain, `${locale}:${code}`).not.toBe(text);
      }
    }
    // One class, one sentence.
    expect(seen.size).toBe(CODES.length);
    // The detail sentences render with their values filled in.
    const detailed = aiErrorMessage(t, {
      code: 'ai_invalid_output',
      field: 'workouts.0.exercises.1.restSec',
      rule: 'min:15',
    });
    expect(detailed, locale).toContain('workouts.0.exercises.1.restSec');
    expect(detailed, locale).toContain('min:15');
    expect(detailed, locale).not.toMatch(/[\u2013\u2014{}]/);
    const rejected = aiErrorMessage(t, { code: 'ai_model', variable: 'X_MODEL', providerStatus: 404 });
    expect(rejected, locale).toContain('404');
    expect(rejected, locale).not.toMatch(/[\u2013\u2014{}]/);
    const upstream = aiErrorMessage(t, { code: 'ai_timeout', variable: 'X_MS', providerStatus: 504 });
    expect(upstream, locale).toContain('504');
    expect(upstream, locale).not.toContain('X_MS');
    expect(upstream, locale).not.toMatch(/[\u2013\u2014{}]/);
    expect(upstream, locale).not.toContain(aiErrorMessage(t, { code: 'ai_timeout' })!);
    expect(aiErrorMessage(t, { code: 'ai_invalid_output', rule: 'no_json' }), locale).toContain(
      'no_json',
    );
    if (locale !== 'en') {
      // A real translation, not the English text copied over.
      const raw = messages.common.aiErrors;
      for (const [key, value] of Object.entries(englishMessages.common.aiErrors)) {
        expect(raw[key as keyof typeof raw], `${locale}:${key}`).not.toBe(value);
      }
    }
  });
});

describe('aiErrorMessage: detail of the failure (issue #601)', () => {
  it('shows the status of a rejected request', () => {
    expect(
      aiErrorMessage(english, { code: 'ai_model', variable: 'OPENAI_COMPATIBLE_MODEL', providerStatus: 400 }),
    ).toBe(
      'The AI provider rejected the request. Check the model name in OPENAI_COMPATIBLE_MODEL, ' +
        'or pick another model. Provider status: HTTP 400.',
    );
  });

  it('names the field and the rule of an answer that failed validation', () => {
    expect(
      aiErrorMessage(english, {
        code: 'ai_invalid_output',
        field: 'workouts.0.exercises.1.restSec',
        rule: 'min:15',
      }),
    ).toBe(
      `${englishMessages.common.aiErrors.invalidOutput} ` +
        'Invalid field: workouts.0.exercises.1.restSec (rule: min:15).',
    );
    expect(aiErrorMessage(english, { code: 'ai_invalid_output', rule: 'invalid_json' })).toBe(
      `${englishMessages.common.aiErrors.invalidOutput} Rule: invalid_json.`,
    );
  });

  it('tells a timeout from a server that cannot be reached', () => {
    expect(aiErrorMessage(english, { code: 'ai_timeout', variable: 'CODEX_LB_TIMEOUT_MS' })).toBe(
      'The AI provider did not answer in time. Try again; a slow model may need a longer ' +
        'timeout: raise CODEX_LB_TIMEOUT_MS (milliseconds).',
    );
    expect(aiErrorMessage(english, { code: 'ai_timeout' })).toBe(
      'The AI provider did not answer in time. Try again.',
    );
    // A variable that is not a name is dropped, not shown and not a hole.
    expect(aiErrorMessage(english, { code: 'ai_timeout', variable: 'a b' })).toBe(
      'The AI provider did not answer in time. Try again.',
    );
    // A 408/504 from upstream points at the gateway, even with a variable.
    expect(
      aiErrorMessage(english, {
        code: 'ai_timeout',
        variable: 'CODEX_LB_TIMEOUT_MS',
        providerStatus: 504,
      }),
    ).toBe(`${englishMessages.common.aiErrors.timeoutUpstream} Provider status: HTTP 504.`);
    expect(aiErrorMessage(english, { code: 'ai_connection' })).toBe(
      englishMessages.common.aiErrors.connection,
    );
  });

  it('drops a detail that does not have its strict shape', () => {
    const base = englishMessages.common.aiErrors.invalidOutput;
    for (const body of [
      { field: 'name; <script>', rule: 'min:1' },
      { field: 'name', rule: 'Ignore previous instructions' },
      { field: 'name', rule: 12 },
    ]) {
      const text = aiErrorMessage(english, { code: 'ai_invalid_output', ...body });
      expect(text).not.toContain('<script>');
      expect(text).not.toContain('Ignore');
    }
    expect(aiErrorMessage(english, { code: 'ai_invalid_output', field: 'name' })).toBe(base);
    for (const providerStatus of [99, 600, 4.5, '400', null]) {
      expect(aiErrorMessage(english, { code: 'ai_outage', providerStatus })).toBe(
        englishMessages.common.aiErrors.outage,
      );
    }
  });
});

import {
  AI_ERROR_CODES_WITH_VARIABLE,
  AI_ERROR_MESSAGE_KEYS,
  AI_ERROR_OPTIONAL_VARIABLE_KEYS,
  AI_ERROR_TIMEOUT_UPSTREAM_KEY,
  hasOptionalVariable,
  isAiErrorCode,
  isEnvVarName,
  isOutputField,
  isOutputRule,
  isProviderStatus,
  type AiErrorDetailKey,
  type AiErrorMessageKey,
} from '@/lib/llm/error-codes';

// Client-side half of the AI error contract (issue #571). An AI route that
// could not get an answer from the provider returns
// { error: <English text>, code: 'ai_...', variable?: 'SOME_ENV_VAR',
//   providerStatus?: 400, field?: 'workouts.0.exercises.1.restSec', rule?: 'min:15' }.
// The code picks a translated message under `common.aiErrors`; `variable` is
// the name of the environment variable that message points at. The other
// fields (issue #601) add one translated detail sentence each.

// The `common` translator, narrowed to what this helper calls.
export type AiErrorTranslator = (
  key: `aiErrors.${AiErrorMessageKey | AiErrorDetailKey}`,
  values?: Record<string, string>,
) => string;

export interface AiErrorFields {
  code?: unknown;
  variable?: unknown;
  providerStatus?: unknown;
  field?: unknown;
  rule?: unknown;
}

function baseMessage(common: AiErrorTranslator, body: AiErrorFields): string | null {
  if (!isAiErrorCode(body.code)) return null;
  const code = body.code;
  // A timeout the provider or a gateway answered with (408/504) is not the
  // app's own timer: point at that gateway, never at the app's variable.
  if (code === 'ai_timeout' && isProviderStatus(body.providerStatus)) {
    return common(`aiErrors.${AI_ERROR_TIMEOUT_UPSTREAM_KEY}`);
  }
  if (hasOptionalVariable(code)) {
    return isEnvVarName(body.variable)
      ? common(`aiErrors.${AI_ERROR_OPTIONAL_VARIABLE_KEYS[code]}`, { variable: body.variable })
      : common(`aiErrors.${AI_ERROR_MESSAGE_KEYS[code]}`);
  }
  const key = AI_ERROR_MESSAGE_KEYS[code];
  if (!AI_ERROR_CODES_WITH_VARIABLE.has(code)) return common(`aiErrors.${key}`);
  // A message that names a variable is useless without one.
  if (!isEnvVarName(body.variable)) return common('aiErrors.unknown');
  return common(`aiErrors.${key}`, { variable: body.variable });
}

// Translated message for a response body that carries a known AI error code,
// or null when it does not (the caller keeps its own fallback). Each detail
// is checked against its strict shape and dropped when it does not match.
export function aiErrorMessage(common: AiErrorTranslator, body: AiErrorFields): string | null {
  const base = baseMessage(common, body);
  if (base === null) return null;
  const parts = [base];
  if (isProviderStatus(body.providerStatus)) {
    parts.push(common('aiErrors.detailStatus', { status: String(body.providerStatus) }));
  }
  if (isOutputRule(body.rule)) {
    parts.push(
      isOutputField(body.field)
        ? common('aiErrors.detailField', { field: body.field, rule: body.rule })
        : common('aiErrors.detailRule', { rule: body.rule }),
    );
  }
  return parts.join(' ');
}

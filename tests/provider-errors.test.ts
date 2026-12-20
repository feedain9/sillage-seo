import assert from 'node:assert/strict'
import test from 'node:test'
import { diagnose, type ProviderErrorKind } from '../src/provider-errors.ts'

test('les codes structurés distinguent débit, quota, facturation et accès', () => {
  const cases: [unknown, ProviderErrorKind][] = [
    [{ api_error_status: 429 }, 'rate_limit'],
    [{ api_error_status: 429, result: 'You exceeded your current quota.' }, 'quota'],
    [{ api_error_status: 429, errors: ['org_spend_limit_exceeded'] }, 'billing'],
    [{ type: 'rate_limit_error', code: 'credit_balance_exhausted' }, 'billing'],
    [{ type: 'rate_limit_error', code: 'organization_usage_limit_exceeded' }, 'quota'],
    [{ status: 'rejected', errorCode: 'credits_required' }, 'billing'],
    [{ type: 'result', subtype: 'error_max_budget_usd' }, 'billing'],
    [{ error: { code: 'insufficient_quota' } }, 'quota'],
    [{ error: { codexErrorInfo: 'usageLimitExceeded' } }, 'quota'],
    [{ error: { codexErrorInfo: 'contextWindowExceeded' } }, 'context'],
    [{ error: { codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } } } }, 'unavailable'],
    [{ error: { codexErrorInfo: 'unauthorized' } }, 'auth'],
    [{ api_error_status: 402 }, 'billing'],
    [{ api_error_status: 403 }, 'access'],
    [{ api_error_status: 413 }, 'context'],
    [{ api_error_status: 529 }, 'unavailable'],
    [{ api_error_status: 400 }, 'unknown'],
    [{ status: 'rejected', rateLimitType: 'five_hour' }, 'quota'],
    [{ status: 'rejected' }, 'rate_limit'],
    [{ startup_failure_reason: 'cli_version_too_old' }, 'configuration'],
    [{ startup_failure_reason: 'provider_not_allowed' }, 'access'],
    [{ error_code: 'enforced_spend_limit_reached' }, 'billing'],
    [{ error: 'account_on_hold' }, 'access'],
    [{ error: 'max_output_tokens' }, 'too_large'],
    [{ error: 'model_not_found' }, 'model'],
    [{ api_error_status: 429, code: 'slow_down' }, 'rate_limit'],
  ]
  for (const [event, kind] of cases)
    assert.equal(diagnose('claude', [event], '').kind, kind, JSON.stringify(event))
})

test('les messages connus donnent une consigne, sans recopier la sortie du CLI', () => {
  const cases: [string, ProviderErrorKind][] = [
    ["You've hit your limit · resets 9pm (Europe/Paris)", 'quota'],
    ['Claude AI usage limit reached', 'quota'],
    ["You've hit your weekly limit", 'quota'],
    ['You have exceeded your rate limit. Retry-After: 30', 'rate_limit'],
    ['HTTP 429 Too Many Requests', 'rate_limit'],
    ['Credit balance is too low', 'billing'],
    ['Not logged in · Please run /login', 'auth'],
    ['API Error: 401', 'auth'],
    ['Your OAuth token has expired.', 'auth'],
    ["The 'gpt-test' model is not supported when using Codex with a ChatGPT account.", 'model'],
    ['The requested model does not exist or you do not have access to it.', 'model'],
    ['Unsupported value for model_reasoning_effort', 'effort'],
    ['Invalid option --effort.', 'effort'],
    ['error: unexpected argument --disable found', 'configuration'],
    ["Unknown feature flag: 'apps'", 'configuration'],
    ['The prompt is too long.', 'context'],
    ['connection timed out', 'timeout'],
    ['getaddrinfo ENOTFOUND', 'network'],
    ['API Error: 529', 'unavailable'],
    ['Service temporarily unavailable', 'unavailable'],
    ['Unexpected EOF with no error code', 'unknown'],
  ]
  for (const [text, kind] of cases) {
    const err = diagnose('codex', [], text + ' user@example.test /profil-confidentiel')
    assert.equal(err.kind, kind, text)
    assert.doesNotMatch(
      String(err) + JSON.stringify(err),
      /example|confidentiel|Europe|gpt-test|--effort/,
    )
  }
})

test('seuls les délais valides sont communiqués et les horodatages absolus restent bornés', () => {
  const hint = (v: unknown) => diagnose('claude', [{ api_error_status: 429, error: v }], '').message
  assert.match(hint({ retry_after: 90 }), /2 min/)
  assert.match(hint({ message: 'Retry-After: 15' }), /15 s/)
  assert.match(hint({ message: 'Try again in 250ms' }), /1 s/)
  assert.match(hint({ message: 'Resets 1:15 pm (Europe/Paris)' }), /13 h 15/)
  const reset = Date.now() + 600000
  for (const resetsAt of [Math.ceil(reset / 1000), reset, new Date(reset).toISOString()]) {
    assert.match(hint({ resetsAt }), /heure locale/)
  }
  const none = hint({})
  for (const value of [-1, 0, Infinity, 'pas de date', {}, true, { toString: 'privé' }]) {
    assert.equal(hint({ resetsAt: value, retryAfter: value }), none)
  }
  assert.equal(hint({ resetsAt: Date.now() - 1 }), none)
  assert.equal(hint({ resetsAt: Date.now() + 60 * 86400000 }), none)
  assert.equal(hint({ message: 'Resets 26:75. Try again in 0s' }), none)
})

test('écarte les données du compte, les champs non pertinents et les raisons inventées', () => {
  const err = diagnose(
    'claude',
    [
      {
        type: 'result',
        account: { message: 'out of credits' },
        session_id: '429',
        usage: 'quota exceeded',
        tools: ['network error'],
      },
    ],
    '',
  )
  assert.equal(err.kind, 'unknown')
  assert.doesNotMatch(err.message, /quota|crédit|limite|429/i)
  assert.match(diagnose('claude', [{ api_error_status: 401 }], '').message, /claude auth login/)
  assert.match(diagnose('codex', [{ api_error_status: 401 }], '').message, /codex login/)
})

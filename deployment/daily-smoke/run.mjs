import { pathToFileURL } from 'node:url';
import { checkWeb, configurationErrors } from './web.mjs';
import { checkServices } from './services.mjs';

// Only our own fixed labels may reach Railway. Never include request/response
// data, exceptions, email addresses, tokens, full URLs or account identifiers.
const codes = new Set([
  ...configurationErrors,
  'login_required',
  'missing_password',
  'invalid_session',
  'invalid_json',
  'invalid_origin',
  'missing_entry',
  'invalid_asset',
  'health_failed',
  'unexpected_denial',
  'invalid_contacts',
  'missing_next_page',
  'repeated_page',
  'unexpected_match',
  'invalid_map',
  'invalid_catalogue',
  'access_missing',
  'network_error',
  'timeout',
  'quota_exhausted',
  'budget_exhausted',
  'auth_required',
  'request_timeout',
  'google_unavailable',
  'policy_unavailable',
  'paused',
  'not_ready',
  'invalid_search',
  'no_channels',
  'send_not_ready',
  'incomplete_search',
  'incomplete_calendar',
  'missing_email_attribute',
  'no_board',
  'invalid_miro_search',
  'gateway_not_ready',
  'listener_not_ready',
  'missing_gmail_source',
  'missing_database_key',
  'invalid_metadata',
  'missing_watch',
  'watch_expired',
  'missing_daily_claim',
  'incomplete_enrichment',
  'missing_model_settings',
  'wrong_model',
  'model_call_failed',
  'missing_treg_token',
  'missing_treg_team',
  'invalid_balance',
  'no_treg_credit',
]);
function safeReason(error) {
  if (error?.name === 'TimeoutError') return 'timeout';
  const code = error?.message;
  if (codes.has(code) || /^http_[1-5]\d\d$/.test(code)) return code;
  if (error?.name === 'TypeError') return 'request_failed';
  return 'check_failed';
}

// The cron process can exit as soon as the bot accepts the log. The bot owns
// delivery and records the outcome independently of these health checks.
async function reportToDiscord(lines, { env, fetchImpl, write }) {
  const secret = env.DAILY_SMOKE_SECRET;
  if (!env.RAILWAY_ENVIRONMENT_ID || !secret || secret.length < 32) return;
  let status = 'failed';
  try {
    const response = await fetchImpl(
      'http://discord-archive.railway.internal:3003/internal/daily-smoke',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/x-ndjson' },
        body: lines.join('\n'),
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (response.status === 202) status = 'accepted';
  } catch {
    // Keep the check totals and exit code even if the bot is unreachable.
  }
  write(JSON.stringify({ event: 'flock_smoke_discord', status }));
}

export async function runDailySmoke({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  write = console.log,
} = {}) {
  const counts = { pass: 0, fail: 0, unverified: 0 };
  const lines = [];
  function record(event) {
    const line = JSON.stringify(event);
    lines.push(line);
    write(line);
  }
  async function check(name, run) {
    const start = Date.now();
    let result = 'pass',
      reason;
    try {
      const outcome = await run();
      if (['no_activity', 'unconfirmed', 'private_network_only'].includes(outcome)) {
        result = 'unverified';
        reason = outcome;
      }
    } catch (error) {
      reason = safeReason(error);
      result = reason === 'login_required' ? 'unverified' : 'fail';
    }
    counts[result]++;
    record({ event: 'flock_smoke', check: name, result, reason, ms: Date.now() - start });
  }
  await Promise.all([
    checkWeb({ check, fetchImpl, password: env.SITE_ACCESS_PASSWORD }),
    checkServices({ check, fetchImpl, env, now }),
  ]);
  record({ event: 'flock_smoke_done', ...counts });
  await reportToDiscord(lines, { env, fetchImpl, write });
  return counts;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const counts = await runDailySmoke();
    if (counts.fail) process.exitCode = 1;
  } catch {
    console.error('{"event":"flock_smoke_aborted"}');
    process.exitCode = 1;
  }
}

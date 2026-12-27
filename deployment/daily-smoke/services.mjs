// Fixed hosts keep private headers out of redirects and provider-supplied URLs.
const db = 'https://jssehnrmqhstcrtxulpa.supabase.co/rest/v1/';
const day = 86_400_000;

export async function checkServices({ check, env, fetchImpl, now }) {
  async function read(url, headers = {}) {
    const res = await fetchImpl(url, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error('http_' + res.status);
    return res.json().catch(() => {
      throw new Error('invalid_json');
    });
  }
  async function metadata(table, params) {
    const key = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key) throw new Error('missing_database_key');
    const rows = await read(db + table + '?' + new URLSearchParams(params), {
      apikey: key,
      Authorization: 'Bearer ' + key,
    });
    if (!Array.isArray(rows)) throw new Error('invalid_metadata');
    return rows;
  }

  // The live Discord service retained its original Railway private DNS name.
  await check('discord_gateway', async () => {
    if (!env.RAILWAY_ENVIRONMENT_ID) return 'private_network_only';
    const result = await read('http://discord-archive.railway.internal:3003/healthz');
    if (result?.service !== 'discord-events' || result.status !== 'ready')
      throw new Error('gateway_not_ready');
  });
  await check('gmail_listener', async () => {
    const result = await read('https://gmail-events-production.up.railway.app/healthz');
    if (result?.service !== 'gmail-subscription' || result.status !== 'ready')
      throw new Error('listener_not_ready');
  });
  await check('gmail_watch', async () => {
    if (!env.AGENT_GMAIL_SOURCE_ID) throw new Error('missing_gmail_source');
    const [watch] = await metadata('agent_automation_state', {
      select: 'expires:data->>expiration',
      key: 'eq.subscription:gmail:' + env.AGENT_GMAIL_SOURCE_ID,
      limit: 1,
    });
    if (!Number.isSafeInteger(Number(watch?.expires))) throw new Error('missing_watch');
    if (Number(watch.expires) <= now) throw new Error('watch_expired');
  });

  // The 09:00 New York job advances this UTC day even when there are no senders.
  // A claim is distinct from successful completion. Dot also checks Railway exits.
  await check('enrichment_daily_claim', async () => {
    const [claim] = await metadata('contacts_enrichment_state', { select: 'budget_day', limit: 1 });
    const today = new Date(now).toISOString().slice(0, 10);
    if (claim?.budget_day !== today) throw new Error('missing_daily_claim');
  });
  await check('enrichment_results', async () => {
    const rows = await metadata('contacts_enrichment_jobs', {
      select: 'status,outcome',
      reservation_day: 'eq.' + new Date(now).toISOString().slice(0, 10),
      limit: 1000,
    });
    if (!rows.length) return 'no_activity';
    if (rows.some((r) => r.status !== 'completed' || !['hit', 'miss'].includes(r.outcome)))
      throw new Error('incomplete_enrichment');
  });

  await check('chat_model_access', async () => {
    if (!env.LLM_API_KEY || !/^[\w.-]+$/.test(env.LLM_MODEL || ''))
      throw new Error('missing_model_settings');
    const model = await read(
      'https://api.openai.com/v1/models/' + encodeURIComponent(env.LLM_MODEL),
      {
        Authorization: 'Bearer ' + env.LLM_API_KEY,
      },
    );
    if (model?.id !== env.LLM_MODEL) throw new Error('wrong_model');
  });
  await check('chat_recent_calls', async () => {
    const calls = await metadata('agent_model_calls', {
      select: 'status,http_status',
      agent: 'eq.chat',
      started_at: 'gte.' + new Date(now - day).toISOString(),
      order: 'started_at.desc',
      limit: 1,
    });
    if (!calls.length) return 'no_activity';
    const [call] = calls;
    if (call.status === 'failed')
      throw new Error(call.http_status === 401 ? 'http_401' : 'model_call_failed');
    if (call.status !== 'succeeded') return 'unconfirmed';
  });
  await check('treg_account', async () => {
    if (!env.TREG_TOKEN) throw new Error('missing_treg_token');
    const headers = { 'X-Treg-Token': env.TREG_TOKEN };
    const account = await read('https://treg.to/auth/me', headers);
    if (!Number.isSafeInteger(account?.org_id)) throw new Error('missing_treg_team');
    const balance = await read(
      'https://treg.to/orgs/' + account.org_id + '/balance?limit=1',
      headers,
    );
    if (balance?.org_id !== account.org_id || !Number.isFinite(balance.balance_micro))
      throw new Error('invalid_balance');
    if (balance.balance_micro <= 0) throw new Error('no_treg_credit');
  });
}

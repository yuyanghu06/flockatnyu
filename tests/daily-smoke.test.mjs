import assert from 'node:assert/strict';
import test from 'node:test';
import { runDailySmoke } from '../deployment/daily-smoke/run.mjs';
import { createSiteAuth, readSiteAuthConfig } from '../server/auth/site-auth.js';
import { createWebsite } from '../server/web.js';

const now = Date.parse('2026-12-22T18:30:00Z');
const origin = 'https://flock.techatnyu.org';
const env = {
  RAILWAY_ENVIRONMENT_ID: 'test',
  SITE_ACCESS_PASSWORD: 'PRIVATE password +&%',
  SUPABASE_SERVICE_ROLE_KEY: 'PRIVATE-db',
  AGENT_GMAIL_SOURCE_ID: '6c5568f0-956f-43a4-8686-9c202d5a1460',
  LLM_MODEL: 'test-model',
  LLM_API_KEY: 'PRIVATE-model',
  TREG_TOKEN: 'PRIVATE-treg',
};
const configured = { configured: true };
const readTools = {
  list_discord_channels: { channels: [{ channelId: '123' }] },
  search_gmail: { sources: [{ kind: 'gmail', title: 'PRIVATE message' }] },
  search_drive: { status: 'empty', sources: [] },
  list_calendar_events: { calendarContext: { events: [] }, coverage: { complete: true } },
  list_attio_attributes: { attioContext: { attributes: [{ slug: 'email_addresses' }] } },
  list_miro_boards: { boardContext: { boards: [{ boardId: 'PRIVATE-board' }] } },
  read_miro_board: {
    boardContext: { transport: 'mcp', upstream: 'canvas_search', payload: { results: [] } },
  },
};
const toolNames = [
  ...Object.keys(readTools),
  'search_contacts',
  'read_map_events',
  'search_treg_people',
  'enrich_treg_people',
  'send_gmail',
];

function contactPage(offset) {
  return {
    status: 'ready',
    totalCount: 2,
    coverage: { nextOffset: offset ? null : 1 },
    contacts: [
      {
        id: offset ? 'second' : 'first',
        fields: {
          first_name: 'Sample',
          last_name: 'Person',
          email: 'PRIVATE@nyu.edu',
          phone_number: '',
          workplace: '',
          notes: 'PRIVATE notes',
        },
      },
    ],
  };
}

// Use Flock's real password, origin and session checks. All business services
// reply in memory, and only the read-only tool routes below are available.
function apiResponse(request) {
  const { pathname, searchParams } = new URL(request.url);
  const tool = pathname.replace(/^\/api\/tools\//, '');
  if (request.method === 'POST' && Object.hasOwn(readTools, tool))
    return Response.json({ status: 'ready', ...readTools[tool] });
  const endpoints = {
    '/api/status': {
      access: { allowed: true },
      google: { allowed: true, ...configured },
      discord: { liveAllowed: true, liveConfigured: true },
      chat: configured,
      contacts: configured,
      treg: configured,
      attio: configured,
      miro: configured,
    },
    '/api/tools': { tools: toolNames.map((name) => ({ name })) },
    '/api/contacts': contactPage(searchParams.get('offset')),
    '/api/map/presence': {
      status: 'ok',
      buildings: [{ id: '1', name: 'Library', people: [], events: [] }],
      upcoming: [],
    },
    '/api/gmail/send-status': {
      status: 'ready',
      enabled: true,
      sent: false,
      accountVerified: true,
      sendScopeGranted: true,
      receiptStoreReady: true,
    },
  };
  return Response.json(endpoints[pathname] ?? {}, { status: endpoints[pathname] ? 200 : 404 });
}

const db = 'https://jssehnrmqhstcrtxulpa.supabase.co/rest/v1/';
const services = {
  'http://discord-archive.railway.internal:3003/healthz': {
    service: 'discord-events',
    status: 'ready',
  },
  'https://gmail-events-production.up.railway.app/healthz': {
    service: 'gmail-subscription',
    status: 'ready',
  },
  [db + 'agent_automation_state']: [{ expires: String(now + 60_000) }],
  [db + 'contacts_enrichment_state']: [{ budget_day: '2026-12-22' }],
  [db + 'contacts_enrichment_jobs']: [{ status: 'completed', outcome: 'miss' }],
  [db + 'agent_model_calls']: [{ status: 'succeeded', http_status: 200 }],
  'https://api.openai.com/v1/models/test-model': { id: env.LLM_MODEL },
  'https://treg.to/auth/me': { org_id: 45 },
  'https://treg.to/orgs/45/balance': { org_id: 45, balance_micro: 1000 },
};

async function simulate(override = () => {}, settings = {}) {
  const siteAuth = createSiteAuth({
    config: readSiteAuthConfig({
      ...env,
      PUBLIC_ORIGIN: origin,
      SITE_SESSION_SECRET: 'x'.repeat(32),
    }),
  });
  const website = createWebsite({ siteAuth, apiApp: { fetch: apiResponse } });
  const requests = [],
    lines = [];
  async function fetchImpl(url, init) {
    const req = new Request(url, init);
    const { origin: host, pathname } = new URL(url);
    requests.push(req);
    const failure = override(pathname, req);
    if (failure) return failure;
    if (host !== origin) {
      const data = services[host + pathname];
      return Response.json(data ?? {}, { status: data ? 200 : 404 });
    }
    if (pathname === '/')
      return new Response('<div id="app"></div><script src="/assets/main.js"></script>');
    if (pathname === '/assets/main.js')
      return new Response('void 0;', { headers: { 'Content-Type': 'text/javascript' } });
    return website.fetch(req);
  }
  const counts = await runDailySmoke({
    env: { ...env, ...settings },
    fetchImpl,
    now,
    write: (line) => lines.push(line),
  });
  assert.doesNotMatch(lines.join('\n'), /PRIVATE|__Host-tech_session|6c5568f0/);
  const events = lines.map((line) => JSON.parse(line));
  assert.deepEqual(events.pop(), { event: 'flock_smoke_done', ...counts });
  for (const [status, count] of Object.entries(counts))
    assert.equal(events.filter((e) => e.result === status).length, count);
  const results = Object.fromEntries(events.map((e) => [e.check, e]));
  return { counts, requests, results };
}

test('daily run signs in and checks read access without sending mail, buying leads or running a model', async () => {
  const { counts, requests, results } = await simulate();
  assert.equal(counts.fail, 0);
  assert.equal(counts.unverified, 0);
  for (const name of [
    'web_private',
    'web_login',
    'discord_gateway',
    'gmail_listener',
    'gmail_watch',
    'enrichment_results',
    'chat_recent_calls',
    'map_presence',
    'contacts_search',
    'gmail_send_readiness',
    'drive_search',
    'calendar_list',
    'miro_search',
    'attio_people',
  ])
    assert.equal(results[name]?.result, 'pass', name);
  const posts = [];
  for (const req of requests) {
    const url = new URL(req.url);
    const database = req.url.startsWith(db);
    const bearer = database
      ? env.SUPABASE_SERVICE_ROLE_KEY
      : url.hostname === 'api.openai.com'
        ? env.LLM_API_KEY
        : null;
    assert.equal(req.headers.get('authorization'), bearer ? 'Bearer ' + bearer : null);
    assert.equal(req.headers.get('apikey'), database ? env.SUPABASE_SERVICE_ROLE_KEY : null);
    assert.equal(
      req.headers.get('x-treg-token'),
      url.hostname === 'treg.to' ? env.TREG_TOKEN : null,
    );
    if (url.origin === origin) {
      assert.equal(req.redirect, 'manual');
      if (req.method === 'POST') posts.push(url.pathname);
      else assert.equal(req.method, 'GET');
    } else {
      assert.equal(req.redirect, 'error');
      assert.equal(req.method, 'GET');
      assert.equal(req.headers.has('cookie'), false);
      assert.ok(Object.hasOwn(services, url.origin + url.pathname));
      if (database) {
        const fields = url.searchParams.get('select').split(',');
        for (const field of fields)
          assert.ok(
            [
              'expires:data->>expiration',
              'budget_day',
              'status',
              'outcome',
              'http_status',
            ].includes(field),
          );
      }
    }
  }
  assert.deepEqual(
    posts.sort(),
    ['/login', ...Object.keys(readTools).map((name) => '/api/tools/' + name)].sort(),
  );
});

test('no recent chat or enrichment activity is unverified, while empty searches are valid', async () => {
  const { results, counts } = await simulate((path) => {
    if (path.endsWith('/agent_model_calls') || path.endsWith('/contacts_enrichment_jobs'))
      return Response.json([]);
    if (path.endsWith('/search_gmail')) return Response.json({ status: 'empty', sources: [] });
  });
  assert.equal(counts.fail, 0);
  assert.equal(counts.unverified, 2);
  assert.equal(results.chat_recent_calls.reason, 'no_activity');
  assert.equal(results.enrichment_results.reason, 'no_activity');
  assert.equal(results.gmail_search.result, 'pass');
});

test('expired Google access and watch, private provider errors and exceptions do not stop other probes', async () => {
  const { results, counts } = await simulate((path) => {
    if (path.endsWith('/agent_automation_state'))
      return Response.json([{ expires: String(now - 1) }]);
    if (path.endsWith('/search_gmail'))
      return Response.json(
        { status: 'reauthorization_required', message: 'PRIVATE inbox' },
        { status: 401 },
      );
    if (path.endsWith('/read_miro_board'))
      return Response.json({ status: 'auth_required', reason: 'PRIVATE token' });
    if (path.endsWith('/test-model')) throw new Error('PRIVATE exception');
    if (path.endsWith('/agent_model_calls'))
      return Response.json([{ status: 'failed', http_status: 401 }]);
  });
  assert.equal(counts.fail, 5);
  assert.equal(results.gmail_watch.reason, 'watch_expired');
  assert.equal(results.gmail_search.reason, 'http_401');
  assert.equal(results.miro_search.reason, 'auth_required');
  assert.equal(results.chat_model_access.result, 'fail');
  assert.equal(results.chat_recent_calls.reason, 'http_401');
  assert.equal(results.attio_people.result, 'pass');
  assert.equal(results.treg_account.result, 'pass');
});

test('an exposed status route and unsafe login redirect fail without sending the session onward', async () => {
  const { results, requests } = await simulate((path) => {
    if (path === '/api/status') return Response.json({ access: { allowed: true } });
    if (path === '/login')
      return new Response(null, {
        status: 303,
        headers: {
          location: 'https://elsewhere.invalid/',
          'set-cookie': '__Host-tech_session=PRIVATE; Secure',
        },
      });
  });
  assert.equal(results.web_private.result, 'fail');
  assert.equal(results.web_login.reason, 'invalid_session');
  assert.equal(results.contacts_directory.result, 'unverified');
  assert.equal(results.gmail_search.reason, 'login_required');
  assert.equal(results.gmail_watch.result, 'pass');
  assert.ok(
    requests.every((req) => !req.headers.has('cookie') && !req.url.includes('elsewhere.invalid')),
  );
});

test('wrong password blocks private requests and a local run skips the Railway-only host', async () => {
  const { results, requests } = await simulate(undefined, {
    SITE_ACCESS_PASSWORD: 'PRIVATE rejected credential',
    RAILWAY_ENVIRONMENT_ID: undefined,
  });
  assert.equal(results.web_private.result, 'pass');
  assert.equal(results.web_login.reason, 'http_403');
  assert.equal(results.discord_gateway.result, 'unverified');
  assert.equal(results.discord_gateway.reason, 'private_network_only');
  assert.equal(results.gmail_listener.result, 'pass');
  assert.ok(
    requests.every(
      (req) => !req.url.includes('.railway.internal') && !req.url.includes('/api/tools'),
    ),
  );
});

test('successful HTTP replies still fail on repeated contact pages, incomplete calendars and unsuccessful enrichment', async () => {
  const { results } = await simulate((path) => {
    if (path === '/api/contacts') return Response.json(contactPage(null));
    if (path.endsWith('/list_calendar_events'))
      return Response.json({
        status: 'ready',
        calendarContext: { events: [] },
        coverage: { complete: false },
      });
    if (path.endsWith('/contacts_enrichment_jobs'))
      return Response.json([{ status: 'retry', outcome: null }]);
  });
  assert.equal(results.contacts_directory.reason, 'repeated_page');
  assert.equal(results.calendar_list.reason, 'incomplete_calendar');
  assert.equal(results.enrichment_results.reason, 'incomplete_enrichment');
});

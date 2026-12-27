import assert from 'node:assert/strict';
import { ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createDiscordChatClient } from '../server/discord/chat-client.js';
import { createSmokeReportHandler } from '../server/discord/smoke-report.js';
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
  list_discord_channels: { channels: [{ channelId: '123', name: 'board-updates' }] },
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
async function apiResponse(request) {
  const { pathname, searchParams } = new URL(request.url);
  const tool = pathname.replace(/^\/api\/tools\//, '');
  if (tool === 'list_discord_channels' && request.method === 'POST') {
    const { query = '' } = await request.json();
    const channels = readTools[tool].channels.filter((item) => item.name.includes(query));
    return Response.json({ status: 'ready', channels });
  }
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
  const delivery = events.at(-1)?.event === 'flock_smoke_discord' ? events.pop() : undefined;
  assert.deepEqual(events.pop(), { event: 'flock_smoke_done', ...counts });
  for (const [status, count] of Object.entries(counts))
    assert.equal(events.filter((e) => e.result === status).length, count);
  const results = Object.fromEntries(events.map((e) => [e.check, e]));
  return { counts, requests, results, lines, delivery };
}

test('daily run signs in and checks read access without sending mail, buying leads or running a model', async () => {
  const { counts, requests, results } = await simulate();
  assert.equal(counts.fail, 0);
  assert.equal(counts.unverified, 0);
  for (const name of [
    'web_private',
    'web_login',
    'discord_gateway',
    'discord_channels',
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
    DAILY_SMOKE_SECRET: reportSettings.DAILY_SMOKE_SECRET,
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

const reportUrl = 'http://discord-archive.railway.internal:3003/internal/daily-smoke';
const reportSettings = { DAILY_SMOKE_SECRET: 'PRIVATE-'.repeat(4) };
const channelId = '100000000000000001';
const guildId = '100000000000000002';

// Connect the real sender and receiver entirely in memory. Only Discord's
// outbound REST calls are simulated, so we also check the actual message body.
function reportReceiver({
  beforePost,
  channels = [{ id: channelId, guild_id: guildId, type: 0 }],
} = {}) {
  const config = { configured: true, guildId };
  const posted = [];
  const logged = Promise.withResolvers();
  const client = createDiscordChatClient({
    config,
    rest: {
      get: async () => channels,
      post: async (path, { body }) => {
        await beforePost?.();
        posted.push({ path, body });
        return { id: String(posted.length) };
      },
    },
  });
  const handler = createSmokeReportHandler({
    config,
    env: { ...reportSettings, DAILY_SMOKE_CHANNEL_ID: channelId },
    client,
    log: logged.resolve,
  });
  async function receive(request) {
    const body = Buffer.from(await request.text());
    const req = Object.assign(Readable.from([body]), {
      method: request.method,
      url: new URL(request.url).pathname,
      headers: { ...Object.fromEntries(request.headers), 'content-length': String(body.length) },
    });
    const response = new ServerResponse(req);
    await handler(req, response);
    assert.ok(response.writableEnded);
    return new Response(null, { status: response.statusCode });
  }
  return { posted, receive, delivery: logged.promise };
}

test('Discord gets every safe check and total in order, even when a provider fails', async () => {
  const release = Promise.withResolvers();
  const receiver = reportReceiver({ beforePost: () => release.promise });
  // A rejected site login produces enough unverified results for two posts
  // even when all the simulated requests complete in under a millisecond.
  const { counts, requests, results, lines, delivery } = await simulate((path, req) => {
    if (req.url === reportUrl) return receiver.receive(req.clone());
    if (path === '/login') return new Response('PRIVATE login error', { status: 403 });
    if (path.endsWith('/agent_automation_state'))
      return Response.json([{ expires: String(now - 1) }]);
  }, reportSettings);
  assert.deepEqual(counts, { pass: 9, fail: 2, unverified: 13 });
  assert.equal(results.gmail_watch.reason, 'watch_expired');
  assert.equal(results.gmail_search.reason, 'login_required');
  assert.deepEqual(delivery, { event: 'flock_smoke_discord', status: 'accepted' });
  const reports = requests.filter((req) => req.url === reportUrl);
  assert.equal(reports.length, 1);
  const [request] = reports;
  assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'error');
  assert.equal(request.headers.get('authorization'), 'Bearer ' + reportSettings.DAILY_SMOKE_SECRET);
  assert.equal(request.headers.get('content-type'), 'application/x-ndjson');
  assert.ok(
    requests.every(
      (req) =>
        req === request ||
        !req.headers.get('authorization')?.includes(reportSettings.DAILY_SMOKE_SECRET),
    ),
  );
  const expected = lines.slice(0, -1);
  assert.equal(await request.text(), expected.join('\n'));
  assert.equal(receiver.posted.length, 0);
  release.resolve();
  const result = await receiver.delivery;
  assert.deepEqual(result, { status: 'daily_smoke_sent', messages: receiver.posted.length });
  assert.ok(receiver.posted.length > 1);
  const delivered = receiver.posted.flatMap(({ path, body }) => {
    assert.equal(path, '/channels/' + channelId + '/messages');
    assert.deepEqual(body.allowed_mentions.parse, []);
    assert.equal(body.message_reference, undefined);
    assert.ok(body.content.length <= 2000);
    assert.match(body.content, /^```json\n[\s\S]+\n```$/);
    return body.content.slice(8, -4).split('\n');
  });
  assert.deepEqual(delivered, expected);
});

test('a refused or unavailable report receiver leaves all health results unchanged', async () => {
  for (const status of [200, 403, null]) {
    const { counts, requests, delivery } = await simulate((_, req) => {
      if (req.url !== reportUrl) return;
      if (!status) throw new Error('PRIVATE network failure');
      return new Response('PRIVATE receiver error', { status });
    }, reportSettings);
    assert.equal(requests.filter((req) => req.url === reportUrl).length, 1);
    assert.deepEqual(delivery, { event: 'flock_smoke_discord', status: 'failed' });
    assert.deepEqual(counts, { pass: 24, fail: 0, unverified: 0 });
  }
  const { requests } = await simulate(undefined, { DAILY_SMOKE_SECRET: 'too-short' });
  assert.ok(requests.every((req) => req.url !== reportUrl));
});

function reportRequest(lines, secret = reportSettings.DAILY_SMOKE_SECRET) {
  return new Request(reportUrl, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/x-ndjson' },
    body: lines.join('\n'),
  });
}

test('the report receiver rejects unauthorized traffic and unsafe content', async () => {
  const { lines } = await simulate();
  const receiver = reportReceiver();
  const browserRequest = reportRequest(lines);
  browserRequest.headers.set('origin', origin);
  const extra = JSON.stringify({ ...JSON.parse(lines[0]), text: 'PRIVATE @everyone' });
  for (const request of [
    browserRequest,
    reportRequest(lines, 'wrong'.repeat(8)),
    reportRequest([extra, ...lines.slice(1)]),
    reportRequest([lines[0].replace(/"check":"[^"]+"/, '"check":"@everyone"'), ...lines.slice(1)]),
    reportRequest(lines.slice(0, -1)),
    reportRequest([...lines.slice(0, -1), lines.at(-1).replace('"pass":24', '"pass":23')]),
  ]) {
    const { status } = await receiver.receive(request);
    assert.ok(status >= 400 && status < 500);
  }
  assert.deepEqual(receiver.posted, []);
});

test('Discord failures after acceptance are reported privately without sending elsewhere', async () => {
  const { lines } = await simulate();
  for (const receiver of [
    reportReceiver({
      beforePost: () => {
        throw new Error('PRIVATE error');
      },
    }),
    reportReceiver({ channels: [{ id: '99', guild_id: guildId, type: 0 }] }),
  ]) {
    assert.equal((await receiver.receive(reportRequest(lines))).status, 202);
    assert.deepEqual(await receiver.delivery, { status: 'daily_smoke_failed' });
    assert.deepEqual(receiver.posted, []);
  }
});

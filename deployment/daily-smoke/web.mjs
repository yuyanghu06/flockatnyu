import { checkIntegrations } from './integrations.mjs';

// Keep the password and session on the production origin. Redirects are checked
// as responses, never followed, even when an upstream proxy changes location.
const origin = 'https://flock.techatnyu.org';
const contactFields = ['first_name', 'last_name', 'email', 'phone_number', 'workplace', 'notes'];
const expectedTools = [
  'search_contacts',
  'read_map_events',
  'search_treg_people',
  'enrich_treg_people',
  'list_discord_channels',
  'search_gmail',
  'send_gmail',
  'search_drive',
  'list_calendar_events',
  'read_miro_board',
  'list_attio_attributes',
];

const features = ['chat', 'contacts', 'treg', 'attio', 'google', 'miro'];
export const configurationErrors = [
  ...features.map((name) => name + '_not_configured'),
  'discord_not_configured',
  ...expectedTools.map((name) => 'missing_' + name),
];

function requireStatus(response, expected = 200) {
  if (response.status !== expected) throw new Error('http_' + response.status);
}

function checkContacts(result) {
  const contact = result.contacts?.[0];
  if (
    result.status !== 'ready' ||
    !Number.isSafeInteger(result.totalCount) ||
    result.totalCount < 1 ||
    !Array.isArray(result.contacts) ||
    result.contacts.length !== 1 ||
    !contact?.id ||
    !contactFields.every((name) => typeof contact.fields?.[name] === 'string') ||
    Object.keys(contact.fields).length !== contactFields.length ||
    'raw_input' in contact
  )
    throw new Error('invalid_contacts');
  return contact;
}

export async function checkWeb({ check, fetchImpl = globalThis.fetch, password }) {
  let cookie;
  async function request(path, { body, form, anonymous = false } = {}) {
    if (!anonymous && !cookie) throw new Error('login_required');
    const url = new URL(path, origin);
    if (url.origin !== origin) throw new Error('invalid_origin');
    const headers = { Origin: origin };
    if (!anonymous) headers.Cookie = cookie;
    if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    else if (body !== undefined) headers['Content-Type'] = 'application/json';
    try {
      return await fetchImpl(url.href, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'manual',
        headers,
        body: form ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(65_000),
      });
    } catch (error) {
      throw new Error(error?.name === 'TimeoutError' ? 'timeout' : 'network_error');
    }
  }
  async function json(path, body) {
    const response = await request(path, { body });
    requireStatus(response);
    return response.json().catch(() => {
      throw new Error('invalid_json');
    });
  }

  await check('web_health', async () => {
    const response = await request('/healthz', { anonymous: true });
    requireStatus(response);
    if ((await response.json().catch(() => null))?.ok !== true) throw new Error('health_failed');
  });
  await check('web_private', async () => {
    const response = await request('/api/status', { anonymous: true });
    requireStatus(response, 403);
    if ((await response.json().catch(() => null))?.status !== 'access_denied')
      throw new Error('unexpected_denial');
  });
  await check('web_login', async () => {
    if (!password) throw new Error('missing_password');
    const response = await request('/login', {
      anonymous: true,
      form: true,
      body: new URLSearchParams({ password }).toString(),
    });
    requireStatus(response, 303);
    const session = response.headers.get('set-cookie')?.split(';')[0];
    if (response.headers.get('location') !== '/' || !/^__Host-tech_session=[^;\s]+$/.test(session))
      throw new Error('invalid_session');
    cookie = session;
  });
  await check('web_assets', async () => {
    const home = await request('/');
    requireStatus(home);
    const html = await home.text();
    const asset = html.match(/<script\b[^>]*\bsrc=["'](\/assets\/[\w.-]+\.js)["']/i)?.[1];
    if (!asset || !html.includes('id="app"')) throw new Error('missing_entry');
    const script = await request(asset);
    requireStatus(script);
    if (
      !script.headers.get('content-type')?.includes('javascript') ||
      !(await script.arrayBuffer()).byteLength
    )
      throw new Error('invalid_asset');
  });
  await check('web_status', async () => {
    const result = await json('/api/status');
    if (!result.access?.allowed || !result.google?.allowed || !result.discord?.liveAllowed)
      throw new Error('access_missing');
    for (const name of features) {
      if (result[name]?.configured !== true) throw new Error(name + '_not_configured');
    }
    if (result.discord.liveConfigured !== true) throw new Error('discord_not_configured');
  });
  await check('tool_catalogue', async () => {
    const { tools } = await json('/api/tools');
    if (!Array.isArray(tools)) throw new Error('invalid_catalogue');
    const names = new Set(tools.map((tool) => tool?.name));
    for (const name of expectedTools) {
      if (!names.has(name)) throw new Error('missing_' + name);
    }
  });
  await check('contacts_directory', async () => {
    const first = await json('/api/contacts?limit=1&sort=name_asc');
    const contact = checkContacts(first);
    if (first.totalCount > 1) {
      if (first.coverage?.nextOffset !== 1) throw new Error('missing_next_page');
      const next = checkContacts(await json('/api/contacts?limit=1&sort=name_asc&offset=1'));
      if (contact.id === next.id) throw new Error('repeated_page');
    }
  });
  await check('contacts_search', async () => {
    // Use a known public domain so no contact information is sent in a URL.
    const contact = checkContacts(await json('/api/contacts?limit=1&query=nyu.edu'));
    if (!Object.values(contact.fields).some((value) => value.toLowerCase().includes('nyu.edu')))
      throw new Error('unexpected_match');
  });
  await check('map_presence', async () => {
    const result = await json('/api/map/presence');
    if (
      result.status !== 'ok' ||
      !Array.isArray(result.buildings) ||
      !result.buildings.length ||
      !result.buildings.every(
        (b) => b?.id && b.name && Array.isArray(b.people) && Array.isArray(b.events),
      ) ||
      !Array.isArray(result.upcoming)
    )
      throw new Error('invalid_map');
  });
  await checkIntegrations({ check, json });
  return { json };
}

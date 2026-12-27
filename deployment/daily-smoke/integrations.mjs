// Call only the named read operations through Flock's normal authenticated routes.
// Results are inspected in memory. Never pass provider content into the logs.
function expectReady(result) {
  if (result?.status === 'ready') return;
  const known = [
    'quota_exhausted',
    'budget_exhausted',
    'auth_required',
    'request_timeout',
    'google_unavailable',
    'policy_unavailable',
    'paused',
  ];
  throw new Error(known.includes(result?.status) ? result.status : 'not_ready');
}

function checkSearch(result, kind) {
  if (result?.status !== 'empty') expectReady(result);
  if (
    !Array.isArray(result.sources) ||
    result.sources.length !== (result.status === 'empty' ? 0 : 1) ||
    result.sources.some((source) => source?.kind !== kind)
  )
    throw new Error('invalid_search');
}

export async function checkIntegrations({ check, json }) {
  await check('discord_channels', async () => {
    // Check the ordinary Eboard catalogue independently of the bot's posting channel.
    const result = await json('/api/tools/list_discord_channels', { scope: 'eboard' });
    expectReady(result);
    if (!Array.isArray(result.channels) || !result.channels.some((channel) => channel?.channelId))
      throw new Error('no_channels');
  });
  await check('gmail_search', async () => {
    checkSearch(await json('/api/tools/search_gmail', { query: 'in:inbox', limit: 1 }), 'gmail');
  });
  await check('gmail_send_readiness', async () => {
    const result = await json('/api/gmail/send-status');
    expectReady(result);
    if (
      result.sent !== false ||
      result.enabled !== true ||
      result.accountVerified !== true ||
      result.sendScopeGranted !== true ||
      result.receiptStoreReady !== true
    )
      throw new Error('send_not_ready');
  });
  await check('drive_search', async () => {
    const result = await json('/api/tools/search_drive', { query: 'NYU', limit: 1 });
    checkSearch(result, 'google_drive');
    if (result.coverage?.incompleteSearch) throw new Error('incomplete_search');
  });
  await check('calendar_list', async () => {
    const now = Date.now();
    const result = await json('/api/tools/list_calendar_events', {
      timeMin: new Date(now).toISOString(),
      timeMax: new Date(now + 3_600_000).toISOString(),
      resultMode: 'identities',
      limit: 5,
    });
    expectReady(result);
    if (!Array.isArray(result.calendarContext?.events) || result.coverage?.complete !== true)
      throw new Error('incomplete_calendar');
  });
  await check('attio_people', async () => {
    const result = await json('/api/tools/list_attio_attributes', { object: 'people' });
    expectReady(result);
    if (!result.attioContext?.attributes?.some((field) => field?.slug === 'email_addresses'))
      throw new Error('missing_email_attribute');
  });
  await check('miro_search', async () => {
    // Listing boards only reads our catalogue. One narrow search also reaches Miro.
    const catalogue = await json('/api/tools/list_miro_boards', {});
    expectReady(catalogue);
    const boardId = catalogue.boardContext?.boards?.[0]?.boardId;
    if (!boardId) throw new Error('no_board');
    const result = await json('/api/tools/read_miro_board', {
      boardId,
      mode: 'search',
      patterns: ['flock-daily-connectivity-check'],
    });
    expectReady(result);
    const context = result.boardContext;
    if (
      context?.transport !== 'mcp' ||
      context.upstream !== 'canvas_search' ||
      !Array.isArray(context.payload?.results)
    )
      throw new Error('invalid_miro_search');
  });
}

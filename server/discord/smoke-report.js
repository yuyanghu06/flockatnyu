import { createHash, timingSafeEqual } from 'node:crypto';
import { createDiscordChatClient } from './chat-client.js';

const maxBytes = 16 * 1024;
const hash = (value) => createHash('sha256').update(value).digest();
const checks = new Set([
  'web_health',
  'web_private',
  'web_login',
  'web_assets',
  'web_status',
  'tool_catalogue',
  'contacts_directory',
  'contacts_search',
  'map_presence',
  'discord_channels',
  'gmail_search',
  'gmail_send_readiness',
  'drive_search',
  'calendar_list',
  'attio_people',
  'miro_search',
  'discord_gateway',
  'gmail_listener',
  'gmail_watch',
  'enrichment_daily_claim',
  'enrichment_results',
  'chat_model_access',
  'chat_recent_calls',
  'treg_account',
]);

// Accept only the compact rows printed by deployment/daily-smoke/run.mjs.
// Comparing the original lines also rejects duplicate keys, extra fields and
// hidden formatting. The job itself limits reasons to its fixed vocabulary.
function validReport(lines) {
  const seen = new Set();
  const counts = { pass: 0, fail: 0, unverified: 0 };
  if (lines.length < 2 || lines.length > checks.size + 1) return false;
  for (const line of lines.slice(0, -1)) {
    const { check, result, reason, ms } = JSON.parse(line);
    if (!checks.has(check) || seen.has(check) || !Object.hasOwn(counts, result)) return false;
    if (typeof result !== 'string' || !Number.isSafeInteger(ms) || ms < 0) return false;
    if (
      result === 'pass'
        ? reason !== undefined
        : typeof reason !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(reason)
    )
      return false;
    if (line !== JSON.stringify({ event: 'flock_smoke', check, result, reason, ms })) return false;
    seen.add(check);
    counts[result]++;
  }
  return lines.at(-1) === JSON.stringify({ event: 'flock_smoke_done', ...counts });
}

function messages(lines) {
  const fenced = (text) => '```json\n' + text + '\n```';
  const chunks = [];
  let current = '';
  for (const line of lines) {
    const next = current ? current + '\n' + line : line;
    if (fenced(next).length > 2000) {
      chunks.push(fenced(current));
      current = line;
    } else current = next;
  }
  chunks.push(fenced(current));
  return chunks;
}

/**
 * POST /internal/daily-smoke receives up to 16 KiB of newline-separated
 * JSON from the daily Railway job after its checks finish. Only the dedicated
 * bearer secret is accepted, with no browser Origin. A 202 starts asynchronous
 * delivery to the bot's configured guild text channel. No caller can select a
 * channel or provide message text. Other methods return 404, missing setup 503,
 * forbidden requests 403, invalid input 400 and oversized reports 413.
 */
export function createSmokeReportHandler({ config, env = process.env, client, log = () => {} }) {
  const secret = env.DAILY_SMOKE_SECRET;
  const channelId = env.DAILY_SMOKE_CHANNEL_ID;
  const enabled = typeof secret === 'string' && secret.length >= 32 && /^\d{1,20}$/.test(channelId);
  const expected = enabled && hash('Bearer ' + secret);

  async function deliver(lines) {
    try {
      client ??= createDiscordChatClient({ config });
      const signal = AbortSignal.timeout(60_000);
      const channels = await client.getGuildChannelsMetadata({ guildId: config.guildId, signal });
      if (
        !channels.some(
          (channel) =>
            channel.id === channelId && channel.type === 0 && channel.guild_id === config.guildId,
        )
      )
        throw new Error('channel_unavailable');
      const chunks = messages(lines);
      for (const content of chunks) await client.postChannelMessage({ channelId, content, signal });
      log({ status: 'daily_smoke_sent', messages: chunks.length });
    } catch {
      log({ status: 'daily_smoke_failed' });
    }
  }

  return async function handle(request, response) {
    function finish(status) {
      response.writeHead(status);
      response.end();
    }
    if (request.method !== 'POST' || request.url !== '/internal/daily-smoke') return finish(404);
    if (!enabled) return finish(503);
    if (
      request.headers.origin !== undefined ||
      !timingSafeEqual(hash(request.headers.authorization || ''), expected)
    )
      return finish(403);
    if (request.headers['content-type'] !== 'application/x-ndjson') return finish(400);
    if (Number(request.headers['content-length']) > maxBytes) return finish(413);
    const chunks = [];
    let size = 0,
      lines;
    try {
      for await (const chunk of request) {
        size += chunk.length;
        if (size > maxBytes) return finish(413);
        chunks.push(chunk);
      }
      lines = Buffer.concat(chunks).toString('utf8').split('\n');
      if (!validReport(lines)) return finish(400);
    } catch {
      return finish(400);
    }
    finish(202);
    void deliver(lines);
  };
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createAuditLogger } from '../server/audit/model-audit.js';
import { createProvider } from '../server/providers/index.js';
import { readConfig } from '../server/shared/config.js';

const retiredKey = 'synthetic-retired-key';
const activeKey = 'synthetic-active-key';
const retiredSetting = JSON.stringify([
  {
    provider: 'anthropic',
    model: 'retired-model',
    baseUrl: 'https://retired.example.test/v1',
    apiKey: retiredKey,
  },
]);
const env = {
  LLM_PROVIDER: 'openai-compatible',
  LLM_MODEL: 'active-model',
  LLM_BASE_URL: 'https://active.example.test/v1',
  LLM_API_KEY: activeKey,
  LLM_PROVIDERS_JSON: retiredSetting,
};
const request = {
  system: 'Answer the question.',
  messages: [{ role: 'user', content: 'What is 2 plus 2?' }],
  tools: [],
};
const answer = (content) =>
  Response.json({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
  });

test('the outgoing model request uses LLM_API_KEY when old provider JSON is present', async (t) => {
  for (const [label, oldValue] of [
    ['valid JSON', retiredSetting],
    ['malformed JSON', '{invalid'],
  ]) {
    await t.test(label, async () => {
      const calls = [];
      const provider = createProvider(readConfig({ ...env, LLM_PROVIDERS_JSON: oldValue }), {
        audit: { startModel: async () => {}, finishModel: async () => {} },
        fetchImpl: async (url, options) => {
          calls.push({
            url,
            authorization: new Headers(options.headers).get('authorization'),
            model: JSON.parse(options.body).model,
          });
          return answer('Four');
        },
      });

      assert.equal((await provider.toolTurn(request)).text, 'Four');
      assert.deepEqual(calls, [
        {
          url: 'https://active.example.test/v1/chat/completions',
          authorization: 'Bearer synthetic-active-key',
          model: 'active-model',
        },
      ]);
    });
  }
});

test('a key in the retired JSON cannot enable inference when LLM_API_KEY is missing', async () => {
  const calls = [];
  const config = readConfig({
    LLM_PROVIDER: env.LLM_PROVIDER,
    LLM_MODEL: env.LLM_MODEL,
    LLM_BASE_URL: env.LLM_BASE_URL,
    LLM_PROVIDERS_JSON: retiredSetting,
  });
  const provider = createProvider(config, {
    audit: { startModel: async () => {}, finishModel: async () => {} },
    fetchImpl: async (...args) => {
      calls.push(args);
      return answer('Four');
    },
  });

  await assert.rejects(provider.toolTurn(request), { code: 'not_configured' });
  assert.equal(calls.length, 0);
});

test('confirmed exhausted credits stop after one request and record the safe code', async () => {
  for (const [body, expectedCode] of [
    [{ error: { code: 'credit_balance_exhausted' } }, 'credit_balance_exhausted'],
    [{ error: { type: 'insufficient_quota' } }, 'insufficient_quota'],
    [{ code: 'insufficient_quota' }, 'insufficient_quota'],
    [{ type: 'credit_balance_exhausted' }, 'credit_balance_exhausted'],
  ]) {
    let attempts = 0;
    const waits = [];
    const finishes = [];
    const provider = createProvider(readConfig(env), {
      audit: {
        startModel: async () => {},
        finishModel: async (row) => {
          finishes.push(row);
        },
      },
      fetchImpl: async () => {
        attempts++;
        return Response.json(body, { status: 429 });
      },
      retrySleep: async (delay) => {
        waits.push(delay);
      },
    });

    await assert.rejects(provider.toolTurn(request), { code: 'provider_unavailable' });
    assert.equal(attempts, 1);
    assert.deepEqual(waits, []);
    assert.deepEqual(
      finishes.map(({ status, httpStatus, errorCode }) => ({ status, httpStatus, errorCode })),
      [{ status: 'failed', httpStatus: 429, errorCode: expectedCode }],
    );
  }
});

test('model audit still redacts an echoed key from an old setting during rollout', async () => {
  const rows = [];
  const audit = createAuditLogger({
    env: {
      ...env,
      NODE_ENV: 'production',
      SUPABASE_URL: 'https://audit.example.test',
      SUPABASE_SERVICE_ROLE_KEY: 'synthetic-audit-service-key',
    },
    fetchImpl: async (url, options) => {
      rows.push({
        rpc: new URL(url).pathname.split('/').at(-1),
        payload: JSON.parse(options.body).p_payload,
      });
      return Response.json({ status: 'ready' });
    },
  });
  const provider = createProvider(readConfig(env), {
    audit,
    fetchImpl: async () => answer('Echoed ' + activeKey + ' and ' + retiredKey),
  });

  await provider.toolTurn({
    ...request,
    auditContext: { agent: 'chat', runId: randomUUID(), round: 1 },
  });

  assert.deepEqual(
    rows.map((row) => row.rpc),
    ['agent_audit_start_model', 'agent_audit_finish_model'],
  );
  assert.equal(rows[0].payload.providerBaseHost, 'active.example.test');
  assert.equal(rows[0].payload.model, env.LLM_MODEL);
  assert.equal(rows[1].payload.output.value.text, 'Echoed [REDACTED] and [REDACTED]');
  assert.doesNotMatch(JSON.stringify(rows), /synthetic-(?:active|retired|audit-service)-key/);
});

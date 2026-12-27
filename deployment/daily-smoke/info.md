# Daily Flock checks

This job starts once a day, makes read-only requests, prints a result per check and exits. The [Dot prompt](../../docs/dot-railway.md) covers Railway logs and actual cron outcomes. The job itself never sends notifications or repairs a service.

## What the job checks

- `web.mjs` tests the public health response, denial without a session, password login, the page and its JavaScript, authenticated access and tools, two pages of Contacts, search for a known domain and saved map activity. It does not run a browser.
- `integrations.mjs` uses Flock’s existing tools to check Discord access to the test channel, Gmail search, permission to send without sending, Drive search, Calendar listing, Attio People fields and one narrow Miro board search. It does not read Discord messages. Searches can count toward provider quotas.
- `services.mjs` checks the Discord gateway and Gmail listener, Gmail watch expiration, today’s enrichment claim and recorded results, OpenAI model access, the last chat call in 24 hours and Treg account credit. It only reads status fields and timestamps from the project database. No prompts, responses, message contents, private provider logs or contact fields go into Railway logs.
- `run.mjs` prints `flock_smoke` lines and a final `flock_smoke_done` count. A failure exits with code 1 after the other checks run. When a session fails, dependent checks are unverified. Missing recent calls are unverified, even when the access check succeeds. The gateway address is private to Railway, so local checks skip it. The job does not exercise paid inference, paid lookups, send mail or write club records. The active project has no running planner service.

## Running and releasing

Run `node --test tests/daily-smoke.test.mjs` offline. `npm run smoke:daily` calls production using the current environment. It does not load local secrets. Use the production project only. The checks pin their destinations, including the existing Discord hostname `discord-archive.railway.internal:3003`. No network credentials go to the collectors. No provider redirects are followed.

Use the reviewed `daily-smoke` release package in a separate Railway service in the same production environment. It uses Node built-ins, no volume, no public domain, no health endpoint and no restart on failure. `npm run deploy:smoke:prepare` prepares the same six files locally. Never upload the entire checkout. The [Railway schedule](https://docs.railway.com/cron-jobs) runs at 15:30 UTC, which is 10:30 am in winter and 11:30 am in summer in New York, after the 9 am enrichment job. Check the current milestone for actual deployment status.

Reference the existing private web variables through Railway rather than copying literal secrets. Required names are `SITE_ACCESS_PASSWORD`, `SUPABASE_SERVICE_ROLE_KEY`, `AGENT_GMAIL_SOURCE_ID`, `LLM_API_KEY`, `LLM_MODEL` and `TREG_TOKEN`. Use the same team and model as the web service. The app uses the OpenAI API and Treg’s default team. The database key is privileged, so restrict changes to this service and use only the reviewed six-file package. No database permissions, migrations or production settings are changed by preparing it.

The daily claim check expects the current UTC date and is intended to run after enrichment. A claim does not establish that all work finished. Review the scheduled job’s application logs as well. See the [Treg API reference](https://treg.to/docs) for the account and credit reads. Recent paid traffic and credential checks cover different questions.

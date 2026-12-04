# Model provider setup

Flock uses one model provider per service. Set these private server variables.

| Setting | What it controls |
| --- | --- |
| `LLM_PROVIDER` | The provider protocol, either `openai-compatible` or `anthropic`. |
| `LLM_MODEL` | The model name supported by the provider. |
| `LLM_BASE_URL` | The API root, such as `https://api.openai.com/v1`. |
| `LLM_API_KEY` | The API key sent with model requests. |

Website and Discord chat both send their model requests from the web service.
An update worker, when deployed, reads its own service variables. Keep
`LLM_API_KEY` private and deploy the service after changing its settings.
Flock ignores the retired `LLM_PROVIDERS_JSON` setting when configuring model
requests.

Temporary connection errors and supported HTTP errors can retry within the
operation's existing time limit. Authentication failures and confirmed exhausted
credits fail the request. A malformed response or interrupted stream is not
replayed after a successful HTTP response. Each attempt has its own audit
record. See [private model audits](model-audit.md).

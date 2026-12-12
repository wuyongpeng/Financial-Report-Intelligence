# Eva model gateway

This directory is a trimmed copy of [new-api](https://github.com/QuantumNous/new-api),
licensed under AGPL-3.0. See `LICENSE`, `NOTICE` and `THIRD-PARTY-LICENSES.md`.

What Eva keeps is the forwarding of chat completions to upstream channels, including
retries across channels. The web console, registration and login, API keys for end
users, wallet quota, top-up and the other product pages are not part of the build:
`main.go` is Eva's own entry point and registers only the routes below. Upstream code
is unchanged apart from the places marked with an `Eva:` comment, which switch off the
gateway's own billing.

| Route | Purpose |
| --- | --- |
| `GET /healthz` | Liveness, no authentication |
| `GET /v1/models` | Models the gateway can serve |
| `POST /v1/chat/completions` | Forwarded to the upstream channel |

Every `/v1` request must carry `Authorization: Bearer <EVA_GATEWAY_KEY>` and should name
the Eva account in `X-Eva-User`, which is used only for the per-user rate limit. The
gateway stores channels and no Eva users. Token usage travels back in the response and
Eva charges credits from it.

| Variable | Purpose |
| --- | --- |
| `EVA_GATEWAY_KEY` | Required. Shared secret between Eva's backend and the gateway |
| `EVA_GATEWAY_USER_RPM` | Requests per Eva user per minute, default 60 |
| `EVA_GATEWAY_UPSTREAM_URL` | With `EVA_GATEWAY_UPSTREAM_KEY` and `EVA_GATEWAY_UPSTREAM_MODELS`, creates the first channel |
| `SQL_DSN` | Optional PostgreSQL DSN. Unset uses SQLite at `SQLITE_PATH` |

To take a newer upstream version, copy its source over this directory, keep `main.go`,
`Dockerfile`, this file and the `Eva:` changes, then build with `go build .`.

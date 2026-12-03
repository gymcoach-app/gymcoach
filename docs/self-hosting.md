# Self-hosting GymCoach

The README gets you to a running container in one minute. This guide covers what
comes after: putting GymCoach behind a reverse proxy with HTTPS, backing up the
two volumes, upgrading without losing data, and choosing a model for the AI
coach. [docs/faq.md](faq.md) answers the questions that come up most often.

The commands below assume the [one-minute setup](../README.md#self-host-in-one-minute):
a directory (called `gymcoach` here) that holds `docker-compose.yml` and `.env`,
started with `docker compose up -d`. The app is published on `GYMCOACH_PORT`
(default `3000`) and speaks plain HTTP; TLS belongs in the proxy in front of it.

## Before you expose it

- **Architecture**: the published image is `linux/amd64` only. ARM hosts and
  Raspberry Pis are tracked in [#411](https://github.com/gymcoach-app/gymcoach/issues/411).
- **Ports**: `docker-compose.yml` publishes `${GYMCOACH_PORT:-3000}:3000`, which
  binds every interface, and Docker's own NAT rules run ahead of `ufw` or
  `firewalld`, so the plain-HTTP port answers on the LAN even when the firewall
  looks closed. Once a proxy handles the traffic, publish the port on loopback
  only:

  ```bash
  # .env
  GYMCOACH_PORT=127.0.0.1:3000
  ```

  `docker compose up -d` recreates the app with the new binding. The examples
  below assume exactly this.

  The login and signup rate limits read the client address from
  `X-Forwarded-For`, which only a proxy can vouch for. If you publish the port
  with no proxy at all, `TRUSTED_PROXY_HOPS=0` in `.env` makes the app ignore
  forwarded headers, so a client cannot pick its own budget. Treat it as a last
  resort: every visitor then shares one budget for login (10 a minute) and
  signup (5 a minute), so one client sending 10 login requests a minute blocks
  every login and signup on the instance. Existing sessions keep working. A
  reverse proxy is the recommended setup, and keeps the limits per visitor.

- **Secrets**: `.env` holds `JWT_SECRET` and the database password. Generate
  both once and keep a copy with your backups. Rotating `JWT_SECRET` keeps the
  data but invalidates every session, so everyone signs in again. Rotating the
  database password in `.env` alone locks the app out of the existing data:
  change it inside Postgres too. Do it in an interactive session, so the new
  password stays out of your shell history: open one with
  `docker compose exec db psql -U gymcoach -d gymcoach`, then run
  `\password gymcoach`.
- **Accounts**: the signup page is public (rate-limited to 5 attempts per
  minute per IP, or for the whole instance with `TRUSTED_PROXY_HOPS=0`). Each account has its own data; there is no admin role. If the
  instance should be for a known group only, keep it on a VPN or put an IP
  allowlist in the proxy rather than relying on the signup page.
- **Disk**: the database and the progress photos grow with use. Both live in
  Docker volumes, so the disk that holds `/var/lib/docker` is the one to watch.

### Keeping an instance private

The signup page has no off switch, so a private instance is a network decision.
Two controls work today:

- **VPN**: keep the host on Tailscale or WireGuard and reach it over the tunnel.
  Tailscale also gives you HTTPS on the tailnet (see
  [HTTPS on a home network](#https-on-a-home-network)). Keep the published port
  on loopback as well, or devices on the LAN can still reach the app directly
  instead of through the tunnel.
- **Proxy allowlist**: let only known networks through. In the nginx example
  below, inside `location /` before `proxy_pass`:

  ```nginx
  allow 192.168.1.0/24;   # your LAN
  allow 100.64.0.0/10;    # Tailscale
  deny all;
  ```

  Caddy has the same with a `remote_ip` matcher, Traefik with an `ipAllowList`
  middleware (Traefik v3; v2 calls it `ipWhiteList`). Anything the proxy
  rejects never reaches the app.

## Put it behind a reverse proxy

All four examples below proxy to the app on the host at `127.0.0.1:3000`; bind
the port to loopback first, as shown in
[Before you expose it](#before-you-expose-it), and change the port number if you
published another one. Two settings belong in `.env` once a domain points at the
instance:

```bash
# Public HTTPS origin, used when GymCoach builds ChatGPT connector URLs.
MCP_PUBLIC_URL=https://gym.example.com
# Optional: exact-match allowlists for the MCP endpoint (issue #287).
# Setting either one enables DNS rebinding protection on the MCP transport.
MCP_ALLOWED_ORIGINS=https://gym.example.com
MCP_ALLOWED_HOSTS=gym.example.com
```

Leave `SESSION_COOKIE_SECURE` unset behind an HTTPS proxy. In production the
session cookie is `Secure` by default, which is what you want; see
[HTTPS on a home network](#https-on-a-home-network) for the plain-HTTP case.

The app sends its own security headers (`X-Content-Type-Options`,
`Referrer-Policy`, `X-Frame-Options` with a `frame-ancestors` policy, and
`Permissions-Policy`). It does not send `Strict-Transport-Security`, since only
the proxy knows the instance is served over HTTPS. Add HSTS in the proxy once
HTTPS works (Caddy: `header Strict-Transport-Security "max-age=31536000"`;
nginx: `add_header Strict-Transport-Security "max-age=31536000" always;`).

### Caddy

Caddy obtains and renews certificates on its own. In the `Caddyfile`:

```caddyfile
gym.example.com {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000 {
		# The coach chat streams its reply; do not buffer it.
		flush_interval -1
	}
}
```

Reload with `caddy reload --config /etc/caddy/Caddyfile`.

### nginx

With certificates from Certbot in the usual Let's Encrypt paths:

```nginx
server {
    listen 443 ssl;
    server_name gym.example.com;

    ssl_certificate     /etc/letsencrypt/live/gym.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/gym.example.com/privkey.pem;

    # The JSON backup import caps at 50 MB; keep this at or above it.
    client_max_body_size 50m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        # The rate limiter reads the client IP from the right end of
        # X-Forwarded-For, skipping TRUSTED_PROXY_HOPS entries (default 1).
        # With nginx as the only proxy, $remote_addr is that one entry.
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;

        # The coach chat streams its reply; buffering would hold it back.
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

Check the config with `nginx -t` and reload with `systemctl reload nginx`.

With two proxies in a row, for example Cloudflare's proxied DNS in front of
nginx, let nginx append to the header with
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` and set
`TRUSTED_PROXY_HOPS=2` in `.env`. Otherwise every visitor arrives with a
Cloudflare edge address, and people who share an edge share one rate-limit
budget for login and signup.

### Traefik

Traefik can read this from its file provider (`providers.file` in the static
configuration). The certificate resolver name depends on your Traefik setup;
`letsencrypt` is the common one.

```yaml
# dynamic.yml
http:
  routers:
    gymcoach:
      rule: Host(`gym.example.com`)
      service: gymcoach
      entryPoints:
        - websecure
      tls:
        certResolver: letsencrypt
  services:
    gymcoach:
      loadBalancer:
        servers:
          - url: http://127.0.0.1:3000
```

### Cloudflare Tunnel

A tunnel avoids opening a port on your router. Create the tunnel in the
Cloudflare dashboard (or with `cloudflared tunnel create gymcoach`), then run
`cloudflared` with a config like this:

```yaml
# ~/.cloudflared/config.yml
tunnel: <TUNNEL-UUID>
credentials-file: /etc/cloudflared/<TUNNEL-UUID>.json
ingress:
  - hostname: gym.example.com
    service: http://localhost:3000
  - service: http_status:404
```

Then `cloudflared tunnel run gymcoach`, or install the service with
`cloudflared service install`. Cloudflare's proxy has a 100 MB upload limit on
the free plan, far above what the app produces, and a 100 second response
timeout, which a slow local model generating a program can exceed (see
[slow models and timeouts](#slow-models-and-timeouts)).

The four examples above assume the proxy runs on the host. A proxy that runs as
a container cannot reach `127.0.0.1:3000`, because that address is the proxy
container itself: put both services on one Docker network and address the app by
its service name. In your copy of `docker-compose.yml`:

```yaml
services:
  app:
    networks: [default, proxy]
  traefik: # or cloudflared
    networks: [proxy]

networks:
  proxy:
```

`default` stays on the app so it can still resolve `db`; listing only `proxy`
would drop the default network and the app would crash-loop at startup.

Then point the proxy at `http://app:3000` instead of `http://127.0.0.1:3000`:
the Traefik server `url` and the cloudflared ingress `service` both take the
service name.

In every case, confirm the proxied URL serves the login page and that
`https://gym.example.com/login` is reachable from a phone before creating the
first account through the domain.

## HTTPS on a home network

A reverse proxy needs a certificate that the browser trusts. There are four
workable paths, in rough order of effort:

1. **Public domain, public proxy** (the sections above): Let's Encrypt validates
   the domain over HTTP or DNS, the proxy terminates TLS, and the instance can
   stay on the LAN if the router forwards 80/443 or a tunnel is used.
2. **Cloudflare Tunnel**: no port forwarding, certificate handled by Cloudflare.
   See the section above.
3. **Tailscale**: enable HTTPS certificates and MagicDNS for the tailnet first
   (the DNS page of the admin console), then install Tailscale on the host and
   run `tailscale serve --bg 3000`. Tailscale terminates HTTPS with a
   certificate for your tailnet name; keep the published port on loopback (as in
   [Before you expose it](#before-you-expose-it)) so the tunnel is the only way
   in. No DNS record or port forwarding is needed.
4. **Local certificate authority** (`mkcert` or an internal CA): Caddy or nginx
   serves a certificate signed by that CA. Every device that should open the app
   needs the CA root installed. This keeps the instance entirely offline, and
   the certificate renewal is manual.

If you skip TLS and use plain HTTP on a trusted LAN, browsers discard the
`Secure` session cookie, so login appears to succeed and then immediately fails.
Set the opt-out explicitly:

```bash
# .env, only for plain HTTP on a network you trust
SESSION_COOKIE_SECURE=false
```

Never expose a `SESSION_COOKIE_SECURE=false` instance to the internet. And note
that the ChatGPT connector requires a public HTTPS URL regardless
([docs/chatgpt-mcp.md](chatgpt-mcp.md)); a LAN address will not work there.

## Back up the database and the uploads

Two Docker volumes hold everything the container writes: `postgres-data`
(database) and `uploads` (progress photos). Compose prefixes both with the
project name, which defaults to the directory name, so from `~/gymcoach` they
are `gymcoach_postgres-data` and `gymcoach_uploads`. Check with
`docker volume ls` if the directory was named differently.

A backup is three things: the database dump, the uploads archive, and `.env`.

```bash
cd ~/gymcoach
umask 077          # dumps and env.bak stay readable by this user only
day=$(date +%F)
mkdir -p "backups/$day"

# 1. Database
docker compose exec -T db pg_dump -U gymcoach -d gymcoach \
  --clean --if-exists > "backups/$day/gymcoach.sql"

# 2. Progress photos (the volume is <project>_uploads). Reuse the pinned
#    Postgres image instead of a floating `alpine` tag.
docker run --rm \
  -v "gymcoach_uploads:/data:ro" \
  -v "$PWD/backups/$day:/backup" \
  postgres:16-alpine tar czf /backup/uploads.tar.gz -C /data .

# 3. The secrets
cp .env "backups/$day/env.bak"
```

Keep `.env` out of shared archives: it contains the database password and the
JWT secret. Restoring the database without the matching `POSTGRES_PASSWORD`
leaves the app unable to connect.

The in-app export is a different thing: **Settings -> Data -> Export all my
data (JSON)** writes one account's data (exercises, programs, sessions,
measurements and so on) to a file, and **Import a backup** in the same section
loads it back. Import asks for confirmation, then replaces all of the signed-in
account's data, and cannot be undone. It is useful for moving one user's history
or for keeping a copy you can read, but it is not a disaster-recovery backup of
the instance.

### Restore onto the same host

Stop the app first so nothing writes while the database is being replaced:

```bash
cd ~/gymcoach
day=2026-10-22   # the folder you want to restore

docker compose down
# --wait returns once the database passes its healthcheck.
docker compose up -d --wait db

# Wipe the schema first. The dump carries --clean, but against a database that
# already holds tables from a newer image psql can collide halfway through and,
# without ON_ERROR_STOP, keep going and leave a half-restored database.
docker compose exec -T db psql -U gymcoach -d gymcoach \
  -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
docker compose exec -T db psql -U gymcoach -d gymcoach -v ON_ERROR_STOP=1 \
  < "backups/$day/gymcoach.sql"

# Walk the photos back into the volume. Emptying it first drops photos added
# after the backup, so the volume matches the restored database.
docker run --rm \
  -v "gymcoach_uploads:/data" \
  -v "$PWD/backups/$day:/backup" \
  postgres:16-alpine sh -c "find /data -mindepth 1 -delete && cd /data && tar xzf /backup/uploads.tar.gz"

# Restore the matching .env, then start the app.
cp "backups/$day/env.bak" .env
docker compose up -d
```

The first start after a restore reapplies migrations (a no-op when the dump is
from the same version). Sign in with an account that existed in the backup.

### Restore onto a new host

Install Docker, create the directory, and put `docker-compose.yml` and the
backup folder in it. Then:

```bash
cd ~/gymcoach
day=2026-10-22

cp "backups/$day/env.bak" .env

# Create the project and both named volumes before touching the database, so
# compose owns the volumes the restore writes into.
docker compose up --no-start
# --wait matters here: a fresh volume takes a few seconds to initialise, and
# psql run before that fails with "No such file or directory".
docker compose up -d --wait db

docker compose exec -T db psql -U gymcoach -d gymcoach \
  -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
docker compose exec -T db psql -U gymcoach -d gymcoach -v ON_ERROR_STOP=1 \
  < "backups/$day/gymcoach.sql"

docker run --rm \
  -v "gymcoach_uploads:/data" \
  -v "$PWD/backups/$day:/backup" \
  postgres:16-alpine sh -c "cd /data && tar xzf /backup/uploads.tar.gz"

docker compose up -d
```

Point the DNS record (or the tunnel) at the new host when the login page
answers.

## Upgrade and roll back

Migrations run on every start (`migrate deploy`, a no-op when there is nothing
new), so an upgrade is a pull and a recreate. The image does this in its
entrypoint, so it also holds for a plain `docker run`, your own compose file or
an image updater such as Watchtower, as long as `DATABASE_URL` is set. Outside
the provided compose file nothing waits for Postgres: if the database is not
reachable yet the container exits, and a restart policy brings it back once it
is. Set `SKIP_DB_MIGRATE=true` (exactly that value; the provided compose files
read it from `.env`) to start without migrating, for example when several
replicas start together and one job applies the migrations. Take a backup
first: a failed upgrade is the one time you want the dump from five minutes ago.

```bash
cd ~/gymcoach

# Back up first, with the recipe above, then:
docker compose pull
docker compose up -d
docker compose ps
```

`docker compose ps` should show `db` and `app` healthy (the app turns healthy
once the migrations are applied and it can query the database; allow it up to
half a minute after the start). Open the site and sign in. If the app
crash-loops, read the log:

```bash
docker compose logs --tail=100 app
```

`latest` follows `main`. Every `main` commit whose CI run passes also publishes
an immutable `sha-<short>` tag (a red CI run reaches neither tag), which is what
to pin for a deployment you do not want to move under you:

```yaml
# docker-compose.yml, app service
image: ghcr.io/gymcoach-app/gymcoach:sha-2b1f4c8
```

To roll back, restore the previous tag and run `docker compose up -d`. Database
migrations are forward-only: if the failed upgrade applied a migration, an
older image will not work against that schema. In that case restore the
pre-upgrade backup instead of rolling the tag back.

If the instance still uses the pre-2026-10-05 image name
(`ghcr.io/julien-au/gymcoach`), see
[Pulling the prebuilt image](../README.md#pulling-the-prebuilt-image): those
images no longer receive updates.

## Choose a model for the AI coach

Without a key GymCoach is a plain tracker: the coach, the chat and program
generation say that no provider is configured. With a key, four surfaces call
the model: the weekly debrief, the chat (streamed, up to 4096 output tokens per
reply), program generation, and the free-text set parser that turns a typed line
into a structured strength or cardio set. Your provider bills those calls at its
own per-token prices, and GymCoach has no built-in spend cap, so watch the
provider's usage dashboard for the first week.

Set one provider in `.env`:

| `LLM_PROVIDER`        | Key and model variables                                   | Notes                                                                                                                                                    |
| --------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anthropic` (default) | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`                    | Defaults to `claude-opus-4-7`. `claude-sonnet-4-6` and `claude-haiku-4-5` trade some coaching quality for lower cost.                                    |
| `openrouter`          | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`                  | Any model on OpenRouter, for example `anthropic/claude-sonnet-4.5`. Reasoning models need `OPENROUTER_MAX_TOKENS`, a floor on each call's output budget. |
| `openai-compatible`   | `OPENAI_COMPATIBLE_BASE_URL`, `OPENAI_COMPATIBLE_MODEL`   | Any OpenAI Chat Completions server: Ollama, LM Studio, vLLM, llama.cpp server, or another gateway. See [a local model](#run-the-coach-on-a-local-model). |
| `codex-lb`            | `CODEX_LB_BASE_URL`, `CODEX_LB_API_KEY`, `CODEX_LB_MODEL` | Any OpenAI Responses-compatible endpoint; include `/v1` in the base URL.                                                                                 |
| `demo`                | none                                                      | Canned replies. Useful to click through the AI screens without a key.                                                                                    |

Pricing is provider-side, so check the current tables rather than trusting a
number in a repository: [Anthropic pricing](https://www.anthropic.com/pricing)
and [OpenRouter models](https://openrouter.ai/models) (each model page lists its
input and output price).

### Run the coach on a local model

`LLM_PROVIDER=openai-compatible` talks to any server that speaks the OpenAI Chat
Completions API, so the training data in the prompt goes only to the host you
name. With [Ollama](https://ollama.com) on the same machine as the container:

```bash
# .env
LLM_PROVIDER=openai-compatible
OPENAI_COMPATIBLE_BASE_URL=http://host.docker.internal:11434/v1
OPENAI_COMPATIBLE_MODEL=llama3.1
```

- `OPENAI_COMPATIBLE_BASE_URL` includes the `/v1` path. It must be an `http` or
  `https` URL with no `user:password@` part and no query string. Anything else
  is refused before any request is sent: the coach screens then ask you to set
  the variable, and the exact reason is written once to the app's log
  (`docker compose logs app`, a line starting with `[llm]`), without the URL
  or the key. LM Studio listens on `http://host.docker.internal:1234/v1` by
  default, vLLM and the llama.cpp server on port `8000` and `8080`.
- `OPENAI_COMPATIBLE_MODEL` is the exact model name on that server (for Ollama,
  a name from `ollama list`). There is no default.
- `OPENAI_COMPATIBLE_API_KEY` is optional. Most local servers need none, and
  without it no `Authorization` header is sent. Set it for a gateway that
  wants a Bearer token.
- `OPENAI_COMPATIBLE_MAX_TOKENS` is optional. When set (256 or more), every
  call asks for exactly that many output tokens, whatever the screen would
  have asked for (the coach and program generation ask for 8000, the chat
  for 4096). Lower it when the model's context window is small, raise it for
  a reasoning model whose thinking counts against the budget.
- `OPENAI_COMPATIBLE_TIMEOUT_MS` is optional: how long to wait, in
  milliseconds, for an answer that is not streamed. See
  [slow models and timeouts](#slow-models-and-timeouts).
- A redirect from the server is refused, not followed, so the prompt is never
  re-sent to an address you did not name. Point the base URL at the final
  address.

**Give the model enough context.** This is the setting most likely to make a
local coach look broken. The coach's instructions alone are a few thousand
tokens, and the training data comes on top, so the server's context window
must hold the whole prompt plus the output budget above. Ollama's default
context depends on its version and on your hardware and can be as low as a few
thousand tokens, and a prompt that does not fit is cut without an error: the
coach then answers from a truncated prompt. Raise it on the Ollama server, for
example with `OLLAMA_CONTEXT_LENGTH=16384` in the environment of `ollama
serve` (or a Modelfile with `PARAMETER num_ctx 16384`); GymCoach does not
send a context size with its requests. The variable name and the defaults are
Ollama's and may change, so check the
[Ollama FAQ](https://docs.ollama.com/faq) for your version. The same rule
holds for LM Studio (the context length chosen when the model is loaded) and
for vLLM (`--max-model-len`), where a request whose prompt plus
`OPENAI_COMPATIBLE_MAX_TOKENS` exceeds the limit is answered with an error
instead: lower the variable or raise the limit.

**Reaching Ollama from the container.** Ollama only accepts connections from
the machine itself by default. With Docker Desktop (macOS, Windows)
`host.docker.internal` usually reaches it as it is. On Linux the container
arrives on the Docker bridge, so Ollama has to listen there. Ollama has no
authentication: `OLLAMA_HOST=0.0.0.0` opens it to every network the host is
on, and anyone who can reach port 11434 can use your models. Prefer binding
it to the Docker bridge address only (often `OLLAMA_HOST=172.17.0.1`, check
with `ip addr show docker0`), or keep `0.0.0.0` and close port 11434 in the
firewall to everything but the Docker network. Running Ollama as another
Compose service, with its service name in the base URL and no published port,
avoids the question.

**Use `https`, or stay on the machine.** An `http://` base URL to another
machine sends your training and health data, and the key if you set one, in
clear text. Use `http` only for a server on the same host or on a private
network you trust, and `https` for anything else.

### Slow models and timeouts

Program generation and the weekly debrief wait for the whole answer before the
model server sends anything back, so a slow local model can take minutes. The
chat streams its reply, so the wait covers only the time until the server
starts answering; lowering the value also cuts a chat whose server delays that
start, for example while it loads the model. Two variables set how long the
app waits, in milliseconds:

| Variable | Provider | Default | Accepted |
| --- | --- | --- | --- |
| `CODEX_LB_TIMEOUT_MS` | `codex-lb` | `120000` (2 minutes) | `1000` to `300000` |
| `OPENAI_COMPATIBLE_TIMEOUT_MS` | `openai-compatible` | `300000` (5 minutes) | `1000` to `300000` |

A value outside the range, or one that is not a whole number, keeps the default
and writes one warning to the app log (`[llm] CODEX_LB_TIMEOUT_MS must be...`).
The ceiling is five minutes because Node's built-in `fetch`, which the app uses,
stops waiting for an answer after 300 seconds on its own. When the app's own
wait runs out, the screen says that the provider did not answer in time and,
while the value is below that ceiling, names the variable to raise. A `504` or
`408` from a gateway or proxy in front of the model server says so instead:
raise that gateway's timeout.

The app itself does not cut a long request: `next start` has no route time
limit (`maxDuration` only applies on Vercel). Whatever sits between the browser
and the app must wait at least as long as the timeout above, or the browser
gets a `504` (or Cloudflare's `524`) while the model is still working:

- **nginx**: the example above sets `proxy_read_timeout 300s`, which covers the
  maximum. Its default is `60s`, so a copy without that line cuts after one
  minute.
- **Caddy**: `reverse_proxy` has no response timeout by default.
- **Traefik**: no response timeout by default
  (`serversTransport.forwardingTimeouts.responseHeaderTimeout` is `0`); keep it
  that way or above the app's timeout if you set one.
- **Cloudflare** (proxied DNS or a tunnel): 100 seconds on the free plan,
  which cannot be raised there. A program generation that takes longer fails
  in the browser even though the app keeps waiting. Use a faster model, or
  reach the instance without Cloudflare's proxy (a VPN, or DNS only) for
  generation.

What to expect from a small model: the chat works with almost anything. The
weekly debrief's suggested program changes, program generation and the
free-text set parser ask the model for strict JSON, and every reply is
validated before it is applied. A model that returns malformed or out-of-range
JSON never corrupts a program: the suggestion is dropped, generation answers
with an error, or the set field stays empty. For those three features use a
capable model (a recent 30B-class model or larger, or a hosted one); models of
a few billion parameters often fail them.

Two things surprise self-hosters:

- **`localhost` inside the container is the container.** A model server on the
  host is reachable at `http://host.docker.internal:<port>/v1`, not at
  `http://127.0.0.1:<port>/v1`. On Linux that name only resolves when the app
  service declares it; the current `docker-compose.yml` already does
  (`extra_hosts: ['host.docker.internal:host-gateway']`), so only a copy
  downloaded before October 2026 needs that line added.

- **Compose forwards only what it lists.** The prebuilt `docker-compose.yml`
  from the one-minute setup only forwards the variables listed in the `app`
  service's `environment`; a `.env` entry alone does not reach the container.
  The current file already lists every variable in the table above, plus
  `TRUSTED_PROXY_HOPS`; an older copy may need them added.

Practical cost levers, cheapest first:

- Leave the key unset and use the tracker. Everything except the coach works.
- Use a smaller model if the bill matters (`claude-haiku-4-5`,
  `anthropic/claude-haiku-4.5` on OpenRouter) and accept a little less coaching
  quality; try the default for a week first. There is one model setting per
  provider, not one per screen, so this choice is all or nothing.
- Chat output dominates the bill: a reply costs its output tokens, and the
  system prompt carries the recent training data. Long conversations are more
  expensive than many short ones.
- `LLM_PROVIDER=demo` costs nothing and exercises every AI screen.

## Troubleshooting

The fastest checks on the host:

```bash
cd ~/gymcoach
docker compose ps                    # both services up and healthy
docker compose logs --tail=100 app   # app errors, migration failures
curl -sS -w ' %{http_code}\n' http://127.0.0.1:3000/api/health
```

`{"status":"ok"} 200` from the last command means the app answers locally and
reaches its database, so the remaining problem is in the proxy.
`{"status":"unavailable"} 503` means the app is up but its database does not
answer: check `db` in `docker compose ps` and its log. `502` or a connection
refused from the proxy means the port does not match `GYMCOACH_PORT`, or the
app is not up yet.

### Health endpoint and container healthcheck

`GET /api/health` needs no login and answers `200 {"status":"ok"}` or
`503 {"status":"unavailable"}`, depending on whether a trivial database query
comes back within two seconds. The body carries nothing else, by design. Use it
for a reverse proxy health check or an uptime monitor.

The image declares a Docker `HEALTHCHECK` on that endpoint, and the compose
files repeat it for the `app` service. It runs `node /app/healthcheck.cjs`
inside the container every 30 seconds (no curl or wget in the image), with a
two-minute start period so that migrations on a large database do not count as
failures. Docker only reports the state (`docker compose ps`, `docker inspect`);
it does not restart an unhealthy container by itself. An image published before
this healthcheck existed has neither the endpoint nor the script: with the
current compose file it keeps working and is shown as `unhealthy` until you
pull a newer image.

### AI coach errors

When a call to the AI provider fails, the coach, the chat, program generation
and "Parse with AI" show one of these messages (translated in the UI). The app
log has one line per failure with the class and the provider's HTTP status,
never the provider's answer:

```text
[llm] coach debrief: provider call failed (provider=openrouter class=invalid_key status=401)
```

| Class | The provider answered | What to do |
| --- | --- | --- |
| `invalid_key` | 401 or 403 | Check the key variable named in the message (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_COMPATIBLE_API_KEY`, `CODEX_LB_API_KEY`) in `.env`, then restart the app. |
| `quota` | 429, 402, or "credit balance too low" | Wait and retry, or add credits on the provider account. |
| `model` | 400, 404, 422: the provider rejected the request | Check the model variable named in the message (for example `OPENROUTER_MODEL`), or pick another model. The message shows the provider's HTTP status. |
| `invalid_output` | an answer that is empty, not JSON, or a generated program that failed validation | Retry, or pick a more capable model. For a program the message names the first field that failed and its rule, for example `workouts.0.exercises.1.restSec` and `min:15`. |
| `outage` | 5xx, including 529 "overloaded" | Retry later. |
| `timeout` | nothing in time (the app's own timeout, or a 408 or 504 from upstream) | Retry; for a slow model raise the variable named in the message, see [slow models and timeouts](#slow-models-and-timeouts). After a `408` or `504` (the message shows the status), raise the timeout of the gateway or proxy in front of the model server. |
| `connection` | nothing: the server could not be reached (refused, unknown host, reset) | Check that the model server is running and that its base URL is reachable from the app container. |
| `truncated` | an answer cut at the output token budget | Raise `OPENROUTER_MAX_TOKENS` or `OPENAI_COMPATIBLE_MAX_TOKENS`. |
| `not_configured` | nothing: a required setting is missing or refused | Set the variable named in the message. |

The API answers these with `502`, `503` or `504` and a body of the form
`{ "error": "...", "code": "ai_invalid_key", "variable": "OPENROUTER_API_KEY" }`.
A rejected request also carries `"providerStatus": 400`, and an answer that
failed validation `"field"` and `"rule"`. The provider's own error text, the
key and the prompt never leave the server.

More answers in [docs/faq.md](faq.md).

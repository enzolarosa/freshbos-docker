# Running Freshbos in Docker

The container runs the same production build that is deployed to Cloudflare, in
[workerd](https://github.com/cloudflare/workerd), Cloudflare's open-source Workers runtime.
[Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/) starts it and keeps the
Durable Objects and uploaded files on disk. Cloudflare builds Miniflare for local development and
doesn't support it as a production server.

## Start it

```sh
umask 077
{
  echo "APP_URL=http://localhost:8790"
  echo "SETTINGS_ENCRYPTION_KEY=$(openssl rand -base64 32)"
  echo "SETUP_TOKEN=$(openssl rand -hex 16)"
} > .env.docker
docker compose up --build -d
```

Open http://localhost:8790 and finish setup with the `SETUP_TOKEN` from `.env.docker`. Keep a copy
of `SETTINGS_ENCRYPTION_KEY`: secrets saved in Settings can't be read without it.

## Settings

Every variable in [configuration.md](configuration.md) can be set in the container's environment.
The container adds:

| Variable      | Default | What it does                                                                                                                        |
| ------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`        | `8080`  | Port the server listens on                                                                                                          |
| `TRUST_PROXY` | off     | `true` behind a reverse proxy: takes the client's address from the last `X-Forwarded-For` entry, and https from `X-Forwarded-Proto` |

Set `TRUST_PROXY=true` only when clients can't reach the container directly. Otherwise they can fake
their address and get around the sign-in rate limits. For anything but localhost, use a reverse
proxy with HTTPS and set `APP_URL` to the public address.

## Data

Everything is in the `/data` volume. Never run two containers on the same volume: each expects to be the
only one writing to the databases.

Back up with `pnpm run backup` ([deploy-cloudflare.md](deploy-cloudflare.md#backups)) or the off-site
backups in Settings. To copy the volume instead, stop the container first.

**Back up before every update.** Cloudflare's point-in-time recovery isn't available here, so there
are no restore points to go back to if an update goes wrong.

## Not available

- Restore points and "Restore to a moment"
- Cloudflare Email Service and receipts by email (use SMTP, Resend or Postmark to send)
- Cloudflare Workers AI (the other AI providers use their own API keys)

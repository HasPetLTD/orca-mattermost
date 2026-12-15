# Optional browser calls

Calls are disabled by default. No conferencing service is provided. An ordinary
Mattermost server or a bare LiveKit server does not implement this gateway API.

Only configure a gateway your organization trusts with a full Mattermost session
token. In Orca plugin settings set `callsForServer` to the exact HTTPS Mattermost
URL and `callsGateway` to the HTTPS base URL of your gateway. Include the scheme
in both fields. Restart the plugin after changes. Clear both fields and restart
to disable calls. Use a separate configuration for each server.

## Gateway contract

- `POST /api/calls` accepts a bearer token and JSON with `channelId` and `title`.
  Return JSON with a `url` equal to `<gateway>/j/<invite>`. The invite consists
  of two URL-safe Base64 segments separated by a dot. The first may encode JSON
  with a title and Unix expiration time in seconds. The gateway enforces access.
- `GET /api/calls/status?invite=…` returns `valid` and a `participants` array
  with a `name` per participant. No Mattermost token is sent for status checks.
- The join URL opens in the browser. Treat invites as sensitive. Expiration,
  participant privacy and access controls depend on the gateway.

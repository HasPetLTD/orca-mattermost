# Self-host browser calls for Mattermost for Orca

Chat needs only your Mattermost server. Calls are optional and off by default.
This repository includes a [standalone Node gateway and browser room](../calls-server).
The plugin never runs this service for you. No hosted service is included.

## Decide who can join

Use this example only if link-based guest access fits your organization.

- The gateway receives a **full Mattermost session token** when someone starts
  a call. It uses that token to verify the user and channel membership on the
  one configured Mattermost server. Run the gateway yourself or have a trusted
  administrator run it. Never configure a public demo endpoint.
- The plugin posts a signed link in the selected conversation. **Anyone with
  the link** can join, choose a name and see participant names for one hour.
  Joining does not verify Mattermost membership. Names are self-reported.
  Expiry blocks new exchanges for a room token. It does not disconnect people
  already in the room. A room token lasts up to five minutes.
- Keep invites, Authorization headers, request URLs and bodies out of logs,
  analytics and support tickets. Use a dedicated LiveKit instance, limit traffic
  at your edge and restrict access to your team’s network where possible.
  If you require authenticated participants, individual revocation or moderation,
  add those controls before making the gateway available.

## 1. Prepare two Linux hosts

This example assumes working HTTPS Mattermost at `https://chat.example.org`,
a separate media VM and a separate gateway VM with systemd. Replace all example
names with your own. Use DNS records pointing directly to the correct hosts.
Remove stale IPv6 records if the hosts do not serve IPv6.

| Host | DNS | Inbound ports |
| --- | --- | --- |
| Media | `media.example.org` and `turn.example.org` | TCP 80, 443, 7881 and UDP 3478, 50000–60000 |
| Gateway | `calls.example.org` | TCP 80 and 443 |

Allow administration only from trusted networks. Keep 7880 and 8090 private.
The gateway needs outbound HTTPS to the Mattermost and media hosts. Browsers
need access to both the gateway and the media host. The two machines let each
TLS proxy own port 443. These ports follow the
[LiveKit VM guide](https://docs.livekit.io/transport/self-hosting/vm/) and
[firewall reference](https://docs.livekit.io/transport/self-hosting/ports-firewall/).

## 2. Install LiveKit

On a machine with Docker, generate the official configuration in a private,
empty directory. Keep all generated files outside source control.

```sh
mkdir -m 700 livekit-config
cd livekit-config
docker pull livekit/generate
docker run --rm -it -v "$PWD:/output" livekit/generate
```

Choose the standard LiveKit server with TURN, enter the two media hostnames
above and select the shell init script. No ingress or egress service is needed.
Save the generated API key and secret in a password manager. Review the
generated `init_script.sh` and transfer it securely to the fresh media VM.
On that VM run the following from the script directory.

```sh
sudo bash ./init_script.sh
sudo systemctl status livekit-docker
sudo docker ps
```

The generated stack uses Caddy for TLS. Wait for DNS and certificate issuance
before checking the gateway. Use the **primary media hostname**, not the TURN
hostname, for the LiveKit API.

## 3. Build the gateway and room

On the gateway VM install Node.js 22.12+ (or 24 LTS), npm, OpenSSL and
[Caddy](https://caddyserver.com/docs/install/). The unit below expects
`/usr/bin/node`. Check with `command -v node` and adjust the unit if needed.
Download the plugin [release source](https://github.com/HasPetLTD/orca-mattermost/releases)
at version 0.2.0 or later, extract it and enter its `calls-server` directory.
Run the build as an unprivileged user.

```sh
npm ci --ignore-scripts
npm run build
npm test
sudo install -d -m 755 /opt/orca-calls
sudo cp -R server.mjs index.html dist node_modules package.json package-lock.json /opt/orca-calls/
```

Generate an independent invite signing secret with `openssl rand -hex 32`.
On first install create a private configuration file, then edit it as root.

```sh
sudo install -m 600 /dev/null /etc/orca-calls.env
sudoedit /etc/orca-calls.env
```

Use HTTPS origins without paths or trailing slashes. Replace every placeholder.
The gateway converts the LiveKit HTTPS address to WSS for the browser.

```ini
MM_URL=https://chat.example.org
CALLS_URL=https://calls.example.org
LIVEKIT_URL=https://media.example.org
LIVEKIT_API_KEY=replace_with_generated_key
LIVEKIT_API_SECRET=replace_with_generated_secret
INVITE_SECRET=replace_with_64_hex_characters
```

Create `/etc/systemd/system/orca-calls.service` with the following contents.

```ini
[Unit]
Description=Mattermost browser calls gateway
After=network-online.target

[Service]
DynamicUser=yes
WorkingDirectory=/opt/orca-calls
EnvironmentFile=/etc/orca-calls.env
ExecStart=/usr/bin/node /opt/orca-calls/server.mjs
Restart=on-failure
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
```

Append this site block to `/etc/caddy/Caddyfile`. Leave access logging off.

```caddyfile
calls.example.org {
    request_body {
        max_size 16KB
    }
    reverse_proxy 127.0.0.1:8090
}
```

Start the gateway and enable the HTTPS proxy.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now orca-calls
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
sudo systemctl reload caddy
curl -fsS https://calls.example.org/healthz
```

Expect `{"ok":true}`. This checks the gateway and its authenticated LiveKit
API connection. It does not create a call or test Mattermost or media traffic.
If the proxy returns 502, check `systemctl status orca-calls` and test
`curl -fsS http://127.0.0.1:8090/healthz` on the gateway. For a JSON gateway
error check the media DNS, TLS certificate and LiveKit credentials.

## 4. Connect the plugin

In Orca open **Settings → Plugins → Mattermost for Orca**. Set both values
for each person who wants call controls, then restart the plugin.

| Setting | Example |
| --- | --- |
| Enable calls for this exact Mattermost HTTPS URL (`callsForServer`) | `https://chat.example.org` |
| Trusted HTTPS calls gateway (`callsGateway`) | `https://calls.example.org` |

Sign in to that exact Mattermost server, select your avatar, open **Setup &
Help** and choose **Check integrations**. Expect **Gateway online**. If calls
are disabled, check both URLs and restart. A custom gateway without `/healthz`
shows **Health unknown** and can still handle calls.

For an end-to-end check use a designated test channel with consenting users.
Starting a call posts a real invite. Open it in two browsers, join and enable
the microphone and camera as needed. Check audio in both directions. If
participants join but cannot hear each other, check device permissions,
the media firewall and TURN DNS. A 403 when starting a call means the gateway
could not confirm channel membership.

## Maintenance and removal

To update, build and test a fresh release in a separate directory. Back up the
existing installation and configuration, stop `orca-calls`, replace the entire
application directory, then start the service and repeat the health check.
Keep secrets in the environment file. Rotating `INVITE_SECRET` and restarting
invalidates outstanding links. To disable the plugin integration clear **both**
settings and restart the plugin. To retire the service remove the proxy site,
reload Caddy and run `sudo systemctl disable --now orca-calls`. Retire the media
stack separately if no other application uses it.

## Custom gateway contract

- `POST /api/calls` accepts a bearer token and JSON with `channelId` and `title`.
  Return a JSON `url` equal to `<gateway>/j/<invite>`. An invite has two
  URL-safe Base64 segments separated by a dot. The first may encode a title
  and Unix expiration time in seconds. The example omits the title for privacy.
- `GET /api/calls/status?invite=…` returns `valid` and a `participants` array
  with a `name` per participant. No Mattermost token is sent for status checks.
- `GET /j/<invite>` serves the room. The browser receives an optional display
  name in the URL fragment. The example uses `POST /api/join` to exchange a
  valid invite for a LiveKit room token.
- Optional `GET /healthz` returns `{"ok":true}` without a session token.

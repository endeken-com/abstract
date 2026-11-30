# Remote MCP gateway

This is the owner's deployment and incident runbook for the read-only remote chat feed at `https://mcp.useabstract.app/mcp`. The Mac app and gateway are separate: the Worker does not store chat content. It stores OAuth clients, grants and token records in KV, and each Mac's device-credential hash, grant limits and connection in a Durable Object. See the [Mac protocol](../infra/mcp-gateway/PROTOCOL.md) and [gateway source](../infra/mcp-gateway/).

## Connection flow

```mermaid
sequenceDiagram
    participant A as MCP assistant
    participant W as Cloudflare Worker
    participant D as MacTunnel Durable Object
    participant M as Abstract on Mac
    A->>W: POST /mcp without token
    W-->>A: 401 + resource metadata URL
    A->>W: Discover OAuth; register client; start PKCE
    W-->>A: /authorize page
    M->>D: Connect an assistant → one-use code
    A->>W: Enter code on /authorize
    W->>D: Resolve code; request consent
    D->>M: Client, redirect host, scope
    M->>D: Allow selected projects or Deny
    W-->>A: Authorization code → access and refresh tokens
    A->>W: MCP request with Bearer token
    W->>D: Route by token's Mac and grant
    D->>M: Request over outbound WebSocket
    M-->>A: Filtered read-only chat result through gateway
```

The Mac creates an 8-character code valid once for 10 minutes. Consent happens on the Mac; the user selects projects and health-data redaction. The scope is `chats:read`. Access tokens last 15 minutes; refresh tokens rotate. The Mac checks its local grant and project selection on every call. The gateway answers `503` when the Mac is offline, `401` for an invalid or revoked grant, and `429` at its per-Mac call limit. The only public entry point for assistants is `/mcp`; the socket is outbound from the Mac.

## Infrastructure and deployment

The Cloudflare zone is **`endeken.com`**. `useabstract.app` is authoritative at **Spaceship** and `mcp.useabstract.app` is a Cloudflare for SaaS **custom hostname** in the `endeken.com` zone. The fallback origin is `mcp-origin.endeken.com`. In Cloudflare, create an originless `AAAA 100::` DNS record for that fallback origin, set it as the SaaS fallback origin, and add the custom hostname `mcp.useabstract.app`. Route its traffic to the `abstract-mcp-gateway` Worker. Check the route in [`wrangler.toml`](../infra/mcp-gateway/wrangler.toml) against the actual zone configuration before deploying; a route that does not match custom-hostname traffic leaves the originless fallback with no application to answer.

In Spaceship DNS for `useabstract.app`:

| Type | Name | Value |
|---|---|---|
| CNAME | `mcp` | `mcp-origin.endeken.com` |
| TXT | Name shown by Cloudflare for hostname ownership | Exact `ownership_verification` value shown by Cloudflare |
| TXT | Name shown by Cloudflare for certificate validation, if requested | Exact `ssl.validation_records` value shown by Cloudflare |

Cloudflare gives the TXT names and values when the custom hostname is created; do not invent or reuse them. Hostname ownership and certificate issuance are separate checks. Wait for both the custom hostname `status` and `ssl.status` to be `active`, and confirm the CNAME resolves to the fallback target before sending clients to the URL. See Cloudflare's [hostname validation](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/domain-support/hostname-validation/) and [Worker as fallback origin](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/worker-as-origin/) guidance.

From `infra/mcp-gateway/` with Node 22 or later and a Wrangler login to the owner account:

```sh
npm ci
npm run check
npx wrangler kv namespace create OAUTH_KV
```

Copy the namespace ID into the `OAUTH_KV` binding in `wrangler.toml` in the deployment checkout. Its all-zero ID is only a placeholder. Keep the `MacTunnel` `v1` migration tag that was already deployed by the skeleton; `v2` adds `ConnectCode` and `Throttle`. On a new environment, check the existing migration history before the first deploy. Do not rename or replay migrations against an existing namespace.

Create a Worker Secret for the device/code HMAC key:

```sh
openssl rand -base64 48 | npx wrangler secret put DEVICE_PEPPER
npx wrangler deploy
```

`DEVICE_PEPPER` is never committed or put in `wrangler.toml`. Wrangler's secret command can publish a new Worker version immediately, so create it during the deployment window. The OAuth provider stores opaque, hashed tokens in `OAUTH_KV`; this gateway has no separately configured JWT signing key. After deploy, check `/health` returns `204`, the unauthenticated `/mcp` returns `401` with `resource_metadata`, and both `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server` point to `https://mcp.useabstract.app`. A live client must still pass code entry and Mac consent.

## Local end-to-end test

Build `Abstract.app` first, then from `infra/mcp-gateway/`:

```sh
npm ci
npm run test:e2e -- ../../build/dd/Build/Products/Debug/Abstract.app
```

The script starts `wrangler dev` and a fresh `--demo` app, makes a throwaway local `DEVICE_PEPPER` in `.dev.vars`, follows the `401` through OAuth discovery and PKCE, then uses the MCP TypeScript SDK client to initialize, list tools and read demo chats. It grants only the demo project `abstract` and checks that no other project is returned. It then revokes the grant and checks that both access and refresh tokens fail. It does not deploy or change DNS. It refuses to overwrite an existing `.dev.vars` and removes its own on exit. A GUI login session is needed for the demo app.

## Revocation and recovery

| Incident or intent | Owner action | Check |
|---|---|---|
| Remove one assistant's grant | On the Mac, Settings → Devices → Remote access, revoke that assistant. | Its next MCP call is `401`; its refresh token no longer exchanges. Other grants remain. |
| Stop one Mac from answering temporarily | Turn off remote access on that Mac. | Its WebSocket closes and requests stop. Turning remote access back on creates a new device credential; reconnect assistants through consent. |
| Revoke all tokens for one Mac, including a stolen device credential | Turn off remote access on that Mac. This calls `DELETE /register`, invalidates its credential and revokes all its grants and access/refresh tokens. | Old device credential gets `401` at `/connect`; old Bearer tokens get `401` at `/mcp`. Re-enable and reconnect trusted assistants only after investigating the Mac. |
| Rotate `DEVICE_PEPPER` after suspected exposure | First disable remote access on every affected Mac and confirm old tokens fail. Replace the Worker Secret with a fresh 48-byte value, then have users re-enable remote access and reconnect assistants. | Old device credentials and connection codes fail after the secret change; old OAuth tokens are revoked by the prior unregister step. |

**Do not treat pepper rotation alone as OAuth token revocation.** It invalidates device credentials and connection codes, but already issued opaque OAuth tokens are stored separately in KV. If a Mac is unavailable during a widespread incident, keep `/mcp` unavailable while the operator revokes its grants and tokens through the provider's storage/administrative path; deleting the KV namespace or Durable Object storage wholesale is an outage and should be an explicit last resort with a restore plan. Record the affected Mac and grant IDs and the time of the action, never token values.

## Threat model

| Threat | Boundary and response |
|---|---|
| Stolen access token | Bearer token can read only its approved Mac and projects for up to 15 minutes; revoke the grant to stop it sooner. A stolen refresh token may renew until the grant is revoked. |
| Stolen device credential | Can connect as that Mac and displace its socket. Disable remote access on the Mac, then re-enable with a new credential after investigating. |
| Compromised Worker | The Worker can see bearer traffic and route calls. Remove its route, rotate deployment credentials, inspect KV and DO state, and require new consent after recovery. Mac-side grant and project checks remain a second boundary, but a compromised Worker is a serious data exposure. |
| Replay | Authorization codes use PKCE, connection codes are single-use and short-lived, and refresh tokens rotate. A captured bearer token is still replayable until expiry or revocation, so never log it. |
| Compromised Mac | An attacker controlling the Mac may read its local chats and credentials directly. Stop remote access, restore the Mac from a trusted state and only then re-issue grants. Gateway revocation cannot repair the Mac. |

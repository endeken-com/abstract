// Real MCP SDK client through wrangler dev and the running Abstract demo app.
// Run: npm run test:e2e -- ../../build/dd/Build/Products/Debug/Abstract.app
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const origin = 'http://localhost:8787';
const resource = `${origin}/mcp`;
const redirectUri = 'http://127.0.0.1:33418/callback';
const app = resolve(process.argv[2] ?? '');
assert(app.endsWith('.app') && existsSync(join(app, 'Contents/MacOS/Abstract')), 'Pass a built Abstract.app');
assert(!existsSync('.dev.vars'), 'Remove or move .dev.vars before this isolated local test');

const processes = [];
let client;
let transport;
writeFileSync('.dev.vars', `DEVICE_PEPPER=${randomBytes(48).toString('base64')}\nPUBLIC_ORIGIN=${origin}\n`, { mode: 0o600 });
function launch(name, command, args, env = {}) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  processes.push(child);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk.toString(); });
  return { child, output: () => output, name };
}
async function until(label, check, seconds = 60) {
  for (let i = 0; i < seconds * 5; i++) {
    const result = await check();
    if (result) return result;
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function request(url, init, status) {
  const response = await fetch(url, { redirect: 'manual', ...init });
  if (response.status !== status) throw new Error(`${url}: expected ${status}, got ${response.status} ${await response.text()}`);
  return response;
}
function base64url(bytes) { return Buffer.from(bytes).toString('base64url'); }
function cookies(response) {
  return response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
}

try {
  const gateway = launch('wrangler', process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local-upstream', 'localhost:8787']);
  await until('wrangler /health', async () => { try { return (await fetch(`${origin}/health`)).status === 204; } catch { return false; } }, 30);
  console.log('wrangler dev: ready');

  const demo = launch('Abstract demo', join(app, 'Contents/MacOS/Abstract'), ['--demo'], {
    ABSTRACT_REMOTE_ACCESS_URL: origin,
    ABSTRACT_DEMO_REMOTE_ACCESS: '1',
    ABSTRACT_DEMO_REMOTE_ACCESS_PROJECTS: 'abstract',
  });
  const root = await until('demo root', () => /demo: seeding repositories in ([^\r\n]+)/.exec(demo.output())?.[1], 60);
  const code = await until('Mac connection code', () => {
    const path = join(root, 'remote-code');
    return existsSync(path) ? readFileSync(path, 'utf8').trim() : null;
  }, 90);
  assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  console.log('Abstract demo: connected and issued code');

  // Follow the gateway's actual 401 challenge and both OAuth metadata documents.
  const challenge = await request(resource, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }, 401);
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge.headers.get('WWW-Authenticate') ?? '')?.[1];
  assert(metadataUrl?.startsWith(origin), '401 must point to local protected-resource metadata');
  const protectedResource = await (await request(metadataUrl, {}, 200)).json();
  assert.equal(protectedResource.resource, resource);
  const issuer = protectedResource.authorization_servers?.[0];
  assert.equal(issuer, origin);
  const authorizationServer = await (await request(`${issuer}/.well-known/oauth-authorization-server`, {}, 200)).json();
  assert(authorizationServer.code_challenge_methods_supported.includes('S256'));
  console.log('OAuth discovery: 401, protected resource, authorization server');

  const registered = await (await request(authorizationServer.registration_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Abstract local end-to-end test', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
  }, 201)).json();
  const verifier = base64url(randomBytes(32));
  const challengeHash = base64url(createHash('sha256').update(verifier).digest());
  const state = base64url(randomBytes(16));
  const authorizationUrl = new URL(authorizationServer.authorization_endpoint);
  authorizationUrl.search = new URLSearchParams({ response_type: 'code', client_id: registered.client_id, redirect_uri: redirectUri,
    scope: 'chats:read', state, code_challenge: challengeHash, code_challenge_method: 'S256', resource }).toString();
  const page = await request(authorizationUrl, {}, 200);
  const handle = /name="handle" value="([^"]+)"/.exec(await page.text())?.[1];
  assert(handle, 'authorize page must have a consent handle');
  const approval = await request(authorizationServer.authorization_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookies(page) },
    body: new URLSearchParams({ handle, code, decision: 'continue' }),
  }, 302);
  const callback = new URL(approval.headers.get('Location'));
  assert.equal(callback.origin, new URL(redirectUri).origin);
  assert.equal(callback.searchParams.get('state'), state);
  const authCode = callback.searchParams.get('code');
  assert(authCode, 'Mac must approve and return an authorization code');
  const tokens = await (await request(authorizationServer.token_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: authCode, redirect_uri: redirectUri,
      client_id: registered.client_id, code_verifier: verifier, resource }),
  }, 200)).json();
  assert.equal(tokens.scope, 'chats:read');
  console.log('OAuth: demo Mac approved, PKCE token issued');

  client = new Client({ name: 'abstract-e2e', version: '1.0.0' });
  transport = new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
  });
  await client.connect(transport);
  const listed = await client.listTools();
  assert(listed.tools.some((tool) => tool.name === 'listar_chats_abertos'));
  const result = await client.callTool({ name: 'listar_chats_abertos', arguments: {} });
  assert.equal(result.isError, false);
  const chats = result.structuredContent?.chats;
  assert(Array.isArray(chats) && chats.length > 0, 'expected demo chats');
  assert(chats.every((chat) => chat.projeto === 'abstract'), 'grant leaked another project');
  console.log(`MCP SDK: initialized, listed tools, read ${chats.length} chats from the allowed project`);

  writeFileSync(join(root, 'remote-revoke'), '');
  await until('revoked grant to reject its access token', async () => {
    const response = await fetch(resource, { method: 'POST', headers: {
      Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) });
    return response.status === 401;
  }, 15);
  await request(authorizationServer.token_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: registered.client_id }),
  }, 400);
  console.log('Revocation: access and refresh tokens rejected');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await client?.close().catch(() => {});
  await transport?.close().catch(() => {});
  for (const child of processes.reverse()) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already stopped */ }
  }
  unlinkSync('.dev.vars');
}

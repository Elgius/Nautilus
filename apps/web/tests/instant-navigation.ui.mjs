// Isolated development server: instant validation is dev-only. No real accounts or DB.
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdtemp, rm, symlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';

const web = fileURLToPath(new URL('..', import.meta.url));
const fixture = await mkdtemp(path.join(web, '../.instant-workspace-'));
let nextServer, browser, serverLogs = '';
const organization = { id: 'instant-org', name: 'Test workspace', slug: 'instant' };
const agent = { id: 'agent-1', name: 'Pencil', role: 'Writing', status: 'Available', color: 'green', avatarIcon: 'circle', rules: [], avatarUrl: null };
const conversationId = randomUUID();
const replies = ['First reply', 'Second reply'].map((reply, index) => ({ id: randomUUID(), conversationId, agentId: agent.id,
  prompt: `Question ${index + 1}`, reply, createdAt: index + 1, unread: true }));
const api = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const send = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (url.pathname === '/api/me') return req.headers.cookie?.includes('fixture-session=signed-in')
    ? send({ user: { id: 'fixture-user', name: 'Test User', email: 'test@example.com', emailVerified: true, platformRole: 'user' }, memberships: [{ organizationId: organization.id, role: 'owner', organization }], activeOrganization: organization, needsOrganizationSelection: false })
    : send({ error: 'Unauthorized' }, 401);
  if (url.pathname.endsWith('/rooms')) return send({ rooms: [] });
  if (url.pathname.endsWith('/agents')) return send({ agents: [agent] });
  if (url.pathname.endsWith('/knowledge')) return send({ sources: [], agents: [], nextCursor: null });
  if (url.pathname.endsWith('/activity')) return send({ runs: [], active: [], rooms: [], agents: [], nextCursor: null });
  if (url.pathname.endsWith('/agent-hub-history/unread')) return send({ count: replies.filter((turn) => turn.unread).length });
  if (url.pathname.endsWith('/agent-hub-history')) {
    const latest = replies.at(-1);
    return send({ summaries: [{ id: conversationId, agentId: agent.id, title: replies[0].prompt,
      preview: latest.reply, lastId: latest.id, updatedAt: latest.createdAt }], next: null });
  }
  if (url.pathname.endsWith(`/agent-hub-history/${conversationId}`)) return send({ turns: replies });
  if (url.pathname.endsWith(`/agent-hub-history/${conversationId}/read`) && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { turnIds } = JSON.parse(body);
    for (const turn of replies) if (turnIds.includes(turn.id)) turn.unread = false;
    res.writeHead(204); return res.end();
  }
  if (url.pathname.endsWith('/tasks')) return send({ tasks: [], nextCursor: null });
  if (url.pathname.endsWith('/documents')) return send({ documents: [], nextCursor: null });
  send({ error: 'Unexpected fixture request' }, 404);
});
try {
  await cp(web, fixture, { recursive: true, filter: (source) => {
    const relative = path.relative(web, source);
    return !relative || !/^(node_modules|\.next[^/]*|\.env[^/]*|tests|dist|tsconfig\.tsbuildinfo)(\/|$)/.test(relative);
  } });
  await symlink(path.join(web, 'node_modules'), path.join(fixture, 'node_modules'));
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  const port = Number(process.env.INSTANT_TEST_PORT || 3102), base = `http://localhost:${port}`;
  nextServer = spawn(process.execPath, [fileURLToPath(import.meta.resolve('next/dist/bin/next')), 'dev', '--port', String(port)], {
    cwd: fixture, env: { ...process.env, API_ORIGIN: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  nextServer.stdout.on('data', (data) => { serverLogs += data; });
  nextServer.stderr.on('data', (data) => { serverLogs += data; });
  for (let attempt = 0; attempt < 120; attempt++) {
    if (nextServer.exitCode !== null) throw new Error(serverLogs);
    if (serverLogs.includes('Ready in')) break;
    if (attempt === 119) throw new Error('Dev server did not start');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) });
  const failures = [];
  for (const signedIn of [false, true]) {
    const context = await browser.newContext();
    if (signedIn) await context.addCookies([{ name: 'fixture-session', value: 'signed-in', url: base }]);
    const page = await context.newPage();
    const errors = [];
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${base}/?view=Knowledge`, { timeout: 90000 });
    if (signedIn) {
      await page.getByRole('heading', { name: 'Good work starts with good context.' }).waitFor({ timeout: 30000 });
      const hubLink = page.getByRole('link', { name: 'Agent hub', exact: true });
      const badge = hubLink.locator('..').locator('[data-sidebar="menu-badge"]');
      await badge.filter({ hasText: /^2 unread messages$/ }).waitFor();
      const shell = await page.locator('.workspace-shell').elementHandle();
      await page.getByRole('link', { name: 'Activity', exact: true }).click();
      await page.getByRole('heading', { name: 'Workspace timeline' }).waitFor();
      await page.getByRole('link', { name: 'Knowledge', exact: true }).click();
      await page.getByRole('heading', { name: 'Good work starts with good context.' }).waitFor();
      assert.ok(await shell.evaluate((node) => node === document.querySelector('.workspace-shell')), 'shell remounted during navigation');
      await hubLink.click();
      await page.getByRole('heading', { name: 'Agent hub', exact: true }).waitFor();
      await page.getByLabel('Conversation with Pencil').getByText('Second reply', { exact: true }).waitFor();
      await badge.waitFor({ state: 'detached' });
      assert.ok(replies.every((turn) => !turn.unread), 'Opening the conversation acknowledges both unread replies');
      // Keep the first dialog import pending long enough to detect a workspace-wide fallback.
      await page.route('**/_next/static/chunks/**', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        await route.continue();
      });
      await page.getByRole('button', { name: 'Create agent', exact: true }).first().click();
      await page.waitForTimeout(200);
      assert.ok(await page.locator('.workspace-shell').isVisible(), 'opening a cold dialog hid the workspace');
      await page.getByRole('dialog', { name: 'Create agent', exact: true }).waitFor({ timeout: 30000 });
      assert.ok(await shell.evaluate((node) => node === document.querySelector('.workspace-shell')), 'opening a dialog remounted the workspace');
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await page.unroute('**/_next/static/chunks/**');
    } else {
      await page.waitForURL(/\/login\?next=/, { timeout: 30000 });
      assert.equal(new URL(page.url()).searchParams.get('next'), '/?view=Knowledge');
      await page.getByRole('heading', { name: 'Welcome back.' }).waitFor();
      assert.equal(await page.locator('.workspace-shell').count(), 0, 'signed-out user saw workspace');
    }
    // Validation runs after hydration and may report through the overlay/console.
    await page.waitForTimeout(2500);
    const overlay = await page.locator('nextjs-portal').innerText().catch(() => '');
    if (errors.length || /Could not validate|Dropped segment|Instant Navigation/i.test(overlay)) failures.push({ signedIn, errors, overlay });
    console.log(`${signedIn ? 'Signed in' : 'Signed out'}: ${errors.length} browser errors`);
    await context.close();
  }
  assert.deepEqual(failures, [], 'Instant navigation or browser errors');
  assert.doesNotMatch(serverLogs, /Could not validate|Dropped segment|instant-unrendered-segment/);
  console.log('PASS: signed-in rendering/navigation and signed-out redirect pass instant validation in Turbopack development.');
} catch (error) {
  console.error(serverLogs.slice(-12000)); throw error;
} finally {
  await browser?.close();
  if (nextServer && nextServer.exitCode === null) { nextServer.kill(); await new Promise((resolve) => nextServer.once('exit', resolve)); }
  api.close();
  await rm(fixture, { recursive: true, force: true });
}

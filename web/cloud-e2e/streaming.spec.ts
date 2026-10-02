import { test, expect } from '@playwright/test';

test('two LiveKit cameras stream, viewers follow program and grid, revocation and end stop media', async ({ page, browser, request, baseURL }) => {
  const credentials = process.env.MEDIA_HOST_EMAIL ? { email: process.env.MEDIA_HOST_EMAIL, password: process.env.MEDIA_HOST_PASSWORD } : { name: 'Media acceptance', email: `media-${Date.now()}@example.test`, password: 'Long media acceptance password!' };
  const accountResponse = await request.post(process.env.MEDIA_HOST_EMAIL ? '/api/v1/auth/login' : '/api/v1/auth/register', { data: credentials });
  expect(accountResponse.ok(), 'Provide MEDIA_HOST_EMAIL and MEDIA_HOST_PASSWORD when public signup is disabled').toBeTruthy();
  const account = await accountResponse.json();
  expect(account.token).toBeTruthy(); const headers = { Authorization: `Bearer ${account.token}` };
  const event = await (await request.post('/api/v1/events', { headers, data: { title: 'Live multi-device acceptance', hostName: 'Media acceptance' } })).json();
  const path = `/api/v1/events/${event.eventId}`;
  const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  try {
    const devicePages = [];
    for (const label of ['Stage phone', 'Entrance laptop']) {
      const invitation = await (await request.post(`${path}/devices`, { headers, data: { label } })).json();
      const context = await browser.newContext(); contexts.push(context);
      if (process.env.FORCE_RELAY === 'true') await context.addInitScript(() => {
        const Peer = window.RTCPeerConnection;
        window.RTCPeerConnection = class extends Peer { constructor(config?: RTCConfiguration) { super({ ...config, iceTransportPolicy: 'relay' }); } };
      });
      const camera = await context.newPage();
      await camera.goto(`${baseURL}/camera#invite=${invitation.inviteToken}`);
      await camera.getByLabel('Device name').fill(label);
      await camera.getByRole('button', { name: 'Connect this device', exact: true }).click();
      await expect(camera.getByRole('button', { name: 'Start camera', exact: true })).toBeDisabled();
      devicePages.push(camera);
    }
    await request.post(`${path}/start`, { headers });
    for (const camera of devicePages) {
      await expect(camera.getByRole('button', { name: 'Start camera', exact: true })).toBeEnabled({ timeout: 15000 });
      await camera.getByRole('button', { name: 'Start camera', exact: true }).click();
      await expect(camera.locator('.camera-status')).toContainText('Sending live video', { timeout: 30000 });
    }
    await expect.poll(async () => (await (await request.get(`${path}/devices`, { headers })).json()).devices.filter((d: any) => d.live).length, { timeout: 30000 }).toBe(2);
    const feeds = (await (await request.get(`${path}/sources?credentials=true`, { headers })).json()).sources.filter((s: any) => s.live);
    expect(feeds).toHaveLength(2);
    expect(feeds[0].playback.provider).toBe('livekit');
    expect(feeds[0].playback.hls).toBeNull();
    expect((await request.patch(`${path}/recording`, { headers, data: { recordingEnabled: true } })).status()).toBe(409);
    expect((await request.post('/hooks/srs/on_publish', { data: {} })).status()).toBe(404);
    await page.goto(`${baseURL}/watch.html?event=${event.eventId}`);
    await expect.poll(() => page.locator('#player').evaluate((video: HTMLVideoElement) => video.videoWidth), { timeout: 30000 }).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Show camera grid', exact: true }).click();
    await expect(page.locator('#cameraGrid video')).toHaveCount(2);
    for (const gridVideo of await page.locator('#cameraGrid video').all()) await expect.poll(() => gridVideo.evaluate((video: HTMLVideoElement) => video.videoWidth), { timeout: 30000 }).toBeGreaterThan(0);
    const studioContext = await browser.newContext(); contexts.push(studioContext);
    const studio = await studioContext.newPage();
    await studio.goto(`${baseURL}/`);
    await studio.getByLabel('Email', { exact: true }).fill(credentials.email!);
    await studio.getByLabel('Password', { exact: true }).fill(credentials.password!);
    await studio.getByRole('button', { name: 'Sign in', exact: true }).click();
    await studio.getByRole('button').filter({ hasText: event.eventId }).click();
    await expect(studio.locator('.camera-card')).toHaveCount(2);
    for (const video of await studio.locator('.camera-card video').all()) { await video.scrollIntoViewIfNeeded(); await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 20000 }).toBeGreaterThan(0); }
    const admin = await (await request.post('/api/v1/admin/login', { data: { email: 'cloud-admin@example.test', password: 'Cloud integration admin password!' } })).json();
    const overview = await (await request.get('/api/v1/admin/overview', { headers: { Authorization: `Bearer ${admin.token}` } })).json();
    expect(overview.liveEventIds).toContain(event.eventId);
    expect(overview.concurrentViewers).toBeGreaterThan(0);
    const initial = (await (await request.get(`${path}/views`)).json()).programSourceId;
    const other = feeds.find((s: any) => String(s.id) !== String(initial));
    await studio.locator('.camera-card').filter({ hasText: other.label }).getByRole('button', { name: 'Put on air' }).click();
    await expect(page.locator('#cameraSwitcher button.active')).toContainText(other.label, { timeout: 15000 });
    await expect.poll(() => page.locator('#player').evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 20000 }).toBeGreaterThan(0);
    await page.screenshot({ path: 'web/cloud-test-results/cloud-viewer.png', fullPage: true });
    await devicePages[0].screenshot({ path: 'web/cloud-test-results/cloud-camera.png', fullPage: true });
    const selectedIndex = other.label === 'Stage phone' ? 0 : 1;
    const devices = (await (await request.get(`${path}/devices`, { headers })).json()).devices;
    const selectedDevice = devices.find((d: any) => String(d.sourceId) === String(other.id));
    expect(selectedDevice).toBeTruthy();
    expect((await request.delete(`${path}/devices/${selectedDevice.id}`, { headers })).status()).toBe(200);
    await expect.poll(async () => (await (await request.get(`${path}/devices`, { headers })).json()).devices.filter((d: any) => d.live).length, { timeout: 15000 }).toBe(1);
    await expect(page.locator('#cameraGrid video')).toHaveCount(1, { timeout: 15000 });
    await page.getByRole('button', { name: 'Hide camera grid', exact: true }).click();
    await expect(page.locator('#cameraGrid video')).toHaveCount(0);
    await expect.poll(async () => String((await (await request.get(`${path}/views`)).json()).programSourceId), { timeout: 15000 }).not.toBe(String(other.id));
    expect((await request.post(`${path}/end`, { headers })).status()).toBe(200);
    await expect(page.locator('#status')).toContainText('ended', { timeout: 15000 });
    expect((await request.post(`${path}/media-token`)).status()).toBe(404);
  } finally {
    await request.post(`${path}/end`, { headers });
    for (const context of contexts) await context.close();
  }
});

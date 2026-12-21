import { test, expect } from '@playwright/test';

test('two real WebRTC publishers reach SRS, HLS viewers follow program cuts, recordings exist', async ({ page, browser, request, baseURL }) => {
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
    await expect.poll(async () => { const response = await request.get(feeds[0].playback.hls); return response.status(); }, { timeout: 30000 }).toBe(200);
    await page.goto(`${baseURL}/watch.html?event=${event.eventId}`);
    await expect.poll(() => page.locator('#player').evaluate((video: HTMLVideoElement) => video.videoWidth), { timeout: 30000 }).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Show camera grid', exact: true }).click();
    await expect(page.locator('#cameraGrid video')).toHaveCount(2);
    for (const gridVideo of await page.locator('#cameraGrid video').all()) await expect.poll(() => gridVideo.evaluate((video: HTMLVideoElement) => video.videoWidth), { timeout: 30000 }).toBeGreaterThan(0);
    const initial = (await (await request.get(`${path}/views`)).json()).programSourceId;
    const other = feeds.find((s: any) => String(s.id) !== String(initial));
    expect((await request.put(`${path}/program`, { headers, data: { sourceId: Number(other.id) } })).status()).toBe(200);
    await expect(page.locator('#cameraSwitcher button.active')).toContainText(other.label, { timeout: 15000 });
    await expect.poll(() => page.locator('#player').evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 20000 }).toBeGreaterThan(0);
    await expect.poll(async () => (await (await request.get(`${path}/recordings`, { headers })).json()).recordings.filter((file: any) => file.bytes > 0).length, { timeout: 35000 }).toBeGreaterThan(0);
    const files = (await (await request.get(`${path}/recordings`, { headers })).json()).recordings;
    const recorded = files.find((file: any) => file.bytes > 0);
    const downloaded = await request.get(`${path}/recordings/${encodeURIComponent(recorded.name)}`, { headers });
    expect(downloaded.status()).toBe(200); expect((await downloaded.body()).length).toBeGreaterThan(188);
    await page.screenshot({ path: 'test-results/live-viewer.png', fullPage: true });
    await devicePages[0].screenshot({ path: 'test-results/live-camera.png', fullPage: true });
    const selectedIndex = other.label === 'Stage phone' ? 0 : 1;
    await devicePages[selectedIndex].getByRole('button', { name: 'Stop camera', exact: true }).click();
    await expect.poll(async () => (await (await request.get(`${path}/devices`, { headers })).json()).devices.filter((d: any) => d.live).length, { timeout: 15000 }).toBe(1);
    await expect(page.locator('#cameraGrid video')).toHaveCount(1, { timeout: 15000 });
    await page.getByRole('button', { name: 'Hide camera grid', exact: true }).click();
    await expect(page.locator('#cameraGrid video')).toHaveCount(0);
    await expect.poll(async () => String((await (await request.get(`${path}/views`)).json()).programSourceId), { timeout: 15000 }).not.toBe(String(other.id));
    // Post-event replay: shared by the host, played from the recorded segments.
    expect((await request.patch(`${path}/recording`, { headers, data: { replayPublic: true } })).status()).toBe(200);
    expect((await request.post(`${path}/end`, { headers })).status()).toBe(200);
    await expect(page.locator('#stateBadge')).toHaveText('replay', { timeout: 15000 });
    await expect.poll(() => page.locator('#player').evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 30000 }).toBeGreaterThan(1);
    await page.screenshot({ path: 'test-results/replay-viewer.png', fullPage: true });
  } finally {
    await request.post(`${path}/end`, { headers });
    for (const context of contexts) await context.close();
  }
});

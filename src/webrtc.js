const config = require('./config');
const { webrtcStreamUrl } = require('./urls');
const { cleanString } = require('./validate');

const SDP_MAX = 20000;

async function publishOffer(res, { ingestName, streamKey, sdp }) {
  const checked = cleanString(sdp, { fieldName: 'sdp', max: SDP_MAX });
  if (checked.error) return res.status(400).json({ error: checked.error });
  if (!checked.value.startsWith('v=0')) {
    return res.status(400).json({ error: 'sdp does not look like a valid SDP offer' });
  }

  const apiUrl = `${config.srsApiUrl}/rtc/v1/publish/`;
  let upstream;
  try {
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api: apiUrl,
        streamurl: webrtcStreamUrl(ingestName, streamKey),
        sdp: checked.value,
        clientip: null
      })
    });
    upstream = await response.json();
  } catch (error) {
    return res.status(502).json({ error: 'Media server unreachable', detail: error.message });
  }
  if (upstream.code) {
    return res.status(502).json({ error: 'Media server rejected the offer', detail: upstream });
  }
  return res.json({ sdp: upstream.sdp, sessionId: upstream.sessionid });
}

module.exports = { publishOffer };

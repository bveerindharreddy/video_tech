const config = require('./config');
const { webrtcStreamUrl } = require('./urls');
const { cleanString } = require('./validate');

const SDP_MAX = 20000;

// A colocated TURN relay can reach SRS over Docker's private network. Offer
// that route alongside the public candidate to avoid cloud NAT hairpinning.
function withRelayCandidate(sdp, address = process.env.WEBRTC_INTERNAL_CANDIDATE_IP) {
  if (!address || !require('node:net').isIP(address)) return sdp;
  return sdp.split('\r\n').flatMap(line => {
    if (!/^a=candidate:\S+ 1 udp \d+ \S+ 8000 typ host/i.test(line)) return [line];
    const parts = line.split(' ');
    if (parts[4] === address) return [line];
    const publicRoute = [...parts]; publicRoute[3] = '1694498815';
    parts[0] = 'a=candidate:relayroute'; parts[4] = address;
    return [parts.join(' '), publicRoute.join(' ')];
  }).join('\r\n');
}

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
      signal: AbortSignal.timeout(15000),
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
  return res.json({ sdp: withRelayCandidate(upstream.sdp), sessionId: upstream.sessionid });
}

module.exports = { publishOffer, withRelayCandidate };

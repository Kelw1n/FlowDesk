'use strict';
// Only the server knows the long-lived API secret. Request a separate temporary
// credential for each peer after the two sockets have entered a private room.
function cloudflare(id, secret, request = fetch) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || !secret)
    throw Error('Check TURN_KEY_ID and TURN_KEY_API_TOKEN');
  const endpoint =
    'https://rtc.live.cloudflare.com/v1/turn/keys/' + id + '/credentials/generate-ice-servers';
  return async () => {
    const result = await request(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(4500),
      headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 14400 }),
    });
    if (!result.ok) throw Error('TURN credentials unavailable');
    const { iceServers } = await result.json();
    const entries = Array.isArray(iceServers) ? iceServers : iceServers ? [iceServers] : [];
    if (!entries.length) throw Error('Invalid TURN response');
    const list = [];
    for (const entry of entries) {
      if (
        !entry ||
        typeof entry.username !== 'string' ||
        !entry.username ||
        typeof entry.credential !== 'string' ||
        !entry.credential
      )
        continue;
      const urls = []
        .concat(entry.urls)
        .filter(
          (u) =>
            typeof u === 'string' &&
            /^turns?:turn\.cloudflare\.com:(3478|5349|443|80|53)\?transport=(tcp|udp)$/.test(u),
        );
      if (urls.length) list.push({ urls, username: entry.username, credential: entry.credential });
    }
    if (!list.length) throw Error('Missing TURN addresses');
    return list;
  };
}
module.exports = { cloudflare };

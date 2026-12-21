'use strict';
// Switching only after persistent congestion prevents oscillation on individual lost packets.
class Quality {
  constructor() {
    this.level = 2;
    this.bad = 0;
    this.good = 0;
    this.cooldown = 0;
  }
  observe(loss, rtt, decode) {
    if (![loss, rtt, decode].some(Number.isFinite)) return;
    if (this.cooldown > 0) {
      this.cooldown--;
      return;
    }
    const poor = loss >= 0.035 || rtt > 185 || decode > 24;
    const healthy =
      [loss, rtt, decode].every(Number.isFinite) && loss < 0.008 && rtt < 105 && decode < 13;
    this.bad = poor ? this.bad + 1 : 0;
    this.good = healthy ? this.good + 1 : 0;
    const delta = this.bad >= 3 ? -1 : this.good >= 12 ? 1 : 0;
    if (!delta) return;
    const next = Math.max(0, Math.min(2, this.level + delta));
    if (next === this.level) return;
    this.level = next;
    this.bad = this.good = 0;
    this.cooldown = 4;
    return ['low', 'fast', 'normal'][this.level];
  }
}
function sampleVideo(info, prior) {
  if (!prior || prior.ssrc !== info.ssrc) return null;
  const seconds = (info.timestamp - prior.timestamp) / 1000;
  const received = info.packetsReceived - prior.packetsReceived;
  if (seconds <= 0 || received < 0 || info.bytesReceived < prior.bytesReceived) return null;
  const lost = Math.max(0, info.packetsLost - prior.packetsLost);
  const frames = info.framesDecoded - prior.framesDecoded;
  return {
    loss: received + lost ? lost / (received + lost) : null,
    decode: frames > 0 ? ((info.totalDecodeTime - prior.totalDecodeTime) * 1000) / frames : null,
    mbps: ((info.bytesReceived - prior.bytesReceived) * 8e-6) / seconds,
  };
}
if (typeof module !== 'undefined') module.exports = { Quality, sampleVideo };

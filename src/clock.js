/* CineSync Pro — host-clock helpers shared by net.js and sync.js. */

import { videoPlayer } from './dom.js';
import { session, sync } from './state.js';

// hostClock ~= Date.now() + clockOffset (guests only)
export function hostNow() {
  return Date.now() + (session.isHost ? 0 : sync.clockOffset);
}

export function makePlayback() {
  return { isPlaying: !videoPlayer.paused, currentTime: videoPlayer.currentTime, speed: sync.baseRate, stamp: hostNow() };
}

export function elapsedSince(stamp, max = 8) {
  if (!Number.isFinite(stamp)) return 0;
  return Math.max(0, Math.min(max, (hostNow() - stamp) / 1000));
}

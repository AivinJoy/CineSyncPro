/* CineSync Pro — diagnostics. All work is gated on ?debug in the URL. */

import { videoPlayer, videoControls, roomScreen } from './dom.js';
import { session, sync, media } from './state.js';

// Set false to silence diagnostic logs after testing.
export const CINESYNC_DEBUG = new URLSearchParams(location.search).has('debug');

export const DBG = {
  log: [], drift: null, rtt: null, hbAt: 0, hbGap: 0, hbGapMax: 0,
  lastSend: 0, sendGap: 0, sendGapMax: 0, hardSeeks: 0, nudges: 0, nudge: 0
};

export function dbgPush(event, details) {
  const parts = [];
  for (const [k, v] of Object.entries(details || {})) {
    if (v !== null && typeof v === 'object') continue;
    parts.push(`${k}=${v}`);
  }
  DBG.log.push(`${Math.round(performance.now())}ms ${event} ${parts.join(' ')}`.slice(0, 200));
  if (DBG.log.length > 400) DBG.log.shift();
}

export function dbgHeartbeatArrived() {
  if (!CINESYNC_DEBUG) return;
  const now = performance.now();
  if (DBG.hbAt) {
    DBG.hbGap = Math.round(now - DBG.hbAt);
    if (DBG.hbGap > DBG.hbGapMax) DBG.hbGapMax = DBG.hbGap;
    if (DBG.hbGap > 2500) syncDebug('heartbeat-gap', { gapMs: DBG.hbGap });
  }
  DBG.hbAt = now;
}

export function dbgHostSend() {
  if (!CINESYNC_DEBUG) return;
  const now = performance.now();
  if (DBG.lastSend) {
    DBG.sendGap = Math.round(now - DBG.lastSend);
    if (DBG.sendGap > DBG.sendGapMax) DBG.sendGapMax = DBG.sendGap;
    if (DBG.sendGap > 2500) syncDebug('host-send-gap', { gapMs: DBG.sendGap });
  }
  DBG.lastSend = now;
}

export function syncDebug(event, details = {}) {
  if (!CINESYNC_DEBUG) return;
  dbgPush(event, details);
  console.debug(`[CineSync][${event}]`, {
    time: new Date().toISOString(),
    roomCode: session.roomCode || null,
    isHost: session.isHost,
    peerId: session.peer?.id || null,
    connections: session.activeConnections.map(c => ({ peer: c.peer, open: c.open, type: c.type })),
    ...details
  });
}

// ---- Debug HUD (open the page with ?debug) ----
export function initDebugHud() {
  if (!CINESYNC_DEBUG) return;

  const hud = document.createElement('div');
  hud.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99999;max-width:340px;padding:8px 10px;border-radius:8px;background:rgba(0,0,0,.85);color:#9fe;font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;pointer-events:none';
  const pre = document.createElement('pre');
  pre.style.cssText = 'margin:0 0 6px;white-space:pre-wrap';
  const btn = document.createElement('button');
  btn.textContent = 'Copy debug report';
  btn.style.cssText = 'pointer-events:auto;font:inherit;padding:3px 8px;border-radius:6px;border:1px solid #4a8;background:#143;color:#9fe;cursor:pointer';
  hud.append(pre, btn);
  document.body.appendChild(hud);

  const bufferedAhead = () => {
    const b = videoPlayer.buffered, t = videoPlayer.currentTime;
    for (let i = 0; i < b.length; i++) if (t >= b.start(i) && t <= b.end(i)) return b.end(i) - t;
    return 0;
  };
  const counts = { waiting: 0, stalled: 0, seeking: 0, error: 0 };
  ['waiting', 'stalled', 'seeking', 'error'].forEach(ev => videoPlayer.addEventListener(ev, () => {
    counts[ev]++;
    syncDebug('video-' + ev, { t: +videoPlayer.currentTime.toFixed(2), ready: videoPlayer.readyState, net: videoPlayer.networkState });
  }));
  document.addEventListener('visibilitychange', () => syncDebug('page-' + document.visibilityState));

  let lastQ = { total: 0, dropped: 0 }, dropped = 0, total = 0;
  setInterval(() => {
    const s = videoPlayer.getVideoPlaybackQuality ? videoPlayer.getVideoPlaybackQuality() : null;
    if (!s) return;
    dropped = s.droppedVideoFrames - lastQ.dropped;
    total = s.totalVideoFrames - lastQ.total;
    if (dropped < 0 || total < 0) { dropped = 0; total = 0; }
    lastQ = { total: s.totalVideoFrames, dropped: s.droppedVideoFrames };
    if (dropped > 3) syncDebug('dropped-frames', { dropped, of: total });
  }, 1000);

  setInterval(() => {
    const age = DBG.hbAt ? Math.round(performance.now() - DBG.hbAt) : '-';
    pre.textContent = [
      `${session.isHost ? 'HOST' : 'GUEST'}  peers:${session.activeConnections.length}  ${document.visibilityState}${document.hasFocus() ? '' : ' (no focus)'}`,
      `rtt:${DBG.rtt ?? '-'}ms  clockOffset:${Math.round(sync.clockOffset)}ms`,
      session.isHost
        ? `heartbeat send gap now/max:${DBG.sendGap}/${DBG.sendGapMax}ms`
        : `drift:${DBG.drift == null ? '-' : Math.round(DBG.drift * 1000)}ms  hb age:${age}ms  hb gap max:${DBG.hbGapMax}ms`,
      `rate:${videoPlayer.playbackRate.toFixed(3)} (base ${sync.baseRate})  nudges:${DBG.nudges}  hardSeeks:${DBG.hardSeeks}`,
      `ready:${videoPlayer.readyState}  buffered:${bufferedAhead().toFixed(1)}s  ${videoPlayer.videoWidth}x${videoPlayer.videoHeight}`,
      `dropped/1s:${dropped}/${total}  waiting:${counts.waiting} stalled:${counts.stalled}`
    ].join('\n');
  }, 250);

  // One compact timeline line every 2s so the copied report shows how things evolve.
  setInterval(() => {
    if (!videoPlayer.getAttribute('src')) return;
    dbgPush('sample', {
      driftMs: DBG.drift == null ? '-' : Math.round(DBG.drift * 1000),
      rate: +videoPlayer.playbackRate.toFixed(3), ready: videoPlayer.readyState,
      buf: +bufferedAhead().toFixed(1), dropped, of: total, vis: document.visibilityState,
      playing: !videoPlayer.paused
    });
  }, 2000);

  btn.addEventListener('click', async () => {
    const report = ['CineSync debug report', new Date().toISOString(), navigator.userAgent, pre.textContent,
      '--- events (newest last) ---', ...DBG.log.slice(-300)].join('\n');
    try { await navigator.clipboard.writeText(report); btn.textContent = 'Copied ✓'; }
    catch { console.log(report); btn.textContent = 'See console'; }
    setTimeout(() => { btn.textContent = 'Copy debug report'; }, 1500);
  });
}

// Per-event video logging used by media.js (debug-only).
export function attachVideoEventLogging() {
  if (!CINESYNC_DEBUG) return;
  ['seeking', 'seeked', 'waiting', 'stalled', 'playing', 'pause', 'error'].forEach(eventName => {
    videoPlayer.addEventListener(eventName, () => {
      if (eventName === 'timeupdate') return;
      syncDebug(`video-${eventName}`, {
        currentTime: Number.isFinite(videoPlayer.currentTime) ? Number(videoPlayer.currentTime.toFixed(3)) : null,
        readyState: videoPlayer.readyState, networkState: videoPlayer.networkState,
        paused: videoPlayer.paused, playbackRate: videoPlayer.playbackRate,
        mediaError: videoPlayer.error ? { code: videoPlayer.error.code, message: videoPlayer.error.message } : null
      });
    });
  });
  // 'pause' also flips controls visibility; roomScreen guard keeps it scoped.
  if (!roomScreen || !videoControls) return;
}

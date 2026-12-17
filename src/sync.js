/* CineSync Pro — sync engine: host-clock timestamps, RTT-compensated,
   glide-don't-jump correction, and the all-devices seek barrier. */

import {
  HARD_SEEK_DRIFT, SOFT_DRIFT, MAX_NUDGE, STALE_HEARTBEAT_S,
  BARRIER_TIMEOUT_MS, RESUME_LEAD_MS, HEARTBEAT_MS, PING_MS
} from './config.js';
import { session, sync as S, myProfile } from './state.js';
import { videoPlayer, syncStatusText, syncPulseDot, speedSelect } from './dom.js';
import { showToast, makeStableTimer } from './util.js';
import { on, emit } from './bus.js';
import { syncDebug, DBG, dbgHeartbeatArrived, dbgHostSend } from './debug.js';
import { hostNow, makePlayback, elapsedSince } from './clock.js';
import { broadcastData, sendToHost } from './net.js';

export function setSyncStatus(state, drift = 0) {
  const text = state === 'syncing' ? `SYNCING (${Math.round(drift * 1000)}ms)` : state === 'offline' ? 'DISCONNECTED' : 'SYNCED';
  if (syncStatusText.textContent !== text) syncStatusText.textContent = text;
  if (state === S.lastSyncKey) return;
  S.lastSyncKey = state;
  syncPulseDot.className = 'w-2 h-2 rounded-full ' +
    (state === 'syncing' ? 'bg-amber-400 animate-ping' : state === 'offline' ? 'bg-rose-500' : 'bg-emerald-400 animate-pulse');
}

export function setRate(r) { if (Math.abs(videoPlayer.playbackRate - r) > 0.001) videoPlayer.playbackRate = r; }
export function setSpeedUI(r) {
  const o = Array.from(speedSelect.options).find(opt => parseFloat(opt.value) === r);
  if (o) speedSelect.value = o.value;
}

// ---- Clock sync (guest side): PONG samples, best (lowest-RTT) offset wins ----
export function sendPing() {
  const c = session.activeConnections[0];
  if (!session.isHost && c?.open) c.send({ type: 'PING', t0: Date.now() });
}

function handlePong(data) {
  const now = Date.now();
  const rtt = now - data.t0;
  if (!(rtt >= 0) || !Number.isFinite(data.hostTime)) return;
  DBG.rtt = rtt;
  S.clockSamples.push({ rtt, off: data.hostTime + rtt / 2 - now });
  if (S.clockSamples.length > 8) S.clockSamples.shift();
  S.clockOffset = S.clockSamples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;
}

export function startPingTimer() {
  sendPing();
  stopPingTimer();
  session.pingTimer = makeStableTimer(PING_MS, sendPing);
}
export function stopPingTimer() {
  if (session.pingTimer) { session.pingTimer(); session.pingTimer = null; }
}

// ---- Seek barrier: after a seek everyone pauses, waits until all devices are
// ---- ready, then resumes together ----
videoPlayer.addEventListener('seeking', () => { S.seekStartedAt = performance.now(); });
videoPlayer.addEventListener('seeked', () => {
  if (S.seekStartedAt) {
    const d = (performance.now() - S.seekStartedAt) / 1000;
    S.seekLatency = Math.min(2, Math.max(0.05, S.seekLatency * 0.6 + d * 0.4));
    S.seekStartedAt = 0;
  }
  announceSeekReady();
});
videoPlayer.addEventListener('canplay', announceSeekReady);

function announceSeekReady() {
  if (!S.seekPending || videoPlayer.readyState < 3 || videoPlayer.seeking) return;
  const time = videoPlayer.currentTime;
  S.seekPending = null;
  if (session.isHost) hostMarkReady('host', time);
  else if (session.activeConnections[0]?.open) session.activeConnections[0].send({ type: 'SEEK_READY', time });
}

export function startHostBarrier(time) {
  if (!session.isHost) return;
  if (S.barrier) clearTimeout(S.barrier.timer);
  const waiting = new Set(['host']);
  session.activeConnections.forEach(c => { if (c.open) waiting.add(c.peer); });
  S.barrier = { time, waiting, timer: setTimeout(releaseBarrier, BARRIER_TIMEOUT_MS) };
  syncDebug('barrier-start', { time: +time.toFixed(2), peers: waiting.size });
}

function hostMarkReady(id, time) {
  if (!S.barrier || Math.abs(time - S.barrier.time) > 1.5) return;
  S.barrier.waiting.delete(id);
  if (S.barrier.waiting.size === 0) releaseBarrier();
}

function releaseBarrier() {
  if (!S.barrier) return;
  clearTimeout(S.barrier.timer);
  const msg = { type: 'RESUME', time: S.barrier.time, at: Date.now() + RESUME_LEAD_MS };
  S.barrier = null;
  syncDebug('barrier-release', { at: msg.at });
  broadcastData(msg);
  scheduleResume(msg);
}

function scheduleResume({ time, at }) {
  const wait = Math.max(0, at - hostNow());
  S.localHoldUntil = Date.now() + wait + 1500; // ignore heartbeats that were sent before the resume
  clearTimeout(S.resumeTimer);
  S.resumeTimer = setTimeout(() => {
    if (Math.abs(videoPlayer.currentTime - time) > 0.3 && !videoPlayer.seeking) videoPlayer.currentTime = time;
    videoPlayer.play().catch(() => { S.pendingAutoplay = true; showToast('Tap the player to start playback.', 'info'); });
  }, wait);
}

export function cancelBarrier() {
  clearTimeout(S.resumeTimer);
  if (S.barrier) { clearTimeout(S.barrier.timer); S.barrier = null; }
  S.seekPending = null;
}

// A guest that dropped out can never report SEEK_READY — release the barrier
// for everyone else instead of stalling the full timeout.
on('conn-closed', ({ peer }) => {
  if (!session.isHost || !S.barrier) return;
  S.barrier.waiting.delete(peer);
  if (S.barrier.waiting.size === 0) releaseBarrier();
});

// ---- Host heartbeat ----
function broadcastHostHeartbeat() {
  if (!session.isHost || session.activeConnections.length === 0) return;
  if (S.barrier || Date.now() < S.seekSyncHoldUntil || videoPlayer.seeking || videoPlayer.readyState < 2) return;
  dbgHostSend();
  broadcastData({ type: 'HOST_HEARTBEAT', playback: makePlayback() });
}

export function startHeartbeat() {
  stopHeartbeat();
  session.heartbeatTimer = makeStableTimer(HEARTBEAT_MS, broadcastHostHeartbeat);
}
export function stopHeartbeat() {
  if (session.heartbeatTimer) { session.heartbeatTimer(); session.heartbeatTimer = null; }
}

// ---- Applying remote actions ----
function applyRemotePlaybackAction(data) {
  if (!Number.isFinite(data.currentTime)) return;
  syncDebug('remote-playback-action', { action: data.action, targetTime: data.currentTime });
  const lag = data.isPlaying ? elapsedSince(data.stamp, 3) : 0; // one-way delay of this message
  const target = data.currentTime + lag * S.baseRate;
  S.localHoldUntil = Date.now() + 800;
  if (data.action === 'PLAY') {
    cancelBarrier();
    if (Math.abs(videoPlayer.currentTime - target) > 0.25) videoPlayer.currentTime = target;
    videoPlayer.play().catch(() => { S.pendingAutoplay = true; showToast('Tap the player to start playback.', 'info'); });
    emit('system-msg', { text: `${data.senderName} started playback ▶️` });
  } else if (data.action === 'PAUSE') {
    cancelBarrier();
    videoPlayer.pause();
    if (Math.abs(videoPlayer.currentTime - data.currentTime) > 0.1) videoPlayer.currentTime = data.currentTime;
    emit('system-msg', { text: `${data.senderName} paused video ⏸️` });
  } else if (data.action === 'SEEK') {
    S.seekSyncHoldUntil = Date.now() + 1200;
    S.lastSeekCommandAt = Date.now();
    if (data.isPlaying) {
      // Pause at the new spot; everybody resumes together once all devices are ready.
      videoPlayer.pause();
      S.seekPending = { time: data.currentTime };
      S.localHoldUntil = Date.now() + BARRIER_TIMEOUT_MS + 1500;
      if (session.isHost) startHostBarrier(data.currentTime);
    }
    videoPlayer.currentTime = data.currentTime;
  } else if (data.action === 'RATE' && Number.isFinite(data.rate)) {
    S.baseRate = data.rate;
    setRate(S.baseRate);
    setSpeedUI(S.baseRate);
  }
}

function applyRemoteSyncState(pb) {
  if (!pb || !Number.isFinite(pb.currentTime)) return;
  S.lastHostState = pb; // re-applied when this device finishes loading its copy of the movie
  dbgHeartbeatArrived();
  if (!videoPlayer.getAttribute('src') || videoPlayer.readyState < 1) return;
  if (Date.now() < S.localHoldUntil) return;

  if (Number.isFinite(pb.speed) && pb.speed !== S.baseRate) {
    S.baseRate = pb.speed;
    setRate(S.baseRate);
    setSpeedUI(S.baseRate);
  }
  if (pb.isPlaying && videoPlayer.paused) {
    videoPlayer.play().catch(() => { S.pendingAutoplay = true; showToast('Tap the player to start playback.', 'info'); });
  } else if (!pb.isPlaying && !videoPlayer.paused) {
    videoPlayer.pause();
  }
  if (videoPlayer.seeking || Date.now() < S.seekSyncHoldUntil) return;

  // A heartbeat older than ~6s means the connection just recovered from a
  // gap (throttled tab, network stall): extrapolating that far would yank
  // the player backwards. Skip and let the next heartbeat re-anchor us.
  const hbAge = (hostNow() - pb.stamp) / 1000;
  if (hbAge > STALE_HEARTBEAT_S) { setSyncStatus('syncing', hbAge); return; }

  const expected = pb.isPlaying ? pb.currentTime + elapsedSince(pb.stamp) * S.baseRate : pb.currentTime;
  const drift = videoPlayer.currentTime - expected; // + = we are ahead
  const abs = Math.abs(drift);
  DBG.drift = drift;

  if (abs > HARD_SEEK_DRIFT || (!pb.isPlaying && abs > 0.25)) {
    S.seekSyncHoldUntil = Date.now() + 1500; // let the seek settle before judging again
    DBG.hardSeeks++;
    syncDebug('hard-seek', { driftMs: Math.round(drift * 1000), ready: videoPlayer.readyState, playing: pb.isPlaying });
    videoPlayer.currentTime = expected + (pb.isPlaying ? S.seekLatency : 0); // land where playback will be when the seek finishes
    setRate(S.baseRate);
    setSyncStatus('syncing', abs);
  } else if (pb.isPlaying && abs > SOFT_DRIFT && videoPlayer.readyState >= 3) {
    const nudge = Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, -drift * 0.25));
    DBG.nudges++;
    DBG.nudge = nudge;
    setRate(S.baseRate * (1 + nudge));
    setSyncStatus('syncing', abs);
  } else {
    setRate(S.baseRate);
    DBG.nudge = 0;
    setSyncStatus('synced');
  }
}

// ---- Outgoing actions (local user pressed play/pause/seek/speed) ----
export function emitPlaybackAction(action, extra = {}) {
  const now = Date.now();
  S.localHoldUntil = now + 1000;
  // Rapid repeated seeks (double-tap, scrubbing) stay "playing" until everyone resumes.
  const wasPlaying = !videoPlayer.paused || !!S.seekPending || !!S.barrier;
  if (action === 'PLAY' || action === 'PAUSE') cancelBarrier();
  if (action === 'SEEK') {
    S.lastSeekCommandAt = now;
    S.seekSyncHoldUntil = now + 1200;
  }
  const payload = {
    type: 'PLAYBACK_ACTION',
    action,
    senderName: myProfile.name,
    currentTime: videoPlayer.currentTime,
    isPlaying: wasPlaying,
    stamp: hostNow(),
    ...extra
  };
  if (action === 'SEEK' && wasPlaying) {
    videoPlayer.pause();
    S.seekPending = { time: payload.currentTime };
    S.localHoldUntil = now + BARRIER_TIMEOUT_MS + 1500;
    if (session.isHost) startHostBarrier(payload.currentTime);
  }
  syncDebug('playback-action-send', { action, currentTime: payload.currentTime });
  if (session.isHost) broadcastData(payload);
  else if (!sendToHost(payload)) showToast('Not connected to the host, so that action was not shared.', 'error');
}

// ---- Bus wiring: net.js dispatches packets here ----
on('playback-action', (data) => applyRemotePlaybackAction(data));
on('host-heartbeat', ({ playback }) => applyRemoteSyncState(playback));
on('resume', (data) => scheduleResume(data));
on('pong', (data) => handlePong(data));
on('seek-ready', ({ peer, time }) => hostMarkReady(peer, time));
on('conn-opened', () => { if (!session.isHost) startPingTimer(); });
on('host-connection-lost', () => {
  stopPingTimer();
  setSyncStatus('offline');
  showToast('Host disconnected. This party has ended.', 'error');
});

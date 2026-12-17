/* CineSync Pro — VLC-style gestures: left/right swipe brightness/volume,
   horizontal swipe seek, double-tap play/pause, tap-to-seek chains. */

import { DOUBLE_TAP_DELAY, SEEK_SECONDS, SWIPE_SEEK_WIDTH_SECONDS, TAP_SEEK_CHAIN_MS } from './config.js';
import { videoContainer, videoPlayer } from './dom.js';
import { gestures as G, sync as S, media } from './state.js';
import { formatTime } from './util.js';
import { showVLCVisualHUD, setLocalBrightness, setLocalVolume, showPlaybackControls, togglePlaybackControls } from './controls.js';
import { emitPlaybackAction } from './sync.js';

// Any touch device (phones in landscape and tablets too, not only widths under 768px).
G.mobileGestureDevice = window.matchMedia('(pointer: coarse)').matches ||
  (navigator.maxTouchPoints > 0 && !window.matchMedia('(pointer: fine)').matches);

function handleGestureStart(x, y) {
  const rect = videoContainer.getBoundingClientRect();
  const relativeX = x - rect.left;
  const width = rect.width;
  G.touchStartX = x;
  G.touchStartY = y;
  G.initialGestureTime = Number.isFinite(videoPlayer.currentTime) ? videoPlayer.currentTime : 0;
  S.gestureTargetTime = G.initialGestureTime;
  G.isDraggingGesture = false;

  // Classify Screen Zones: Left (0-40%), Center (40-60%), Right (60-100%)
  if (relativeX < width * 0.4) {
    G.gestureZone = 'left';
    G.initialGestureValue = G.localBrightness;
  } else if (relativeX > width * 0.6) {
    G.gestureZone = 'right';
    G.initialGestureValue = videoPlayer.volume;
  } else {
    G.gestureZone = 'center';
  }
}

function handleGestureMove(x, y) {
  const deltaX = x - G.touchStartX; // swipe right = positive
  const deltaY = G.touchStartY - y; // swipe up = positive
  if (!G.isDraggingGesture) {
    if (Math.abs(deltaX) < 12 && Math.abs(deltaY) < 12) return; // finger jitter still counts as a tap
    G.isDraggingGesture = true;
    G.gestureAxis = Math.abs(deltaX) > Math.abs(deltaY) ? 'h' : 'v';
  }
  const rect = videoContainer.getBoundingClientRect();
  if (G.gestureAxis === 'h') {
    const d = videoPlayer.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    G.gestureZone = 'seek';
    const span = Math.min(d, SWIPE_SEEK_WIDTH_SECONDS);
    S.gestureTargetTime = Math.max(0, Math.min(d, G.initialGestureTime + (deltaX / Math.max(1, rect.width)) * span));
    const offset = Math.round(S.gestureTargetTime - G.initialGestureTime);
    showVLCVisualHUD(offset < 0 ? 'fa-backward' : 'fa-forward',
      `${offset > 0 ? '+' : ''}${offset}s  (${formatTime(S.gestureTargetTime)})`, (S.gestureTargetTime / d) * 100);
    return;
  }
  const change = deltaY / Math.max(1, rect.height * 0.8); // full range = 80% of the player height
  if (G.gestureZone === 'left') setLocalBrightness(G.initialGestureValue + change * 1.3);
  else if (G.gestureZone === 'right') setLocalVolume(G.initialGestureValue + change);
}

// Every extra tap on the same side adds 10s; the seek is applied and shared once, after the last tap.
function addTapSeek(dir) {
  const d = videoPlayer.duration;
  if (!Number.isFinite(d) || d <= 0) return;
  const zoneName = dir < 0 ? 'left' : 'right';
  if (G.tapSeek.zone !== zoneName || Date.now() - G.tapSeek.last > TAP_SEEK_CHAIN_MS) {
    G.tapSeek = { zone: zoneName, total: 0, base: videoPlayer.currentTime, timer: null, last: 0 };
  }
  G.tapSeek.total += dir * SEEK_SECONDS;
  G.tapSeek.last = Date.now();
  const target = Math.max(0, Math.min(d, G.tapSeek.base + G.tapSeek.total));
  showVLCVisualHUD(dir < 0 ? 'fa-rotate-left' : 'fa-rotate-right',
    `${G.tapSeek.total > 0 ? '+' : ''}${G.tapSeek.total} seconds`, 100);
  clearTimeout(G.tapSeek.timer);
  G.tapSeek.timer = setTimeout(() => {
    videoPlayer.currentTime = target;
    emitPlaybackAction('SEEK', { currentTime: target });
    showPlaybackControls();
  }, 350);
}

function handleGestureEnd() {
  const zone = G.gestureZone;
  const wasDragging = G.isDraggingGesture;
  const x = G.touchStartX;
  G.gestureZone = null;
  G.isDraggingGesture = false;
  G.gestureAxis = null;
  if (!zone) return;

  if (wasDragging) {
    // A horizontal swipe is committed once, on release (works inline AND fullscreen).
    if (zone === 'seek' && Number.isFinite(S.gestureTargetTime) && Math.abs(S.gestureTargetTime - G.initialGestureTime) >= 1) {
      videoPlayer.currentTime = S.gestureTargetTime;
      emitPlaybackAction('SEEK', { currentTime: S.gestureTargetTime });
    }
    showPlaybackControls();
    return;
  }

  const now = Date.now();
  const isDouble = now - G.lastTapTime <= DOUBLE_TAP_DELAY && Math.abs(x - G.lastTapX) < 80 && zone === G.lastTapZone;
  const inChain = G.tapSeek.zone === zone && now - G.tapSeek.last <= TAP_SEEK_CHAIN_MS;

  if (zone === 'center' && isDouble) { // VLC: double-tap the middle = play / pause
    clearTimeout(G.tapTimer); G.tapTimer = null; G.lastTapTime = 0; G.lastTapZone = null;
    togglePlayback();
    showPlaybackControls();
    return;
  }
  if ((zone === 'left' || zone === 'right') && (isDouble || inChain)) {
    clearTimeout(G.tapTimer); G.tapTimer = null; G.lastTapTime = 0; G.lastTapZone = null;
    addTapSeek(zone === 'left' ? -1 : 1);
    return;
  }

  G.lastTapTime = now;
  G.lastTapX = x;
  G.lastTapZone = zone;
  clearTimeout(G.tapTimer);
  G.tapTimer = setTimeout(() => {
    togglePlaybackControls();
    G.lastTapTime = 0;
    G.lastTapZone = null;
    G.tapTimer = null;
  }, DOUBLE_TAP_DELAY);
}

// Desktop VLC-style double-click: left half rewinds 10s, right half advances 10s.
// Ignore controls so double-clicking sliders/buttons keeps their native behavior.
videoContainer.addEventListener('dblclick', (event) => {
  if (Date.now() - G.lastTouchEndAt < 700) return; // touch taps are handled by the gesture code
  if (event.target.closest('#videoControls, #reactionTray, #reactionTrayToggle, #mobileLeaveRoomBtn, button, input, select, a')) return;
  if (!videoContainer.classList.contains('has-video') || !Number.isFinite(videoPlayer.duration)) return;
  const rect = videoContainer.getBoundingClientRect();
  const relativeX = event.clientX - rect.left;
  const direction = relativeX < rect.width / 2 ? -1 : 1;
  const targetTime = Math.max(0, Math.min(videoPlayer.duration, videoPlayer.currentTime + direction * SEEK_SECONDS));
  event.preventDefault();
  videoPlayer.currentTime = targetTime;
  emitPlaybackAction('SEEK', { currentTime: targetTime, issuedAt: Date.now() });
  showVLCVisualHUD(direction < 0 ? 'fa-rotate-left' : 'fa-rotate-right', `${direction < 0 ? '-' : '+'}10 seconds`, 100);
  showPlaybackControls();
});

// Mouse & Touch Event Handlers
const GESTURE_IGNORE = '#videoControls, #reactionTray, #reactionTrayToggle, #mobileLeaveRoomBtn, #fullscreenChatToast';
videoContainer.addEventListener('touchstart', (e) => {
  if (G.mobileGestureDevice && e.touches.length === 1 && !e.target.closest(GESTURE_IGNORE)) {
    handleGestureStart(e.touches[0].clientX, e.touches[0].clientY);
  } else {
    G.gestureZone = null; G.isDraggingGesture = false; G.gestureAxis = null; // second finger / controls: no gesture
  }
}, { passive: true });

// Gestures run on the video surface everywhere (VLC-style) — fullscreen AND
// inline. Once a drag is classified, we claim the touch so the page doesn't scroll.
videoContainer.addEventListener('touchmove', (e) => {
  if (G.mobileGestureDevice && e.touches.length === 1 && G.gestureZone) {
    handleGestureMove(e.touches[0].clientX, e.touches[0].clientY);
    if (G.isDraggingGesture && e.cancelable) e.preventDefault();
  }
}, { passive: false });

videoContainer.addEventListener('touchend', (e) => {
  G.lastTouchEndAt = Date.now();
  if (!G.mobileGestureDevice || !G.gestureZone) return;
  const wasDragging = G.isDraggingGesture;
  // Stops the browser's follow-up synthetic click/dblclick, which used to seek a second time (+20s per double-tap).
  if (e.cancelable && (document.fullscreenElement || wasDragging)) e.preventDefault();
  handleGestureEnd();
});
// Android cancels a touch when it takes over: reset instead of leaving a gesture half-open.
videoContainer.addEventListener('touchcancel', () => { G.gestureZone = null; G.isDraggingGesture = false; G.gestureAxis = null; });

// Browser blocked autoplay: start on the next tap.
videoContainer.addEventListener('pointerdown', () => {
  if (S.pendingAutoplay && S.lastHostState?.isPlaying && videoPlayer.paused) videoPlayer.play().catch(() => {});
  S.pendingAutoplay = false;
});

// Keep pinch/selection browser behavior out of the actual player surface.
videoContainer.addEventListener('contextmenu', event => event.preventDefault());
document.addEventListener('gesturestart', event => {
  if (videoContainer.contains(event.target)) event.preventDefault();
}, { passive: false });

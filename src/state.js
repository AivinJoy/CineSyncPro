/* CineSync Pro — shared mutable state.
   Grouped into container objects so any module can mutate a field and every
   other module sees the change (plain exported `let` bindings are read-only
   for importers, containers are not). */

export const session = {
  peer: null,
  roomCode: null,
  isHost: false,
  activeConnections: [],
  peersList: [],
  heartbeatTimer: null,      // stop() fns from util.makeStableTimer
  pingTimer: null,
  peerKeepAliveTimer: null
};

export const myProfile = {
  id: 'usr_' + Math.random().toString(36).substr(2, 7),
  name: 'User_' + Math.floor(1000 + Math.random() * 9000),
  color: '#6366f1'
};

// Local media & subtitle state
export const media = {
  videoObjectUrl: null,
  subtitleCues: [],
  loadedSubFileName: '',
  subtitleDelay: 0,
  activeSubTrackMode: 'off',
  activeEmbeddedSubText: '',
  lastSubText: null,
  cueIdx: 0,
  loadedFileName: '',
  hostFileInfo: null,        // what the host is playing (name + duration)
  durationWarnedFor: null,
  announcedFileInfo: null,
  subStyle: { fontSize: '22px', color: '#ffffff', bgOpacity: 0.7 },
  isSeeking: false,
  lastShownSec: -1,
  lastShownDur: -1,
  uiRaf: 0,
  controlsTimeout: null
};

// VLC gesture state
export const gestures = {
  localBrightness: 1.0,      // 0.2 to 1.5 scale
  touchStartX: 0,
  touchStartY: 0,
  isDraggingGesture: false,
  initialGestureValue: 0,
  initialGestureTime: 0,
  gestureZone: null,         // 'left', 'right', 'center' or 'seek'
  gestureAxis: null,         // 'h' or 'v', decided once per touch
  lastTapTime: 0,
  lastTapX: 0,
  lastTapZone: null,
  tapTimer: null,
  lastTouchEndAt: 0,
  tapSeek: { zone: null, total: 0, base: 0, timer: null, last: 0 },
  mobileGestureDevice: false
};

// Sync engine state
export const sync = {
  baseRate: 1,               // speed people chose; playbackRate is nudged around it
  clockOffset: 0,            // hostClock ~= Date.now() + clockOffset (guests only)
  clockSamples: [],
  localHoldUntil: 0,         // ignore heartbeats right after an action (they are stale)
  seekSyncHoldUntil: 0,      // suppress stale heartbeat corrections after a deliberate seek
  lastSeekCommandAt: 0,
  lastHostState: null,
  lastSyncKey: '',
  seekLatency: 0.25,         // seconds a seek takes on THIS device (moving average)
  seekStartedAt: 0,
  seekPending: null,         // { time } while this device waits for its own seek to finish
  barrier: null,             // host only: { time, waiting:Set, timer }
  resumeTimer: null,
  pendingAutoplay: false,    // browser blocked autoplay: start on the next tap
  gestureTargetTime: 0
};

// Chat state
export const chat = {
  unreadChatCount: 0,
  chatToastTimer: null,
  seenChatIds: new Set(),
  baseTitle: document.title,
  sidebarInView: true
};

/* CineSync Pro — shared constants & tuning knobs */

// TURN relay for guests on mobile data / strict NATs (STUN alone fails for many).
// NOTE: these credentials ship in the client, so rotate them periodically.
const TURN_USER = 'fb6db49a4a997b436bff71f6';
const TURN_PASS = 'VSnQZAc69iwivsZ4';

export const ICE_SERVERS = [
  { urls: 'stun:stun.relay.metered.ca:80' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'turn:global.relay.metered.ca:80', username: TURN_USER, credential: TURN_PASS },
  { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: TURN_USER, credential: TURN_PASS },
  { urls: 'turn:global.relay.metered.ca:443', username: TURN_USER, credential: TURN_PASS },
  { urls: 'turns:global.relay.metered.ca:443?transport=tcp', username: TURN_USER, credential: TURN_PASS }
];

export const ROOM_ID_PREFIX = 'cinesync-pro-';

// Sync correction thresholds (seconds)
export const HARD_SEEK_DRIFT = 0.75;   // only then jump (a hard seek stutters)
export const SOFT_DRIFT = 0.12;        // below this we count as in sync
export const MAX_NUDGE = 0.06;         // ±6% speed to glide back into sync
export const STALE_HEARTBEAT_S = 6;    // older than this = connection gap, don't extrapolate

// Seek barrier: everyone pauses, waits until all devices are ready, resumes together
export const BARRIER_TIMEOUT_MS = 5000;
export const RESUME_LEAD_MS = 300;

// Player / gestures
export const DOUBLE_TAP_DELAY = 280;
export const SEEK_SECONDS = 10;
export const SWIPE_SEEK_WIDTH_SECONDS = 120; // dragging across the whole player = 2 minutes
export const TAP_SEEK_CHAIN_MS = 450;

// Timers
export const HEARTBEAT_MS = 500;       // host → guests playback state
export const PING_MS = 3000;           // guest → host clock samples
export const KEEPALIVE_MS = 15000;     // client → signaling server

// Chat
export const CHAT_MAX_NODES = 200;
export const SEEN_CHAT_IDS_MAX = 300;

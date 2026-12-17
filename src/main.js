/* CineSync Pro — entry point. All other modules wire their own listeners at
   import time; this file only handles boot: invite-link joins, the back
   button, subtitle-style defaults, and the ?debug HUD. */

import { session } from './state.js';
import { joinRoomCodeInput } from './dom.js';
import { joinRoom, leaveRoom, initSubtitleStyle } from './room.js';
import { initDebugHud } from './debug.js';
// Side-effect import: gestures.js attaches all touch/dblclick listeners and
// detects touch devices at load time. Nothing imports it by name — without
// this line the module never runs and gestures are dead.
import './gestures.js';

window.addEventListener('load', () => {
  initSubtitleStyle();
  const urlParams = new URLSearchParams(window.location.search);
  const roomParam = urlParams.get('room');
  if (roomParam) {
    joinRoomCodeInput.value = roomParam;
    joinRoom(roomParam);
  }
});

// The back button should leave the room, not leave a stale ?room URL.
window.addEventListener('popstate', () => {
  if (session.roomCode) leaveRoom(true);
});

initDebugHud();

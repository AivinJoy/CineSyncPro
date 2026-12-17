/* CineSync Pro — entry point. All other modules wire their own listeners at
   import time; this file only handles boot: invite-link joins, the back
   button, subtitle-style defaults, and the ?debug HUD. */

import { session } from './state.js';
import { joinRoomCodeInput } from './dom.js';
import { joinRoom, leaveRoom, initSubtitleStyle } from './room.js';
import { initDebugHud } from './debug.js';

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

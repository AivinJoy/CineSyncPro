/* CineSync Pro — room lifecycle: create/join/leave, screens, modals, share. */

import { ROOM_ID_PREFIX } from './config.js';
import { session, myProfile, media, sync as S } from './state.js';
import { landingScreen, roomScreen, roomHeaderInfo, displayRoomCode, leaveRoomBtn, navLogo,
         navUserName, userAvatarCircle, profileModalBtn, editNicknameInput, profileModal,
         closeProfileModalBtn, saveProfileBtn, openSubStyleModalBtn, closeSubStyleModalBtn,
         subStyleModal, subFontSizeSelect, subTextColorInput, subBgOpacitySlider, subPreviewSample,
         subTextColorHex, subBgOpacityVal, applySubStyleBtn, createRoomBtn, joinRoomBtn,
         joinRoomCodeInput, mobileLeaveRoomBtn, copyRoomCodeBtn, shareLinkBtn,
         subtitleOverlay } from './dom.js';
import { showToast, copyToClipboard } from './util.js';
import { syncDebug } from './debug.js';
import { initPeer, shutdownPeer, handleIncomingConnection, setupConnectionListeners } from './net.js';
import { startHeartbeat, stopHeartbeat, stopPingTimer, cancelBarrier } from './sync.js';
import { unloadVideo } from './media.js';

// Generate fresh 6-character uppercase room code (6 chars ≈ 887M combos —
// not practical to guess, unlike the old 4-char codes).
function generateRoomCode() {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `CINE-${suffix}`;
}

function normalizeRoomCode(input) {
  if (!input) return '';
  let clean = input.trim().toUpperCase();
  clean = clean.replace(/^(CINE-)+/, '');
  return `CINE-${clean}`;
}

function enterTheaterUI() {
  landingScreen.classList.add('hidden');
  roomScreen.classList.remove('hidden');
  roomHeaderInfo.classList.remove('hidden');
  roomHeaderInfo.classList.add('flex');
  leaveRoomBtn.classList.remove('hidden');
  leaveRoomBtn.classList.add('inline-flex');

  displayRoomCode.textContent = session.roomCode;

  const newUrl = `${window.location.protocol}//${window.location.host}${window.location.pathname}?room=${session.roomCode}`;
  window.history.pushState({ path: newUrl }, '', newUrl);
}

export function createRoom(attempt = 0) {
  const newCode = generateRoomCode();
  const peerId = `${ROOM_ID_PREFIX}${newCode}`;

  console.info('[CineSync][room-create] Requested host peer ID:', peerId);
  initPeer(peerId, () => {
    session.isHost = true;
    syncDebug('room-created', { roomCode: newCode, hostPeerId: peerId });
    session.roomCode = newCode;
    session.peersList = [{ ...myProfile, isHost: true }];

    enterTheaterUI();
    showToast(`Created watch party ${session.roomCode}!`, 'success');

    session.peer.on('connection', (conn) => {
      handleIncomingConnection(conn);
    });

    // 500ms heartbeats: tiny payloads, halves correction lag vs 1s.
    startHeartbeat();
  }, (err) => {
    // Rare, but two hosts can pick the same code — roll a fresh one instead
    // of showing a cryptic PeerJS error.
    if (err.type === 'unavailable-id' && attempt < 2 && !session.roomCode) {
      showToast('Room code already in use — picking another…', 'info');
      createRoom(attempt + 1);
    } else {
      showToast(`PeerJS ${err.type}: ${err.message}`, 'error');
    }
  });
}

export function joinRoom(targetCode, attempt = 0) {
  const cleanCode = normalizeRoomCode(targetCode);
  if (!cleanCode || cleanCode === 'CINE-') {
    showToast('Please enter a valid room code.', 'error');
    return;
  }

  const hostPeerId = `${ROOM_ID_PREFIX}${cleanCode}`;
  console.info('[CineSync][room-join] Attempting host peer ID:', hostPeerId, 'from entered code:', cleanCode);

  initPeer(null, () => {
    session.isHost = false;
    session.roomCode = cleanCode;

    showToast(attempt === 0 ? `Connecting to ${cleanCode}...` : `Retrying ${cleanCode} (${attempt + 1}/3)...`, 'info');
    const conn = session.peer.connect(hostPeerId, { reliable: true, serialization: 'json' });
    syncDebug('connection-attempt', { targetPeerId: hostPeerId, attempt });

    let settled = false;
    const retryOrGiveUp = (reason) => {
      if (settled) return;
      settled = true;
      clearTimeout(connectWatchdog);
      syncDebug('connection-failed', { reason, attempt, targetPeerId: hostPeerId });
      // A host on a flaky network or mid-refresh comes back within seconds,
      // so quietly retry the same code before giving up.
      if (attempt < 2 && session.roomCode === cleanCode && session.peer && !session.peer.destroyed) {
        window.setTimeout(() => { if (session.roomCode === cleanCode) joinRoom(targetCode, attempt + 1); }, 1500);
      } else {
        showToast("Couldn't reach that room. Verify the code and that the host is still online.", 'error');
      }
    };
    const connectWatchdog = window.setTimeout(() => {
      if (!conn.open) retryOrGiveUp('timeout');
    }, 9000);

    conn.on('open', () => {
      if (settled) { try { conn.close(); } catch (e) {} return; }
      settled = true;
      clearTimeout(connectWatchdog);
      syncDebug('connection-open', { remotePeerId: conn.peer });
      session.activeConnections = [conn];
      enterTheaterUI();
      showToast(`Joined watch party ${session.roomCode}!`, 'success');

      conn.send({
        type: 'USER_JOIN',
        user: myProfile
      });

      setupConnectionListeners(conn);
    });

    conn.on('error', (err) => {
      console.error('[CineSync][connection-error]', {
        targetPeerId: hostPeerId, type: err?.type, message: err?.message, enteredCode: cleanCode
      });
      retryOrGiveUp('conn-error');
    });
    conn.on('close', () => {
      clearTimeout(connectWatchdog);
      syncDebug('connection-closed', { targetPeerId: hostPeerId });
      if (!settled) retryOrGiveUp('closed-before-open');
    });
  }, (err) => {
    if (err.type === 'peer-unavailable') retryOrGiveUp('peer-unavailable');
    else showToast(`PeerJS ${err.type}: ${err.message}`, 'error');
  });
}

export function leaveRoom(fromPopstate = false) {
  stopPingTimer();
  cancelBarrier();
  S.lastHostState = null;
  media.hostFileInfo = null;
  media.durationWarnedFor = null;
  session.activeConnections.forEach(c => { c._leaving = true; });
  shutdownPeer();
  stopHeartbeat();

  session.isHost = false;
  session.roomCode = null;
  session.activeConnections = [];
  session.peersList = [];

  unloadVideo();

  landingScreen.classList.remove('hidden');
  roomScreen.classList.add('hidden');
  roomHeaderInfo.classList.add('hidden');
  leaveRoomBtn.classList.add('hidden');

  if (!fromPopstate) {
    const cleanUrl = `${window.location.protocol}//${window.location.host}${window.location.pathname}`;
    window.history.pushState({ path: cleanUrl }, '', cleanUrl);
  }

  showToast('Left the watch party.', 'info');
}

// ---- Buttons ----
createRoomBtn.addEventListener('click', () => createRoom());
joinRoomBtn.addEventListener('click', () => {
  joinRoom(joinRoomCodeInput.value);
});
leaveRoomBtn.addEventListener('click', () => leaveRoom());
mobileLeaveRoomBtn.addEventListener('click', () => leaveRoom());
navLogo.addEventListener('click', () => {
  if (session.roomCode) leaveRoom();
});

// ---- Copy / Share ----
copyRoomCodeBtn.addEventListener('click', async () => {
  if (!session.roomCode) return;
  if (await copyToClipboard(session.roomCode)) showToast(`Copied Code: ${session.roomCode}`, 'success');
  else showToast('Copy failed — select the code in the header instead.', 'error');
});

shareLinkBtn.addEventListener('click', async () => {
  if (!session.roomCode) return;
  const link = `${window.location.origin}${window.location.pathname}?room=${session.roomCode}`;
  if (await copyToClipboard(link)) showToast('Invite link copied!', 'success');
  else showToast('Copy failed — grab the link from the address bar.', 'error');
});

// ---- Profile Modal ----
profileModalBtn.addEventListener('click', () => {
  editNicknameInput.value = myProfile.name;
  profileModal.classList.remove('hidden');
});

closeProfileModalBtn.addEventListener('click', () => {
  profileModal.classList.add('hidden');
});

document.querySelectorAll('.color-opt').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.color-opt').forEach(b => b.classList.remove('ring-2', 'ring-white'));
    btn.classList.add('ring-2', 'ring-white');
    myProfile.color = btn.getAttribute('data-color');
  });
});

saveProfileBtn.addEventListener('click', () => {
  const newName = editNicknameInput.value.trim();
  if (newName) {
    myProfile.name = newName;
    navUserName.textContent = myProfile.name;
    userAvatarCircle.textContent = myProfile.name.charAt(0).toUpperCase();
    userAvatarCircle.style.backgroundColor = myProfile.color;

    profileModal.classList.add('hidden');
    showToast("Profile saved!", "success");
  }
});

// ---- Subtitle Style Config Modal ----
function updateSubtitleStylePreview() {
  media.subStyle.fontSize = subFontSizeSelect.value;
  media.subStyle.color = subTextColorInput.value;
  media.subStyle.bgOpacity = parseFloat(subBgOpacitySlider.value);

  subTextColorHex.textContent = media.subStyle.color;
  subBgOpacityVal.textContent = `${Math.round(media.subStyle.bgOpacity * 100)}%`;

  subPreviewSample.style.fontSize = media.subStyle.fontSize;
  subPreviewSample.style.color = media.subStyle.color;
  subPreviewSample.style.backgroundColor = `rgba(0, 0, 0, ${media.subStyle.bgOpacity})`;

  subtitleOverlay.style.fontSize = media.subStyle.fontSize;
  subtitleOverlay.style.color = media.subStyle.color;
  subtitleOverlay.style.backgroundColor = `rgba(0, 0, 0, ${media.subStyle.bgOpacity})`;
}

openSubStyleModalBtn.addEventListener('click', () => {
  subStyleModal.classList.remove('hidden');
});

closeSubStyleModalBtn.addEventListener('click', () => {
  subStyleModal.classList.add('hidden');
});

subFontSizeSelect.addEventListener('change', updateSubtitleStylePreview);
subTextColorInput.addEventListener('input', updateSubtitleStylePreview);
subBgOpacitySlider.addEventListener('input', updateSubtitleStylePreview);

applySubStyleBtn.addEventListener('click', () => {
  updateSubtitleStylePreview();
  subStyleModal.classList.add('hidden');
  showToast("Subtitle preferences saved!", "success");
});

export function initSubtitleStyle() {
  updateSubtitleStylePreview();
}

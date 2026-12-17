/* CineSync Pro — PeerJS transport: signaling, connections, message dispatch.
   Incoming packets are forwarded on the bus; relaying happens here. This
   module never imports sync/social/media (no cycles). */

import { ICE_SERVERS, KEEPALIVE_MS, SEEN_CHAT_IDS_MAX } from './config.js';
import { session, chat } from './state.js';
import { makeStableTimer, showToast, sanitizePeerProfile } from './util.js';
import { emit, on } from './bus.js';
import { syncDebug } from './debug.js';
import { makePlayback } from './clock.js';

// KeepAlive Ping for PeerServer socket
function startPeerKeepAlive() {
  stopPeerKeepAlive();
  session.peerKeepAliveTimer = makeStableTimer(KEEPALIVE_MS, () => {
    if (session.peer && !session.peer.destroyed && session.peer.socket && session.peer.socket._socket && session.peer.socket._socket.readyState === 1) {
      try {
        session.peer.socket._socket.send(JSON.stringify({ type: 'HEARTBEAT' }));
      } catch (e) {}
    }
  });
}

function stopPeerKeepAlive() {
  if (session.peerKeepAliveTimer) { session.peerKeepAliveTimer(); session.peerKeepAliveTimer = null; }
}

export function initPeer(customPeerId = null, onReadyCallback, onErrorCallback) {
  stopPeerKeepAlive();

  if (session.peer) {
    session.peer.destroy();
    session.peer = null;
  }

  session.peer = new Peer(customPeerId || undefined, {
    debug: 1,
    config: {
      iceServers: ICE_SERVERS
    }
  });

  // PeerJS re-emits "open" after every signaling reconnect, so the ready
  // callback must run exactly once. Otherwise room handlers get attached
  // again on each reconnect and every chat message arrives N times.
  let readyFired = false;
  session.peer.on("open", (id) => {
    console.log("PeerJS signaling connected. Peer ID:", id);
    syncDebug('peer-open', { id });
    startPeerKeepAlive();

    if (!readyFired) {
      readyFired = true;
      if (onReadyCallback) {
        onReadyCallback(id);
      }
    }
  });

  session.peer.on("disconnected", () => {
    console.error("PeerJS disconnected from the signaling server.");
    syncDebug('peer-disconnected');
    // PeerJS can reconnect the signaling socket without rebuilding the room ID.
    if (session.peer && !session.peer.destroyed) {
      window.setTimeout(() => {
        if (session.peer && session.peer.disconnected && !session.peer.destroyed) {
          syncDebug('peer-reconnect-attempt');
          try { session.peer.reconnect(); } catch (err) { console.error('[CineSync] reconnect failed', err); }
        }
      }, 1200);
    }
  });

  session.peer.on("error", (err) => {
    console.error("PeerJS error type:", err.type);
    console.error("PeerJS error details:", err);
    syncDebug('peer-error', { type: err?.type, message: err?.message });

    if (onErrorCallback) {
      onErrorCallback(err);
    } else {
      showToast(`PeerJS ${err.type}: ${err.message}`, "error");
    }
  });
}

// Tear down everything transport-related (used by leaveRoom).
export function shutdownPeer() {
  stopPeerKeepAlive();
  if (session.peer) {
    session.peer.destroy();
    session.peer = null;
  }
}

export function handleIncomingConnection(conn) {
  syncDebug('incoming-connection', { remotePeerId: conn.peer });
  conn.on('open', () => {
    syncDebug('incoming-connection-open', { remotePeerId: conn.peer });

    // Never track two live connections from the same peer (a rejoin after a
    // drop would otherwise make every broadcast reach them twice).
    const stale = session.activeConnections.filter(c => c !== conn && c.peer === conn.peer);
    if (stale.length) {
      stale.forEach(c => { try { c.close(); } catch (e) {} });
      session.activeConnections = session.activeConnections.filter(c => !stale.includes(c));
    }
    if (!session.activeConnections.includes(conn)) session.activeConnections.push(conn);
    setupConnectionListeners(conn);

    conn.send({
      type: 'ROOM_STATE',
      playback: makePlayback(),
      peers: session.peersList
    });
  });
}

export function setupConnectionListeners(conn) {
  if (conn._cineWired) return; // never attach data/close handlers twice
  conn._cineWired = true;
  syncDebug('listeners-attached', { remotePeerId: conn.peer });
  conn.on('data', (data) => {
    if (data?.type !== 'HOST_HEARTBEAT') syncDebug('message-received', { from: conn.peer, type: data?.type, action: data?.action });
    handleNetworkMessage(data, conn);
  });

  conn.on('close', () => {
    syncDebug('remote-connection-closed', { remotePeerId: conn.peer });
    if (!session.isHost && session.roomCode && !conn._leaving) {
      emit('host-connection-lost', {});
    }
    session.activeConnections = session.activeConnections.filter(c => c !== conn);
    emit('conn-closed', { peer: conn.peer });
    if (session.isHost) {
      session.peersList = session.peersList.filter(p => p.peerConnId !== conn.peer);
      broadcastData({ type: 'PEERS_UPDATE', peers: session.peersList });
      emit('peers-changed', {});
    }
  });
  // Guests start their clock-ping loop once their connection is live.
  emit('conn-opened', { peer: conn.peer });
}

function handleNetworkMessage(data, senderConn) {
  switch (data.type) {
    case 'USER_JOIN':
      if (session.isHost) {
        if (!session.peersList.some(p => p.peerConnId === senderConn.peer)) {
          const newUser = { ...sanitizePeerProfile(data.user), peerConnId: senderConn.peer, isHost: false };
          session.peersList.push(newUser);
          broadcastData({ type: 'PEERS_UPDATE', peers: session.peersList });
          emit('peers-changed', {});
          emit('system-msg', { text: `${newUser.name} joined room 🎉` });
        }
      }
      break;

    case 'PEERS_UPDATE':
      session.peersList = Array.isArray(data.peers) ? data.peers.slice(0, 50).map(sanitizePeerProfile) : [];
      emit('peers-changed', {});
      break;

    case 'ROOM_STATE':
      session.peersList = Array.isArray(data.peers) ? data.peers.slice(0, 50).map(sanitizePeerProfile) : [];
      emit('peers-changed', {});
      if (data.file) emit('file-info', { file: data.file });
      emit('host-heartbeat', { playback: data.playback });
      break;

    case 'PLAYBACK_ACTION':
      // Relay immediately; keep the host's UI work off the critical path for peers.
      if (session.isHost) broadcastData(data, senderConn);
      emit('playback-action', data);
      break;

    case 'HOST_HEARTBEAT':
      if (!session.isHost) emit('host-heartbeat', { playback: data.playback });
      break;

    case 'PING':
      if (session.isHost) senderConn.send({ type: 'PONG', t0: data.t0, hostTime: Date.now() });
      break;

    case 'SEEK_READY':
      if (session.isHost) emit('seek-ready', { peer: senderConn.peer, time: data.time });
      break;

    case 'RESUME':
      if (!session.isHost) emit('resume', data);
      break;

    case 'PONG':
      emit('pong', data);
      break;

    case 'CHAT_MSG': {
      const msgId = data.msg?.msgId;
      if (msgId) {
        if (chat.seenChatIds.has(msgId)) break; // same packet delivered twice — render once
        chat.seenChatIds.add(msgId);
        if (chat.seenChatIds.size > SEEN_CHAT_IDS_MAX) chat.seenChatIds.delete(chat.seenChatIds.values().next().value);
      }
      emit('chat-msg', { msg: data.msg });
      if (session.isHost) broadcastData(data, senderConn);
      break;
    }

    case 'EMOJI_REACTION':
      syncDebug('reaction-received', { emoji: data.emoji, senderId: data.senderId, x: data.x, y: data.y });
      if (typeof data.emoji !== 'string' || !/^.{1,8}$/u.test(data.emoji)) break;
      emit('emoji', { emoji: data.emoji, x: data.x, y: data.y, drift: data.drift });
      if (session.isHost) broadcastData(data, senderConn);
      break;

    case 'FILE_INFO':
      if (!session.isHost && data.file) emit('file-info', { file: data.file });
      break;
  }
}

export function broadcastData(data, excludeConn = null) {
  if (data?.type !== 'HOST_HEARTBEAT') syncDebug('message-broadcast', {
    type: data?.type, action: data?.action, excludePeer: excludeConn?.peer || null
  });
  const sentTo = new Set(); // one copy per peer, never per connection entry
  session.activeConnections.forEach(conn => {
    if (conn === excludeConn || !conn.open || sentTo.has(conn.peer)) return;
    sentTo.add(conn.peer);
    conn.send(data);
  });
}

// Send to the first open connection (the host, from a guest's perspective).
export function sendToHost(data) {
  const host = session.activeConnections.find(c => c.open);
  if (host) {
    host.send(data);
    return true;
  }
  return false;
}

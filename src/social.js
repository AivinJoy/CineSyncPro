/* CineSync Pro — chat, emoji reactions, participants, sidebar tabs. */

import { session, myProfile, chat } from './state.js';
import { chatMessageContainer, chatForm, chatInput, tabChatBtn, tabChatContent, tabUsersBtn, tabUsersContent,
         participantsList, userCountBadge, fullscreenChatToast, fullscreenChatSender, fullscreenChatPreview,
         videoContainer, reactionTray, reactionTrayToggle, reactionTrayClose, sidePane } from './dom.js';
import { escapeHtml, safeColor } from './util.js';
import { on } from './bus.js';
import { syncDebug } from './debug.js';
import { broadcastData, sendToHost } from './net.js';
import { showPlaybackControls } from './controls.js';

// ---- Chat ----
chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;

  const msg = {
    msgId: myProfile.id + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
    senderId: myProfile.id,
    senderName: myProfile.name,
    color: myProfile.color,
    text,
    timestamp: Date.now()
  };

  appendChatMessage(msg);
  chatInput.value = '';

  const payload = { type: 'CHAT_MSG', msg };
  if (session.isHost) broadcastData(payload);
  else sendToHost(payload);
});

// ---- Mobile keyboard: keep the composer visible while typing ----
// The chat input sits at the very bottom of the document, and the page usually
// can't scroll far enough on its own once the virtual keyboard covers the
// lower half — so the input and send button end up hidden. While typing, we
// reserve scroll space equal to the keyboard height and center the composer
// in the visible area; the space is released on blur.
const viewport = window.visualViewport;
if (viewport) {
  const syncKeyboardSpace = () => {
    const typing = document.activeElement === chatInput;
    const keyboardHeight = Math.round(window.innerHeight - viewport.height);
    if (typing && keyboardHeight > 100) {
      document.body.style.paddingBottom = `${keyboardHeight}px`;
      requestAnimationFrame(() => chatForm.scrollIntoView({ block: 'center', behavior: 'auto' }));
    } else if (!typing) {
      document.body.style.paddingBottom = '';
    }
  };
  viewport.addEventListener('resize', syncKeyboardSpace);
  chatInput.addEventListener('focus', () => setTimeout(syncKeyboardSpace, 60));
  chatInput.addEventListener('blur', () => { document.body.style.paddingBottom = ''; });
}

function appendChatMessage(raw) {
  // Normalize peer-supplied fields before they touch the DOM.
  const msg = {
    msgId: typeof raw?.msgId === 'string' ? raw.msgId.slice(0, 64) : null,
    senderId: String(raw?.senderId ?? '').slice(0, 40),
    senderName: String(raw?.senderName ?? '').replace(/\s+/g, ' ').trim().slice(0, 24) || 'Someone',
    color: safeColor(raw?.color),
    text: String(raw?.text ?? '').slice(0, 600),
    timestamp: Number.isFinite(raw?.timestamp) ? raw.timestamp : Date.now()
  };
  const isMe = msg.senderId === myProfile.id;
  if (!isMe) notifyIncomingChat(msg);
  const dateStr = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const div = document.createElement('div');
  div.className = `flex flex-col ${isMe ? 'items-end' : 'items-start'} space-y-1${isMe ? '' : ' chat-flash'}`;
  div.innerHTML = `
    <div class="flex items-center gap-1.5 text-[10px] text-slate-400">
      <span style="color:${msg.color}" class="font-bold">${escapeHtml(msg.senderName)}</span>
      <span>•</span>
      <span>${dateStr}</span>
    </div>
    <div class="px-3 py-2 rounded-2xl max-w-[85%] break-words ${isMe ? 'bg-indigo-600 text-white rounded-br-none' : 'bg-slate-800 text-slate-200 rounded-bl-none'} shadow">
      ${escapeHtml(msg.text)}
    </div>
  `;

  chatMessageContainer.appendChild(div);
  trimChatHistory();
  chatMessageContainer.scrollTop = chatMessageContainer.scrollHeight;
}

function appendSystemChatMessage(text) {
  const div = document.createElement('div');
  div.className = "text-center my-1 text-[10px] text-indigo-300 font-medium bg-indigo-950/40 border border-indigo-500/20 py-1 px-3 rounded-full";
  div.textContent = text;
  chatMessageContainer.appendChild(div);
  trimChatHistory();
  chatMessageContainer.scrollTop = chatMessageContainer.scrollHeight;
}

// Keep the chat DOM bounded during long sessions.
function trimChatHistory() {
  while (chatMessageContainer.childElementCount > 200) chatMessageContainer.firstElementChild.remove();
}

function chatSeen() {
  return !document.hidden && chat.sidebarInView && !document.fullscreenElement &&
    !tabChatContent.classList.contains('hidden');
}

function updateUnreadUI() {
  let badge = document.getElementById('chatUnreadBadge');
  if (chat.unreadChatCount > 0) {
    if (!badge) {
      badge = document.createElement('span');
      badge.id = 'chatUnreadBadge';
      badge.className = 'chat-unread-badge';
      badge.setAttribute('aria-label', 'Unread messages');
      tabChatBtn.appendChild(badge);
    }
    badge.textContent = chat.unreadChatCount > 99 ? '99+' : String(chat.unreadChatCount);
  } else if (badge) {
    badge.remove();
  }
  document.title = chat.unreadChatCount > 0 ? `(${chat.unreadChatCount}) ${chat.baseTitle}` : chat.baseTitle;
}

function clearUnread() { if (chat.unreadChatCount) { chat.unreadChatCount = 0; updateUnreadUI(); } }

if (sidePane && 'IntersectionObserver' in window) {
  new IntersectionObserver(entries => {
    chat.sidebarInView = entries[0].intersectionRatio > 0.4;
    if (chatSeen()) clearUnread();
  }, { threshold: [0, 0.4, 1] }).observe(sidePane);
}
document.addEventListener('visibilitychange', () => { if (chatSeen()) clearUnread(); });
window.addEventListener('focus', () => { if (chatSeen()) clearUnread(); });
document.addEventListener('fullscreenchange', () => { if (chatSeen()) clearUnread(); });

function notifyIncomingChat(msg) {
  // Badge + tab title when the chat is not actually in front of the person.
  if (!chatSeen()) { chat.unreadChatCount += 1; updateUnreadUI(); }
  // Toast over the player (also works in fullscreen) unless they are typing in chat right now.
  if (!fullscreenChatToast || document.activeElement === chatInput) return;
  fullscreenChatSender.textContent = `${msg.senderName || 'Someone'} sent a message`;
  fullscreenChatPreview.textContent = String(msg.text || '');
  fullscreenChatToast.hidden = false;
  requestAnimationFrame(() => fullscreenChatToast.classList.add('visible'));
  clearTimeout(chat.chatToastTimer);
  chat.chatToastTimer = setTimeout(() => {
    fullscreenChatToast.classList.remove('visible');
    setTimeout(() => { if (!fullscreenChatToast.classList.contains('visible')) fullscreenChatToast.hidden = true; }, 200);
  }, 3500);
}

// ---- Participants ----
function renderParticipants() {
  participantsList.innerHTML = '';
  userCountBadge.textContent = session.peersList.length;

  session.peersList.forEach(p => {
    const item = document.createElement('div');
    item.className = "flex items-center justify-between p-2 rounded-xl bg-slate-950 border border-slate-800/80";
    item.innerHTML = `
      <div class="flex items-center gap-2.5">
        <div class="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-white" style="background-color:${safeColor(p.color)}">
          ${p.name.charAt(0).toUpperCase()}
        </div>
        <div class="font-semibold text-slate-200 text-xs flex items-center gap-1.5">
          <span>${escapeHtml(p.name)}</span>
          ${p.id === myProfile.id ? '<span class="text-[9px] text-slate-500">(You)</span>' : ''}
        </div>
      </div>
      ${p.isHost ? '<span class="px-2 py-0.5 rounded text-[10px] font-extrabold bg-amber-500/20 text-amber-300 border border-amber-500/30"><i class="fa-solid fa-crown text-[9px] mr-1"></i>HOST</span>' : '<span class="w-2 h-2 rounded-full bg-emerald-400"></span>'}
    `;
    participantsList.appendChild(item);
  });
}

// ---- Emoji reactions ----
// Reaction transport: guests send to the host; the host relays to every other peer.
// Coordinates are normalized to the player so every peer animates at the same location.
function emitReaction(emoji) {
  if (typeof emoji !== 'string' || !emoji || emoji.length > 8) return;
  syncDebug('reaction-send', { emoji, isHost: session.isHost, openConnectionCount: session.activeConnections.filter(c => c.open).length });
  const packet = {
    type: 'EMOJI_REACTION',
    emoji,
    x: Math.round(10 + Math.random() * 80),
    y: 8,
    drift: Math.round(Math.random() * 90 - 45),
    senderId: myProfile.id,
    sentAt: Date.now()
  };
  triggerFloatingEmoji(packet.emoji, packet.x, packet.y, packet.drift);
  if (session.isHost) broadcastData(packet);
  else sendToHost(packet);
}

// One delegated handler covers the tray and the compact reaction strip.
document.addEventListener('click', event => {
  const button = event.target.closest('.reaction-trigger');
  if (!button || !videoContainer.contains(button)) return;
  event.preventDefault();
  event.stopPropagation();
  emitReaction(button.dataset.emoji);
  if (button.closest('#reactionTray')) toggleReactionTray(false);
});

function triggerFloatingEmoji(emoji, x, y, drift) {
  const layer = document.getElementById('reactionLayer');
  if (!layer || typeof emoji !== 'string') return;
  while (layer.childElementCount >= 40) layer.firstElementChild.remove();
  const el = document.createElement('span');
  el.className = 'floating-reaction';
  el.textContent = emoji;
  el.style.left = `${Number.isFinite(x) ? Math.min(94, Math.max(6, x)) : 50}%`;
  el.style.bottom = '12%';
  layer.appendChild(el);
  const dx = Number.isFinite(drift) ? Math.min(60, Math.max(-60, drift)) : 0;
  const rise = Math.max(140, (layer.clientHeight || 300) * 0.6); // real pixels, not % of the emoji
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const frames = reduced
    ? [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'scale(1.1)', offset: 0.2 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }]
    : [{ transform: 'translate3d(0,0,0) scale(.6) rotate(-8deg)', opacity: 0 },
       { opacity: 1, offset: 0.12 },
       { transform: `translate3d(${dx}px,${-rise}px,0) scale(1.2) rotate(12deg)`, opacity: 0 }];
  const done = () => el.remove();
  if (el.animate) {
    el.animate(frames, { duration: reduced ? 1400 : 2400, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'forwards' }).onfinish = done;
  }
  window.setTimeout(done, 3000);
}

// Reaction tray state is separate from playback/control visibility.
export function toggleReactionTray(force) {
  const open = typeof force === 'boolean' ? force : !reactionTray.classList.contains('open');
  const fullscreen = document.fullscreenElement === videoContainer;
  if (fullscreen && !videoContainer.classList.contains('controls-visible')) return;
  reactionTray.classList.toggle('open', open);
  reactionTray.setAttribute('aria-hidden', String(!open));
  reactionTrayToggle.setAttribute('aria-expanded', String(open));
  reactionTrayToggle.setAttribute('aria-label', open ? 'Close reactions' : 'Open reactions');
}

reactionTrayToggle.addEventListener('click', event => {
  event.stopPropagation();
  toggleReactionTray();
  if (document.fullscreenElement === videoContainer) showPlaybackControls();
});
reactionTrayClose.addEventListener('click', () => toggleReactionTray(false));

function syncFullscreenReactionVisibility() {
  const fullscreen = document.fullscreenElement === videoContainer;
  toggleReactionTray(false);
  if (fullscreen && videoContainer.classList.contains('has-video')) {
    showPlaybackControls();
  } else {
    videoContainer.classList.remove('controls-visible');
  }
}
document.addEventListener('fullscreenchange', syncFullscreenReactionVisibility);

// ---- Sidebar Tabs ----
tabChatBtn.addEventListener('click', () => {
  clearUnread();
  tabChatBtn.className = "flex-1 py-3 font-semibold text-xs border-b-2 border-indigo-500 text-indigo-400 flex items-center justify-center gap-2 transition-colors";
  tabUsersBtn.className = "flex-1 py-3 font-semibold text-xs border-b-2 border-transparent text-slate-400 hover:text-slate-200 flex items-center justify-center gap-2 transition-colors";
  tabChatContent.classList.remove('hidden');
  tabUsersContent.classList.add('hidden');
});

tabUsersBtn.addEventListener('click', () => {
  tabUsersBtn.className = "flex-1 py-3 font-semibold text-xs border-b-2 border-indigo-500 text-indigo-400 flex items-center justify-center gap-2 transition-colors";
  tabChatBtn.className = "flex-1 py-3 font-semibold text-xs border-b-2 border-transparent text-slate-400 hover:text-slate-200 flex items-center justify-center gap-2 transition-colors";
  tabUsersContent.classList.remove('hidden');
  tabChatContent.classList.add('hidden');
});

// ---- Bus wiring: net.js dispatches packets here ----
on('chat-msg', ({ msg }) => appendChatMessage(msg));
on('system-msg', ({ text }) => appendSystemChatMessage(text));
on('emoji', ({ emoji, x, y, drift }) => triggerFloatingEmoji(emoji, x, y, drift));
on('peers-changed', () => renderParticipants());

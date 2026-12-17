/* CineSync Pro — shared helpers: toasts, clipboard, sanitizers, worker timers. */

// Timers in hidden tabs get throttled to ~1/min, which silently desyncs a
// guest who switches apps mid-movie. A dedicated worker's timers keep
// firing, so the heartbeat/ping loops run there (setInterval fallback).
const TIMER_WORKER_SRC =
  'const timers = new Map();' +
  'self.onmessage = (e) => {' +
  '  const d = e.data;' +
  '  if (d.type === "start") {' +
  '    const loop = () => {' +
  '      if (!timers.has(d.id)) return;' +
  '      self.postMessage(d.id);' +
  '      const t = timers.get(d.id);' +
  '      t.handle = setTimeout(loop, t.ms);' +
  '    };' +
  '    timers.set(d.id, { ms: d.ms, handle: null });' +
  '    loop();' +
  '  } else if (d.type === "stop") {' +
  '    const t = timers.get(d.id);' +
  '    if (t) clearTimeout(t.handle);' +
  '    timers.delete(d.id);' +
  '  }' +
  '};';

let timerWorker = null;
let workerTimerSeq = 0;
const workerTimerFns = new Map();

function ensureTimerWorker() {
  if (timerWorker || typeof Worker === 'undefined') return;
  try {
    timerWorker = new Worker(URL.createObjectURL(new Blob([TIMER_WORKER_SRC], { type: 'text/javascript' })));
    timerWorker.onmessage = (e) => {
      const fn = workerTimerFns.get(e.data);
      if (fn) { try { fn(); } catch (err) { console.error('[CineSync] timer task failed', err); } }
    };
  } catch (err) {
    console.warn('[CineSync] Worker timers unavailable; falling back to setInterval.', err);
    timerWorker = null;
  }
}

// Returns a stop() function — call it to cancel the timer.
export function makeStableTimer(ms, fn) {
  ensureTimerWorker();
  if (timerWorker) {
    const id = ++workerTimerSeq;
    workerTimerFns.set(id, fn);
    timerWorker.postMessage({ type: 'start', id, ms });
    return () => { workerTimerFns.delete(id); try { timerWorker.postMessage({ type: 'stop', id }); } catch (e) {} };
  }
  const id = setInterval(fn, ms);
  return () => clearInterval(id);
}

export function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, function (m) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[m];
  });
}

export function formatTime(seconds) {
  if (isNaN(seconds)) return "00:00:00";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${h < 10 ? '0' + h : h}:${m < 10 ? '0' + m : m}:${s < 10 ? '0' + s : s}`;
}

// Peer-supplied values land in style attributes and the DOM — keep them boring.
export function safeColor(c) {
  return typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c) ? c : '#6366f1';
}

export function sanitizePeerProfile(raw) {
  return {
    id: String(raw?.id ?? '').slice(0, 40),
    name: String(raw?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 24) || 'Guest',
    color: safeColor(raw?.color)
  };
}

export function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  const bgClass = type === 'error' ? 'bg-rose-900/90 border-rose-500/40 text-rose-200'
    : type === 'success' ? 'bg-emerald-900/90 border-emerald-500/40 text-emerald-200'
    : 'bg-indigo-900/90 border-indigo-500/40 text-indigo-200';

  toast.className = `pointer-events-auto px-3.5 py-2 rounded-xl border text-xs font-semibold shadow-xl flex items-center gap-2 transform transition-all duration-300 translate-y-2 opacity-0 ${bgClass}`;
  toast.innerHTML = `<i class="fa-solid ${type === 'error' ? 'fa-triangle-exclamation' : type === 'success' ? 'fa-circle-check' : 'fa-bell'}"></i> <span>${escapeHtml(message)}</span>`;

  container.appendChild(toast);
  requestAnimationFrame(() => {
    toast.classList.remove('translate-y-2', 'opacity-0');
  });

  setTimeout(() => {
    toast.classList.add('opacity-0', '-translate-y-2');
    setTimeout(() => toast.remove(), 300);
  }, 3200);
}

export async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers and non-secure (http) contexts.
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(textarea);
    textarea.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(textarea);
    return ok;
  }
}

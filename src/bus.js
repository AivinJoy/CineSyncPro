/* CineSync Pro — minimal pub/sub.
   net.js dispatches incoming packets onto the bus; sync/social/media subscribe.
   This keeps the dependency graph acyclic: net never imports sync/social/media. */

const handlers = new Map();

export function on(type, fn) {
  if (!handlers.has(type)) handlers.set(type, new Set());
  handlers.get(type).add(fn);
  return () => handlers.get(type)?.delete(fn);
}

export function emit(type, payload) {
  handlers.get(type)?.forEach(fn => {
    try { fn(payload); } catch (err) { console.error(`[CineSync] handler for "${type}" failed`, err); }
  });
}

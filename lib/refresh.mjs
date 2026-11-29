// A source that is read again in the background and served from its last value in between (Resources, Docker, Process,
// Usage). Once a value exists a caller gets it at once and nothing awaits the refresh behind it, so a refresh that
// fails must be handled here: left alone, its rejection is unhandled and ends the server. A failure keeps the last
// value and its age, so the very next call tries again. With no value yet the caller gets the rejection (the route
// answers with its reason). One refresh runs at a time, and each streak of failures is logged once, so a source that
// keeps failing doesn't fill the log on every poll.
// A refresh not settled after `limit` ms is abandoned: it counts as a failure and frees the slot, so one that hangs
// can't pin the source for good. If it settles later, its result or rejection is ignored.
//   get()      the last value if it is younger than `ttl` ms, else start a refresh and still serve the last value.
//   get(true)  wait for a refresh that started after this call: after an action that changed the source. One that is
//              running already may have read before the action, so it is waited out, then one new refresh runs
//              (shared by every fresh caller queued behind it).
export function refreshed(name, fn, { ttl, log = console.warn, limit = 120_000 } = {}) {
  let last, has = false, doneAt = 0, running = null, next = null, failing = false, gen = 0;
  const fail = text => {
    if (!failing) log(`${name}: ${text}${has ? ' (the last value is still served)' : ''}`);
    failing = true;
  };
  const start = () => {
    const mine = ++gen;
    const p = running = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (gen !== mine) return;
        gen++; running = null;
        const e = new Error(`refresh not settled after ${limit / 1000} s; abandoned`);
        fail(e.message);
        reject(e);
      }, limit);
      timer.unref();
      Promise.resolve().then(fn).then(v => {
        clearTimeout(timer);
        if (gen !== mine) return; // abandoned meanwhile
        running = null; last = v; has = true; doneAt = Date.now(); failing = false;
        resolve(v);
      }, e => {
        clearTimeout(timer);
        if (gen !== mine) return;
        running = null;
        fail(`refresh failed: ${e?.message ?? e}`);
        reject(e);
      });
    });
    p.catch(() => {}); // a caller that holds the promise still sees the rejection; this one only marks it handled
    return p;
  };
  return (fresh = false) => {
    if (fresh) {
      if (!running) return start();
      if (!next) {
        next = running.then(() => {}, () => {}).then(() => { next = null; return running ?? start(); });
        next.catch(() => {});
      }
      return next;
    }
    if (!has || Date.now() - doneAt >= ttl) running ??= start();
    return !has ? running : Promise.resolve(last);
  };
}

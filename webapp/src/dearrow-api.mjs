export const validVideoId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id);

export function selectBranding(data) {
  function best(entries, valid) {
    return (Array.isArray(entries) ? entries : [])
      .filter(x => x && !x.original && !x.downvoted && (x.locked || Number(x.votes) >= 0) && valid(x))
      .sort((a,b) => Number(Boolean(b.locked))-Number(Boolean(a.locked)) || Number(b.votes || 0)-Number(a.votes || 0))[0];
  }
  const title = best(data?.titles, x => typeof x.title === 'string' && !!x.title.trim());
  const thumbnail = best(data?.thumbnails, x => typeof x.timestamp === 'number' && Number.isFinite(x.timestamp) && x.timestamp >= 0);
  // Respect an explicitly preferred original.
  const originalWins = (entries, chosen) => (Array.isArray(entries) ? entries : []).some(x =>
    x && x.original && !x.downvoted && (!chosen || (x.locked && !chosen.locked) ||
    Boolean(x.locked) === Boolean(chosen.locked) && Number(x.votes || 0) >= Number(chosen.votes || 0)));
  return {
    title: title && !originalWins(data?.titles, title) ? title.title.trim() : null,
    timestamp: thumbnail && !originalWins(data?.thumbnails, thumbnail) ? thumbnail.timestamp : null
  };
}

export function thumbnailUrl(id, timestamp) {
  return 'https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=' +
    encodeURIComponent(id) + '&time=' + encodeURIComponent(timestamp);
}

export function videoIdFromUrl(url) {
  const match = String(url || '').match(/(?:\/(?:vi|vi_webp)\/|[?&#](?:v|videoID)=)([A-Za-z0-9_-]{11})(?=[/?&#.]|$)/);
  return match ? match[1] : null;
}

export function createBrandingClient(request, now = Date.now, enabled = () => true) {
  const cache = new Map(), pending = new Map(), queue = [];
  let active = 0;
  function pump() {
    while (active < 4 && queue.length) {
      const job = queue.shift();
      if (!enabled()) { pending.delete(job.id); job.resolve(null); continue; }
      active++;
      Promise.resolve().then(() => request(job.id)).then(data => {
        const value = selectBranding(data);
        cache.set(job.id, { value, expires: now() + 1800000 });
        if (cache.size > 500) cache.delete(cache.keys().next().value);
        job.resolve(value);
      }, () => {
        cache.set(job.id, { value: null, expires: now() + 60000 });
        if (cache.size > 500) cache.delete(cache.keys().next().value);
        job.resolve(null);
      }).then(() => { active--; pending.delete(job.id); pump(); });
    }
  }
  return function get(id) {
    if (!validVideoId(id) || !enabled()) return Promise.resolve(null);
    const hit = cache.get(id);
    if (hit && hit.expires > now()) return Promise.resolve(hit.value);
    if (pending.has(id)) return pending.get(id);
    if (queue.length >= 100) return Promise.resolve(null);
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    pending.set(id, promise);
    queue.push({ id, resolve }); pump();
    return promise;
  };
}

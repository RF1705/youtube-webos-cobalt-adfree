import { applyDeArrow, diagnostics } from './dearrow/index.js';
import { requestStats } from './dearrow/fetch-timeout.js';
import { videos } from './dearrow/state.js';

export function installDeArrowPreload() {
  if (window.__ytafDeArrowResponse) return;
  window.__ytafDeArrowResponse = response => {
    if (!response || typeof response !== 'object' || response.videoDetails || response.streamingData || response.playerResponse || response.botguardData) return;
    if (response.responseContext === undefined && response.continuationContents === undefined && response.contents === undefined && response.onResponseReceivedActions === undefined && response.onResponseReceivedEndpoints === undefined) return;
    applyDeArrow(response);
  };
  window.__ytafDeArrowDebug = () => {
    let titles = 0, thumbnails = 0;
    videos.forEach(v => { if (v.title) titles++; if (v.thumb) thumbnails++; });
    return { ...diagnostics, ...requestStats, cached: videos.size, titles, thumbnails };
  };
}

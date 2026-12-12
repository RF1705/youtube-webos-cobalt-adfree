export const requestStats = { requests: 0, successes: 0, errors: 0, lastError: '' };
export function fetchJsonWithTimeout(url, timeout, allowed = []) {
  const xhr = new XMLHttpRequest();
  const promise = new Promise((resolve, reject) => {
    requestStats.requests++;
    function fail(reason) { requestStats.errors++; requestStats.lastError = reason; reject(new Error(reason)); }
    try {
      xhr.open('GET', url, true); xhr.timeout = timeout;
      xhr.onload = () => {
        if ((xhr.status < 200 || xhr.status >= 300) && allowed.indexOf(xhr.status) === -1) return fail('HTTP ' + xhr.status);
        try { const data = JSON.parse(xhr.responseText); requestStats.successes++; resolve({data, status:xhr.status}); }
        catch (_) { fail('Invalid JSON (' + xhr.status + ')'); }
      };
      xhr.onerror = () => fail('Network/CORS error');
      xhr.ontimeout = () => fail('Timeout');
      xhr.onabort = () => fail('Aborted');
      xhr.send();
    } catch (e) { fail(String(e)); }
  });
  return { promise, abort: () => xhr.abort() };
}

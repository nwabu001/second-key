export class Problem extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function call(method, path, { token, body, signal } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method, signal,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new Problem('You seem to be offline. Nothing was sent.', 'offline', 0);
  }
  if (response.status === 204) return null;
  const json = await response.json().catch(() => null);
  if (!response.ok) throw new Problem(json?.error?.message ?? 'Something broke on our side. Try again.', json?.error?.code ?? 'broken', response.status);
  return json;
}

/** Keeps asking for news until stopped. `tell(state, offline)` runs on every change. */
export function follow(groupId, token, tell) {
  const stop = new AbortController();
  (async () => {
    let state = null;
    let tries = 0;
    while (!stop.signal.aborted) {
      try {
        const next = await call('GET', `/api/groups/${groupId}${state ? `?rev=${state.rev}` : ''}`, { token, signal: stop.signal });
        if (next) state = next;
        if (next || tries) tell(state, false);
        tries = 0;
      } catch (error) {
        if (stop.signal.aborted) return;
        if (error.status === 404) return tell(null, false);
        if (state && tries === 0) tell(state, true);
        tries++;
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** Math.min(tries, 4), 12_000)));
      }
    }
  })();
  return () => stop.abort();
}

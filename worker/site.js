// The Pages side: files come straight from Pages, everything else goes to the
// one object that runs the app. _routes.json keeps files from waking this up.
export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!/^\/($|try$|healthz$|(g|api|webhooks)\/)/.test(pathname)) return env.ASSETS.fetch(request);
    const passed = new Request(request);
    // Cloudflare sets the first header itself, so a visitor can't make this one up.
    passed.headers.set('x-visitor', request.headers.get('cf-connecting-ip') ?? 'unknown');
    try {
      return await env.KEEPER.get(env.KEEPER.idFromName('main'), { locationHint: 'weur' }).fetch(passed);
    } catch (error) {
      console.error(error);
      const message = 'We’re having trouble right now. Try again in a minute.';
      return pathname.startsWith('/api/')
        ? Response.json({ error: { code: 'away', message } }, { status: 503 })
        : new Response(message, { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
  },
};

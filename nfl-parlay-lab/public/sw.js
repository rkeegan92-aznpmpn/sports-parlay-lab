// Only provide an offline message for public workspace navigation. Do not store responses.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.mode !== 'navigate' || url.origin !== self.location.origin ||
      !/^\/sports(?:\/(?:nfl|nba|mlb|mma))?\/?$/.test(url.pathname)) return;
  event.respondWith(fetch(event.request).catch(() => new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sports Parlay Lab offline</title><h1>You’re offline</h1><p>Reconnect and reload to use Sports Parlay Lab.</p></html>',
    {status:503,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}}
  )));
});

// Puts the Pages side together in dist/: public/ as it is, plus the small
// Worker in front, which paths it handles, and the headers the files need.
import { cpSync, rmSync, writeFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
cpSync('public', 'dist', { recursive: true });
cpSync('worker/site.js', 'dist/_worker.js');
writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include: ['/', '/try', '/healthz', '/g/*', '/api/*', '/webhooks/*'], exclude: [] }));
writeFileSync('dist/_headers', `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; frame-ancestors 'none'
  Cache-Control: no-cache
/fonts/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
`);

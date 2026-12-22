import { buildSitemap } from '../lib/sitemap.js';

export const prerender = true;

export const GET = () =>
  new Response(buildSitemap(), {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });

import { SITE } from '../content.js';
import { LANGS, localeOf } from './locales.js';

function absoluteUrl(path = '/') {
  const clean = String(path).replace(/^\/+/, '');
  return clean ? `${SITE.url}/${clean}` : `${SITE.url}/`;
}

function localizedUrl(lang) {
  const locale = localeOf(lang);
  return absoluteUrl(locale.prefix ? `/${locale.prefix}/` : '/');
}

const buildDate = () => new Date().toISOString().slice(0, 10);

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildSitemap() {
  const today = buildDate();
  const alternates = [
    ...LANGS.map((locale) => ({ hreflang: locale.hreflang, href: localizedUrl(locale.code) })),
    { hreflang: 'x-default', href: localizedUrl('en') },
  ];

  const entries = LANGS.map((locale) => ({
    loc: localizedUrl(locale.code),
    lastmod: today,
    changefreq: 'monthly',
    priority: locale.code === 'en' ? '1.0' : '0.8',
    alternates,
  }));

  const xml = entries
    .map((entry) => {
      const lines = [
        '  <url>',
        `    <loc>${xmlEscape(entry.loc)}</loc>`,
        `    <lastmod>${entry.lastmod}</lastmod>`,
        `    <changefreq>${entry.changefreq}</changefreq>`,
        `    <priority>${entry.priority}</priority>`,
        ...(entry.alternates ?? []).map(
          (alternate) =>
            `    <xhtml:link rel="alternate" hreflang="${xmlEscape(alternate.hreflang)}" href="${xmlEscape(alternate.href)}"/>`,
        ),
        '  </url>',
      ];
      return lines.join('\n');
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${xml}\n</urlset>\n`;
}

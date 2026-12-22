/*
  One place that turns a language into everything <head> needs: localized
  title and description, canonical + hreflang, Open Graph, Twitter and
  JSON-LD.
*/
import { SITE } from '../content.js';
import { translate } from './i18n.js';
import { LANGS, localeOf } from './locales.js';

const KEYWORDS = "agony aunt, advice column, AI chat, Dear Aunt Agony, personal advice, AI counselor, bring your own AI, private AI chat";
const IMAGE_ALT = "Agony AI — a warm AI advice column that listens, powered by your own AI endpoint";

/** Absolute URL on the deployed site for an app-relative path. */
export function absoluteUrl(path = '/') {
  const clean = String(path).replace(/^\/+/, '');
  return clean ? `${SITE.url}/${clean}` : `${SITE.url}/`;
}

function localizedUrl(lang) {
  const locale = localeOf(lang);
  return absoluteUrl(locale.prefix ? `/${locale.prefix}/` : '/');
}

export function buildSeo(lang) {
  const locale = localeOf(lang);
  const title = translate(lang, 'meta.title');
  const description = translate(lang, 'meta.desc');
  const socialDescription = description;
  const twitterDescription = description;
  const alt = IMAGE_ALT;
  const canonical = localizedUrl(lang);

  const alternates = [
    ...LANGS.map((l) => ({ hreflang: l.hreflang, href: localizedUrl(l.code) })),
    { hreflang: 'x-default', href: localizedUrl('en') },
  ];

  const image = {
    url: absoluteUrl('/og-image.png'),
    width: 1200,
    height: 630,
    type: 'image/png',
    alt,
  };

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    url: canonical,
    inLanguage: locale.hreflang,
    name: SITE.name,
    description,
    applicationCategory: "LifestyleApplication",
    operatingSystem: 'Any',
    browserRequirements: 'Requires JavaScript',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    featureList: [
        "Letter-style AI advice chat with a warm agony-aunt persona",
        "On-device voice dictation via Whisper",
        "Bring your own OpenAI-compatible AI endpoint",
        "Private by default — everything stays in your browser"
    ],
  };

  return {
    lang,
    htmlLang: locale.htmlLang,
    dir: locale.dir,
    title,
    description,
    keywords: KEYWORDS,
    author: SITE.author,
    robots: 'index, follow',
    canonical,
    alternates,
    siteName: SITE.author,
    ogLocale: locale.ogLocale,
    ogLocaleAlternates: LANGS.map((l) => l.ogLocale),
    ogDescription: socialDescription,
    twitterDescription,
    image,
    jsonLd,
  };
}

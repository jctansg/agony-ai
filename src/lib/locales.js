/*
  Supported languages and URL helpers for the localized pages.

  English lives at the app root (`/`); the other languages get their own
  indexable URLs (\`/zh/\`, \`/vi/\`, ...). \`vn\` is the internal code; it maps to
  the ISO \`vi\` prefix / hreflang.
*/
export const BASE = import.meta.env.BASE_URL.replace(/\/+$/, '');

export const LANGS = [
  { code: 'en', label: "English", short: "EN", htmlLang: 'en', dir: 'ltr', prefix: '', hreflang: 'en', ogLocale: 'en_US' },
  { code: 'zh', label: "中文", short: "ZH", htmlLang: 'zh', dir: 'ltr', prefix: 'zh', hreflang: 'zh', ogLocale: 'zh_CN' },
  { code: 'hi', label: "हिन्दी", short: "HI", htmlLang: 'hi', dir: 'ltr', prefix: 'hi', hreflang: 'hi', ogLocale: 'hi_IN' },
  { code: 'es', label: "Español", short: "ES", htmlLang: 'es', dir: 'ltr', prefix: 'es', hreflang: 'es', ogLocale: 'es_ES' },
  { code: 'fr', label: "Français", short: "FR", htmlLang: 'fr', dir: 'ltr', prefix: 'fr', hreflang: 'fr', ogLocale: 'fr_FR' },
  { code: 'id', label: "Bahasa Indonesia", short: "ID", htmlLang: 'id', dir: 'ltr', prefix: 'id', hreflang: 'id', ogLocale: 'id_ID' },
  { code: 'pt', label: "Português", short: "PT", htmlLang: 'pt', dir: 'ltr', prefix: 'pt', hreflang: 'pt', ogLocale: 'pt_BR' },
  { code: 'ru', label: "Русский", short: "RU", htmlLang: 'ru', dir: 'ltr', prefix: 'ru', hreflang: 'ru', ogLocale: 'ru_RU' },
  { code: 'ar', label: "العربية", short: "AR", htmlLang: 'ar', dir: 'rtl', prefix: 'ar', hreflang: 'ar', ogLocale: 'ar_SA' },
  { code: 'ja', label: "日本語", short: "JA", htmlLang: 'ja', dir: 'ltr', prefix: 'ja', hreflang: 'ja', ogLocale: 'ja_JP' },
  { code: 'ko', label: "한국어", short: "KO", htmlLang: 'ko', dir: 'ltr', prefix: 'ko', hreflang: 'ko', ogLocale: 'ko_KR' },
  { code: 'vn', label: "Tiếng Việt", short: "VN", htmlLang: 'vi', dir: 'ltr', prefix: 'vi', hreflang: 'vi', ogLocale: 'vi_VN' },
];

/** Non-English locales (the ones that need prefixed routes). */
export const PREFIXED_LOCALES = LANGS.filter((l) => l.prefix !== '');

export function localeOf(lang) {
  return LANGS.find((l) => l.code === lang) ?? LANGS[0];
}

/** App-relative path for a language: '/' for English, '/zh' for Chinese. */
export function localizedPath(lang) {
  const locale = localeOf(lang);
  return locale.prefix ? `/${locale.prefix}` : '/';
}

/** Site href for a language, including the deploy base path. */
export function localizedHref(lang) {
  const path = localizedPath(lang);
  return path === '/' ? `${BASE}/` : `${BASE}${path}/`;
}

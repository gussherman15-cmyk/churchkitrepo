/* Chrome online speech locale choices. This catalog does not describe Parakeet.
 * Locale tags were checked against Google's Web Speech demo on 2026-12-11:
 * https://www.google.com/intl/en/chrome/demos/speech.html
 * Hebrew and Egyptian Arabic are also documented by Chrome for Developers:
 * https://developer.chrome.com/blog/voice-driven-web-apps-introduction-to-the-web-speech-api
 * The service decides which requested locales are available at recording time.
 */
(function (root, factory) {
  'use strict';
  const catalog = factory();
  if (typeof module === 'object' && module.exports) module.exports = catalog;
  else root.ChurchKitSpeechLanguages = catalog;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const tags = (`
    af-ZA am-ET az-AZ bn-BD bn-IN id-ID ms-MY ca-ES cs-CZ da-DK de-DE
    en-AU en-CA en-IN en-KE en-TZ en-GH en-NZ en-NG en-ZA en-PH en-GB en-US
    es-AR es-BO es-CL es-CO es-CR es-EC es-SV es-ES es-US es-GT es-HN es-MX
    es-NI es-PA es-PY es-PE es-PR es-DO es-UY es-VE
    eu-ES fil-PH fr-FR jv-ID gl-ES gu-IN hr-HR zu-ZA is-IS it-IT it-CH kn-IN
    km-KH lv-LV lt-LT ml-IN mr-IN hu-HU lo-LA nl-NL ne-NP nb-NO pl-PL
    pt-BR pt-PT ro-RO si-LK sl-SI su-ID sk-SK fi-FI sv-SE sw-TZ sw-KE ka-GE
    hy-AM ta-IN ta-SG ta-LK ta-MY te-IN vi-VN tr-TR ur-PK ur-IN el-GR bg-BG
    ru-RU sr-RS uk-UA ko-KR cmn-Hans-CN cmn-Hans-HK cmn-Hant-TW yue-Hant-HK
    ja-JP hi-IN th-TH he-IL ar-EG
  `).trim().split(/\s+/);
  const canonicalEntries = new Map();
  let languageNames;
  try { languageNames = new Intl.DisplayNames(['en'], {type: 'language'}); } catch (_) {}

  // Accept ordinary BCP 47 language/script/region/variant tags. Extensions and
  // private-use tags do not select a speech language and are rejected rather
  // than silently removed. A valid tag is not evidence of service support.
  function canonicalLocale(value) {
    if (typeof value !== 'string' || value.length > 63 || /[\u0000-\u001f\u007f]/.test(value)) return null;
    value = value.trim();
    if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(value)) return null;
    try {
      const canonical = Intl.getCanonicalLocales(value)[0], locale = new Intl.Locale(canonical);
      if (!locale.language || ['und', 'mul', 'zxx'].includes(locale.language) || locale.baseName !== canonical) return null;
      return canonical;
    } catch (_) { return null; }
  }

  function displayLabel(tag) {
    try { return languageNames?.of(tag) || tag; } catch (_) { return tag; }
  }

  const locales = Object.freeze(tags.map(tag => {
    const canonical = canonicalLocale(tag);
    const entry = Object.freeze({tag, label: displayLabel(canonical), language: new Intl.Locale(canonical).language});
    canonicalEntries.set(canonical.toLowerCase(), entry);
    return entry;
  }).sort((a, b) => a.label.localeCompare(b.label, 'en')));

  function normalizeLocale(value) {
    const canonical = canonicalLocale(value);
    if (!canonical) return null;
    // Keep Google's explicit Mandarin tags, while accepting their canonical
    // zh aliases and case-insensitive user input consistently in every layer.
    return canonicalEntries.get(canonical.toLowerCase())?.tag || canonical;
  }

  function getLocale(value) {
    const canonical = canonicalLocale(value);
    return canonical ? canonicalEntries.get(canonical.toLowerCase()) || null : null;
  }

  function languageOf(value) {
    const canonical = canonicalLocale(value);
    return canonical ? new Intl.Locale(canonical).language : null;
  }

  function labelFor(value) {
    const canonical = canonicalLocale(value);
    if (!canonical) return 'Unknown language';
    return canonicalEntries.get(canonical.toLowerCase())?.label || displayLabel(canonical);
  }

  return Object.freeze({
    locales, normalizeLocale, getLocale, languageOf, labelFor,
    supportNote: 'Languages and dialects depend on Chrome’s online speech service. If a language is unavailable, choose another language or dialect.',
    sources: Object.freeze([
      'https://www.google.com/intl/en/chrome/demos/speech.html',
      'https://developer.chrome.com/blog/voice-driven-web-apps-introduction-to-the-web-speech-api',
      'https://webaudio.github.io/web-speech-api/#dom-speechrecognition-lang'
    ])
  });
});

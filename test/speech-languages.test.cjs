'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const languages = require('../public/speech-languages.js');

test('Chrome locale choices preserve dialects and accept a well-formed custom locale', () => {
  assert.equal(languages.normalizeLocale('EN-au'), 'en-AU');
  assert.equal(languages.normalizeLocale('FR-fr'), 'fr-FR');
  assert.equal(languages.normalizeLocale('cmn-Hans-CN'), 'cmn-Hans-CN');
  assert.equal(languages.normalizeLocale('zh-Hant-TW'), 'cmn-Hant-TW');
  assert.equal(languages.normalizeLocale('yue-Hant-HK'), 'yue-Hant-HK');
  assert.equal(languages.normalizeLocale('fr-CA'), 'fr-CA');
  assert.equal(languages.getLocale('fr-CA'), null); // Custom choices do not claim catalog support.
  assert.equal(languages.languageOf('fr-CA'), 'fr');
  assert.equal(languages.languageOf('cmn-Hant-TW'), 'zh');
  assert.match(languages.labelFor('ar-EG'), /Arabic/);
  assert.equal(new Set(languages.locales.map(item => item.tag)).size, languages.locales.length);
  for (const tag of ['en-US', 'ro-RO', 'fr-FR', 'de-DE', 'es-MX', 'pt-BR', 'ar-EG', 'he-IL', 'hi-IN', 'ja-JP', 'ko-KR', 'sw-KE']) {
    assert.equal(languages.getLocale(tag)?.tag, tag);
  }
  for (const item of languages.locales) assert.equal(languages.normalizeLocale(item.tag), item.tag);
});

test('speech locale validation rejects control data, malformed tags and non-language selectors', () => {
  for (const value of [null, undefined, {}, ['en-US'], 1, '', 'auto', 'und', 'mul', 'zxx', 'English', 'en_US', 'en--US', 'fr-FR\n', 'en-US\0', '<script>', 'a'.repeat(64), 'en-US-u-ca-gregory', 'en-US-x-private']) {
    assert.equal(languages.normalizeLocale(value), null, JSON.stringify(value));
  }
});

test('the browser catalog has the same normalization as the server module', () => {
  const context = {window: {}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/speech-languages.js'), 'utf8'), context);
  const browser = context.window.ChurchKitSpeechLanguages;
  for (const locale of ['ro-RO', 'FR-fr', 'ar-EG', 'ja-JP', 'fr-CA', 'zh-Hant-TW', 'en_US']) {
    assert.equal(browser.normalizeLocale(locale), languages.normalizeLocale(locale));
  }
});

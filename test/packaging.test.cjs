'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {extractInlineScripts, validateEntries, checkSource} = require('../scripts/check-inline-scripts.cjs');

test('shipped standalone scripts, inline controllers and embedded workers all parse', () => {
  const result = checkSource();
  assert.ok(result.javascriptFiles >= 10);
  assert.ok(result.inlineScripts >= 4);
  assert.equal(result.workerScripts, 3);
});

test('the 0.1.0 candidate-add regression is caught before packaging', () => {
  const broken = "<script>const doc = '</style><style>#orderField{min-width:220px}</style>\n</head><body>';</script>";
  assert.throws(() => validateEntries({'public/modules/votecue.html': broken}), /Invalid or unexpected token/);
  const corrected = "<style>#orderField{min-width:220px}</style><script>const doc = '</style></head><body>';</script>";
  assert.doesNotThrow(() => validateEntries({'public/modules/votecue.html': corrected}));
});

test('non-executable Bible data is excluded while worker sources are checked', () => {
  const html = '<script type="application/json">{"books":66}</script><script type="application/octet-stream">gzip bytes</script><script type="text/plain" id="worker-source">self.onmessage = () => {};</script><script>const loaded=true;</script>';
  const scripts = extractInlineScripts(html);
  assert.equal(scripts.length, 2);
  assert.equal(validateEntries({'public/example.html':html}).workerScripts, 1);
  assert.throws(() => validateEntries({'public/example.html':html.replace('self.onmessage = () => {};', 'const bad = ;')}), SyntaxError);
});

test('missing local JavaScript assets are detected in the shipped HTML', () => {
  assert.throws(() => validateEntries({'public/index.html':'<script src="/missing.js"></script>'}), /missing local script/);
  assert.doesNotThrow(() => validateEntries({'public/index.html':'<script src="/app.js"></script>', 'public/app.js':'const okay=true;'}));
});

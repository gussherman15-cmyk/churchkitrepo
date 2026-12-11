'use strict';

// Compile shipped JavaScript without executing it. In particular, a CSS change
// must not introduce a literal newline into JavaScript-built print documents.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const {execFileSync} = require('node:child_process');

const WORKER_IDS = new Set(['worker-source', 'parakeet-worker-source', 'parakeet-worker-gpu-source']);
const JAVASCRIPT_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript']);

function attribute(attributes, name) {
  const match = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(attributes);
  return match ? match[1] ?? match[2] ?? match[3] ?? '' : null;
}

function extractInlineScripts(html) {
  const scripts = [];
  const expression = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match;
  while ((match = expression.exec(html))) {
    const src = attribute(match[1], 'src');
    const type = (attribute(match[1], 'type') || '').toLowerCase().split(';')[0].trim();
    const id = attribute(match[1], 'id') || '';
    const worker = type === 'text/plain' && WORKER_IDS.has(id);
    const line = html.slice(0, match.index + match[0].indexOf('>') + 1).split('\n').length;
    if (src !== null) scripts.push({src, line, id, type});
    else if (JAVASCRIPT_TYPES.has(type) || type === 'module' || worker) {
      scripts.push({code: match[2], line, id, type, worker});
    }
  }
  return scripts;
}

function compile(code, filename, options = {}) {
  if (options.module) {
    // --check parses only. It never executes imports or other source content.
    try { execFileSync(process.execPath, ['--check', '--input-type=module'], {input: code, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']}); }
    catch (error) { throw new SyntaxError(filename + '\n' + String(error.stderr || error.message)); }
    return;
  }
  new vm.Script(options.commonjs ? Module.wrap(code) : code, {
    filename,
    lineOffset: options.lineOffset || 0,
    displayErrors: true,
  });
}

function validateEntries(entries) {
  const files = entries instanceof Map ? entries : new Map(Object.entries(entries));
  const report = {javascriptFiles: 0, inlineScripts: 0, workerScripts: 0, checked: []};
  for (const [filename, bytes] of files) {
    const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes);
    if (/\.(?:js|cjs|mjs)$/i.test(filename)) {
      compile(text, filename, {commonjs: /\.cjs$/i.test(filename), module: /\.mjs$/i.test(filename)});
      report.javascriptFiles++;
      report.checked.push(filename);
    } else if (/\.html$/i.test(filename)) {
      let number = 0;
      for (const script of extractInlineScripts(text)) {
        if (script.src !== undefined) {
          if (!/^(?:https?:|data:|blob:|\/\/)/i.test(script.src)) {
            const relativePage = filename.replace(/^public\//, '');
            const resource = new URL(script.src, 'http://churchkit.local/' + relativePage);
            const scriptFile = 'public' + decodeURIComponent(resource.pathname);
            if (!files.has(scriptFile)) throw new Error(filename + ':' + script.line + ' references a missing local script: ' + script.src);
          }
          continue;
        }
        number++;
        const label = filename + '#' + (script.id || 'inline-' + number);
        compile(script.code, label, {lineOffset: script.line - 1, module: script.type === 'module'});
        if (script.worker) report.workerScripts++;
        else report.inlineScripts++;
        report.checked.push(label);
      }
    }
  }
  return report;
}

function sourceEntries(root) {
  const result = new Map();
  function walk(directory) {
    if (!fs.existsSync(directory)) return;
    for (const item of fs.readdirSync(directory, {withFileTypes:true})) {
      const file = path.join(directory, item.name);
      if (item.isDirectory()) walk(file);
      else if (item.isFile() && /\.(?:html|js|cjs|mjs)$/i.test(item.name)) {
        result.set(path.relative(root, file).split(path.sep).join('/'), fs.readFileSync(file));
      }
    }
  }
  for (const directory of ['public', 'desktop', 'server', 'updater', 'bootstrap', 'scripts']) walk(path.join(root, directory));
  return result;
}

function checkSource(root = path.resolve(__dirname, '..')) {
  return validateEntries(sourceEntries(root));
}

function checkAsar(archive) {
  // This is a build-time tool. electron-builder already uses the same package;
  // the application runtime does not require ASAR tools or any Node dependency.
  const asar = require('@electron/asar');
  const entries = new Map();
  for (const entry of asar.listPackage(archive)) {
    const relative = entry.replace(/^[/\\]/, '').replace(/\\/g, '/');
    if (/^(?:public|desktop|server|updater|bootstrap)\//.test(relative) && /\.(?:html|js|cjs|mjs)$/i.test(relative)) {
      // ASAR lookups require native directory separators on Windows.
      entries.set(relative, asar.extractFile(archive, path.normalize(relative)));
    }
  }
  if (!entries.size) throw new Error('No application scripts found in ' + archive);
  return validateEntries(entries);
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const archiveFlag = args.indexOf('--asar');
    const rootFlag = args.indexOf('--root');
    if (archiveFlag !== -1 && !args[archiveFlag + 1]) throw new Error('--asar needs an archive path.');
    const report = archiveFlag !== -1 ? checkAsar(path.resolve(args[archiveFlag + 1])) : checkSource(rootFlag !== -1 ? path.resolve(args[rootFlag + 1]) : undefined);
    if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
    else console.log('Syntax verified: ' + report.javascriptFiles + ' JavaScript files, ' + report.inlineScripts + ' inline scripts, ' + report.workerScripts + ' embedded workers.');
  } catch (error) {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  }
}

module.exports = {extractInlineScripts, validateEntries, checkSource, checkAsar};

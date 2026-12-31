'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { parentPort } = require('worker_threads');

const context = { window: {} };
context.window.console = console;
vm.createContext(context);
vm.runInContext(
  fs.readFileSync(path.join(__dirname, '..', 'web', 'color', 'hct.js'), 'utf8'),
  context,
  { filename: 'web/color/hct.js' }
);
vm.runInContext(
  fs.readFileSync(path.join(__dirname, '..', 'web', 'color', 'color_spec.js'), 'utf8'),
  context,
  { filename: 'web/color/color_spec.js' }
);
const ColorSpec = context.window.AppColorSpec;

const CACHE_MAX = 32;
const cache = new Map();

function _roles(rgb, scheme, dark) {
  const key = rgb.join(',') + '|' + scheme + '|' + (dark ? 'd' : 'l');
  if (cache.has(key)) {
    const value = cache.get(key);
    cache.delete(key);
    cache.set(key, value);
    return value;
  }
  const roles = ColorSpec.generate(rgb, { variant: scheme, isDark: dark, spec: '2025' });
  cache.set(key, roles);
  while (cache.size > CACHE_MAX) {
    cache.delete(cache.keys().next().value);
  }
  return roles;
}

parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'theme') return;
  try {
    const rgb = Array.isArray(msg.rgb) ? msg.rgb : [0, 0, 0];
    const scheme = msg.scheme || 'tonal_spot';
    const isDark = !!msg.isDark;
    const main = _roles(rgb, scheme, isDark);
    const vd = isDark ? main : _roles(rgb, scheme, true);
    parentPort.postMessage({ id: msg.id, theme: { main: main, vd: vd } });
  } catch (e) {
    parentPort.postMessage({ id: msg.id, error: (e && e.message) || String(e) });
  }
});

parentPort.postMessage({ id: '__ready' });

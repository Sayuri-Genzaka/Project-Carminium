'use strict';
const { parentPort } = require('worker_threads');
const path = require('path');

// AM++ AutoMix 规划（原 web/automix_planner.js 已移除）
const Planner = require(path.join(__dirname, '..', 'automix', 'index.js'));

function _plan(profileA, profileB, options) {
  return Planner.planPair(profileA || null, profileB || null, options || {}) || null;
}

parentPort.on('message', (msg) => {
  if (!msg) return;
  try {
    if (msg.type === 'plan') {
      parentPort.postMessage({
        id: msg.id,
        plan: _plan(msg.profileA, msg.profileB, msg.options),
      });
      return;
    }
    if (msg.type === 'batch') {
      const items = Array.isArray(msg.items) ? msg.items : [];
      const base = msg.options || {};
      const plans = items.map(function (item) {
        try {
          const options = Object.assign({}, base, (item && item.options) || {});
          return _plan(item && item.profileA, item && item.profileB, options);
        } catch (_) {
          return null;
        }
      });
      parentPort.postMessage({ id: msg.id, plans: plans });
    }
  } catch (e) {
    parentPort.postMessage({ id: msg.id, error: (e && e.message) || String(e) });
  }
});

parentPort.postMessage({ id: '__ready' });

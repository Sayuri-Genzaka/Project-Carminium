'use strict';
/*
 * 过渡渲染线程（worker_threads）：在主进程后台跑 web/automix_render.js，
 * 不占用渲染进程主线程，也不影响音频渲染线程。
 * 输入：交叠附近的 A/B 平面双声道区域 + 规划方案；输出：完整过渡缓冲。
 */
const { parentPort } = require('worker_threads');
const path = require('path');

const Render = require(path.join(__dirname, '..', 'web', 'automix_render.js'));

parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'render') return;
  try {
    const res = Render.renderRegions(msg.payload);
    if (!res) {
      parentPort.postMessage({ id: msg.id, result: null });
      return;
    }
    parentPort.postMessage({
      id: msg.id,
      result: {
        left: res.left,
        right: res.right,
        frames: res.frames,
        sampleRate: res.sampleRate,
        overlapFrames: res.overlapFrames,
        tailFrames: res.tailFrames,
        overlapSec: res.overlapSec,
        tailSec: res.tailSec,
        meta: res.meta,
      },
    });
  } catch (e) {
    parentPort.postMessage({ id: msg.id, error: (e && e.message) || String(e) });
  }
});

parentPort.postMessage({ id: '__ready' });

'use strict';
/*
 * 过渡渲染线程（worker_threads）：在主进程后台跑 AM++ AutoMix 的离线渲染
 * （automix/render.js：TimePitch + 滤波/效果/remixfx + Core27StereoDsp + Smart 尾音 + 双 lane 混合），
 * 不占用渲染进程主线程，也不影响音频渲染线程。
 * 输入：规划好的 decision + A/B 两段双声道区域 PCM；输出：整段过渡缓冲。
 */
const { parentPort } = require('worker_threads');
const path = require('path');

const Render = require(path.join(__dirname, '..', 'automix', 'render.js'));

parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'render') return;
  try {
    const res = Render.renderTransition(msg.payload);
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
        meta: res.meta,
      },
    });
  } catch (e) {
    parentPort.postMessage({ id: msg.id, error: (e && e.message) || String(e) });
  }
});

parentPort.postMessage({ id: '__ready' });

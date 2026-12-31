'use strict';

/**
 * 全局快捷键管理器。
 *
 * 绑定值使用渲染层的规范化组合串（如 "Ctrl+Shift+ArrowLeft"、"MediaTrackNext"），
 * 这里转换成 Electron accelerator 后交给 globalShortcut 注册。
 * 每次 apply 会先撤销上一批注册再按新配置重来，避免残留或重复占用；
 * 注册失败（多为被系统/其他应用占用）会写进 status 返回，设置页据此给出提示。
 */

const { globalShortcut } = require('electron');

const MODIFIER_ORDER = ['Control', 'Alt', 'Shift', 'Super'];

const KEY_TO_ACCELERATOR = {
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  Enter: 'Return',
  Escape: 'Esc',
  MediaTrackNext: 'MediaNextTrack',
  MediaTrackPrevious: 'MediaPreviousTrack',
  MediaPlayPause: 'MediaPlayPause',
  MediaStop: 'MediaStop',
  VolumeUp: 'VolumeUp',
  VolumeDown: 'VolumeDown',
  VolumeMute: 'VolumeMute',
  PrintScreen: 'PrintScreen',
};

function splitCombo(combo) {
  if (combo == null) return [];
  return String(combo)
    .split('+')
    .map((s) => s.trim())
    .filter(Boolean);
}

function toElectronAccelerator(combo) {
  const tokens = splitCombo(combo);
  if (!tokens.length) return '';

  const mods = new Set();
  let key = '';
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === 'ctrl' || lower === 'control' || lower === 'commandorcontrol') {
      mods.add('Control');
      continue;
    }
    if (lower === 'alt' || lower === 'option') {
      mods.add('Alt');
      continue;
    }
    if (lower === 'shift') {
      mods.add('Shift');
      continue;
    }
    if (lower === 'meta' || lower === 'super' || lower === 'cmd' || lower === 'command' || lower === 'win') {
      mods.add('Super');
      continue;
    }
    if (!key) key = token;
  }

  if (!key) return '';

  let accelKey = KEY_TO_ACCELERATOR[key] || key;
  if (accelKey.length === 1 && /[a-z]/.test(accelKey)) accelKey = accelKey.toUpperCase();
  const ordered = MODIFIER_ORDER.filter((m) => mods.has(m));
  ordered.push(accelKey);
  return ordered.join('+');
}

class GlobalShortcutManager {
  constructor(onTrigger) {
    this._onTrigger = typeof onTrigger === 'function' ? onTrigger : null;
    this._registered = new Map(); // accelerator -> action
    this._status = {};
    this._enabled = false;
  }

  apply(payload) {
    let cfg = payload;
    if (typeof cfg === 'string') {
      try {
        cfg = JSON.parse(cfg);
      } catch {
        cfg = {};
      }
    }
    cfg = cfg && typeof cfg === 'object' ? cfg : {};

    this._unregisterOwned();
    this._status = {};
    this._enabled = !!cfg.enabled;

    const bindings = cfg.bindings && typeof cfg.bindings === 'object' ? cfg.bindings : {};
    const status = {};

    if (this._enabled) {
      for (const action of Object.keys(bindings)) {
        const combo = bindings[action];
        if (!combo) continue;

        const accelerator = toElectronAccelerator(combo);
        if (!accelerator) {
          status[action] = { ok: false, error: 'invalid' };
          continue;
        }
        if (this._registered.has(accelerator)) {
          status[action] = { ok: false, error: 'duplicate' };
          continue;
        }

        let ok = false;
        try {
          ok = globalShortcut.register(accelerator, () => {
            try {
              if (this._onTrigger) this._onTrigger(action, combo);
            } catch (e) {
              console.warn('[shortcuts] trigger handler failed:', e && e.message ? e.message : e);
            }
          });
        } catch (e) {
          ok = false;
          console.warn('[shortcuts] register failed:', combo, e && e.message ? e.message : e);
        }

        if (ok) {
          this._registered.set(accelerator, action);
          status[action] = { ok: true, accelerator };
        } else {
          status[action] = { ok: false, error: 'unavailable' };
        }
      }
    }

    this._status = status;
    return { enabled: this._enabled, supported: true, status };
  }

  _unregisterOwned() {
    for (const accelerator of this._registered.keys()) {
      try {
        globalShortcut.unregister(accelerator);
      } catch {
        /* 已失效的加速器忽略 */
      }
    }
    this._registered.clear();
  }

  dispose() {
    this._unregisterOwned();
    this._enabled = false;
    this._status = {};
  }

  getStatus() {
    return { enabled: this._enabled, supported: true, status: { ...this._status } };
  }
}

module.exports = { GlobalShortcutManager, toElectronAccelerator };
(function () {
  'use strict';

  // 投屏对话框 + 状态同步。主进程负责 DLNA 发现与控制，这里只做展示与触发。
  // 列表按 M3E List 规范组织：.md-seglist 容器 + .settings-row.md-row-btn 行，
  // 选中态由 .md-seglist > .selected（secondary-container + 选中形状 + check）负责。
  window.App = window.App || {};
  const App = window.App;

  function t(key, params) {
    return (App.i18n && App.i18n.t) ? App.i18n.t(key, params) : key;
  }

  function esc(val) {
    if (App.utils && App.utils.esc) return App.utils.esc(val);
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function parse(json, fallback) {
    if (json && typeof json === 'object') return json;
    try { return JSON.parse(json); } catch (e) { return fallback; }
  }

  function toast(message) {
    if (message && App.utils && App.utils.toast) App.utils.toast(message);
  }

  function invoke(method, ...args) {
    const api = window.__electronAPI;
    if (!api || typeof api.invoke !== 'function') return Promise.resolve(undefined);
    return api.invoke(method, ...args);
  }

  const state = {
    connected: false,
    device: null,
    devices: [],
    scanning: false,
    status: { state: 'idle', positionMs: 0, durationMs: 0 },
  };

  let initialized = false;
  let dialogEl = null;
  let busyId = '';
  let disconnecting = false;
  let scanPromise = null;

  function _errorText(code) {
    switch (code) {
      case 'unavailable': return t('cast.error.unavailable');
      case 'not_found': return t('cast.error.notFound');
      case 'no_network': return t('cast.error.noNetwork');
      case 'not_connected': return t('cast.error.notConnected');
      case 'no_track': return t('cast.error.noTrack');
      case 'service_unavailable': return t('cast.error.unsupported');
      default: return t('cast.error.connectFailed');
    }
  }

  function _syncButton() {
    if (App.nowPlaying && App.nowPlaying.syncSecondaryActions) {
      try { App.nowPlaying.syncSecondaryActions(); } catch (e) { /* ignore */ }
    }
  }

  function _applyState(payload) {
    const p = parse(payload, null);
    if (!p) return;
    if (p.connected !== undefined) state.connected = !!p.connected;
    if (p.device !== undefined) state.device = p.device || null;
    if (Array.isArray(p.devices)) state.devices = p.devices;
    if (p.scanning !== undefined) state.scanning = !!p.scanning;
    if (p.status) state.status = p.status;
    if (!state.connected) disconnecting = false;
    _renderDialog();
    _syncButton();
  }

  function _refreshState() {
    return invoke('cast_get_state').then(function (res) {
      _applyState(parse(res, null));
    }, function () {});
  }

  function _discover() {
    if (scanPromise) return scanPromise;
    state.scanning = true;
    _renderDialog();
    scanPromise = invoke('cast_discover').then(function (res) {
      const r = parse(res, {}) || {};
      if (Array.isArray(r.devices)) state.devices = r.devices;
      state.scanning = false;
      scanPromise = null;
      _renderDialog();
      _syncButton();
    }, function () {
      state.scanning = false;
      scanPromise = null;
      _renderDialog();
    });
    return scanPromise;
  }

  function _connect(deviceId) {
    if (!deviceId || busyId) return;
    busyId = deviceId;
    _renderDialog();
    invoke('cast_connect', deviceId).then(function (res) {
      const r = parse(res, {}) || {};
      busyId = '';
      if (!r.ok) {
        toast(_errorText(r.error));
        if (r.state) _applyState(r.state);
        else _renderDialog();
        return;
      }
      if (r.state) _applyState(r.state);
      else _refreshState();
    }, function () {
      busyId = '';
      _renderDialog();
      toast(_errorText('connect_failed'));
    });
  }

  function _disconnect() {
    if (disconnecting) return;
    disconnecting = true;
    _renderDialog();
    invoke('cast_disconnect').then(function (res) {
      const r = parse(res, {}) || {};
      disconnecting = false;
      if (r.state) _applyState(r.state);
      else _refreshState();
    }, function () {
      disconnecting = false;
      _renderDialog();
    });
  }

  function _hintText() {
    return state.connected ? t('cast.castingHint') : t('cast.idleHint');
  }

  function _deviceRowHtml(d) {
    const id = String(d.id || '');
    const connected = state.connected && state.device && String(state.device.id) === id;
    const busy = busyId === id;
    const disabled = !!busyId || disconnecting || connected;
    let sub = [d.manufacturer, d.model].filter(Boolean).join(' · ');
    if (busy) sub = t('cast.connecting');
    else if (!sub) sub = t('cast.dlnaDevice');

    let trailing = '';
    if (busy) {
      trailing = '<span class="material-symbols-rounded cast-spinner" aria-hidden="true">progress_activity</span>';
    } else if (connected) {
      // M3E List：选中项在行尾用 check 表示，选中底色/形状由 .md-seglist > .selected 提供
      trailing = '<span class="material-symbols-rounded cast-device-check" aria-hidden="true">check</span>';
    }

    return (
      '<button type="button" role="option" aria-selected="' + (connected ? 'true' : 'false') + '"' +
        ' class="settings-row md-row-btn cast-device' + (connected ? ' selected' : '') + (busy ? ' is-busy' : '') + '"' +
        ' data-cast-device="' + esc(id) + '"' +
        (disabled ? ' disabled' : '') + '>' +
        '<span class="settings-row-icon material-symbols-rounded" aria-hidden="true">' +
          (connected ? 'cast_connected' : 'cast') + '</span>' +
        '<span class="settings-row-body">' +
          '<span class="settings-row-label">' + esc(d.name || t('cast.dlnaDevice')) + '</span>' +
          '<span class="settings-row-sub">' + esc(sub) + '</span>' +
        '</span>' +
        (trailing
          ? '<span class="settings-row-trailing">' + trailing + '</span>'
          : '') +
      '</button>'
    );
  }

  function _listHtml() {
    if (state.devices && state.devices.length) {
      return state.devices.map(_deviceRowHtml).join('');
    }
    if (state.scanning) {
      return '<div class="cast-state">' +
        '<span class="material-symbols-rounded cast-spinner" aria-hidden="true">progress_activity</span>' +
        '<span>' + esc(t('cast.scanning')) + '</span>' +
      '</div>';
    }
    return '<div class="cast-state cast-state--empty">' +
      '<span class="material-symbols-rounded" aria-hidden="true">tv_off</span>' +
      '<div>' +
        '<p class="cast-state-title">' + esc(t('cast.noDevices')) + '</p>' +
        '<p class="cast-state-hint">' + esc(t('cast.noDevicesHint')) + '</p>' +
      '</div>' +
    '</div>';
  }

  function _renderDialog() {
    if (!dialogEl) return;
    const hint = dialogEl.querySelector('#cast-hint');
    const list = dialogEl.querySelector('#cast-list');
    const rescan = dialogEl.querySelector('#cast-rescan-btn');
    const disconnect = dialogEl.querySelector('#cast-disconnect-btn');
    const hasDevices = !!(state.devices && state.devices.length);

    if (hint) hint.textContent = _hintText();
    if (disconnect) {
      disconnect.hidden = !state.connected;
      disconnect.disabled = disconnecting || !!busyId;
    }
    if (rescan) {
      rescan.disabled = state.scanning || !!busyId || disconnecting;
      const icon = rescan.querySelector('.material-symbols-rounded');
      if (icon) {
        icon.textContent = 'refresh';
        icon.classList.toggle('cast-spinner', state.scanning);
      }
    }
    if (list) {
      // 空态/搜索中不是列表项：不挂 .md-seglist，避免被当成 M3E 行加底色
      list.classList.toggle('md-seglist', hasDevices);
      list.setAttribute('role', hasDevices ? 'listbox' : 'status');
      list.setAttribute('aria-busy', state.scanning ? 'true' : 'false');
      list.innerHTML = _listHtml();
    }
  }

  function _onDialogClick(e) {
    const target = e.target;
    if (!target || !target.closest) return;
    if (target.closest('#cast-close-btn')) {
      closeDialog();
      return;
    }
    if (target.closest('#cast-rescan-btn')) {
      _discover();
      return;
    }
    if (target.closest('#cast-disconnect-btn')) {
      _disconnect();
      return;
    }
    const devBtn = target.closest('[data-cast-device]');
    if (devBtn && !devBtn.disabled) {
      _connect(devBtn.getAttribute('data-cast-device'));
    }
  }

  function _onDialogKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeDialog();
    }
  }

  function closeDialog() {
    if (!dialogEl) return;
    const el = dialogEl;
    dialogEl = null;
    el.classList.remove('open');
    document.removeEventListener('keydown', _onDialogKey, true);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 180);
  }

  function openDialog() {
    if (dialogEl) return;
    const overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay cast-dialog-overlay';
    overlay.innerHTML =
      '<div class="cmd-dialog cast-dialog" role="dialog" aria-modal="true" aria-labelledby="cast-dialog-title">' +
        '<div class="cmd-dialog-title" id="cast-dialog-title">' + esc(t('cast.title')) + '</div>' +
        '<div class="cmd-dialog-body cast-dialog-body">' +
          '<p class="cast-hint" id="cast-hint"></p>' +
          '<div class="cast-list-head">' +
            '<span class="cast-list-title">' + esc(t('cast.available')) + '</span>' +
          '</div>' +
          '<div class="cast-list" id="cast-list" role="listbox" aria-label="' + esc(t('cast.available')) + '"></div>' +
        '</div>' +
        '<div class="cmd-dialog-actions">' +
          '<button class="cmd-dialog-btn cast-disconnect-action" type="button" id="cast-disconnect-btn" hidden>' +
            esc(t('cast.disconnect')) +
          '</button>' +
          '<button class="cmd-dialog-btn cast-rescan-btn" type="button" id="cast-rescan-btn">' +
            '<span class="material-symbols-rounded" aria-hidden="true">refresh</span>' +
            '<span>' + esc(t('cast.rescan')) + '</span>' +
          '</button>' +
          '<button class="cmd-dialog-btn cmd-dialog-btn--cancel" type="button" id="cast-close-btn">' +
            esc(t('common.close')) +
          '</button>' +
        '</div>' +
      '</div>';
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closeDialog();
    });
    overlay.addEventListener('click', _onDialogClick);
    document.body.appendChild(overlay);
    dialogEl = overlay;
    requestAnimationFrame(function () { overlay.classList.add('open'); });
    document.addEventListener('keydown', _onDialogKey, true);
    _renderDialog();
    _refreshState().then(function () {
      _discover();
      const closeBtn = overlay.querySelector('#cast-close-btn');
      if (closeBtn) closeBtn.focus();
    });
  }

  function init() {
    if (initialized) return;
    initialized = true;
    if (window.__bridge && window.__bridge.on) {
      window.__bridge.on('cast_state', function (payload) { _applyState(parse(payload, null)); });
      window.__bridge.on('cast_devices', function (payload) {
        const p = parse(payload, null);
        if (!p) return;
        if (Array.isArray(p.devices)) state.devices = p.devices;
        if (p.scanning !== undefined) state.scanning = !!p.scanning;
        _renderDialog();
      });
      window.__bridge.on('cast_error', function (payload) {
        const p = parse(payload, {}) || {};
        if (p.code === 'lost') {
          toast(t('cast.error.lost', { name: p.deviceName || '' }));
        } else if (p.code) {
          toast(_errorText(p.code));
        }
      });
    }
    _refreshState();
  }

  App.cast = {
    init: init,
    openDialog: openDialog,
    closeDialog: closeDialog,
    discover: _discover,
    isConnected: function () { return !!state.connected; },
    getDevice: function () { return state.device; },
    getState: function () { return Object.assign({}, state, { devices: state.devices.slice() }); },
  };
})();

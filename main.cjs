'use strict';
const {
  app,
  BrowserWindow,
  session,
  desktopCapturer,
  dialog,
  screen,
  clipboard,
  ipcMain,
  globalShortcut,
  powerMonitor,
  powerSaveBlocker,
  Tray,
  Menu,
  nativeImage,
  shell,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const updater = require('./updates.cjs');
const updateStore = require(path.join(app.getAppPath(), 'updates.cjs')).store;
const appVersion = require('./package.json').version;
let checking = false,
  notifiedVersion = '',
  latestUpdate = null,
  balloonAction = null,
  lastChatNotifyAt = 0,
  lastScreenshotPath = '';
function notifyBalloon(title, content, onClick = null) {
  try {
    if (!tray || tray.isDestroyed() || typeof tray.displayBalloon !== 'function') return;
    const text = String(content || '').trim();
    if (!text) return;
    balloonAction = typeof onClick === 'function' ? onClick : null;
    tray.displayBalloon({
      icon: trayIcon && !trayIcon.isEmpty() ? trayIcon : undefined,
      iconType: trayIcon && !trayIcon.isEmpty() ? 'custom' : 'info',
      title: String(title || 'FlowDesk').slice(0, 64),
      content: text.length > 200 ? text.slice(0, 197) + '…' : text,
      respectQuietTime: true,
    });
  } catch {
    // Ignore OS notification errors.
  }
}
function notifyNewUpdate(info) {
  if (!info?.version || info.version === notifiedVersion) return;
  notifiedVersion = info.version;
  const firstLine =
    String(info.notes || '')
      .split(/\r?\n/)
      .map((s) => s.replace(/^[-•*]\s+/, '').trim())
      .find(Boolean) || 'Нажми, чтобы посмотреть список изменений и обновить.';
  notifyBalloon('Обновление FlowDesk v' + info.version, firstLine, () => {
    showWindow();
    post('openUpdate');
  });
}
async function checkUpdates(manual = false) {
  if (checking) return;
  checking = true;
  const report = (state, version, notes = '', publishedAt = '') =>
    post('update', { state, version, notes, publishedAt, manual });
  try {
    if (!app.isPackaged || process.platform !== 'win32') {
      if (manual) report('dev');
      return;
    }
    if (updateStore.pending) {
      const meta = updateStore.pendingMeta || latestUpdate;
      const info = {
        state: 'ready',
        version: updateStore.pending,
        notes: meta?.notes || '',
        publishedAt: meta?.publishedAt || '',
      };
      latestUpdate = info;
      report('ready', info.version, info.notes, info.publishedAt);
      notifyNewUpdate(info);
      return;
    }
    if (manual) report('checking');
    const result = await updater.fetchRelease(appVersion, undefined, undefined, { force: manual });
    if (result.state === 'unchanged') {
      if (manual) report('current');
      return;
    }
    if (result.state === 'ready') {
      updateStore.stage(result.manifest, result.payload, {
        notes: result.notes,
        publishedAt: result.publishedAt,
      });
      latestUpdate = {
        state: 'ready',
        version: result.manifest.version,
        notes: result.notes || '',
        publishedAt: result.publishedAt || '',
      };
      report('ready', latestUpdate.version, latestUpdate.notes, latestUpdate.publishedAt);
      notifyNewUpdate(latestUpdate);
    } else if (result.state === 'full') {
      latestUpdate = {
        state: 'full',
        version: result.version,
        notes: result.notes || '',
        publishedAt: result.publishedAt || '',
      };
      report('full', latestUpdate.version, latestUpdate.notes, latestUpdate.publishedAt);
      notifyNewUpdate(latestUpdate);
    } else if (manual) {
      report(result.state, result.manifest?.version || result.version);
    }
  } catch (e) {
    if (['EACCES', 'EPERM', 'EROFS', 'ENOSPC'].includes(e.code)) report('disk');
    else if (manual) report(e.updateStep || 'failed');
  } finally {
    checking = false;
  }
}
ipcMain.on('updateCheck', (e) => {
  if (valid(e)) checkUpdates(true);
});
ipcMain.on('updateRestart', (e) => {
  if (!valid(e) || active || !updateStore.pending) return;
  const launcher = process.env.PORTABLE_EXECUTABLE_FILE;
  if (launcher && path.isAbsolute(launcher) && /\.exe$/i.test(launcher))
    app.relaunch({ execPath: launcher, args: [] });
  else app.relaunch();
  app.quit();
});
ipcMain.on('downloadPage', (e) => {
  if (valid(e)) shell.openExternal(updater.releasePage);
});
const os = require('node:os');
const quick = require('./quick.cjs');
const device = require('./device.cjs');
const { Link, privateIP, address, token, roomId, parseInvite } = require('./signal.cjs');
const exchange = require('./exchange.cjs');
const { controller, isAdmin, relaunchAsAdmin } = require('./input.cjs');
const adminMode = isAdmin();
let deviceStore;
function getDevice() {
  if (deviceStore) return deviceStore;
  try {
    if (typeof app.getPath === 'function') {
      deviceStore = device.open(app.getPath('userData'));
      return deviceStore;
    }
  } catch {
    return null;
  }
  return null;
}
function mergeIce(base = []) {
  const custom = getDevice()?.turnIce?.() || [];
  const list = Array.isArray(base) ? base : [];
  return custom.length ? [...custom, ...list] : list;
}
let win,
  tray,
  trayIcon = null,
  minimizeToTray = true,
  active,
  standby = null,
  standbyRetry = null,
  standbyFailures = 0,
  shuttingDown = false,
  keyboard,
  hotkey = false,
  pauseKey = false;
const hostPrefs = {
  control: true,
  audio: false,
  clipboard: false,
  displayId: undefined,
  acceptIncoming: true,
};
const shortcut = 'CommandOrControl+Alt+Shift+F12';
const post = (t, data = {}) => {
  if (win && !win.isDestroyed()) win.webContents.send('event', { t, ...data });
};
function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  win.focus();
  updateTray();
}
function hideToTray() {
  if (!win || win.isDestroyed() || !tray) return;
  win.hide();
  updateTray();
}
function updateTray() {
  if (!tray || !Menu || !win || win.isDestroyed()) return;
  tray.setToolTip(win.getTitle() || 'FlowDesk');
  const items = [
    {
      label: win.isVisible() ? 'Свернуть в трей' : 'Открыть FlowDesk',
      click: () => (win.isVisible() ? hideToTray() : showWindow()),
    },
    { type: 'separator' },
  ];
  if (active?.role === 'host' && active.allowed && active.live) {
    items.push({
      label: active.paused ? 'Продолжить показ' : 'Приостановить показ',
      click: () => pause(),
    });
  }
  if (active) {
    items.push({ label: 'Завершить сеанс', click: () => stop() });
    items.push({ type: 'separator' });
  }
  items.push({
    label: 'Сворачивать в трей',
    type: 'checkbox',
    checked: minimizeToTray,
    click: (item) => {
      minimizeToTray = item.checked;
      post('trayMode', { enabled: minimizeToTray });
      updateTray();
    },
  });
  if (!adminMode && process.platform === 'win32') {
    items.push({
      label: 'Перезапустить от администратора',
      click: () => void triggerAdminRelaunch(),
    });
  }
  items.push({ type: 'separator' });
  items.push({
    label: 'Выход',
    click: () => {
      shuttingDown = true;
      stopStandby();
      stop();
      tray?.destroy();
      tray = null;
      app.quit();
    },
  });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}
function setTitle(title) {
  if (win && !win.isDestroyed()) {
    win.setTitle(title);
    updateTray();
  }
}
function displaysList() {
  if (!screen?.getAllDisplays) return [];
  const primaryId = screen.getPrimaryDisplay().id;
  const list = screen.getAllDisplays();
  return list.map((d, i) => {
    const px = Math.round(d.size.width * d.scaleFactor) + ' × ' + Math.round(d.size.height * d.scaleFactor);
    const label = d.label || 'Монитор ' + (i + 1);
    return {
      id: d.id,
      primary: d.id === primaryId,
      name: label + (d.id === primaryId ? ' (основной)' : ''),
      size: px,
    };
  });
}
function computeInputRegion(displayId) {
  if (!screen?.getAllDisplays) return null;
  const primary = screen.getPrimaryDisplay();
  const list = screen.getAllDisplays();
  const target = list.find((d) => d.id === displayId) || primary;
  if (target.id === primary.id) return null;
  const toRect = (d) => {
    if (typeof screen.dipToScreenRect === 'function') {
      try {
        return screen.dipToScreenRect(null, d.bounds);
      } catch {
        // Fallback below.
      }
    }
    return {
      x: Math.round(d.bounds.x * d.scaleFactor),
      y: Math.round(d.bounds.y * d.scaleFactor),
      width: Math.round(d.bounds.width * d.scaleFactor),
      height: Math.round(d.bounds.height * d.scaleFactor),
    };
  };
  const rects = list.map((d) => ({ id: d.id, r: toRect(d) }));
  const t = rects.find((e) => e.id === target.id)?.r;
  if (!t) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const { r } of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  const totalW = maxX - minX;
  const totalH = maxY - minY;
  if (totalW <= 0 || totalH <= 0) return null;
  return {
    x: (t.x - minX) / totalW,
    y: (t.y - minY) / totalH,
    width: t.width / totalW,
    height: t.height / totalH,
  };
}
function applySessionDisplay(s, displayId) {
  if (!screen?.getAllDisplays) return undefined;
  const list = screen.getAllDisplays();
  const chosen = list.find((d) => d.id === Number(displayId)) || screen.getPrimaryDisplay();
  s.displayId = chosen.id;
  s.primary = screen.getPrimaryDisplay().id;
  keyboard?.setRegion?.(computeInputRegion(s.displayId));
  return s.displayId;
}
function stopClipWatch(s) {
  if (s?.clipTimer) {
    clearInterval(s.clipTimer);
    s.clipTimer = null;
  }
}
function syncClipWatch(s) {
  stopClipWatch(s);
  if (!s || active !== s || !s.live || s.paused || !s.clipboard) return;
  try {
    const initial = clipboard.readText();
    if (typeof initial === 'string') s.lastClip = initial;
    else Promise.resolve(initial).then((t) => { if (active === s && typeof t === 'string') s.lastClip = t; }).catch(() => {});
  } catch {
    s.lastClip = '';
  }
  if (typeof setInterval !== 'function') return;
  s.clipTimer = setInterval(async () => {
    if (active !== s || !s.live || s.paused || !s.clipboard) return;
    try {
      const text = await clipboard.readText();
      if (
        typeof text !== 'string' ||
        !text.length ||
        text.length > 16000 ||
        text === s.lastClip ||
        (s.invite && text === s.invite)
      )
        return;
      s.lastClip = text;
      post('clipOut', { text });
    } catch {
      // Clipboard may be locked transiently by another app.
    }
  }, 900);
}
async function triggerAdminRelaunch() {
  if (adminMode || process.platform !== 'win32') return { ok: false };
  shuttingDown = true;
  stopStandby();
  stop();
  const launcher = process.env.PORTABLE_EXECUTABLE_FILE;
  const target =
    launcher && path.isAbsolute(launcher) && /\.exe$/i.test(launcher) ? launcher : process.execPath;
  const params = target === process.execPath && !app.isPackaged ? JSON.stringify(app.getAppPath()) : '';
  try {
    app.releaseSingleInstanceLock?.();
  } catch {
    // Ignore if lock was never acquired.
  }
  const launched = relaunchAsAdmin(target, params, path.dirname(target));
  if (launched) {
    tray?.destroy();
    tray = null;
    app.exit(0);
    return { ok: true };
  }
  shuttingDown = false;
  try {
    app.requestSingleInstanceLock?.();
  } catch {
    // Best-effort re-acquire after UAC cancellation.
  }
  if (!active && hostPrefs.acceptIncoming) startStandby();
  return { ok: false, canceled: true };
}
function addresses() {
  return adapters().map((entry) => entry.ip);
}
function adapters() {
  try {
    const choices = new Map();
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const { address: ip, internal } of list || []) {
        if (internal || !privateIP(ip) || choices.has(ip)) continue;
        const virtual =
          /vpn|virtual|vethernet|wsl|docker|tailscale|wireguard|vmware|zerotier|tunnel|wintun|radmin|hamachi|amnezia|amneziawg|awg|vbox|virtualbox|hyper-v|clash|mihomo|sing-box|singbox|nekoray|nekobox|outline|tap-windows|nordlynx|proton|happ|xray|v2ray|hiddify/i.test(
            name,
          );
        const rank = ip.startsWith('169.254.') ? 3 : virtual || ip.startsWith('100.') ? 2 : 1;
        choices.set(ip, { ip, name, rank });
      }
    }
    return [...choices.values()].sort((a, b) => a.rank - b.rank);
  } catch {
    return process.platform === 'linux' ? [{ ip: '127.0.0.1', name: 'Loopback' }] : [];
  }
}
async function uncopy(s) {
  if (!s.invite) return;
  const stamp = s.copyStamp;
  try {
    const current = await clipboard.readText();
    if (stamp === s.copyStamp && current === s.invite) await clipboard.clear();
  } catch {
    // The clipboard can be locked by another process during shutdown.
  }
}
function pause() {
  const s = active;
  if (s?.role !== 'host' || !s.allowed || !s.live) return;
  s.paused = !s.paused;
  if (s.paused) {
    void cancelFile(s);
    stopClipWatch(s);
  } else syncClipWatch(s);
  keyboard?.release();
  post('privacy', { paused: s.paused });
  setTitle(
    s.paused
      ? 'FlowDesk • Показ на паузе'
      : 'FlowDesk • ' + (s.control ? 'Удалённое управление' : 'Показ экрана'),
  );
}
function reset(s) {
  void cancelFile(s);
  stopClipWatch(s);
  s.paused = false;
  s.uipiBlocked = false;
  s.uipiCheckedAt = 0;
  clearTimeout(s.dialTimer);
  clearTimeout(s.directTimer);
  s.prompt?.abort();
  s.prompt = null;
  clearTimeout(s.deadline);
  clearTimeout(s.grace);
  clearTimeout(s.copyTimer);
  s.grace = null;
  s.bound = false;
  s.allowed = false;
  s.live = false;
  s.pending = null;
  s.resume = null;
  keyboard?.release();
  keyboard?.setRegion?.(null);
  if (s.block !== undefined) {
    powerSaveBlocker.stop(s.block);
    s.block = undefined;
  }
  uncopy(s);
}
function stop(reason = '', notify = true) {
  const s = active;
  if (!s) return;
  active = null;
  if (notify) s.link?.send({ t: 'bye' });
  reset(s);
  s.link?.close();
  s.local?.close(180);
  if (win && !win.isDestroyed()) {
    win.setFullScreen(false);
    setTitle('FlowDesk');
    post('end', { reason });
    if (!shuttingDown) {
      if (hostPrefs.acceptIncoming) startStandby();
      else post('standby', { state: 'off' });
    }
  }
}
function peerEnded(s) {
  if (active !== s) return;
  if (s.role === 'host' && s.own) {
    reset(s);
    setTitle('FlowDesk • Личный доступ включён');
    post('waiting', { own: true });
  } else stop('Сеанс завершён', false);
}
function grace(s) {
  if (s.grace || (!s.allowed && s.role !== 'view')) return;
  s.grace = setTimeout(() => {
    if (active === s && !s.live) {
      if (s.role === 'view') stop('Связь потеряна. Попробуй подключиться заново');
      else peerEnded(s);
    }
  }, 45000);
}
async function confirmAccess(s, code, peer = null) {
  if (!win?.isVisible?.() || !win?.isFocused?.()) {
    notifyBalloon(
      'Входящий запрос FlowDesk',
      (peer?.name ? peer.name + ' · ' : '') + 'Номер ' + code + '. Нажми, чтобы ответить.',
      () => showWindow(),
    );
  }
  showWindow();
  win.flashFrame(true);
  const prompt = new AbortController();
  s.prompt?.abort();
  s.prompt = prompt;
  try {
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      title: 'FlowDesk',
      message: 'Разрешить подключение?',
      detail:
        (peer ? 'Устройство: ' + peer.name + '\n' : '') +
        'Сверь номер с собеседником — ' +
        code +
        '.\nОн получит ' +
        (s.control ? 'доступ к экрану, мыши и клавиатуре.' : 'только просмотр экрана.') +
        '\nПри несовпадении номера отклони запрос.',
      buttons: peer
        ? ['Отклонить', 'Разрешить один раз', 'Запомнить и разрешить']
        : ['Отклонить', 'Разрешить'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal: prompt.signal,
    });
    if (prompt !== s.prompt) return 'deny';
    s.prompt = null;
    if (peer && response === 2) return 'trust';
    return response === 1 ? 'allow' : 'deny';
  } finally {
    if (win && !win.isDestroyed()) win.flashFrame(false);
  }
}
function directStart(s, o) {
  s.manual = true;
  const params = {
    control: s.control,
    ice: mergeIce([
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.cloudflare.com:443' },
    ]),
  };
  if (s.role === 'host') {
    s.id = exchange.newId();
    setTitle('FlowDesk • Подготовка приглашения');
  } else {
    s.offer = o.invite.trim();
    const offer = exchange.unpack('offer', s.offer);
    s.id = offer.id;
    s.control = offer.control;
    params.control = offer.control;
    params.sdp = offer.sdp;
  }
  s.deadline = setTimeout(() => {
    if (active === s && !s.live) stop('Срок кода истёк. Создай новое приглашение.');
  }, 180000);
  post('manual', { ...params, id: s.id, expires: Date.now() + 180000 });
}
async function acceptDirect(s, code) {
  if (!s?.manual || s.role !== 'host' || s.allowed || s.pending || !s.invite) return;
  try {
    const reply = exchange.unpack('answer', code);
    if (reply.id !== s.id || reply.control !== s.control)
      throw Error('Ответ относится к другому приглашению.');
    s.pending = true;
    const decision = await confirmAccess(s, exchange.number(s.invite, code));
    if (active !== s) return;
    s.pending = false;
    if (decision === 'deny') {
      stop('Запрос отклонён');
      return;
    }
    uncopy(s);
    s.allowed = true;
    s.block = powerSaveBlocker.start('prevent-app-suspension');
    setTitle('FlowDesk • ' + (s.control ? 'Удалённое управление' : 'Показ экрана'));
    clearTimeout(s.deadline);
    const offer = exchange.unpack('offer', s.invite);
    s.directPhase = 'route';
    post('directAnswer', { sdp: reply.sdp });
    s.directTimer = setTimeout(() => {
      if (active === s && !s.live) stop(exchange.failure(offer.sdp, reply.sdp, s.directPhase));
    }, 35000);
  } catch (e) {
    if (s === active) {
      s.pending = false;
      return e.message;
    }
  }
}
async function request(s, msg) {
  if (s.pending || !/^[a-f0-9]{32}$/.test(msg.resume)) return;
  if (s.resume && s.resume !== msg.resume) {
    s.link.send({ t: 'deny' });
    return;
  }
  if (s.allowed && s.live && !msg.restart) {
    s.bound = true;
    s.link.send({ t: 'synced' });
    post('restored');
    return;
  }
  const pending = (s.pending = Symbol());
  const epoch = s.epoch;
  const store = getDevice();
  const verified =
    s.quick && s.link?.check ? store?.verifyProof(msg, s.secret, s.link.check) || { valid: false } : null;
  const trusted = verified?.valid ? store?.isTrusted(verified.key) : null;
  if (!s.allowed && !s.own && !trusted) {
    const decision = await confirmAccess(
      s,
      s.quick ? s.link.check : msg.resume.slice(0, 6).toUpperCase(),
      verified?.valid ? verified : null,
    );
    if (active !== s || s.pending !== pending) return;
    if (epoch !== s.epoch) {
      s.pending = null;
      return;
    }
    if (decision === 'deny') {
      s.link.send({ t: 'deny' });
      stop('Запрос отклонён', false);
      return;
    }
    if (decision === 'trust' && verified?.valid && store) {
      post('device', store.trustPeer(verified.key, verified.name));
    }
  } else if (trusted && (!win?.isVisible?.() || !win?.isFocused?.())) {
    notifyBalloon(
      'FlowDesk · Подключился доверенный ПК',
      (verified?.name || trusted.name || 'Устройство') +
        (s.control ? ' (с управлением)' : ' (просмотр)'),
      () => showWindow(),
    );
  }
  s.pending = null;
  clearTimeout(s.deadline);
  uncopy(s);
  keyboard?.release();
  if (s.quick) s.link.pinned = s.link.remoteKey;
  s.resume = msg.resume;
  s.bound = true;
  s.allowed = true;
  s.live = false;
  void cancelFile(s);
  if (s.block === undefined) s.block = powerSaveBlocker.start('prevent-app-suspension');
  grace(s);
  setTitle('FlowDesk • ' + (s.control ? 'Удалённое управление' : 'Показ экрана'));
  post('capture', {
    ice: mergeIce(s.ice),
    control: s.control,
    mode: msg.mode,
    relay: msg.relay === true,
    signalOnly: s.quick && !s.link?.local && !s.link?.relay,
    paused: !!s.paused,
    audio: !!s.audio,
    clipboard: !!s.clipboard,
    displayId: s.displayId,
    displays: displaysList(),
    deviceName: store?.info().name || os.hostname(),
  });
}
function bindLinkEvents(s, link, target) {
  link.on('ready', () => {
    if (active !== s) return;
    clearTimeout(s.dialTimer);
    if (s.role === 'host' && !s.allowed) {
      if (s.fromStandby) {
        stop('', false);
        return;
      }
      post('waiting', {
        own: s.own,
        permanent: s.permanent,
        expires: s.expires,
        code: s.quick ? s.secret : null,
      });
    } else if (!s.live)
      post('status', {
        text: target ? 'Связь установлена. Сверяю приглашение…' : 'Сервер доступен, жду второй ПК…',
      });
  });
  link.on('state', (text) => {
    if (active !== s) return;
    s.prompt?.abort();
    s.prompt = null;
    s.bound = false;
    s.epoch++;
    s.pending = null;
    if (target && s.role === 'host' && !addresses().includes(new URL(s.url).hostname))
      return stop('L03 · Адрес ПК изменился. Обнови список и создай новое приглашение.');
    const detail =
      target && s.role === 'view'
        ? target +
          (text.startsWith('L01')
            ? ' · Проверь, открыто ли приглашение на первом ПК.'
            : ' · Проверь сеть. В общем Wi-Fi связь между устройствами может быть ограничена.')
        : '';
    s.dialError =
      text.replace(/\. (Повторяю|Повторяю подключение)…$/, '.') +
      (target ? ' Проверь адрес и приглашение.' : '');
    post('status', { text, detail });
  });
  link.on('fatal', (text) => {
    if (active === s) stop(text, false);
  });
  link.on('left', () => {
    if (active !== s) return;
    s.epoch++;
    s.prompt?.abort();
    s.prompt = null;
    s.bound = false;
    s.pending = null;
    if (s.role === 'host' && !s.allowed) {
      if (s.fromStandby) {
        stop('Собеседник отменил подключение', false);
        return;
      }
      return post('waiting', {
        own: s.own,
        permanent: s.permanent,
        expires: s.expires,
        code: s.quick ? s.secret : null,
      });
    }
    post('status', { text: 'Жду повторного подключения…' });
  });
  link.on('pair', (ice) => {
    if (active !== s) return;
    s.epoch++;
    s.pending = null;
    s.bound = false;
    s.ice = ice;
    if (s.role === 'view') {
      if (s.quick) link.pinned = link.remoteKey;
      const proof = s.quick && !target ? getDevice()?.signProof(s.secret, link.check) : null;
      post('paired', {
        ice: mergeIce(ice),
        check: s.quick ? link.check : null,
        signalOnly: s.quick && !target && !link.relay,
        proof,
      });
    }
  });
  link.on('data', (msg) => {
    if (active !== s) return;
    if (msg.t === 'bye' && (s.role === 'view' || s.bound || (!s.allowed && !s.own)))
      return peerEnded(s);
    if (s.role === 'host' && msg.t === 'request')
      return void request(s, msg).catch(() => stop('Не удалось подтвердить доступ'));
    if (s.role === 'view' && msg.t === 'deny') return stop('Подключение отклонено', false);
    if (s.role === 'host' && (!s.allowed || !s.bound)) return;
    if (s.quick && !target && !link.relay && ['backup', 'chunk', 'ack', 'action'].includes(msg.t))
      return;
    if (['offer', 'answer', 'ice', 'synced', 'backup', 'chunk', 'ack', 'action'].includes(msg.t))
      post('signal', { msg });
  });
}
function quickEndpoint() {
  return getDevice()?.info()?.idServer || quick.endpoint;
}
function stopStandby() {
  clearTimeout(standbyRetry);
  standbyRetry = null;
  if (!standby) return;
  const st = standby;
  standby = null;
  st.link?.removeAllListeners();
  st.link?.close();
}
function startStandby() {
  clearTimeout(standbyRetry);
  standbyRetry = null;
  if (shuttingDown || active || !hostPrefs.acceptIncoming || !win || win.isDestroyed()) {
    if (!active && !hostPrefs.acceptIncoming) post('standby', { state: 'off' });
    return;
  }
  const info = getDevice()?.info();
  if (!info?.id) return;
  if (standby && standby.secret === info.id && standby.url === quickEndpoint()) {
    post('standby', { state: standby.online ? 'online' : 'connecting' });
    return;
  }
  stopStandby();
  const st = (standby = {
    role: 'host',
    quick: true,
    permanent: true,
    standby: true,
    online: false,
    epoch: 0,
    url: quickEndpoint(),
    secret: info.id,
    invite: info.id,
  });
  const link = (st.link = new Link({
    role: 'host',
    quick: true,
    url: st.url,
    secret: st.secret,
  }));
  post('standby', { state: 'connecting' });
  link.on('ready', () => {
    if (standby !== st) return;
    st.online = true;
    standbyFailures = 0;
    post('standby', { state: 'online' });
  });
  link.on('state', () => {
    if (standby !== st) return;
    st.online = false;
    post('standby', { state: 'connecting' });
  });
  link.on('fatal', () => {
    if (standby !== st) return;
    stopStandby();
    if (!shuttingDown && !active && hostPrefs.acceptIncoming) {
      post('standby', { state: 'connecting' });
      const delay = Math.min(30000, 5000 * 2 ** Math.min(3, standbyFailures++));
      standbyRetry = setTimeout(() => {
        standbyRetry = null;
        startStandby();
      }, delay);
    } else {
      post('standby', { state: 'off' });
    }
  });
  link.on('pair', (ice) => {
    if (standby !== st) return;
    st.ice = ice;
  });
  link.on('left', () => {
    if (standby !== st) return;
    st.ice = [];
  });
  link.on('data', (msg) => {
    if (standby !== st || msg.t !== 'request') return;
    if (active) {
      link.send({ t: 'deny' });
      return;
    }
    standby = null;
    st.standby = false;
    st.fromStandby = true;
    active = st;
    st.control = hostPrefs.control === true;
    st.audio = hostPrefs.audio === true && process.platform === 'win32';
    st.clipboard = hostPrefs.clipboard === true;
    if (st.control && !keyboard) {
      try {
        keyboard = controller();
      } catch {
        st.control = false;
      }
    }
    applySessionDisplay(st, hostPrefs.displayId);
    link.removeAllListeners();
    bindLinkEvents(st, link, '');
    post('incoming', {
      control: st.control,
      audio: st.audio,
      clipboard: st.clipboard,
      displayId: st.displayId,
      signalOnly: !link.relay,
    });
    void request(st, msg).catch(() => stop('Не удалось подтвердить доступ'));
  });
  link.connect();
}
function attach(s) {
  const link = (s.link = new Link({
    role: s.role,
    quick: s.quick,
    key: s.key,
    secret: s.secret,
    url: s.url,
  }));
  const target = link.local ? new URL(s.url).host : '';
  if (s.quick && !target) {
    post('status', {
      text: s.role === 'host' ? 'Создаю ID…' : 'Ищу компьютер…',
      detail: 'Подключение через FlowDesk ID',
    });
    s.dialTimer = setTimeout(() => {
      if (active === s && !link.established)
        stop('Сервис ID недоступен. Выбери локальную сеть или подключение по двум кодам.');
    }, 30000);
  }
  if (target && s.role === 'view') {
    post('status', { text: 'Подключаюсь к компьютеру…', detail: target });
    s.dialTimer = setTimeout(() => {
      if (active === s && !link.established)
        stop(s.dialError || 'L02 · ПК не отвечает. Проверь адрес и доступность сети.');
    }, 22000);
  }
  bindLinkEvents(s, link, target);
  link.connect();
}
async function start(o) {
  if (active) return 'Сначала отключи текущий сеанс';
  stopStandby();
  const s = (active = { role: o.role, epoch: 0 });
  try {
    if (o.role === 'host') {
      s.quick = o.network === 'id' || o.network === 'localId';
      s.own = !s.quick && !o.manual && o.own === true;
      s.control = o.control === true;
      s.audio = o.audio === true && process.platform === 'win32' && !o.manual;
      s.clipboard = o.clipboard === true;
      if (s.control && !keyboard) {
        try {
          keyboard = controller();
        } catch {
          throw Error('Модуль ввода недоступен. Скачай свежий FlowDesk.exe или отключи управление.');
        }
      }
      applySessionDisplay(s, o.displayId);
      if (o.manual) return directStart(s, o);
      if (s.own) {
        const { response } = await dialog.showMessageBox(win, {
          type: 'warning',
          title: 'Личный доступ',
          message: 'Разрешать вход без подтверждения?',
          detail:
            'Любой, у кого есть приглашение, сможет ' +
            (s.control ? 'управлять этим ПК' : 'видеть экран') +
            ' до отключения доступа. Используй этот режим только на своём компьютере. Блокировка Windows завершит доступ.',
          buttons: ['Отмена', 'Включить'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (active !== s) return;
        if (response !== 1) {
          stop('', false);
          return;
        }
      }
      s.secret = token();
      if (o.network === 'id') {
        s.url = quickEndpoint();
        s.permanent = o.ephemeral !== true;
        const store = s.permanent ? getDevice() : null;
        s.secret = store ? store.info().id : quick.internetId();
      } else if (o.internet) {
        s.url = address(o.url.trim());
        if (!s.url.startsWith('wss://') || o.key.length < 24)
          throw Error('Нужны wss://адрес и ключ сервера длиной от 24 символов');
        s.key = o.key;
      } else {
        if (!addresses().includes(o.ip)) throw Error('Выбери IPv4 своей локальной сети');
        if (s.quick) s.secret = quick.localId(o.ip);
        s.url = 'ws://' + o.ip + ':49371';
        s.key = token();
        const local = await require('./server/broker.cjs').broker({
          host: o.ip,
          port: 49371,
          admin: s.key,
          onlyRoom: roomId(s.secret),
        });
        if (active !== s) {
          local.close();
          return;
        }
        s.local = local;
      }
      s.invite = s.quick ? s.secret : 'FD1|' + s.url + '|' + s.secret;
      if (!s.own && !s.permanent) {
        s.expires = Date.now() + 600000;
        s.deadline = setTimeout(() => {
          if (active === s) stop('Срок приглашения истёк');
        }, 600000);
      }

      setTitle(s.own ? 'FlowDesk • Личный доступ включён' : 'FlowDesk • Ожидание');
    } else if (o.role === 'view') {
      if (o.invite.startsWith('FD2.')) return directStart(s, o);
      Object.assign(s, /^[0-9 -]+$/.test(o.invite) ? quick.parseId(o.invite) : parseInvite(o.invite));
      if (s.quick && s.url === quick.endpoint) s.url = quickEndpoint();
      s.deadline = setTimeout(() => {
        if (active === s && !s.live) stop('Нет соединения. Проверь приглашение и сеть');
      }, 90000);
    } else throw Error('Неверная роль');
    attach(s);
  } catch (e) {
    if (active !== s) return;
    stop(
      e.code === 'ERR_INVALID_URL'
        ? 'Проверь адрес сервера в приглашении.'
        : e.code === 'EADDRINUSE'
          ? 'Порт 49371 занят, закрой вторую копию программы'
          : e.message,
      false,
    );
  }
}
function valid(e) {
  return win && !win.isDestroyed() && e.senderFrame === win.webContents.mainFrame;
}
function displaySize() {
  const { size, scaleFactor } = screen.getPrimaryDisplay();
  return Math.round(size.width * scaleFactor) + ' × ' + Math.round(size.height * scaleFactor);
}
function portableExePath() {
  if (process.platform !== 'win32') return '';
  const launcher = process.env.PORTABLE_EXECUTABLE_FILE;
  try {
    if (launcher && path.isAbsolute(launcher) && /\.exe$/i.test(launcher) && fs.existsSync(launcher))
      return launcher;
  } catch {
    return '';
  }
  return '';
}
function getAutostart() {
  const exe = portableExePath();
  if (!app.isPackaged || !exe || typeof app.getLoginItemSettings !== 'function')
    return { supported: false, enabled: false };
  try {
    const res = app.getLoginItemSettings({ path: exe, args: ['--tray'] });
    return { supported: true, enabled: !!res.openAtLogin };
  } catch {
    return { supported: false, enabled: false };
  }
}
ipcMain.handle(
  'init',
  (e) =>
    valid(e) && {
      ips: adapters(),
      hotkey,
      pauseKey,
      appVersion,
      display: displaySize(),
      displays: displaysList(),
      isAdmin: adminMode,
      canElevate: process.platform === 'win32' && !adminMode,
      device: getDevice()?.info() || null,
      autostart: getAutostart(),
      minimizeToTray,
    },
);
ipcMain.handle('setAutostart', (e, enabled) => {
  if (!valid(e)) return getAutostart();
  const exe = portableExePath();
  if (!app.isPackaged || !exe || typeof app.setLoginItemSettings !== 'function')
    return { supported: false, enabled: false };
  try {
    app.setLoginItemSettings({ openAtLogin: !!enabled, path: exe, args: ['--tray'] });
  } catch {
    // Ignore restricted policy errors.
  }
  return getAutostart();
});
ipcMain.handle('relaunchAdmin', (e) => (valid(e) ? triggerAdminRelaunch() : { ok: false }));
ipcMain.handle('setDisplay', (e, displayId) => {
  if (!valid(e) || active?.role !== 'host' || !active.allowed || active.paused) return null;
  const activeId = applySessionDisplay(active, displayId);
  return { activeId, displays: displaysList() };
});
ipcMain.handle('setPermissions', (e, perms) => {
  const s = active;
  if (!valid(e) || s?.role !== 'host' || !s.allowed || !perms || typeof perms !== 'object')
    return null;
  if (typeof perms.control === 'boolean') {
    if (perms.control && !keyboard) {
      try {
        keyboard = controller();
      } catch {
        return {
          error: 'Модуль ввода недоступен.',
          control: s.control,
          clipboard: s.clipboard,
        };
      }
    }
    if (!perms.control && s.control) keyboard?.release();
    s.control = perms.control;
    if (!s.paused) {
      setTitle('FlowDesk • ' + (s.control ? 'Удалённое управление' : 'Показ экрана'));
    }
  }
  if (typeof perms.clipboard === 'boolean') {
    s.clipboard = perms.clipboard;
    syncClipWatch(s);
  }
  return { control: s.control, clipboard: s.clipboard };
});
ipcMain.on('paused', (e, value) => {
  if (!valid(e) || active?.role !== 'view') return;
  active.paused = value === true;
  if (active.paused) stopClipWatch(active);
  else syncClipWatch(active);
});
ipcMain.handle('saveScreenshot', async (e, dataUrl) => {
  if (!valid(e) || active?.role !== 'view' || !active.live) return { ok: false };
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,'))
    return { ok: false, error: 'Неверный формат изображения' };
  const b64 = dataUrl.slice('data:image/png;base64,'.length);
  if (!b64 || b64.length > 24 * 1024 * 1024) return { ok: false, error: 'Скриншот слишком большой' };
  const buf = Buffer.from(b64, 'base64');
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 16 || buf.length > 16 * 1024 * 1024 || !buf.subarray(0, 8).equals(pngSig))
    return { ok: false, error: 'Неверный PNG-файл' };
  try {
    const dir = path.join(app.getPath('pictures'), 'FlowDesk');
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp =
      now.getFullYear() +
      '-' +
      pad(now.getMonth() + 1) +
      '-' +
      pad(now.getDate()) +
      '_' +
      pad(now.getHours()) +
      '-' +
      pad(now.getMinutes()) +
      '-' +
      pad(now.getSeconds());
    let filePath = path.join(dir, 'FlowDesk-' + stamp + '.png');
    for (let i = 1; fs.existsSync(filePath) && i < 100; i++) {
      filePath = path.join(dir, 'FlowDesk-' + stamp + '-' + i + '.png');
    }
    fs.writeFileSync(filePath, buf);
    lastScreenshotPath = filePath;
    return { ok: true, name: path.basename(filePath) };
  } catch {
    return { ok: false, error: 'Не удалось сохранить скриншот' };
  }
});
ipcMain.on('revealScreenshot', (e) => {
  if (!valid(e) || !lastScreenshotPath) return;
  try {
    if (fs.existsSync(lastScreenshotPath)) shell.showItemInFolder(lastScreenshotPath);
  } catch {
    // Ignore shell reveal errors.
  }
});
ipcMain.on('notifyChat', (e, text) => {
  if (!valid(e) || !active?.live || typeof text !== 'string') return;
  if (win?.isVisible?.() && win?.isFocused?.()) return;
  if (Date.now() - lastChatNotifyAt < 4000) return;
  lastChatNotifyAt = Date.now();
  notifyBalloon('FlowDesk · Сообщение в чате', text.slice(0, 140), () => {
    showWindow();
    post('openChat');
  });
});
ipcMain.on('setClipboard', (e, enabled) => {
  if (valid(e) && active) {
    active.clipboard = !!enabled;
    syncClipWatch(active);
  }
});
ipcMain.on('clipIn', (e, text) => {
  if (
    !valid(e) ||
    !active?.live ||
    active.paused ||
    !active.clipboard ||
    typeof text !== 'string' ||
    !text.length ||
    text.length > 16000
  )
    return;
  active.lastClip = text;
  try {
    clipboard.writeText(text);
  } catch {
    // Ignore locked clipboard.
  }
});
ipcMain.handle('copyDeviceId', async (e) => {
  if (!valid(e)) return false;
  const info = getDevice()?.info();
  if (!info?.id) return false;
  try {
    await clipboard.writeText(info.id.replace(/(\d{3})(?=\d)/g, '$1 '));
    return true;
  } catch {
    return false;
  }
});
ipcMain.on('hostPrefs', (e, prefs) => {
  if (!valid(e) || !prefs || typeof prefs !== 'object') return;
  if (typeof prefs.control === 'boolean') hostPrefs.control = prefs.control;
  if (typeof prefs.audio === 'boolean') hostPrefs.audio = prefs.audio;
  if (typeof prefs.clipboard === 'boolean') hostPrefs.clipboard = prefs.clipboard;
  if (prefs.displayId === undefined || Number.isFinite(Number(prefs.displayId))) {
    hostPrefs.displayId = prefs.displayId === undefined ? undefined : Number(prefs.displayId);
  }
  if (typeof prefs.acceptIncoming === 'boolean') hostPrefs.acceptIncoming = prefs.acceptIncoming;
  if (!active) {
    if (hostPrefs.acceptIncoming) startStandby();
    else {
      stopStandby();
      post('standby', { state: 'off' });
    }
  }
});
ipcMain.handle('deviceRegenerate', (e) => {
  if (!valid(e)) return null;
  if (active) return { error: 'Сначала заверши текущий сеанс' };
  const store = getDevice();
  if (!store) return null;
  const info = store.regenerateId();
  if (hostPrefs.acceptIncoming) {
    stopStandby();
    startStandby();
  }
  return { device: info };
});
ipcMain.handle('deviceRename', (e, name) => {
  if (!valid(e)) return null;
  const store = getDevice();
  return store ? { device: store.setName(name) } : null;
});
ipcMain.handle('contactSave', (e, entry) => {
  if (!valid(e)) return null;
  const store = getDevice();
  return store ? { device: store.saveContact(entry) } : null;
});
ipcMain.handle('contactDelete', (e, id) => {
  if (!valid(e)) return null;
  const store = getDevice();
  return store ? { device: store.removeContact(id) } : null;
});
ipcMain.handle('untrustPeer', (e, key) => {
  if (!valid(e)) return null;
  const store = getDevice();
  return store ? { device: store.untrustPeer(key) } : null;
});
ipcMain.handle('setTurn', (e, turn) => {
  if (!valid(e)) return null;
  const store = getDevice();
  return store ? store.setTurn(turn) : null;
});
ipcMain.handle('setIdServer', (e, url) => {
  if (!valid(e)) return null;
  const store = getDevice();
  if (!store) return null;
  const prev = store.info().idServer || '';
  const res = store.setIdServer(url);
  if (!res.error && (res.device?.idServer || '') !== prev && !active && hostPrefs.acceptIncoming) {
    stopStandby();
    startStandby();
  }
  return res;
});
// Return only the expected FlowDesk code. Never expose a general clipboard reader.
ipcMain.handle('pasteCode', async (e, field) => {
  if (!valid(e) || !win.isFocused()) return '';
  const reply = active?.manual && active.role === 'host' && !active.allowed && field === 'reply';
  if (!reply && (active || field !== 'invite')) return '';
  const session = active;
  const value = (await clipboard.readText()).trim();
  if (active !== session || !valid(e) || !win.isFocused() || active?.allowed) return '';
  if (value.length > 8000) return '';
  if (reply) return /^FDR\.[\w-]+$/.test(value) ? value : '';
  if (/^[0-9 -]+$/.test(value) && [9, 12].includes(value.replace(/[ -]/g, '').length)) return value;
  return /^(FD2\.[\w-]+|FD1\|[^|\s]{6,260}\|[\w-]{43})$/.test(value) ? value : '';
});
ipcMain.handle('directCode', (e, sdp) => {
  const s = active;
  if (!valid(e) || !s?.manual || s.invite) return { error: 'Приглашение больше не действует' };
  try {
    s.invite = exchange.pack(s.role === 'host' ? 'offer' : 'answer', {
      sdp,
      control: s.control,
      id: s.id,
    });
    return { number: s.offer ? exchange.number(s.offer, s.invite) : null };
  } catch (err) {
    return { error: err.message };
  }
});
ipcMain.handle('acceptDirect', (e, code) => valid(e) && acceptDirect(active, code.trim()));
ipcMain.on('directPhase', (e, phase) => {
  if (valid(e) && active?.manual && active.allowed && ['transport', 'capture'].includes(phase))
    active.directPhase = phase;
});
ipcMain.on('pause', (e) => {
  if (valid(e)) pause();
});
ipcMain.handle('start', (e, o) => valid(e) && start(o));
ipcMain.handle('copy', async (e) => {
  const s = active;
  if (!valid(e) || !s?.invite || s.allowed) return false;
  const stamp = (s.copyStamp = Symbol());
  await clipboard.writeText(s.invite);
  if (stamp !== s.copyStamp) return false;
  if (active !== s || s.allowed) {
    await uncopy(s);
    return false;
  }
  clearTimeout(s.copyTimer);
  s.copyTimer = setTimeout(() => uncopy(s), 60000);
  return true;
});
ipcMain.on('stop', (e) => {
  if (valid(e)) stop();
});
ipcMain.on('tray', (e) => {
  if (valid(e)) hideToTray();
});
ipcMain.on('trayMode', (e, enabled) => {
  if (valid(e) && typeof enabled === 'boolean') {
    minimizeToTray = enabled;
    updateTray();
  }
});
ipcMain.on('theme', (e, mode) => {
  if (valid(e) && (mode === 'light' || mode === 'dark')) {
    require('electron').nativeTheme.themeSource = mode;
    win.setBackgroundColor?.(mode === 'dark' ? '#1a1b1e' : '#ffffff');
  }
});
ipcMain.on('fullscreen', (e) => {
  if (valid(e) && active?.role === 'view') win.setFullScreen(!win.isFullScreen());
});
ipcMain.on('signal', (e, m) => {
  const s = active;
  if (
    !valid(e) ||
    !s?.link ||
    !['request', 'offer', 'answer', 'ice', 'backup', 'chunk', 'ack', 'action'].includes(m?.t)
  )
    return;
  if (s.quick && !s.link?.local && !s.link?.relay && ['backup', 'chunk', 'ack', 'action'].includes(m.t))
    return;
  if (s.role === 'view' || (s.allowed && s.bound)) s.link.send(m);
});
const files = require('./files.cjs');
async function cancelFile(s) {
  const operation = s?.transfer;
  if (!operation) return;
  s.transfer = null;
  await operation.io?.close().catch(() => {});
}
function fileActive(s) {
  return active === s && s?.live && !s.paused && (s.role === 'view' || s.allowed);
}
ipcMain.handle('file', async (e, command, id, payload) => {
  const s = active;
  if (!valid(e) || !s || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return null;
  if (command === 'cancel') {
    if (s.transfer?.id === id) await cancelFile(s);
    return true;
  }
  if (!fileActive(s)) return null;
  if (command === 'pick' || command === 'accept') {
    if (s.transfer || s.filePrompt) return null;
    const job = (s.transfer = { id, source: command === 'pick' });
    // Stop remote input before showing a local OS dialog, including the file chooser.
    s.filePrompt = true;
    keyboard?.release();
    try {
      const current = () => fileActive(s) && s.transfer === job;
      let io;
      if (job.source) {
        const r = await dialog.showOpenDialog(win, {
          title: 'Выбери файл для отправки собеседнику',
          buttonLabel: 'Отправить',
          properties: ['openFile'],
        });
        if (!current() || r.canceled || r.filePaths.length !== 1) return null;
        io = await files.openSource(r.filePaths[0]);
      } else {
        const info = files.validate(payload);
        const r = await dialog.showSaveDialog(win, {
          title: 'Принять файл · ' + info.name + ' · ' + info.size + ' байт',
          buttonLabel: 'Принять файл',
          defaultPath: info.name,
        });
        if (!current() || r.canceled || !r.filePath) return null;
        io = await files.openTarget(r.filePath, info);
      }
      if (!current()) {
        await io.close();
        return null;
      }
      job.io = io;
      return io.info;
    } catch (e) {
      return {
        error:
          e.message === 'exists'
            ? 'Такой файл уже есть. Выбери другое имя.'
            : e.message === 'size'
              ? 'Максимальный размер файла — 4 ГиБ.'
              : 'Не удалось открыть файл. Проверь имя и права доступа.',
      };
    } finally {
      s.filePrompt = false;
      if (!job.io && s.transfer === job) s.transfer = null;
    }
  }
  const job = s.transfer;
  if (!job?.io || job.id !== id || job.busy) return null;
  job.busy = true;
  try {
    let result = true;
    if (command === 'read' && job.source) result = await job.io.read();
    else if (command === 'write' && !job.source) await job.io.write(payload);
    else if (command === 'finish' && !job.source) {
      await job.io.finish(payload);
      if (s.transfer === job) s.transfer = null;
      return true;
    } else return null;
    return s.transfer === job && fileActive(s) ? result : null;
  } catch {
    if (s.transfer === job) await cancelFile(s);
    return null;
  } finally {
    job.busy = false;
  }
});

ipcMain.on('input', (e, m) => {
  if (
    valid(e) &&
    active?.allowed &&
    active.control &&
    active.live &&
    !active.paused &&
    !active.filePrompt
  ) {
    keyboard?.input(m);
    if (
      (m?.t === 'button' || m?.t === 'key') &&
      m.down &&
      Date.now() - (active.uipiCheckedAt || 0) > 800
    ) {
      active.uipiCheckedAt = Date.now();
      const blocked = !!keyboard?.elevated?.();
      if (blocked !== !!active.uipiBlocked) {
        active.uipiBlocked = blocked;
        post('uipi', { blocked });
      }
    }
  }
});
ipcMain.on('guestLeft', (e) => {
  const s = active;
  if (valid(e) && s?.role === 'host' && !s.manual && s.allowed) peerEnded(s);
});
ipcMain.on('release', (e) => {
  if (valid(e)) keyboard?.release();
});
ipcMain.on('live', (e, ok) => {
  const s = active;
  if (!valid(e) || !s) return;
  if (s.role === 'host' && !s.allowed) return;
  s.live = !!ok;
  if (ok) {
    clearTimeout(s.grace);
    clearTimeout(s.directTimer);
    if (s.manual) uncopy(s);
    s.grace = null;
    clearTimeout(s.deadline);
    if (s.role === 'view' && s.quick && /^\d{9}$/.test(s.secret)) {
      const store = getDevice();
      if (store) post('device', store.saveContact({ id: s.secret, touchOnly: true }));
    }
    syncClipWatch(s);
    updateTray();
  } else {
    keyboard?.release();
    stopClipWatch(s);
    void cancelFile(s);
    grace(s);
  }
});
function loadAppIcon() {
  const iconPath = path.join(__dirname, 'assets', 'flowdesk.png');
  try {
    const img = nativeImage.createFromBuffer(fs.readFileSync(iconPath));
    if (!img.isEmpty()) return img;
  } catch {
    // Fall back to path-based icon loading.
  }
  return nativeImage.createFromPath(iconPath);
}
function cleanupBrokenShortcut() {
  if (process.platform !== 'win32') return;
  try {
    const appData = process.env.APPDATA || app.getPath('appData');
    if (!appData) return;
    const shortcutPath = path.join(
      appData,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'FlowDesk.lnk',
    );
    if (!fs.existsSync(shortcutPath)) return;
    const details = shell.readShortcutLink(shortcutPath);
    const target = String(details?.target || '');
    const appId = String(details?.appUserModelId || '');
    const isTempOrMissing =
      !target ||
      !fs.existsSync(target) ||
      /\\AppData\\Local\\Temp\\ns[0-9a-z]+\.tmp\\/i.test(target);
    if (isTempOrMissing && (!appId || appId === 'io.github.kelw1n.flowdesk')) {
      fs.unlinkSync(shortcutPath);
    }
  } catch {
    // Ignore shortcut cleanup errors.
  }
}
app.whenReady().then(() => {
  cleanupBrokenShortcut();
  if (process.platform === 'win32') app.setAppUserModelId('io.github.kelw1n.flowdesk');
  require('electron').nativeTheme.themeSource = 'dark';
  const appIcon = nativeImage ? loadAppIcon() : path.join(__dirname, 'assets', 'flowdesk.png');
  trayIcon = appIcon && typeof appIcon === 'object' ? appIcon : null;
  const startInTray = process.argv.includes('--tray') && process.platform === 'win32';
  win = new BrowserWindow({
    icon: appIcon,
    show: !startInTray,
    width: 1000,
    height: 684,
    minWidth: 850,
    minHeight: 630,
    backgroundColor: '#1a1b1e',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      devTools: !app.isPackaged,
    },
  });
  win.removeMenu();
  if (Tray && Menu && nativeImage && trayIcon) {
    tray = new Tray(trayIcon);
    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
    tray.on('balloon-click', () => {
      const fn = balloonAction;
      balloonAction = null;
      if (fn) fn();
      else showWindow();
    });
    updateTray();
  }
  win.on('minimize', (e) => {
    if (minimizeToTray && tray) {
      e.preventDefault();
      hideToTray();
    }
  });
  win.on('show', updateTray);
  win.on('hide', updateTray);
  win.on('enter-full-screen', () => post('fullscreen', { enabled: true }));
  win.on('leave-full-screen', () => post('fullscreen', { enabled: false }));
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('unresponsive', () => {
    if (active) {
      stop('Программа перестала отвечать');
      win.destroy();
    }
  });
  wc.on('render-process-gone', () => {
    stop();
    app.quit();
  });

  session.defaultSession.setPermissionRequestHandler((_, p, cb) => cb(p === 'display-capture'));
  session.defaultSession.setDisplayMediaRequestHandler(async (req, cb) => {
    const s = active;
    const allowAudio = req.audioRequested && s?.audio === true && process.platform === 'win32';
    if (!s?.allowed || req.frame !== wc.mainFrame || (req.audioRequested && !allowAudio))
      return cb(null);
    try {
      const displays = screen.getAllDisplays();
      const target = displays.find((d) => d.id === s.displayId) || screen.getPrimaryDisplay();
      s.displayId = target.id;
      s.primary = screen.getPrimaryDisplay().id;
      const targetKey = String(target.id);
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 0, height: 0 },
      });
      const targetIndex = Math.max(
        0,
        displays.findIndex((d) => d.id === target.id),
      );
      const video =
        sources.find((v) => v.display_id === targetKey) || sources[targetIndex] || sources[0] || null;
      if (active === s && s.allowed && video) {
        cb(allowAudio ? { video, audio: 'loopback' } : { video });
      } else cb(null);
    } catch {
      cb(null);
    }
  });
  pauseKey = globalShortcut.register('CommandOrControl+Alt+Shift+F10', pause);
  hotkey = globalShortcut.register(shortcut, () => stop('Доступ отключён горячей клавишей'));
  for (const name of ['lock-screen', 'suspend'])
    powerMonitor.on(name, () => {
      stopStandby();
      stop('Доступ отключён при блокировке или переходе в сон');
    });
  for (const name of ['unlock-screen', 'resume'])
    powerMonitor.on(name, () => {
      if (!shuttingDown && !active && hostPrefs.acceptIncoming) startStandby();
    });
  const onDisplaysChanged = () => {
    const list = displaysList();
    post('display', { display: displaySize(), displays: list });
    if (active?.role === 'host' && active.allowed) {
      const stillPresent = list.some((d) => d.id === active.displayId);
      if (!stillPresent) stop('Отключён выбранный экран');
      else keyboard?.setRegion?.(computeInputRegion(active.displayId));
    }
  };
  screen.on('display-metrics-changed', onDisplaysChanged);
  screen.on('display-added', onDisplaysChanged);
  screen.on('display-removed', onDisplaysChanged);
  win.on('close', () => {
    shuttingDown = true;
    stopStandby();
    stop();
    tray?.destroy();
    tray = null;
  });
  wc.once('did-finish-load', () => {
    if (!app.isPackaged || process.platform !== 'win32') return;
    setTimeout(() => {
      if (!wc.isDestroyed()) {
        try {
          updateStore.healthy();
        } catch {
          post('update', { state: 'disk' });
        }
      }
    }, 3000);
    setTimeout(() => checkUpdates(false), 6000);
    setInterval(() => checkUpdates(false), 6 * 60 * 60000).unref();
  });
  win.loadFile(path.join(__dirname, 'index.html'));
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => globalShortcut.unregisterAll());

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
} = require('electron');
const path = require('node:path');
const updater = require('./updates.cjs');
const updateStore = require(path.join(app.getAppPath(), 'updates.cjs')).store;
const appVersion = require('./package.json').version;
let checking = false;
async function checkUpdates() {
  if (checking) return;
  checking = true;
  const report = (state, version) => post('update', { state, version });
  try {
    if (!app.isPackaged || process.platform !== 'win32') return report('dev');
    if (updateStore.pending) return report('ready', updateStore.pending);
    report('checking');
    const result = await updater.fetchRelease(appVersion);
    if (result.state === 'ready') updateStore.stage(result.manifest, result.payload);
    report(result.state, result.manifest?.version || result.version);
  } catch (e) {
    if (['EACCES', 'EPERM', 'EROFS', 'ENOSPC'].includes(e.code)) report('disk');
    else report(e.updateStep || 'failed');
  } finally {
    checking = false;
  }
}
ipcMain.on('updateCheck', (e) => {
  if (valid(e)) checkUpdates();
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
  if (valid(e)) require('electron').shell.openExternal(updater.releasePage);
});
const os = require('node:os');
const quick = require('./quick.cjs');
const { Link, privateIP, address, token, roomId, parseInvite } = require('./signal.cjs');
const exchange = require('./exchange.cjs');
const { controller } = require('./input.cjs');
let win,
  active,
  keyboard,
  hotkey = false,
  pauseKey = false;
const shortcut = 'CommandOrControl+Alt+Shift+F12';
const post = (t, data = {}) => {
  if (win && !win.isDestroyed()) win.webContents.send('event', { t, ...data });
};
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
          /vpn|virtual|vethernet|wsl|docker|tailscale|wireguard|vmware|zerotier|tunnel|wintun/i.test(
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
  if (s.paused) void cancelFile(s);
  keyboard?.release();
  post('privacy', { paused: s.paused });
  win.setTitle(
    s.paused
      ? 'FlowDesk • Показ на паузе'
      : 'FlowDesk • ' + (s.control ? 'Удалённое управление' : 'Показ экрана'),
  );
}
function reset(s) {
  void cancelFile(s);
  s.paused = false;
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
    win.setTitle('FlowDesk');
    post('end', { reason });
  }
}
function peerEnded(s) {
  if (active !== s) return;
  if (s.role === 'host' && s.own) {
    reset(s);
    win.setTitle('FlowDesk • Личный доступ включён');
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
async function confirmAccess(s, code) {
  if (win.isMinimized()) win.restore();
  win.show();
  const prompt = new AbortController();
  s.prompt?.abort();
  s.prompt = prompt;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'FlowDesk',
    message: 'Разрешить подключение?',
    detail:
      'Сверь номер с собеседником — ' +
      code +
      '.\nОн получит ' +
      (s.control ? 'доступ к экрану, мыши и клавиатуре.' : 'только просмотр экрана.') +
      '\nПри несовпадении номера отклони запрос.',
    buttons: ['Отклонить', 'Разрешить'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    signal: prompt.signal,
  });
  if (prompt !== s.prompt) return false;
  s.prompt = null;
  return response === 1;
}
function directStart(s, o) {
  s.manual = true;
  const params = {
    control: s.control,
    ice: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.cloudflare.com:443' },
    ],
  };
  if (s.role === 'host') {
    s.id = exchange.newId();
    win.setTitle('FlowDesk • Подготовка приглашения');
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
    const ok = await confirmAccess(s, exchange.number(s.invite, code));
    if (active !== s) return;
    s.pending = false;
    if (!ok) {
      stop('Запрос отклонён');
      return;
    }
    uncopy(s);
    s.allowed = true;
    s.block = powerSaveBlocker.start('prevent-app-suspension');
    win.setTitle('FlowDesk • ' + (s.control ? 'Удалённое управление' : 'Показ экрана'));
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
  if (!s.allowed && !s.own) {
    const granted = await confirmAccess(
      s,
      s.quick ? s.link.check : msg.resume.slice(0, 6).toUpperCase(),
    );
    if (active !== s || s.pending !== pending) return;
    if (epoch !== s.epoch) {
      s.pending = null;
      return;
    }
    if (!granted) {
      s.link.send({ t: 'deny' });
      stop('Запрос отклонён', false);
      return;
    }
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
  win.setTitle('FlowDesk • ' + (s.control ? 'Удалённое управление' : 'Показ экрана'));
  post('capture', { ice: s.ice, control: s.control, mode: msg.mode, paused: !!s.paused });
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
    }, 23000);
  }
  if (target && s.role === 'view') {
    post('status', { text: 'Подключаюсь к компьютеру…', detail: target });
    s.dialTimer = setTimeout(() => {
      if (active === s && !link.established)
        stop(s.dialError || 'L02 · ПК не отвечает. Проверь адрес и доступность сети.');
    }, 22000);
  }
  link.on('ready', () => {
    if (active !== s) return;
    clearTimeout(s.dialTimer);
    if (s.role === 'host' && !s.allowed)
      post('waiting', { own: s.own, expires: s.expires, code: s.quick ? s.secret : null });
    else if (!s.live)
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
    if (s.role === 'host' && !s.allowed)
      return post('waiting', { own: s.own, expires: s.expires, code: s.quick ? s.secret : null });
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
      post('paired', { ice, check: s.quick ? link.check : null, signalOnly: s.quick && !target });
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
    if (s.quick && !target && ['backup', 'chunk', 'ack', 'action'].includes(msg.t)) return;
    if (['offer', 'answer', 'ice', 'synced', 'backup', 'chunk', 'ack', 'action'].includes(msg.t))
      post('signal', { msg });
  });
  link.connect();
}
async function start(o) {
  if (active) return 'Сначала отключи текущий сеанс';
  const s = (active = { role: o.role, epoch: 0 });
  try {
    if (o.role === 'host') {
      s.quick = o.network === 'id' || o.network === 'localId';
      s.own = !s.quick && !o.manual && o.own === true;
      s.control = o.control === true;
      if (s.control && !keyboard) {
        try {
          keyboard = controller();
        } catch {
          throw Error('Модуль ввода недоступен. Скачай свежий FlowDesk.exe или отключи управление.');
        }
      }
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
        s.url = quick.endpoint;
        s.secret = quick.internetId();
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
      if (!s.own) {
        s.expires = Date.now() + 600000;
        s.deadline = setTimeout(() => {
          if (active === s) stop('Срок приглашения истёк');
        }, 600000);
      }

      win.setTitle(s.own ? 'FlowDesk • Личный доступ включён' : 'FlowDesk • Ожидание');
    } else if (o.role === 'view') {
      if (o.invite.startsWith('FD2.')) return directStart(s, o);
      Object.assign(s, /^[0-9 -]+$/.test(o.invite) ? quick.parseId(o.invite) : parseInvite(o.invite));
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
ipcMain.handle(
  'init',
  (e) => valid(e) && { ips: adapters(), hotkey, pauseKey, appVersion, display: displaySize() },
);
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
ipcMain.on('theme', (e, mode) => {
  if (valid(e) && (mode === 'light' || mode === 'dark'))
    require('electron').nativeTheme.themeSource = mode;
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
  if (s.quick && s.url === quick.endpoint && ['backup', 'chunk', 'ack', 'action'].includes(m.t)) return;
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
  )
    keyboard?.input(m);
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
  } else {
    keyboard?.release();
    void cancelFile(s);
    grace(s);
  }
});
app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('io.github.kelw1n.flowdesk');
  require('electron').nativeTheme.themeSource = 'light';
  win = new BrowserWindow({
    icon: path.join(__dirname, 'assets', 'flowdesk.png'),
    width: 1000,
    height: 684,
    minWidth: 850,
    minHeight: 630,
    backgroundColor: '#ffffff',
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
    if (!s?.allowed || req.frame !== wc.mainFrame || req.audioRequested) return cb(null);
    try {
      s.primary = screen.getPrimaryDisplay().id;
      const primary = String(s.primary);
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 0, height: 0 },
      });
      const video =
        sources.find((v) => v.display_id === primary) || (sources.length === 1 ? sources[0] : null);
      cb(active === s && s.allowed && video ? { video } : null);
    } catch {
      cb(null);
    }
  });
  pauseKey = globalShortcut.register('CommandOrControl+Alt+Shift+F10', pause);
  hotkey = globalShortcut.register(shortcut, () => stop('Доступ отключён горячей клавишей'));
  for (const name of ['lock-screen', 'suspend'])
    powerMonitor.on(name, () => stop('Доступ отключён при блокировке или переходе в сон'));
  screen.on('display-metrics-changed', () => {
    post('display', { display: displaySize() });
    if (
      active?.allowed &&
      active.primary !== undefined &&
      screen.getPrimaryDisplay().id !== active.primary
    )
      stop('Изменился основной экран');
  });
  screen.on('display-removed', () => {
    if (active?.allowed) stop('Изменилась конфигурация экранов');
  });
  win.on('close', () => stop());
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
    setTimeout(checkUpdates, 4500);
    setInterval(checkUpdates, 30 * 60000).unref();
    powerMonitor.on('resume', () => setTimeout(checkUpdates, 8000));
  });
  win.loadFile(path.join(__dirname, 'index.html'));
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => globalShortcut.unregisterAll());

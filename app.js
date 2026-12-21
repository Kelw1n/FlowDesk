'use strict';
const $ = (id) => document.getElementById(id);
const api = window.desk,
  video = $('video'),
  stage = $('stage'),
  frame = $('frame');
const modes = {
  auto: [1920, 1080, 60, 10000000],
  fast: [1280, 720, 60, 4500000],
  normal: [1920, 1080, 60, 10000000],
  detail: [2560, 1440, 60, 18000000],
  low: [1280, 720, 30, 1600000],
};
const id = () => crypto.randomUUID().replaceAll('-', '');
const profile = (v) => (Object.hasOwn(modes, v) ? v : 'normal');
let manual = false,
  paused = false,
  started = 0,
  deadline = 0,
  historyRTT = [],
  adaptive = new Quality(),
  copyNotice,
  progressAt = 0,
  latestFrame = 0;
let ips = [],
  role = '',
  resume,
  local,
  pc,
  chan,
  moves,
  ice = [],
  sid,
  control = false,
  live = false,
  backup = false;
let lastSeen = 0,
  begin = 0,
  requestTime = 0,
  rtt = 0,
  net = '',
  pending = [],
  previous,
  version = 0,
  parts = '',
  lastSeq = -1,
  seq = 0;
let ack = true,
  frameTime = 0,
  painted = 0,
  lastPaint = 0,
  backupTimer,
  recovering = false;
const msg = (s) => {
  $('phase').textContent = s;
};
const lobby = (kind, phase, detail) => {
  $('start').hidden = $('viewer').hidden = true;
  $('lobby').hidden = false;
  $('kind').textContent = kind;
  msg(phase);
  $('detail').textContent = detail;
  $('copy').hidden = true;
};
let installedVersion = '',
  fullscreen = false,
  firstFrame = false;
function notice(message = 'Передавай приглашение только тому, кому доверяешь.', error = false) {
  $('note').textContent = message;
  $('note').classList.toggle('error', error);
  $('noticeSymbol').setAttribute('href', error ? '#warn' : '#shield');
  $('fix').hidden = !/^D0[1-4]/.test(message);
}
function cancelAction(label, icon = 'close') {
  $('cancelLabel').textContent = label;
  $('stopSymbol').setAttribute('href', '#' + icon);
}
function network() {
  const v = $('network').value;
  $('manualHint').hidden = v !== 'direct';
  $('ownRow').hidden = $('own').disabled = v === 'direct';
  if (v === 'direct') $('own').checked = false;
  $('cloud').hidden = v !== 'cloud';
  $('local').hidden = ['cloud', 'direct'].includes(v);
  const old = $('ip').value;
  const list = ips.filter((ip) => v !== 'vpn' || ip.startsWith('100.'));
  $('ip').replaceChildren(...list.map((ip) => new Option(ip, ip)));
  if (list.includes(old)) $('ip').value = old;
  if (!list.length)
    $('ip').add(new Option(v === 'vpn' ? 'Включи Tailscale на этом ПК' : 'Нет доступных IPv4', ''));
  $('ip').disabled = !list.length;
  $('host').disabled = !['cloud', 'direct'].includes(v) && !list.length;
}
async function refresh() {
  const data = await api.init();
  ips = data.ips;
  installedVersion = 'v' + data.appVersion;
  if (!$('updates').classList.contains('new')) $('version').textContent = installedVersion;
  $('installed').textContent = installedVersion;
  $('pauseHint').textContent = data.pauseKey ? 'Пауза и продолжение · Ctrl + Alt + Shift + F10' : '';
  network();
  $('hotkey').textContent = data.hotkey ? 'Остановить · Ctrl + Alt + Shift + F12' : '';
}
$('network').onchange = () => {
  $('key').value = '';
  $('own').checked = false;
  notice();
  network();
  refresh();
};
$('rescan').onclick = async () => {
  $('rescan').disabled = true;
  try {
    await refresh();
    if (!role)
      notice(ips.length ? 'Список сетевых адресов обновлён.' : 'Нет доступных сетевых адресов.');
  } finally {
    $('rescan').disabled = false;
  }
};
function fieldError(field, error = '') {
  $(field + 'Error').textContent = error;
  $(field).setAttribute('aria-invalid', String(!!error));
  if (error) {
    $(field).focus();
    $(field).select();
  }
}
for (const [field, button] of [
  ['invite', 'pasteInvite'],
  ['reply', 'pasteReply'],
]) {
  $(field).setAttribute('aria-describedby', field + 'Error');
  $(field).oninput = () => fieldError(field);
  $(button).onclick = async (event) => {
    if (!event.isTrusted) return;
    const generation = version;
    const value = await api.pasteCode(field).catch(() => '');
    if (generation !== version || !$(field).getClientRects().length) return;
    if (!value)
      return fieldError(
        field,
        field === 'reply' ? 'Скопируй ответ FDR целиком.' : 'Скопируй приглашение FD1 или FD2 целиком.',
      );
    $(field).value = value;
    fieldError(field);
    $(field).focus();
  };
}
$('quality').onchange = () => {
  $('qualityHint').textContent = {
    auto: 'Качество подстраивается под скорость сети и нагрузку на компьютер.',
    normal: 'Для повседневной работы. До 10 Мбит/с.',
    low: 'Для нестабильного Wi-Fi и мобильной сети. До 1,6 Мбит/с.',
    detail: 'Для мелкого текста и больших экранов. До 18 Мбит/с.',
    fast: 'Приоритет плавности движения. До 4,5 Мбит/с.',
  }[$('quality').value];
};
$('quality').onchange();
$('pause').onclick = () => api.pause();
$('accept').onclick = async () => {
  if (!$('reply').value.trim().startsWith('FDR.'))
    return fieldError('reply', 'Нужен ответ с другого ПК, начинающийся с FDR.');
  const generation = version;
  $('accept').disabled = true;
  try {
    const error = await api.acceptDirect($('reply').value);
    if (generation === version && error) fieldError('reply', error);
  } finally {
    $('accept').disabled = false;
  }
};
$('reply').onkeydown = (e) => {
  if (e.key === 'Enter') $('accept').click();
};
function toggleStats(open) {
  $('metrics').hidden = !open;
  $('meters').setAttribute('aria-expanded', String(open));
  if (open) $('closeMetrics').focus();
  else if (role === 'view' && !$('viewer').hidden) stage.focus();
}
$('meters').onclick = () => toggleStats($('metrics').hidden);
$('closeMetrics').onclick = () => toggleStats(false);
$('retry').onclick = () => {
  toggleStats(false);
  if (!manual && live) setLive(false);
};
const clock = (sec) =>
  [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
function updateClock() {
  const time = clock(Math.max(0, Math.floor((Date.now() - started) / 1000)));
  $('duration').textContent = time;
  $('elapsed').hidden = !started && !deadline;
  $('elapsed').textContent = started
    ? 'Сеанс · ' + time
    : deadline
      ? 'Осталось · ' + clock(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))).slice(3)
      : '';
}
function plot() {
  historyRTT.push(Math.max(0, rtt));
  if (historyRTT.length > 60) historyRTT.shift();
  const c = $('plot'),
    ctx = c.getContext('2d'),
    max = Math.max(100, ...historyRTT);
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.beginPath();
  for (let i = 0; i < historyRTT.length; i++)
    ctx.lineTo(530 - (historyRTT.length - 1 - i) * 8.8, 115 - (historyRTT[i] / max) * 104);
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#70f5d6';
  ctx.stroke();
  $('latency').textContent = rtt + ' мс';
}
function privacy(value) {
  paused = value === true;
  if (role === 'view') {
    $('curtain').hidden = !paused;
    $('access').textContent = paused ? 'Пауза' : control ? 'Управление' : 'Просмотр';
    $('access').classList.toggle('wait', paused);
    return;
  }
  if (local) for (const track of local.getVideoTracks()) track.enabled = !paused;
  if (!live) return;
  $('home').classList.toggle('paused', paused);
  $('status').className = 'status on';
  $('pauseSymbol').setAttribute('href', paused ? '#play' : '#pauseIcon');
  $('pauseLabel').textContent = paused ? 'Продолжить показ' : 'Приостановить показ';
  $('status').textContent = paused ? 'Пауза' : 'Идёт сеанс';
  msg(paused ? 'Показ на паузе' : control ? 'Компьютером управляют' : 'Экран транслируется');
  $('detail').textContent = paused
    ? 'Гость не видит экран и не может управлять компьютером.'
    : (backup ? 'Резервная передача. ' : '') + 'Нажми «Закрыть доступ», чтобы завершить сеанс.';
  send({ t: 'privacy', paused });
}

$('help').onclick = () => $('guide').showModal();
$('done').onclick = () => $('guide').close();
$('profile').innerHTML = $('quality').innerHTML;
$('profile').onchange = () => {
  adaptive = new Quality();
  if (!live || backup) return;
  send({ t: 'quality', mode: $('profile').value });
  stage.focus();
};
$('full').onclick = () => {
  api.fullscreen();
  stage.focus();
};
$('host').onclick = () => start('host');
$('join').onclick = () => start('view');
$('invite').onkeydown = (e) => {
  if (e.key === 'Enter') start('view');
};
$('cancel').onclick = $('leave').onclick = () => {
  send({ t: 'release' });
  if ((manual || role === 'host') && (live || started)) send({ t: 'hangup' });
  api.stop();
};
function resetCopy() {
  clearTimeout(copyNotice);
  $('copySymbol').setAttribute('href', '#copyIcon');
  $('copyLabel').textContent =
    manual && role === 'view' ? 'Скопировать ответ' : 'Скопировать приглашение';
}
$('copy').onclick = async () => {
  const generation = version;
  const ok = await api.copy().catch(() => false);
  if (generation !== version || $('copy').hidden) return;
  resetCopy();
  $('copySymbol').setAttribute('href', ok ? '#checkIcon' : '#warn');
  $('copyLabel').textContent = ok
    ? 'Скопировано · буфер очистится через минуту'
    : 'Не удалось скопировать. Повторить';
  copyNotice = setTimeout(resetCopy, 3000);
};
function start(side) {
  if (role) return;
  const invite = $('invite').value.trim();
  if (side === 'view' && !/^(FD1\||FD2\.)/.test(invite))
    return fieldError(
      'invite',
      invite.startsWith('FDR.')
        ? 'Это ответ FDR. Вставь его на ПК, создавшем приглашение.'
        : 'Вставь приглашение FD1 или FD2.',
    );
  if (side === 'host' && $('network').value === 'cloud') {
    if (!/^wss:\/\/[^/?#@\s]+\/?$/.test($('url').value.trim())) {
      notice('Укажи адрес сервера в формате wss://desk.example.org', true);
      return $('url').focus();
    }
    if ($('key').value.length < 24) {
      notice('Нужен ключ сервера длиной от 24 символов.', true);
      return $('key').focus();
    }
  }
  role = side;
  manual = role === 'host' ? $('network').value === 'direct' : invite.startsWith('FD2.');
  resetCopy();
  fieldError('invite');
  fieldError('reply');
  cancelAction('Отменить');
  $('replyBox').hidden = $('verify').hidden = $('ownerActions').hidden = true;
  $('reply').value = '';
  $('replyError').textContent = '';
  started = deadline = 0;
  updateClock();
  historyRTT = [];
  adaptive = new Quality();
  paused = false;
  resume = id();
  $('profile').value = $('quality').value;
  notice('Не передавай приглашение посторонним.');
  $('status').className = 'status wait';
  $('verify').textContent = '';
  $('status').textContent = 'Подключение';
  lobby(role === 'view' ? 'Другой компьютер' : 'Этот компьютер', 'Устанавливаю связь…', '');
  api.start({
    role,
    manual,
    own: $('own').checked,
    control: $('control').checked,
    internet: $('network').value === 'cloud',
    url: $('url').value,
    key: role === 'host' && $('network').value === 'cloud' ? $('key').value : '',
    ip: $('ip').value,
    invite: role === 'view' ? invite : '',
  });
  $('invite').value = $('key').value = '';
}
function dispose(all = false) {
  version++;
  firstFrame = false;
  $('recovery').hidden = true;
  $('stats').textContent = 'Статистика';
  for (const key of ['size', 'route', 'loss', 'decode', 'latency']) $(key).textContent = '—';
  $('plot').getContext('2d').clearRect(0, 0, 540, 128);
  historyRTT = [];
  adaptive = new Quality();
  live = false;
  backup = false;
  clearInterval(backupTimer);
  parts = '';
  ack = true;
  recovering = false;
  if (pc) {
    const old = pc;
    pc = null;
    old.close();
  }
  chan = moves = null;
  previous = null;
  latestFrame = progressAt = 0;
  pending = [];
  video.srcObject = null;
  frame.removeAttribute('src');
  frame.hidden = true;
  video.hidden = false;
  sid = null;
  begin = requestTime = lastSeen = rtt = painted = lastPaint = 0;
  lastSeq = -1;
  net = '';
  api.release();
  if (all && local) {
    local.getTracks().forEach((t) => t.stop());
    local = null;
  }
}
function end(reason) {
  dispose(true);
  role = '';
  clearTimeout(copyNotice);
  $('reply').value = '';
  $('home').classList.remove('paused');
  $('restartHint').hidden = true;
  $('restart').disabled = false;
  started = deadline = 0;
  paused = false;
  manual = false;
  toggleStats(false);
  $('curtain').hidden = true;
  control = false;
  ice = [];
  $('home').hidden = false;
  $('own').checked = false;
  $('start').hidden = false;
  $('viewer').hidden = $('lobby').hidden = true;
  $('status').className = 'status';
  $('status').textContent = 'Доступ закрыт';
  notice(
    reason || 'Сеанс остановлен.',
    !!reason && !['Сеанс завершён', 'Доступ отключён горячей клавишей'].includes(reason),
  );
  refresh();
}
function request(restart = false) {
  requestTime = Date.now();
  api.signal({ t: 'request', resume, restart, mode: $('profile').value });
}
function fatal(e) {
  console.warn('Session error', e.name, e.message);
  const reason =
    e.name === 'NotAllowedError' ? 'Нет разрешения на захват экрана' : 'Ошибка сеанса — ' + e.message;
  api.stop();
  end(reason);
}
$('fix').onclick = () => $('guide').showModal();
$('updates').onclick = () => {
  $('restart').disabled = !!role;
  $('restartHint').hidden = !role || $('restart').hidden;
  $('updateDialog').showModal();
};
$('closeUpdate').onclick = () => $('updateDialog').close();
$('restart').onclick = () => {
  if (!role) api.restart();
};
$('getFull').onclick = () => api.downloadPage();
$('check').onclick = () => api.check();
api.on((m) => {
  if (m.t === 'update') {
    const text = {
      dev: 'Проверка доступна в сборке Windows x64.',
      checking: 'Проверяю GitHub Releases…',
      current: 'Установлена последняя версия.',
      disk: 'Нет доступа к папке обновлений или недостаточно места. Распакуй программу в свою папку.',
      signature: 'Не удалось подтвердить подпись выпуска. Установка остановлена.',
      integrity: 'Загруженный пакет повреждён. Установка остановлена.',
      failed: 'Не удалось получить или проверить обновление. Текущая версия остаётся активной.',
      full: 'В версии ' + m.version + ' изменились системные компоненты. Скачай новый архив.',
      ready: 'Версия ' + m.version + ' проверена. Обновление применится при следующем запуске.',
    };
    $('updateStatus').textContent = text[m.state];
    const status = $('autoStatus');
    status.textContent =
      {
        dev: 'Режим разработки',
        checking: 'Ищу обновления…',
        current: 'Обновления проверены',
        ready: 'Готово к перезапуску',
        full: 'Доступен новый архив',
      }[m.state] || 'Проверка не удалась';
    if (m.state !== 'checking')
      $('lastCheck').textContent = 'Последняя проверка · ' + new Date().toLocaleTimeString('ru-RU');
    status.classList.toggle('warn', ['disk', 'signature', 'integrity', 'failed'].includes(m.state));
    $('check').disabled = m.state === 'checking';
    $('check').hidden = ['dev', 'ready', 'full'].includes(m.state);
    $('updates').classList.toggle('busy', m.state === 'checking');
    $('restart').hidden = m.state !== 'ready';
    $('restart').disabled = !!role;
    $('restartHint').hidden = !role || $('restart').hidden;
    $('getFull').hidden = m.state !== 'full';
    const available = ['ready', 'full'].includes(m.state);
    $('updates').classList.toggle('new', available);
    $('updateLabel').textContent = available ? 'Обновить' : 'Обновления';
    $('version').textContent = available ? 'v' + m.version : installedVersion;
    return;
  }
  if (m.t === 'fullscreen') {
    fullscreen = m.enabled;
    $('fullscreenSymbol').setAttribute('href', fullscreen ? '#shrink' : '#expand');
    $('full').title = fullscreen ? 'Выйти из полного экрана · F11' : 'На весь экран · F11';
    $('full').setAttribute('aria-pressed', String(fullscreen));
    return;
  }
  if (m.t === 'end') {
    if (role) end(m.reason);
    return;
  }
  if (!role) return;
  if (m.t === 'manual') {
    manual = true;
    ice = m.ice;
    control = m.control;
    deadline = Date.now() + 180000;
    updateClock();
    msg('Собираю адреса для прямой связи…');
    const generation = version;
    setupManual(m).catch((e) => {
      if (generation === version) fatal(e);
    });
  }
  if (m.t === 'directAnswer') {
    $('replyBox').hidden = $('copy').hidden = true;
    cancelAction('Остановить подключение');
    $('reply').value = '';
    msg('Проверяю прямой маршрут…');
    deadline = Date.now() + 35000;
    $('detail').textContent = 'Коды приняты. До соединения экран остаётся закрытым.';
    begin = Date.now();
    finishManual(m.sdp).catch(fatal);
  }
  if (m.t === 'privacy') privacy(m.paused);
  if (m.t === 'status') {
    if (role === 'host') $('copy').hidden = true;
    if (!live) msg(m.text);
    else if (role === 'host') $('detail').textContent = 'Поток активен. ' + m.text;
  }
  if (m.t === 'waiting') {
    dispose(true);
    paused = false;
    started = 0;
    $('ownerActions').hidden = true;
    deadline = m.expires || 0;
    $('home').classList.remove('paused');
    resetCopy();
    cancelAction(m.own ? 'Закрыть доступ' : 'Отозвать приглашение', 'power');
    $('status').className = 'status';
    updateClock();
    $('status').textContent = m.own ? 'Личный доступ' : 'Ожидание';
    $('status').classList.add('on');
    lobby(
      'Этот компьютер',
      m.own ? 'Личный доступ включён' : 'Приглашение готово',
      m.own
        ? 'Вход без подтверждения до отключения. Оставь программу открытой и проверь параметры сна Windows.'
        : 'Отправь приглашение доверенному человеку. На вход есть 10 минут. Сверь номер и подтверди запрос.',
    );
    $('copy').hidden = false;
    $('verify').textContent = '';
  }
  if (m.t === 'paired' && role === 'view') {
    ice = m.ice;
    if (!live) {
      msg('Жду разрешения…');
      $('detail').textContent = 'Назови этот номер владельцу компьютера';
      $('verify').hidden = false;
      $('verify').textContent = resume.slice(0, 6).toUpperCase();
    }
    request(!live && !!sid);
  }
  if (m.t === 'capture' && role === 'host') {
    ice = m.ice;
    control = m.control;
    paused = m.paused;
    lobby(
      'Этот компьютер',
      'Запускаю трансляцию…',
      control ? 'Разрешено удалённое управление' : 'Разрешён только просмотр',
    );
    deadline = 0;
    updateClock();
    const pendingCapture = capture(m.mode);
    const generation = version;
    pendingCapture.catch((e) => {
      if (generation === version) fatal(e);
    });
  }
  if (m.t === 'signal')
    onSignal(m.msg).catch((e) => {
      if (role && m.msg.sid === sid) fatal(e);
    });
});
function setLive(ok) {
  if (ok === live) return;
  live = ok;
  api.live(ok);
  $('retry').disabled = $('profile').disabled = !ok || backup;
  if (!ok) {
    $('ownerActions').hidden = true;
    if (!manual && role === 'view' && sid) {
      recovering = true;
      $('metrics').hidden = true;
      $('meters').setAttribute('aria-expanded', 'false');
      begin = Date.now();
      request(true);
    }
    $('recovery').hidden = false;
    $('recovery').textContent = 'Восстанавливаю соединение…';
    if (role === 'host') {
      $('status').className = 'status wait';
      $('status').textContent = 'Повторное подключение';
      msg('Восстанавливаю соединение…');
      $('detail').textContent = 'Чтобы прекратить попытки, закрой доступ.';
    }
    return;
  }
  recovering = false;
  if (!started) started = Date.now();
  deadline = 0;
  updateClock();
  lastSeen = progressAt = Date.now();
  $('recovery').hidden = true;
  if (role === 'host') {
    $('replyBox').hidden = $('copy').hidden = true;
    cancelAction('Закрыть доступ', 'power');
    $('ownerActions').hidden = false;
    privacy(paused);
  } else {
    $('curtain').hidden = !paused;
    $('retry').hidden = manual;
    $('retry').disabled = false;
    $('recovery').hidden = backup || firstFrame;
    $('recovery').textContent = 'Жду первый кадр…';
    if (manual) {
      send({ t: 'quality', mode: $('profile').value });
      const connectedPeer = pc;
      setTimeout(() => {
        if (pc === connectedPeer && live) send({ t: 'quality', mode: $('profile').value });
      }, 1500);
    }
    $('lobby').hidden = $('home').hidden = true;
    $('viewer').hidden = false;
    privacy(paused);
    $('access').classList.add('on');
    $('profile').disabled = backup;
    $('stats').textContent = 'Статистика';
    stage.focus();
  }
}
function send(m) {
  if (backup) {
    api.signal({ t: 'action', sid, m });
    return;
  }
  const out = m.t === 'move' ? moves : chan;
  if (out?.readyState === 'open' && (m.t !== 'move' || out.bufferedAmount < 2048))
    out.send(JSON.stringify(m));
}
function received(m, unreliable = false) {
  if (!m || typeof m !== 'object') return;
  if (unreliable && m.t !== 'move') return;
  if (m.t === 'privacy' && role === 'view') {
    privacy(m.paused);
    return;
  }
  if (m.t === 'hangup' && (manual || role === 'view')) {
    api.stop();
    return;
  }
  if (m.t === 'ping') {
    if (!live && manual && started && chan?.readyState === 'open') setLive(true);
    send({ t: 'pong', at: m.at, paused: role === 'host' ? paused : undefined });
    lastSeen = Date.now();
    return;
  }
  if (m.t === 'pong') {
    if (role === 'view' && typeof m.paused === 'boolean') privacy(m.paused);
    rtt = Date.now() - m.at;
    lastSeen = Date.now();
    return;
  }
  if (role !== 'host' || !live) return;
  if (m.t === 'quality') {
    tune(profile(m.mode)).catch(console.warn);
    return;
  }
  if (!control || paused) return;
  if (m.t === 'move' && m.seq <= lastSeq) return;
  if (Number.isSafeInteger(m.seq)) lastSeq = Math.max(lastSeq, m.seq);
  api.input(m);
}
function channel(c) {
  if (c.label === 'move') moves = c;
  else if (c.label === 'control') {
    chan = c;
    c.onopen = () => {
      if (chan === c && !(manual && role === 'host' && !local)) setLive(true);
    };
    c.onclose = () => {
      if (chan === c && !backup) setLive(false);
    };
  } else {
    c.close();
    return;
  }
  c.onmessage = (e) => {
    if ((c !== chan && c !== moves) || typeof e.data !== 'string' || e.data.length > 1024) return;
    try {
      received(JSON.parse(e.data), c === moves);
    } catch {}
  };
}
function peer(session) {
  sid = session;
  begin = Date.now();
  const p = (pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: 'max-bundle' }));
  p.onicecandidate = ({ candidate }) => {
    if (!manual && candidate && pc === p) api.signal({ t: 'ice', sid, candidate: candidate.toJSON() });
  };
  p.ondatachannel = (e) => {
    if (pc === p) channel(e.channel);
  };
  p.ontrack = (e) => {
    if (p !== pc || role !== 'view') return;
    if ('jitterBufferTarget' in e.receiver)
      try {
        e.receiver.jitterBufferTarget = 0;
      } catch {}
    video.srcObject = new MediaStream([e.track]);
    video.requestVideoFrameCallback(() => {
      if (p !== pc) return;
      firstFrame = true;
      if (live) $('recovery').hidden = true;
    });
    video.play().catch(() => {});
  };
  if (role === 'host') {
    channel(p.createDataChannel('control'));
    channel(p.createDataChannel('move', { ordered: false, maxRetransmits: 0 }));
  }
  return p;
}
async function tune(mode) {
  const [width, height, fps, rate] = modes[profile(mode)];
  const track = local?.getVideoTracks()[0];
  if (!track) return;
  track.contentHint = mode === 'fast' ? 'motion' : 'detail';
  await track
    .applyConstraints({
      width: { max: width },
      height: { max: height },
      frameRate: { max: fps, ideal: fps },
    })
    .catch(() => {});
  const sender = pc?.getSenders().find((s) => s.track === track);
  if (!sender) return;
  const opts = sender.getParameters();
  if (opts.encodings?.length) {
    opts.encodings[0].maxBitrate = rate;
    opts.encodings[0].maxFramerate = fps;
    opts.degradationPreference = mode === 'fast' ? 'maintain-framerate' : 'balanced';
    await sender.setParameters(opts).catch(() => {});
  }
}
async function setupManual(m) {
  const p = peer(m.id);
  if (role === 'host') {
    p.addTransceiver('video', { direction: 'sendonly' });
    await p.setLocalDescription(await p.createOffer());
  } else {
    await p.setRemoteDescription({ type: 'offer', sdp: m.sdp });
    await p.setLocalDescription(await p.createAnswer());
  }
  if (p.iceGatheringState !== 'complete') {
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        p.removeEventListener('icegatheringstatechange', changed);
        resolve();
      };
      const changed = () => {
        if (p.iceGatheringState === 'complete') done();
      };
      const timer = setTimeout(done, 9500);
      p.addEventListener('icegatheringstatechange', changed);
    });
  }
  if (pc !== p) return;
  if (!p.localDescription.sdp.includes('a=candidate:'))
    throw Error('Нет сетевых адресов для прямой связи. Попробуй Tailscale или WSS.');
  const result = await api.directCode(p.localDescription.sdp);
  if (pc !== p || live) return;
  if (result.error) throw Error(result.error);
  $('status').textContent = 'Обмен кодами';
  if (role === 'host') {
    lobby(
      'Прямое соединение',
      'Отправь приглашение',
      'Отправь код FD2 в личном чате. Вставь ответ FDR от собеседника и сверь номер. Экран пока закрыт.',
    );
    $('replyBox').hidden = false;
  } else {
    lobby(
      'Прямое соединение',
      'Отправь ответ',
      'Передай владельцу код FDR и сравни с ним этот номер голосом. После подтверждения откроется экран.',
    );
    $('verify').hidden = false;
    $('verify').textContent = result.number;
    resetCopy();
  }
  $('copy').hidden = false;
}
async function finishManual(sdp) {
  const p = pc;
  try {
    await p.setRemoteDescription({ type: 'answer', sdp });
    if (pc !== p) return;
    const transport = () => {
      if (pc === p && ['connected', 'completed'].includes(p.iceConnectionState)) {
        msg('Открываю защищённый канал…');
        api.directPhase('transport');
      }
    };
    p.oniceconnectionstatechange = transport;
    transport();
    if (p.connectionState !== 'connected') {
      await new Promise((resolve) => {
        const changed = () => {
          if (pc !== p || ['connected', 'closed', 'failed'].includes(p.connectionState)) done();
        };
        const done = () => {
          clearTimeout(timer);
          p.removeEventListener('connectionstatechange', changed);
          resolve();
        };
        const timer = setTimeout(done, 34500);
        p.addEventListener('connectionstatechange', changed);
        changed();
      });
    }
    if (pc !== p || p.connectionState !== 'connected') return;
    p.oniceconnectionstatechange = null;
    api.directPhase('capture');
    msg('Подключено. Запускаю показ…');
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 60, max: 60 } },
      audio: false,
    });
    if (pc !== p) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const track = stream.getVideoTracks()[0];
    track.onended = () => {
      if (local === stream) api.stop();
    };
    try {
      await p
        .getTransceivers()
        .find((t) => t.receiver.track.kind === 'video')
        .sender.replaceTrack(track);
    } catch (error) {
      track.stop();
      throw error;
    }
    if (pc !== p) {
      track.stop();
      return;
    }
    local = stream;
    if (chan?.readyState === 'open') setLive(true);
    await tune('normal');
  } catch (e) {
    if (pc !== p) return;
    if (p.connectionState === 'connected') {
      send({ t: 'hangup' });
      api.stop();
      end('D04 · Канал открыт, но захват экрана не запустился. Проверь основной монитор.');
    } else fatal(e);
  }
}
async function capture(mode) {
  dispose();
  const v = version;
  if (!local) {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 60, max: 60 } },
      audio: false,
    });
    if (v !== version) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    local = stream;
    local.getVideoTracks()[0].onended = () => {
      if (local === stream) api.stop();
    };
  }
  const track = local.getVideoTracks()[0];
  track.contentHint = 'detail';
  track.enabled = !paused;
  const p = peer(id());
  p.addTrack(track, local);
  await tune(mode);
  if (p !== pc) return;
  const offer = await p.createOffer();
  if (p !== pc) return;
  await p.setLocalDescription(offer);
  if (p !== pc) return;
  api.signal({ t: 'offer', sid, control, sdp: offer.sdp });
  await tune(mode);
}
async function remote(p, type, sdp) {
  await p.setRemoteDescription({ type, sdp });
  if (p !== pc) return;
  for (const c of pending.splice(0)) await p.addIceCandidate(c).catch(() => {});
}
async function onSignal(m) {
  if (m.t === 'synced') {
    if (role === 'view' && !live) request(true);
    return;
  }
  if (m.t === 'offer' && role === 'view') {
    dispose();
    if (!$('viewer').hidden) {
      $('recovery').hidden = false;
      $('recovery').textContent = 'Подключаю видео…';
    }
    control = m.control === true;
    msg('Подключаю видео…');
    $('verify').hidden = true;
    $('detail').textContent = '';
    const p = peer(m.sid);
    await remote(p, 'offer', m.sdp);
    if (pc !== p) return;
    const answer = await p.createAnswer();
    if (pc !== p) return;
    await p.setLocalDescription(answer);
    if (pc !== p) return;
    api.signal({ t: 'answer', sid, sdp: answer.sdp });
    return;
  }
  if (!sid || m.sid !== sid) return;
  if (m.t === 'backup' && role === 'host' && !backup) {
    enableBackup();
    return;
  }
  if (backup) {
    if (m.t === 'ack' && role === 'host') {
      ack = true;
      lastSeen = Date.now();
    }
    if (m.t === 'chunk' && role === 'view') showChunk(m);
    if (m.t === 'action') received(m.m);
    return;
  }
  if (!pc) return;
  if (m.t === 'answer' && role === 'host') await remote(pc, 'answer', m.sdp);
  if (m.t === 'ice') {
    if (!pc.remoteDescription) {
      if (pending.length < 100) pending.push(m.candidate);
    } else await pc.addIceCandidate(m.candidate).catch(() => {});
  }
}
// Emergency path for VPN adapters without a usable ICE route. One frame in flight.
function enableBackup() {
  backup = true;
  begin = lastSeen = Date.now();
  const old = pc;
  pc = chan = moves = null;
  old?.close();
  if (role === 'view') {
    api.signal({ t: 'backup', sid });
    msg('Пробую резервный канал…');
    video.srcObject = null;
    frame.hidden = false;
    video.hidden = true;
    return;
  }
  video.srcObject = local;
  video.play().catch(() => {});
  const canvas = document.createElement('canvas'),
    ctx = canvas.getContext('2d', { alpha: false });
  backupTimer = setInterval(() => {
    if (!backup || !video.videoWidth || (!ack && Date.now() - frameTime < 1800)) return;
    const scale = Math.min(1, 1280 / video.videoWidth, 720 / video.videoHeight);
    const w = Math.round(video.videoWidth * scale),
      h = Math.round(video.videoHeight * scale);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    let data = canvas.toDataURL('image/jpeg', 0.65).split(',')[1];
    if (data.length > 160000) data = canvas.toDataURL('image/jpeg', 0.32).split(',')[1];
    if (data.length > 240000) return;
    for (let i = 0; i < data.length; i += 40000)
      api.signal({
        t: 'chunk',
        sid,
        first: i === 0,
        last: i + 40000 >= data.length,
        data: data.slice(i, i + 40000),
      });
    ack = false;
    frameTime = Date.now();
  }, 84);
  setLive(true);
}
function showChunk(m) {
  if (recovering) return;
  if (typeof m.data !== 'string' || m.data.length > 40000) return;
  if (m.first) parts = '';
  if (parts.length > 200000) return;
  parts += m.data;
  if (m.last) {
    frame.src = 'data:image/jpeg;base64,' + parts;
    parts = '';
    painted++;
    lastSeen = Date.now();
    setLive(true);
    api.signal({ t: 'ack', sid });
  }
}
async function stats() {
  const p = pc;
  if (!p || role !== 'view' || !live) return;
  const report = await p.getStats();
  if (pc !== p || !live) return;
  let info;
  for (const r of report.values()) {
    if (r.type === 'transport') {
      const pair = report.get(r.selectedCandidatePairId);
      if (pair)
        net = [pair.localCandidateId, pair.remoteCandidateId].some(
          (k) => report.get(k)?.candidateType === 'relay',
        )
          ? 'TURN'
          : 'P2P';
    }
    if (r.type === 'inbound-rtp' && r.kind === 'video') info = r;
  }
  if (!info) return;
  const delta = sampleVideo(info, previous);
  previous = info;
  const codec = report.get(info.codecId)?.mimeType?.split('/')[1] || '';
  $('route').textContent = net + ' · ' + codec;
  $('size').textContent = (info.frameWidth || 0) + ' × ' + (info.frameHeight || 0);
  $('loss').textContent = delta?.loss != null ? (delta.loss * 100).toFixed(1) + ' %' : '—';
  $('decode').textContent = delta?.decode != null ? delta.decode.toFixed(1) + ' мс' : '—';
  $('stats').textContent = [
    net,
    Math.round(info.framesPerSecond || 0) + ' FPS',
    rtt + ' мс',
    (delta?.mbps || 0).toFixed(1) + ' Мбит/с',
  ].join(' · ');
  if ($('profile').value === 'auto' && delta && !paused) {
    const mode = adaptive.observe(delta.loss, rtt, delta.decode);
    if (mode) send({ t: 'quality', mode });
  }
  if (info.framesDecoded > latestFrame || paused) {
    latestFrame = info.framesDecoded;
    progressAt = Date.now();
  }
  // A quiet desktop can legitimately stop producing frames. Only react when packets still arrive.
  if (!manual && !paused && Date.now() - progressAt > 8500 && delta?.mbps > 0.15) setLive(false);
}
setInterval(() => {
  if (role) updateClock();
  if (!role || !sid) return;
  if (manual && !live) {
    if (!started && role === 'view' && pc?.connectionState === 'failed') {
      api.stop();
      end('D02 · Не удалось связаться с владельцем. Создайте новые коды или используйте Tailscale.');
      return;
    }
    if (started && chan?.readyState === 'open') send({ t: 'ping', at: Date.now() });
    return;
  }
  const now = Date.now();
  if (live) {
    if (role === 'view') {
      if (!backup && !paused && !firstFrame && now - progressAt > 12000) {
        if (manual) {
          send({ t: 'hangup' });
          api.stop();
          end('D04 · Канал открыт, но видео не пришло. Проверь захват экрана на первом ПК.');
        } else setLive(false);
        return;
      }
      plot();
    }
    if (now - lastSeen > 6500) {
      setLive(false);
      begin = now;
      return;
    }
    send({ t: 'ping', at: now });
    if (role === 'view' && backup) {
      $('route').textContent = 'Резерв · JPEG';
      $('size').textContent = frame.naturalWidth + ' × ' + frame.naturalHeight;
      $('loss').textContent = $('decode').textContent = '—';
      $('stats').textContent = 'Резерв · ' + (painted - lastPaint) + ' FPS · ' + rtt + ' мс RTT';
      lastPaint = painted;
    } else stats().catch(() => {});
  } else if (role === 'view') {
    if (recovering) {
      if (now - requestTime > 5000) request(true);
      return;
    }
    if (!backup && now - begin > 8500) enableBackup();
    else if (backup && now - begin > 6500 && now - requestTime > 6500) request(true);
  }
}, 1000);
function position(e, clamp = false) {
  const r = stage.getBoundingClientRect();
  const w = backup ? frame.naturalWidth : video.videoWidth,
    h = backup ? frame.naturalHeight : video.videoHeight;
  if (!w || !h || !$('recovery').hidden) return;
  const scale = Math.min(r.width / w, r.height / h);
  let x = (e.clientX - r.left - r.width / 2) / (w * scale) + 0.5,
    y = (e.clientY - r.top - r.height / 2) / (h * scale) + 0.5;
  if (!clamp && (x < 0 || x > 1 || y < 0 || y > 1)) return;
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), seq: ++seq };
}
let lastMove = 0;
stage.onpointermove = (e) => {
  if (!live || paused || !control || performance.now() - lastMove < (backup ? 22 : 5)) return;
  const point = position(e, !!e.buttons);
  if (point) {
    lastMove = performance.now();
    send({ t: 'move', ...point });
  }
};
stage.onpointerdown = stage.onpointerup = (e) => {
  if (!live || paused || !control) return;
  e.preventDefault();
  stage.focus();
  const down = e.type === 'pointerdown',
    point = position(e, !down);
  if (!point) return;
  if (down) stage.setPointerCapture(e.pointerId);
  send({ t: 'button', down, i: e.button, ...point });
};
stage.oncontextmenu = (e) => e.preventDefault();
stage.onwheel = (e) => {
  e.preventDefault();
  const p = position(e);
  if (!paused && control && live && p && e.deltaY)
    send({ t: 'wheel', delta: e.deltaY > 0 ? -120 : 120, ...p });
};
document.addEventListener(
  'keydown',
  (event) => {
    if ($('viewer').hidden || (event.code !== 'F11' && event.code !== 'Escape')) return;
    if (event.code === 'Escape' && $('metrics').hidden && !fullscreen) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (event.code === 'Escape' && !$('metrics').hidden) toggleStats(false);
    else $('full').click();
  },
  true,
);
stage.onkeydown = stage.onkeyup = (e) => {
  if (e.code === 'F11' || !$('recovery').hidden) return;
  if (!control || paused || !live) return;
  e.preventDefault();
  send({ t: 'key', code: e.code, down: e.type === 'keydown' });
};
stage.onblur =
  stage.onpointercancel =
  window.onblur =
    () => {
      if (role === 'view' && live) send({ t: 'release' });
    };
refresh();

// Render once, so the idle window and a captured host desktop need no animation loop.
function drawSignal(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);
  let seed = 488;
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const glow = (x, y, r, color) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'transparent');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  };
  ctx.globalCompositeOperation = 'lighter';
  glow(412, 103, 112, '#00cbf824');
  glow(672, 67, 133, '#6f43fc31');
  for (let i = 0; i < 620; i++) {
    ctx.fillStyle = 'rgba(153,205,252,' + rand() * 0.36 + ')';
    const r = rand() * 1.6;
    ctx.fillRect(rand() * 860, rand() * 157, r, r);
  }
  const gradient = ctx.createLinearGradient(170, 0, 860, 0);
  for (const [x, c] of [
    [0, '#2bf7dc'],
    [0.28, '#20e5d3'],
    [0.51, '#359cfb'],
    [0.76, '#9072ff'],
    [1, '#c667f7'],
  ])
    gradient.addColorStop(x, c);
  ctx.strokeStyle = ctx.fillStyle = gradient;
  function wave(x, t) {
    return (
      101 +
      Math.sin(x * 0.013 + 2 * t) * 19 -
      Math.exp(-(((x - 393 - 88 * t) / 98) ** 2)) * (53 - 80 * t) +
      Math.exp(-(((x - 540 + 65 * t) / 78) ** 2)) * (17 - 56 * t) -
      Math.exp(-(((x - 676 - 95 * t) / 100) ** 2)) * (85 - 98 * t) +
      12 * t
    );
  }
  for (let i = 0; i <= 52; i++) {
    const t = i / 52;
    ctx.beginPath();
    for (let x = 0; x <= 860; x += 2) ctx.lineTo(x, wave(x, t));
    ctx.lineWidth = i === 0 ? 1.4 : 0.65;
    ctx.globalAlpha = i === 0 ? 0.85 : 0.22 - 0.16 * t;
    ctx.stroke();
    ctx.globalAlpha = 0.72 - 0.35 * t;
    const r = i % 6 === 0 ? 1.45 : 0.95;
    for (let x = 0; x <= 860; x += 5) ctx.fillRect(x + (i % 5), wave(x + (i % 5), t), r, r);
  }
  for (let i = 0; i < 1300; i++) {
    const x = rand() * 860;
    ctx.globalAlpha = rand() * 0.78;
    ctx.fillRect(x, wave(x, rand()) + (rand() - 0.5) * 56, 1.3, 1.3);
  }
  ctx.globalAlpha = 1;
  for (const [x, t] of [
    [297, 0],
    [399, 0],
    [467, 0.68],
    [544, 0.23],
    [627, 0.4],
    [693, 0],
    [785, 0.32],
  ]) {
    const y = wave(x, t);
    glow(x, y, 24, x < 510 ? '#2fffee80' : '#8666ff9e');
    glow(x, y, 6, '#acddff');
    ctx.fillStyle = '#edffff';
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, 2 * Math.PI);
    ctx.fill();
    if (t === 0) {
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, 2 * Math.PI);
      ctx.lineWidth = 0.85;
      ctx.stroke();
    }
  }
}
drawSignal($('wave'));

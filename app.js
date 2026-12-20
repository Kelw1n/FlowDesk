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
function network() {
  const v = $('network').value;
  $('manualHint').hidden = v !== 'direct';
  $('own').disabled = v === 'direct';
  if (v === 'direct') $('own').checked = false;
  $('cloud').hidden = v !== 'cloud';
  $('local').hidden = ['cloud', 'direct'].includes(v);
  const list = ips.filter((ip) => v !== 'vpn' || ip.startsWith('100.'));
  $('ip').replaceChildren(...list.map((ip) => new Option(ip, ip)));
  if (!list.length)
    $('ip').add(new Option(v === 'vpn' ? 'Включи Tailscale на этом ПК' : 'Нет доступных IPv4', ''));
  $('host').disabled = !['cloud', 'direct'].includes(v) && !list.length;
}
async function refresh() {
  const data = await api.init();
  ips = data.ips;
  if (!$('updates').classList.contains('new'))
    $('updates').textContent = 'v' + data.appVersion + ' · Обновления';
  $('installed').textContent = 'Установлена версия ' + data.appVersion + '.';
  $('pauseHint').textContent = data.pauseKey ? 'Пауза и продолжение · Ctrl + Alt + Shift + F10' : '';
  network();
  $('hotkey').textContent = data.hotkey
    ? 'Остановить · Ctrl + Alt + Shift + F12'
    : 'Остановка кнопкой в окне';
}
$('network').onchange = $('rescan').onclick = refresh;
$('quality').onchange = () => {
  $('qualityHint').textContent = {
    auto: 'Если сеть замедлится, программа снизит нагрузку и вернёт качество, когда связь улучшится.',
    normal: 'Для повседневной работы. До 10 Мбит/с.',
    low: 'Для нестабильного Wi-Fi и мобильной сети. До 1,6 Мбит/с.',
    detail: 'Для мелкого текста и больших экранов. До 18 Мбит/с.',
    fast: 'Приоритет плавности движения. До 4,5 Мбит/с.',
  }[$('quality').value];
};
$('pause').onclick = () => api.pause();
$('accept').onclick = async () => {
  $('accept').disabled = true;
  const error = await api.acceptDirect($('reply').value);
  $('replyError').textContent = error || '';
  $('accept').disabled = false;
};
$('reply').onkeydown = (e) => {
  if (e.key === 'Enter') $('accept').click();
};
function toggleStats(open) {
  $('metrics').hidden = !open;
  $('meters').setAttribute('aria-expanded', String(open));
  if (!open) stage.focus();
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
  ctx.strokeStyle = '#adfa79';
  ctx.stroke();
  $('latency').textContent = rtt + ' мс';
}
function privacy(value) {
  paused = value === true;
  if (role === 'view') {
    $('curtain').hidden = !paused;
    return;
  }
  if (local) for (const track of local.getVideoTracks()) track.enabled = !paused;
  if (!live) return;
  $('pause').textContent = paused ? 'Продолжить показ' : 'Приостановить показ';
  $('status').textContent = paused ? 'Пауза' : 'Идёт сеанс';
  msg(paused ? 'Показ на паузе' : control ? 'Компьютером управляют' : 'Экран транслируется');
  $('detail').textContent = paused
    ? 'Гость не видит экран и не может управлять компьютером.'
    : (backup ? 'Резервная передача. ' : '') + 'Нажми «Отключить», чтобы остановить сеанс.';
  send({ t: 'privacy', paused });
}

$('help').onclick = () => $('guide').showModal();
$('done').onclick = () => $('guide').close();
$('profile').innerHTML = $('quality').innerHTML;
$('profile').onchange = () => {
  adaptive = new Quality();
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
  if ((manual || role === 'host') && live) send({ t: 'hangup' });
  api.stop();
};
$('copy').onclick = async () => {
  if (await api.copy()) {
    $('copy').textContent = 'Скопировано · буфер очистится через минуту';
    clearTimeout(copyNotice);
    copyNotice = setTimeout(
      () =>
        ($('copy').textContent =
          manual && role === 'view' ? 'Скопировать ответ' : 'Скопировать приглашение'),
      3000,
    );
  }
};
function start(side) {
  if (role) return;
  role = side;
  manual =
    role === 'host' ? $('network').value === 'direct' : $('invite').value.trim().startsWith('FD2.');
  clearTimeout(copyNotice);
  $('copy').textContent = 'Скопировать приглашение';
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
  $('note').classList.remove('error');
  $('fix').hidden = true;
  $('note').textContent = 'Не передавай приглашение посторонним.';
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
    key: $('key').value,
    ip: $('ip').value,
    invite: $('invite').value.trim(),
  });
  $('invite').value = $('key').value = '';
}
function dispose(all = false) {
  version++;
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
  $('status').classList.remove('on');
  $('status').textContent = 'Доступ закрыт';
  $('note').classList.toggle('error', !!reason);
  $('note').textContent = reason || 'Сеанс остановлен.';
  $('fix').hidden = !/^D0[1-4]/.test(reason || '');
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
    $('restart').hidden = m.state !== 'ready';
    $('restart').disabled = !!role;
    $('getFull').hidden = m.state !== 'full';
    if (['ready', 'full'].includes(m.state)) {
      $('updates').textContent = 'Обновление · ' + m.version;
      $('updates').classList.add('new');
    }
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
    setupManual(m).catch(fatal);
  }
  if (m.t === 'directAnswer') {
    $('replyBox').hidden = $('copy').hidden = true;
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
    if (!m.own && !deadline) deadline = Date.now() + 600000;
    updateClock();
    $('status').textContent = 'Доступ открыт';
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
    capture(m.mode).catch(fatal);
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
  if (!ok) {
    $('ownerActions').hidden = true;
    if (!manual && role === 'view' && sid) {
      recovering = true;
      begin = Date.now();
      request(true);
    }
    $('recovery').hidden = false;
    $('recovery').textContent = 'Восстанавливаю соединение…';
    if (role === 'host') msg('Восстанавливаю соединение…');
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
    $('ownerActions').hidden = false;
    privacy(paused);
  } else {
    $('curtain').hidden = !paused;
    $('retry').hidden = manual;
    if (manual) {
      send({ t: 'quality', mode: $('profile').value });
      const connectedPeer = pc;
      setTimeout(() => {
        if (pc === connectedPeer && live) send({ t: 'quality', mode: $('profile').value });
      }, 1500);
    }
    $('lobby').hidden = $('home').hidden = true;
    $('viewer').hidden = false;
    $('access').textContent = control ? 'Управление' : 'Просмотр';
    $('access').classList.add('on');
    $('profile').disabled = backup;
    $('stats').textContent = '';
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
    $('copy').textContent = 'Скопировать ответ';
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
    control = m.control === true;
    msg('Подключаю видео…');
    $('verify').textContent = '';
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
  if (pc !== p) return;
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
    if (role === 'view') plot();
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
  if (!w || !h) return;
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
stage.onkeydown = stage.onkeyup = (e) => {
  if (e.code === 'Escape' && !$('metrics').hidden) {
    toggleStats(false);
    return;
  }
  if (e.code === 'F11') {
    e.preventDefault();
    if (e.type === 'keydown' && !e.repeat) api.fullscreen();
    return;
  }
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

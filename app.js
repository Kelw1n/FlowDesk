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
// Only display preferences survive a restart. Connection details stay in memory.
function preference(key, value) {
  try {
    if (value !== undefined) localStorage.setItem(key, value);
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function applyTheme(dark) {
  document.documentElement.classList.toggle('dark', dark);
  $('themeSymbol').setAttribute('href', dark ? '#sun' : '#moon');
  $('theme').title = dark ? 'Включить светлую тему' : 'Включить тёмную тему';
  $('theme').setAttribute('aria-label', $('theme').title);
  api.theme(dark ? 'dark' : 'light');
}
let themeSpinTimer, themeFadeTimer;
$('theme').onclick = () => {
  const dark = !document.documentElement.classList.contains('dark');
  preference('theme', dark ? 'dark' : 'light');
  const reduce =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const spinIcon = () => {
    if (reduce || typeof setTimeout !== 'function') return;
    const btn = $('theme');
    btn.classList.remove?.('spinning');
    void btn.offsetWidth;
    btn.classList.add?.('spinning');
    clearTimeout(themeSpinTimer);
    themeSpinTimer = setTimeout(() => btn.classList.remove?.('spinning'), 500);
  };
  if (!reduce && typeof document.startViewTransition === 'function') {
    const rect = $('theme').getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );
    const transition = document.startViewTransition(() => {
      applyTheme(dark);
    });
    spinIcon();
    transition.ready
      .then(() => {
        document.documentElement.animate(
          {
            clipPath: [
              `circle(0px at ${x}px ${y}px)`,
              `circle(${endRadius}px at ${x}px ${y}px)`,
            ],
          },
          {
            duration: 480,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)',
          },
        );
      })
      .catch(() => {});
    return;
  }
  if (!reduce && typeof setTimeout === 'function') {
    document.documentElement.classList.add?.('theme-fade');
    clearTimeout(themeFadeTimer);
    themeFadeTimer = setTimeout(
      () => document.documentElement.classList.remove?.('theme-fade'),
      360,
    );
  }
  applyTheme(dark);
  spinIcon();
};
applyTheme(preference('theme') !== 'light');
$('toTray').onclick = () => api.tray?.();
const savedTrayMode = preference('minimizeToTray') !== 'false';
$('minimizeTrayToggle').checked = savedTrayMode;
api.trayMode?.(savedTrayMode);
$('minimizeTrayToggle').onchange = () => {
  const enabled = $('minimizeTrayToggle').checked;
  preference('minimizeToTray', String(enabled));
  api.trayMode?.(enabled);
};
$('autostartToggle').onchange = async () => {
  const res = await api.setAutostart?.($('autostartToggle').checked);
  if (res) $('autostartToggle').checked = !!res.enabled;
};
const savedQuality = preference('quality');
if (Object.hasOwn(modes, savedQuality)) $('quality').value = savedQuality;
$('acceptIncoming').checked = preference('acceptIncoming') !== 'false';
$('shareAudio').checked = preference('shareAudio') === 'true';
$('shareClipboard').checked = preference('shareClipboard') === 'true';
function pushHostPrefs() {
  api.hostPrefs?.({
    control: $('control').checked,
    audio: $('shareAudio').checked,
    clipboard: $('shareClipboard').checked,
    displayId: Number($('hostDisplay').value) || undefined,
    acceptIncoming: $('acceptIncoming').checked,
  });
}
$('acceptIncoming').onchange = () => {
  preference('acceptIncoming', String($('acceptIncoming').checked));
  pushHostPrefs();
};
$('control').onchange = pushHostPrefs;
$('hostDisplay').onchange = pushHostPrefs;
$('shareAudio').onchange = () => {
  preference('shareAudio', String($('shareAudio').checked));
  pushHostPrefs();
};
$('shareClipboard').onchange = () => {
  preference('shareClipboard', String($('shareClipboard').checked));
  pushHostPrefs();
};
let qualityConfirmed = false;
let frameExpected = 0,
  lastRepair = 0,
  lastPresented = 0,
  paintCallback,
  replacement,
  refreshing = false,
  repairTimer,
  repairPending = false,
  repairFailed = false,
  repairCount = 0,
  decodeTicket = 0,
  jpegWidth = 1280,
  quickAcks = 0,
  pendingMove = null,
  moveFlushTimer = null;
let inputEnabled = true,
  requestedProfile = 'normal',
  tuning = Promise.resolve();
let quickMode = false,
  signalOnly = false,
  quickRetry = 0,
  relayOnly = false,
  uipiBlocked = false,
  deviceInfo = null,
  displays = [],
  activeDisplayId,
  activeTargetId = '',
  peerProof = null,
  audioEnabled = false,
  audioMuted = false,
  clipboardEnabled = false,
  remoteClipboardAvailable = false,
  remoteStream = null,
  renamingContactId = '',
  selectedCardId = '',
  latestUpdateVersion = '',
  dismissedUpdateVersion = '',
  actualScale = false,
  chatHistory = [],
  chatUnread = 0,
  lastAttemptedNumericId = '',
  toastTimer,
  toastActionFn = null,
  fsHideTimer,
  copyIdTimer;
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
let fileNoteTimer;
const files =
  typeof fileTransfer === 'function'
    ? fileTransfer({
        api,
        active: () => live && !backup && !paused && !!role,
        show(task, text, finished = false) {
          clearTimeout(fileNoteTimer);
          $('fileTray').hidden = false;
          $('fileLabel').textContent = task.name;
          $('fileLabel').title = task.name;
          $('fileStatus').textContent = text;
          $('fileCancel').textContent = finished ? 'Закрыть' : 'Отменить';
          $('fileProgress').value = task.size ? task.done / task.size : 0;
          $('fileProgress').hidden = finished;
          $('fileCancel').onclick = () => {
            if (finished) $('fileTray').hidden = true;
            else files.cancel();
          };
          if (finished) fileNoteTimer = setTimeout(() => ($('fileTray').hidden = true), 5500);
        },
      })
    : null;
function fileButtons() {
  for (const key of ['hostFile', 'viewFile']) {
    $(key).hidden = !files?.ready() || role !== (key === 'hostFile' ? 'host' : 'view');
  }
  chatButtons();
}
function chatButtons() {
  const show = live && !!role;
  $('hostChat').hidden = !show || role !== 'host';
  $('chatBtn').hidden = !show || role !== 'view';
  updateChatBadges();
}
function updateChatBadges() {
  const label = chatUnread > 99 ? '99+' : String(chatUnread);
  for (const badgeId of ['chatBadge', 'hostChatBadge']) {
    $(badgeId).hidden = !chatUnread;
    $(badgeId).textContent = label;
  }
}
function showToast(text, actionLabel = '', onAction = null) {
  if (typeof clearTimeout === 'function') clearTimeout(toastTimer);
  $('toastText').textContent = text;
  toastActionFn = typeof onAction === 'function' ? onAction : null;
  $('toastAction').hidden = !toastActionFn || !actionLabel;
  if (actionLabel) $('toastAction').textContent = actionLabel;
  $('toast').hidden = false;
  if (typeof setTimeout === 'function') {
    toastTimer = setTimeout(() => {
      $('toast').hidden = true;
      toastActionFn = null;
    }, 4500);
  }
}
$('toastAction').onclick = () => {
  const fn = toastActionFn;
  toastActionFn = null;
  if (typeof clearTimeout === 'function') clearTimeout(toastTimer);
  $('toast').hidden = true;
  if (fn) fn();
};
function renderChat() {
  if (typeof document.createElement !== 'function') return;
  $('chatEmpty').hidden = !!chatHistory.length;
  $('chatMessages').replaceChildren(
    ...chatHistory.map((item) => {
      const bubble = makeEl('div', 'chatMsg' + (item.mine ? ' mine' : ''), item.text);
      bubble.appendChild(makeEl('small', '', item.time));
      return bubble;
    }),
  );
  $('chatMessages').scrollTop = $('chatMessages').scrollHeight || 0;
}
function toggleChat(open) {
  if (open && role === 'view') {
    if (!$('metrics').hidden) toggleStats(false);
    if (!$('keysMenu').hidden) toggleKeys(false);
    if (live && control) send({ t: 'release' });
  }
  $('chatPanel').hidden = !open;
  $('chatBtn').setAttribute('aria-expanded', String(open));
  if (open) {
    chatUnread = 0;
    updateChatBadges();
    renderChat();
    $('chatInput').focus();
  } else if (role === 'view' && !$('viewer').hidden) {
    stage.focus();
  }
}
function appendChat(mine, text) {
  const clean = String(text || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 1000);
  if (!clean) return;
  const now = new Date();
  const time =
    String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  chatHistory.push({ mine: !!mine, text: clean, time });
  if (chatHistory.length > 200) chatHistory.shift();
  renderChat();
  if (!mine && $('chatPanel').hidden) {
    chatUnread++;
    updateChatBadges();
    api.notifyChat?.(clean);
  }
}
$('chatBtn').onclick = $('hostChat').onclick = () => {
  if (live && role) toggleChat($('chatPanel').hidden);
};
$('chatClose').onclick = () => toggleChat(false);
$('chatForm').onsubmit = (e) => {
  e.preventDefault?.();
  if (!live || !role) return;
  const text = $('chatInput').value.trim().slice(0, 1000);
  if (!text) return;
  $('chatInput').value = '';
  send({ t: 'chat', text });
  appendChat(true, text);
};
function setScale(actual) {
  actualScale = !!actual;
  stage.classList.toggle('actual', actualScale);
  $('scaleBtn').setAttribute('aria-pressed', String(actualScale));
  $('scaleLabel').textContent = actualScale ? '1:1' : 'По окну';
  $('scaleBtn').title = actualScale
    ? 'Вписать удалённый экран в окно'
    : 'Показать в реальном масштабе 1:1';
}
$('scaleBtn').onclick = () => {
  setScale(!actualScale);
  stage.focus();
};
$('shotBtn').onclick = async () => {
  if (role !== 'view' || !live || paused) return;
  const source = backup ? frame : video;
  const w = backup ? source.naturalWidth : source.videoWidth;
  const h = backup ? source.naturalHeight : source.videoHeight;
  if (!w || !h) return showToast('Нет кадра для скриншота.');
  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/png');
    const res = await api.saveScreenshot?.(dataUrl);
    if (res?.ok) {
      showToast('Скриншот сохранён · ' + res.name, 'Открыть', () => api.revealScreenshot?.());
    } else {
      showToast(res?.error || 'Не удалось сохранить скриншот.');
    }
  } catch {
    showToast('Не удалось сохранить скриншот.');
  }
  stage.focus();
};
function setFsNavHidden(hidden) {
  const nav = $('viewer').querySelector?.('nav');
  if (nav) nav.classList.toggle('navHidden', !!hidden);
}
function scheduleFsHide(delay = 2200) {
  if (typeof clearTimeout === 'function') clearTimeout(fsHideTimer);
  if (
    !fullscreen ||
    !$('metrics').hidden ||
    !$('keysMenu').hidden ||
    !$('chatPanel').hidden ||
    typeof setTimeout !== 'function'
  ) {
    setFsNavHidden(false);
    return;
  }
  fsHideTimer = setTimeout(() => {
    if (fullscreen && $('metrics').hidden && $('keysMenu').hidden && $('chatPanel').hidden) {
      setFsNavHidden(true);
    }
  }, delay);
}
$('viewer').onpointermove = (e) => {
  if (!fullscreen) return;
  if (e.clientY <= 8) {
    setFsNavHidden(false);
    if (typeof clearTimeout === 'function') clearTimeout(fsHideTimer);
  } else if (e.clientY > 58) {
    scheduleFsHide(1800);
  }
};
$('hostFile').onclick = $('viewFile').onclick = () => {
  if (role === 'view') toggleStats(false);
  void files?.send();
};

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
  $('sessionInfo').hidden = $('ownerActions').hidden = true;
};
let installedVersion = '',
  fullscreen = false,
  firstFrame = false;
function notice(message = 'Передавай приглашение только тому, кому доверяешь.', error = false) {
  $('dismiss').hidden = !error;
  $('note').textContent = message;
  $('note').classList.toggle('error', error);
  $('noticeSymbol').setAttribute('href', error ? '#warn' : '#shield');
  $('fix').hidden = !/^[DL]0[1-5]/.test(message);
}
$('dismiss').onclick = () => notice();
$('key').oninput = $('url').oninput = () => notice();
$('own').onchange = () => {
  $('ownWarning').hidden = !$('own').checked;
};
function cancelAction(label, icon = 'close') {
  $('cancelLabel').textContent = label;
  $('stopSymbol').setAttribute('href', '#' + icon);
}
for (const [button, mode] of [
  ['internetMode', 'id'],
  ['localMode', 'localId'],
]) {
  $(button).onclick = () => {
    if ($('network').value === mode) return;
    $('network').value = mode;
    $('network').onchange();
  };
}
// Only the idle mascot reacts to local pointer movement.
if (typeof window.matchMedia === 'function') {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const face = $('face');
  let tick;
  const resetFace = () => {
    cancelAnimationFrame(tick);
    tick = 0;
    face.removeAttribute('transform');
  };
  document.addEventListener('pointermove', (e) => {
    if (role || reduced.matches || tick || $('home').hidden) return;
    tick = requestAnimationFrame(() => {
      tick = 0;
      const rect = $('machine').getBoundingClientRect();
      const dx = e.clientX - rect.left - rect.width * 0.42,
        dy = e.clientY - rect.top - rect.height * 0.36;
      const distance = Math.max(150, Math.hypot(dx, dy));
      face.setAttribute(
        'transform',
        'translate(' + ((dx / distance) * 7).toFixed(1) + ' ' + ((dy / distance) * 4).toFixed(1) + ')',
      );
    });
  });
  document.documentElement.addEventListener('pointerleave', resetFace);
  reduced.addEventListener('change', resetFace);
}
function network(reset = false) {
  const v = $('network').value;
  const numeric = v === 'id' || v === 'localId';
  $('internetMode').setAttribute('aria-pressed', String(v === 'id'));
  $('localMode').setAttribute('aria-pressed', String(v === 'localId'));
  $('advanced').classList.toggle('selected', !numeric);
  $('routeName').textContent = numeric
    ? 'Другие'
    : $('network').selectedOptions[0].textContent.replace('Локальная сеть · FD1', 'Локально · FD1');
  $('acceptIncomingRow').hidden = v !== 'id';
  $('host').hidden = v === 'id';
  $('createLabel').textContent = v === 'localId' ? 'Показать локальный ID' : 'Создать приглашение';
  $('manualHint').hidden = v !== 'direct' && v !== 'id';
  $('manualHint').textContent =
    v === 'id'
      ? 'Компьютер доступен по постоянному ID, пока программа открыта. Незнакомые ПК требуют подтверждения.'
      : 'На обмен кодами есть 3 минуты. Вход нужно подтвердить.';
  $('ownRow').hidden = $('own').disabled = numeric || v === 'direct';
  if ($('own').disabled) $('own').checked = false;
  $('own').onchange();
  $('cloud').hidden = v !== 'cloud';
  $('local').hidden = ['cloud', 'direct', 'id'].includes(v);
  const old = $('ip').value;
  const list = ips.filter(({ ip }) => v !== 'vpn' || ip.startsWith('100.'));
  if (v === 'vpn')
    list.sort((a, b) => Number(/tailscale/i.test(b.name)) - Number(/tailscale/i.test(a.name)));
  $('ip').replaceChildren(...list.map(({ ip, name }) => new Option(ip + ' · ' + name, ip)));
  if (!reset && list.some((entry) => entry.ip === old)) $('ip').value = old;
  if (!list.length)
    $('ip').add(new Option(v === 'vpn' ? 'Включи Tailscale на этом ПК' : 'Нет доступных IPv4', ''));
  $('ip').disabled = !list.length;
  $('host').disabled = !['cloud', 'direct', 'id'].includes(v) && !list.length;
}
const formatId = (raw) => String(raw || '').replace(/(\d{3})(?=\d)/g, '$1 ');
function formatLastUsed(ts) {
  if (!ts) return '2× клик — подключиться';
  const dt = new Date(ts);
  if (Number.isNaN(dt.getTime())) return '2× клик — подключиться';
  const now = new Date();
  const time =
    String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0');
  const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((dayStart(now) - dayStart(dt)) / 86400000);
  if (diffDays === 0) return 'Сегодня, ' + time;
  if (diffDays === 1) return 'Вчера, ' + time;
  return dt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}
async function copyContactId(contactId) {
  const text = formatId(contactId);
  try {
    await navigator.clipboard.writeText(text);
    showToast('ID ' + text + ' скопирован');
  } catch {
    showToast('Не удалось скопировать ID');
  }
}
function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function makeIcon(symbolId) {
  if (typeof document.createElementNS !== 'function') return null;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#' + symbolId);
  svg.appendChild(use);
  return svg;
}
function connectToId(targetId) {
  if (role) return;
  $('devicesDialog').close?.();
  $('invite').value = formatId(targetId);
  $('invite').type = 'text';
  start('view');
}
function renderDisplays(list = displays, selected = activeDisplayId) {
  displays = Array.isArray(list) ? list : [];
  const multi = displays.length > 1;
  $('displayRow').hidden = !multi;
  $('liveDisplay').hidden = !multi || role !== 'host' || !live;
  if (!multi) return;
  const fill = (selectEl, chosen) => {
    const prev = chosen ?? Number(selectEl.value);
    selectEl.replaceChildren(
      ...displays.map((d) => new Option(d.name + ' · ' + d.size, String(d.id))),
    );
    const match = displays.find((d) => d.id === Number(prev)) || displays.find((d) => d.primary) || displays[0];
    if (match) selectEl.value = String(match.id);
  };
  fill($('hostDisplay'), selected);
  fill($('liveDisplay'), activeDisplayId);
}
function renderRemoteDisplays(list, chosen) {
  const multi = Array.isArray(list) && list.length > 1;
  $('remoteDisplay').hidden = !multi || role !== 'view' || !live || backup;
  if (!multi) return;
  $('remoteDisplay').replaceChildren(
    ...list.map((d) => new Option(d.name, String(d.id))),
  );
  const match = list.find((d) => d.id === Number(chosen)) || list.find((d) => d.primary) || list[0];
  if (match) $('remoteDisplay').value = String(match.id);
}
function renderDevice(info = deviceInfo) {
  if (!info || typeof document.createElement !== 'function') return;
  deviceInfo = info;
  const grouped = formatId(info.id);
  $('myIdBox').hidden = !info.id;
  $('myIdValue').textContent = grouped;
  $('dialogMyId').textContent = grouped || '—';
  if (document.activeElement !== $('myDeviceName')) $('myDeviceName').value = info.name || '';
  const contacts = Array.isArray(info.contacts) ? info.contacts : [];
  $('savedEmpty').hidden = !!contacts.length;
  $('recentHint').hidden = !contacts.length;
  $('contactsEmpty').hidden = !!contacts.length;
  $('contactSearch').hidden = contacts.length < 3;
  const query = String($('contactSearch').value || '').trim().toLowerCase();
  const queryDigits = query.replace(/[ -]/g, '');
  const filteredContacts = query
    ? contacts.filter(
        (c) =>
          c.name.toLowerCase().includes(query) ||
          (queryDigits && c.id.includes(queryDigits)),
      )
    : contacts;
  const selectCard = (id) => {
    selectedCardId = id;
    for (const node of $('savedList').children || []) {
      node.classList?.toggle?.('selected', node.dataset?.id === id);
    }
  };
  $('savedList').replaceChildren(
    ...contacts.map((c) => {
      const card = makeEl('div', 'pcCard' + (selectedCardId === c.id ? ' selected' : ''));
      card.tabIndex = 0;
      if (card.dataset) card.dataset.id = c.id;
      card.title = 'Дважды кликни, чтобы подключиться к ' + c.name;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', c.name + ', ID ' + formatId(c.id) + '. Двойной клик для подключения.');
      const top = makeEl('div', 'pcTop');
      const badge = makeEl('span', 'pcBadge');
      const monIcon = makeIcon('monitor');
      if (monIcon) badge.appendChild(monIcon);
      const actions = makeEl('div', 'pcActions');
      const stopBoth = (fn) => (e) => {
        e.stopPropagation();
        return fn(e);
      };
      const fav = makeEl('button', 'icon fav' + (c.favorite ? ' active' : ''));
      fav.type = 'button';
      fav.title = c.favorite ? 'Убрать из избранного' : 'В избранное';
      fav.setAttribute('aria-label', fav.title);
      const favIcon = makeIcon(c.favorite ? 'starFill' : 'starIcon');
      if (favIcon) fav.appendChild(favIcon);
      fav.ondblclick = (e) => e.stopPropagation();
      fav.onclick = stopBoth(async () => {
        const res = await api.contactSave?.({
          id: c.id,
          name: c.name,
          favorite: !c.favorite,
          keepOrder: true,
        });
        if (res?.device) renderDevice(res.device);
      });
      const edit = makeEl('button', 'icon');
      edit.type = 'button';
      edit.title = 'Переименовать';
      edit.setAttribute('aria-label', edit.title);
      const editIcon = makeIcon('editIcon');
      if (editIcon) edit.appendChild(editIcon);
      edit.ondblclick = (e) => e.stopPropagation();
      edit.onclick = stopBoth(() => {
        renamingContactId = c.id;
        $('renameInput').value = c.name;
        $('renameDialog').showModal?.();
        $('renameInput').focus();
        $('renameInput').select?.();
      });
      const del = makeEl('button', 'icon');
      del.type = 'button';
      del.title = 'Удалить';
      del.setAttribute('aria-label', del.title);
      const delIcon = makeIcon('trashIcon');
      if (delIcon) del.appendChild(delIcon);
      del.ondblclick = (e) => e.stopPropagation();
      del.onclick = stopBoth(async () => {
        const res = await api.contactDelete?.(c.id);
        if (res?.device) renderDevice(res.device);
      });
      const copyBtn = makeEl('button', 'icon');
      copyBtn.type = 'button';
      copyBtn.title = 'Скопировать ID';
      copyBtn.setAttribute('aria-label', copyBtn.title);
      const cpIcon = makeIcon('copyIcon');
      if (cpIcon) copyBtn.appendChild(cpIcon);
      copyBtn.ondblclick = (e) => e.stopPropagation();
      copyBtn.onclick = stopBoth(() => void copyContactId(c.id));
      actions.append(copyBtn, fav, edit, del);
      top.append(badge, actions);
      const meta = makeEl('div', 'deviceMeta');
      meta.appendChild(makeEl('div', 'pcName', c.name));
      meta.appendChild(makeEl('div', 'pcId', formatId(c.id)));
      card.append(top, meta, makeEl('div', 'pcFoot', formatLastUsed(c.lastUsed)));
      card.onclick = () => selectCard(c.id);
      card.ondblclick = () => connectToId(c.id);
      card.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          connectToId(c.id);
        }
      };
      return card;
    }),
  );
  $('contactsList').replaceChildren(
    ...filteredContacts.map((c) => {
      const row = makeEl('div', 'deviceRow');
      const meta = makeEl('div', 'deviceMeta');
      meta.appendChild(makeEl('strong', '', c.name));
      meta.appendChild(makeEl('small', '', formatId(c.id)));
      const btns = makeEl('div', 'deviceBtns');
      const go = makeEl('button', 'primary', 'Войти');
      go.type = 'button';
      go.onclick = () => connectToId(c.id);
      const copyBtn = makeEl('button', 'icon');
      copyBtn.type = 'button';
      copyBtn.title = 'Скопировать ID';
      copyBtn.setAttribute('aria-label', copyBtn.title);
      const cpIcon = makeIcon('copyIcon');
      if (cpIcon) copyBtn.appendChild(cpIcon);
      copyBtn.onclick = () => void copyContactId(c.id);
      const fav = makeEl('button', 'icon fav' + (c.favorite ? ' active' : ''));
      fav.type = 'button';
      fav.title = c.favorite ? 'Убрать из избранного' : 'В избранное';
      fav.setAttribute('aria-label', fav.title);
      const favIcon = makeIcon(c.favorite ? 'starFill' : 'starIcon');
      if (favIcon) fav.appendChild(favIcon);
      fav.onclick = async () => {
        const res = await api.contactSave?.({
          id: c.id,
          name: c.name,
          favorite: !c.favorite,
          keepOrder: true,
        });
        if (res?.device) renderDevice(res.device);
      };
      const edit = makeEl('button', 'icon');
      edit.type = 'button';
      edit.title = 'Переименовать';
      edit.setAttribute('aria-label', edit.title);
      const editIcon = makeIcon('editIcon');
      if (editIcon) edit.appendChild(editIcon);
      edit.onclick = () => {
        renamingContactId = c.id;
        $('renameInput').value = c.name;
        $('renameDialog').showModal?.();
        $('renameInput').focus();
        $('renameInput').select?.();
      };
      const del = makeEl('button', 'icon');
      del.type = 'button';
      del.title = 'Удалить';
      del.setAttribute('aria-label', del.title);
      const delIcon = makeIcon('trashIcon');
      if (delIcon) del.appendChild(delIcon);
      del.onclick = async () => {
        const res = await api.contactDelete?.(c.id);
        if (res?.device) renderDevice(res.device);
      };
      btns.append(go, copyBtn, fav, edit, del);
      row.append(meta, btns);
      return row;
    }),
  );
  const trusted = Array.isArray(info.trusted) ? info.trusted : [];
  $('trustedEmpty').hidden = !!trusted.length;
  const idServer = typeof info.idServer === 'string' ? info.idServer : '';
  if (document.activeElement !== $('idServerUrl')) $('idServerUrl').value = idServer;
  $('idServerStatus').classList.toggle('on', !!idServer);
  $('idServerStatus').classList.toggle('error', false);
  $('idServerStatus').textContent = idServer
    ? 'Свой сервер ID · ' + idServer
    : 'Используется встроенный сервер FlowDesk ID с TURN (60 FPS) и резервным WSS-443 релеем. Свой адрес указывать не обязательно.';
  const turn = info.turn && info.turn.configured ? info.turn : null;
  if (document.activeElement !== $('turnUrls'))
    $('turnUrls').value = turn ? turn.urls.join(', ') : '';
  if (document.activeElement !== $('turnUser')) $('turnUser').value = turn ? turn.username : '';
  $('turnPass').placeholder = turn ? 'Пароль сохранён (оставь пустым)' : 'Пароль';
  $('clearTurn').hidden = !turn;
  $('turnStatus').classList.toggle('on', !!turn);
  $('turnStatus').classList.toggle('error', false);
  $('turnStatus').textContent = turn
    ? 'TURN подключён · ' + turn.urls.join(', ')
    : 'Бесплатные TURN без карты: ExpressTURN или Metered.ca. Достаточно указать на одном ПК — соединение заработает в обе стороны даже через VPN.';
  $('trustedList').replaceChildren(
    ...trusted.map((t) => {
      const row = makeEl('div', 'deviceRow');
      const meta = makeEl('div', 'deviceMeta');
      meta.appendChild(makeEl('strong', '', t.name));
      meta.appendChild(makeEl('small', '', 'Ключ · ' + t.key.slice(0, 12) + '…'));
      const btns = makeEl('div', 'deviceBtns');
      const revoke = makeEl('button', 'danger', 'Удалить');
      revoke.type = 'button';
      revoke.onclick = async () => {
        const res = await api.untrustPeer?.(t.key);
        if (res?.device) renderDevice(res.device);
      };
      btns.append(revoke);
      row.append(meta, btns);
      return row;
    }),
  );
}
async function refresh() {
  const data = await api.init();
  ips = data.ips;
  $('displaySize').textContent = data.display;
  $('adminBadge').hidden = !data.isAdmin;
  $('adminBtn').hidden = !data.canElevate;
  if (Array.isArray(data.displays)) renderDisplays(data.displays);
  if (data.device) renderDevice(data.device);
  if (typeof data.minimizeToTray === 'boolean') $('minimizeTrayToggle').checked = data.minimizeToTray;
  if (data.autostart) {
    $('autostartRow').hidden = !data.autostart.supported;
    $('autostartToggle').checked = !!data.autostart.enabled;
  }
  installedVersion = 'v' + data.appVersion;
  $('version').textContent = installedVersion;
  $('installed').textContent = installedVersion;
  $('pauseHint').textContent = data.pauseKey ? 'Пауза и продолжение · Ctrl + Alt + Shift + F10' : '';
  network();
  $('hotkey').textContent = data.hotkey ? 'Остановить · Ctrl + Alt + Shift + F12' : '';
  pushHostPrefs();
}
$('copyMyId').onclick = async () => {
  const ok = await api.copyDeviceId?.().catch(() => false);
  clearTimeout(copyIdTimer);
  $('copyMyIdSymbol').setAttribute('href', ok ? '#checkIcon' : '#warn');
  copyIdTimer = setTimeout(() => $('copyMyIdSymbol').setAttribute('href', '#copyIcon'), 2000);
};
$('devicesBtn').onclick = $('manageContacts').onclick = () => {
  $('contactFormError').textContent = '';
  renderDevice();
  $('devicesDialog').showModal?.();
};
$('closeDevices').onclick = () => $('devicesDialog').close?.();
for (const dlgId of ['devicesDialog', 'renameDialog', 'updateDialog', 'guide']) {
  const dlg = $(dlgId);
  dlg.onpointerdown = (e) => {
    if (e.target !== dlg || typeof dlg.getBoundingClientRect !== 'function') return;
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
      dlg.close?.();
    }
  };
}
document.addEventListener('pointerdown', (e) => {
  if (
    !$('metrics').hidden &&
    !$('metrics').contains?.(e.target) &&
    !$('meters').contains?.(e.target)
  )
    toggleStats(false);
  if (
    !$('keysMenu').hidden &&
    !$('keysMenu').contains?.(e.target) &&
    !$('keysBtn').contains?.(e.target)
  )
    toggleKeys(false);
  if (
    !$('chatPanel').hidden &&
    !$('chatPanel').contains?.(e.target) &&
    !$('chatBtn').contains?.(e.target) &&
    !$('hostChat').contains?.(e.target)
  )
    toggleChat(false);
});
$('contactSearch').oninput = () => renderDevice();
$('adminBtn').onclick = () => void api.relaunchAdmin?.();
$('regenId').onclick = async () => {
  const res = await api.deviceRegenerate?.();
  if (res?.error) $('contactFormError').textContent = res.error;
  else if (res?.device) renderDevice(res.device);
};
let saveNameTimer;
$('saveDeviceName').onclick = async () => {
  const res = await api.deviceRename?.($('myDeviceName').value);
  if (res?.device) {
    renderDevice(res.device);
    clearTimeout(saveNameTimer);
    $('saveDeviceName').textContent = 'Сохранено';
    saveNameTimer = setTimeout(() => ($('saveDeviceName').textContent = 'Сохранить'), 1800);
  }
};
$('myDeviceName').onkeydown = (e) => {
  if (e.key === 'Enter') $('saveDeviceName').click();
};
$('newContactId').oninput = () => {
  const digits = $('newContactId').value.replace(/\D/g, '').slice(0, 9);
  $('newContactId').value = digits.replace(/(\d{3})(?=\d)/g, '$1 ');
};
$('newContactName').onkeydown = $('newContactId').onkeydown = (e) => {
  if (e.key === 'Enter') $('addContact').click();
};
$('addContact').onclick = async () => {
  const raw = $('newContactId').value.replace(/[ -]/g, '');
  if (!/^\d{9}$/.test(raw)) {
    $('contactFormError').textContent = 'Нужен 9-значный ID устройства.';
    $('newContactId').focus();
    return;
  }
  $('contactFormError').textContent = '';
  const res = await api.contactSave?.({
    id: raw,
    name: $('newContactName').value.trim(),
    favorite: true,
  });
  if (res?.device) {
    $('newContactName').value = '';
    $('newContactId').value = '';
    renderDevice(res.device);
  }
};
$('renameCancel').onclick = () => $('renameDialog').close?.();
$('renameSave').onclick = async () => {
  if (!renamingContactId) return;
  const res = await api.contactSave?.({
    id: renamingContactId,
    name: $('renameInput').value.trim(),
    keepOrder: true,
  });
  if (res?.device) renderDevice(res.device);
  renamingContactId = '';
  $('renameDialog').close?.();
};
$('saveIdServer').onclick = async () => {
  const res = await api.setIdServer?.($('idServerUrl').value);
  if (!res) return;
  if (res.error) {
    $('idServerStatus').classList.toggle('on', false);
    $('idServerStatus').classList.toggle('error', true);
    $('idServerStatus').textContent = res.error;
    return;
  }
  if (res.device) renderDevice(res.device);
  showToast(res.device?.idServer ? 'Сервер ID сохранён' : 'Включён стандартный сервер ID');
};
$('idServerUrl').onkeydown = (e) => {
  if (e.key === 'Enter') $('saveIdServer').click();
};
$('saveTurn').onclick = async () => {
  const res = await api.setTurn?.({
    urls: $('turnUrls').value,
    username: $('turnUser').value,
    credential: $('turnPass').value,
  });
  if (!res) return;
  if (res.error) {
    $('turnStatus').classList.toggle('on', false);
    $('turnStatus').classList.toggle('error', true);
    $('turnStatus').textContent = res.error;
    return;
  }
  $('turnPass').value = '';
  if (res.device) renderDevice(res.device);
  showToast('TURN-сервер сохранён');
};
$('clearTurn').onclick = async () => {
  const res = await api.setTurn?.({ clear: true });
  $('turnUrls').value = '';
  $('turnUser').value = '';
  $('turnPass').value = '';
  if (res?.device) renderDevice(res.device);
  showToast('TURN-сервер удалён');
};
async function syncHostPermissions() {
  if (role !== 'host' || !live) return;
  const res = await api.setPermissions?.({
    control: $('liveControl').checked,
    clipboard: $('liveClipboard').checked,
  });
  if (!res) return;
  control = !!res.control;
  clipboardEnabled = !!res.clipboard;
  $('liveControl').checked = control;
  $('liveClipboard').checked = clipboardEnabled;
  $('grant').textContent = control ? 'Мышь и клавиатура' : 'Только просмотр';
  send({ t: 'permissions', control, clipboard: clipboardEnabled });
}
$('liveControl').onchange = () => void syncHostPermissions();
$('liveClipboard').onchange = () => void syncHostPermissions();
$('renameInput').onkeydown = (e) => {
  if (e.key === 'Enter') $('renameSave').click();
};
$('liveDisplay').onchange = async () => {
  if (role !== 'host' || !live || backup) return;
  const res = await api.setDisplay?.(Number($('liveDisplay').value));
  if (!res) return;
  activeDisplayId = res.activeId;
  renderDisplays(res.displays, res.activeId);
  await refreshCapture(true).catch(() => {});
  send({ t: 'displays', list: res.displays, activeId: res.activeId });
};
$('remoteDisplay').onchange = () => {
  if (role !== 'view' || !live || backup) return;
  send({ t: 'selectDisplay', id: Number($('remoteDisplay').value) });
  stage.focus();
};
$('clipSync').onclick = () => {
  if (role !== 'view' || !remoteClipboardAvailable || !live) return;
  clipboardEnabled = !clipboardEnabled;
  api.setClipboard?.(clipboardEnabled);
  $('clipSync').setAttribute('aria-pressed', String(clipboardEnabled));
  $('clipSync').title = clipboardEnabled
    ? 'Выключить синхронизацию буфера обмена'
    : 'Включить синхронизацию буфера обмена';
  stage.focus();
};
$('muteAudio').onclick = () => {
  audioMuted = !audioMuted;
  video.muted = audioMuted;
  $('audioSymbol').setAttribute('href', audioMuted ? '#volOff' : '#volOn');
  $('muteAudio').setAttribute('aria-pressed', String(audioMuted));
  $('muteAudio').title = audioMuted ? 'Включить звук' : 'Выключить звук';
  stage.focus();
};
function toggleKeys(open) {
  if (open && !$('metrics').hidden) toggleStats(false);
  $('keysMenu').hidden = !open;
  $('keysBtn').setAttribute('aria-expanded', String(open));
  if (!open && role === 'view' && !$('viewer').hidden) stage.focus();
}
function sendCombo(codes) {
  toggleKeys(false);
  if (role !== 'view' || !control || !inputEnabled || !live || paused) return;
  for (const code of codes) send({ t: 'key', code, down: true });
  setTimeout(() => {
    if (role !== 'view' || !control || !live || paused) return;
    for (const code of [...codes].reverse()) send({ t: 'key', code, down: false });
  }, 45);
  stage.focus();
}
$('keysBtn').onclick = () => {
  if (role === 'view' && control && live && !paused) toggleKeys($('keysMenu').hidden);
};
$('comboWinD').onclick = () => sendCombo(['MetaLeft', 'KeyD']);
$('comboWinDown').onclick = () => sendCombo(['MetaLeft', 'ArrowDown']);
$('comboAltTab').onclick = () => sendCombo(['AltLeft', 'Tab']);
$('comboTaskMgr').onclick = () => sendCombo(['ControlLeft', 'ShiftLeft', 'Escape']);
$('comboWin').onclick = () => sendCombo(['MetaLeft']);
$('comboAltF4').onclick = () => sendCombo(['AltLeft', 'F4']);
$('comboWinE').onclick = () => sendCombo(['MetaLeft', 'KeyE']);
$('comboWinL').onclick = () => sendCombo(['MetaLeft', 'KeyL']);
$('comboPrtSc').onclick = () => sendCombo(['PrintScreen']);
$('network').onchange = () => {
  $('key').value = '';
  $('own').checked = false;
  notice();
  network(true);
  refresh();
};
$('rescan').onclick = async () => {
  $('rescan').disabled = true;
  try {
    await refresh();
    if (!role) notice($('ip').value ? 'Список сетевых адресов обновлён.' : $('ip').options[0].text);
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
  $(field).oninput = () => {
    if (field === 'invite') {
      const input = $(field),
        raw = input.value,
        digits = raw.replace(/[ -]/g, '');
      const numeric = /^[0-9 -]+$/.test(raw);
      const caret = input.selectionStart;
      input.type = numeric ? 'text' : 'password';
      if (numeric && digits.length <= 12) {
        const before = raw.slice(0, caret).replace(/[ -]/g, '').length;
        input.value = digits.replace(/(\d{3})(?=\d)/g, '$1 ');
        const pos = before + Math.max(0, Math.floor((before - 1) / 3));
        input.setSelectionRange(pos, pos);
      }
    }
    fieldError(field);
    if (field === 'invite' && !$('dismiss').hidden) notice();
  };
  $(button).onclick = async (event) => {
    if (!event.isTrusted) return;
    const generation = version;
    const value = await api.pasteCode(field).catch(() => '');
    if (generation !== version || !$(field).getClientRects().length) return;
    if (!value)
      return fieldError(
        field,
        field === 'reply'
          ? 'Скопируй ответ FDR целиком.'
          : 'Скопируй ID или приглашение FD1 или FD2 целиком.',
      );
    $(field).value = value;
    $(field).oninput();
    $(field).focus();
  };
}
$('quality').onchange = () => {
  preference('quality', $('quality').value);
  $('qualityHint').textContent = {
    auto: 'Разрешение и частота кадров зависят от скорости соединения.',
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
  if (open && !$('keysMenu').hidden) toggleKeys(false);
  if (open && role === 'view' && live && control) send({ t: 'release' });
  $('metrics').hidden = !open;
  $('meters').setAttribute('aria-expanded', String(open));
  if (open) {
    updateMetrics();
    $('closeMetrics').focus();
  } else if (role === 'view' && !$('viewer').hidden) stage.focus();
}
$('meters').onclick = () => toggleStats($('metrics').hidden);
$('closeMetrics').onclick = () => toggleStats(false);
$('retry').onclick = () => {
  toggleStats(false);
  if (!manual && live) setLive(false);
};
$('redraw').onclick = () => {
  toggleStats(false);
  repairVideo(true);
};
$('reserve').onclick = () => {
  if (role !== 'view' || manual || !live || backup || paused) return;
  toggleStats(false);
  setLive(false, false);
  enableBackup();
};
function updateMetrics() {
  const age = Math.max(0, Date.now() - lastPresented);
  $('frameAge').textContent = paused
    ? 'Пауза'
    : !lastPresented
      ? 'Ожидание'
      : age < 1000
        ? 'Только что'
        : clock(Math.floor(age / 1000)) + ' назад';
  $('repairs').textContent = String(repairCount);
}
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
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  ctx.stroke();
  $('latency').textContent = rtt + ' мс';
}
function renderInput() {
  $('access').textContent = paused ? 'Пауза' : control && inputEnabled ? 'Управление' : 'Просмотр';
  $('access').classList.toggle('wait', paused);
  $('localControl').hidden = !control;
  $('localControl').disabled = !live || paused;
  $('localControl').setAttribute('aria-pressed', String(inputEnabled));
  $('localControl').title = inputEnabled
    ? 'Отключить передачу мыши и клавиатуры'
    : 'Включить передачу мыши и клавиатуры';
  $('localControl').setAttribute('aria-label', $('localControl').title);
  $('inputLabel').textContent = inputEnabled ? 'Ввод включён' : 'Ввод отключён';
  $('keysBtn').hidden = !control || !live;
  $('keysBtn').disabled = !live || paused || !inputEnabled;
  if (!control || paused || !inputEnabled) toggleKeys(false);
}
$('localControl').onclick = () => {
  if (role !== 'view' || !control || !live || paused) return;
  if (inputEnabled) send({ t: 'release' });
  inputEnabled = !inputEnabled;
  renderInput();
  stage.focus();
};
function privacy(value) {
  const wasPaused = paused;
  paused = value === true;
  if (paused) files?.cancel();
  fileButtons();
  frameExpected = 0;
  $('redraw').disabled = paused || !live;
  if (role === 'view') {
    api.paused?.(paused);
    $('curtain').hidden = !paused;
    $('reserve').disabled = paused || !live;
    if (paused) {
      clearTimeout(repairTimer);
      repairFailed = repairPending = false;
      decodeTicket++;
      parts = '';
    } else if (wasPaused && live) {
      waitForFrame('Возобновляю показ…');
      progressAt = Date.now();
      if (!backup) video.play().catch(() => {});
    }
    renderInput();
    return;
  }
  if (backup && wasPaused && !paused) ack = true;
  if (local) for (const track of local.getTracks()) track.enabled = !paused;
  if (replacement) replacement.enabled = !paused;
  if (!live) return;
  $('liveDisplay').disabled = paused;
  $('liveControl').checked = control;
  $('liveClipboard').checked = clipboardEnabled;
  $('sessionInfo').hidden = false;
  $('grant').textContent = control ? 'Мышь и клавиатура' : 'Только просмотр';
  $('channelType').textContent = paused ? 'Остановлена' : backup ? 'Резервный канал' : 'WebRTC';
  $('home').classList.toggle('paused', paused);
  $('status').className = 'status on';
  $('pauseSymbol').setAttribute('href', paused ? '#play' : '#pauseIcon');
  $('pauseLabel').textContent = paused ? 'Продолжить показ' : 'Приостановить показ';
  $('status').textContent = paused ? 'Пауза' : 'Идёт сеанс';
  msg(paused ? 'Показ на паузе' : control ? 'Управление разрешено' : 'Экран транслируется');
  $('detail').textContent = paused
    ? 'Гость не видит экран и не может управлять компьютером.'
    : 'Собеседник видит выбранный экран. Показ можно поставить на паузу в любой момент.';
  send({ t: 'privacy', paused });
}

$('help').onclick = () => $('guide').showModal();
document.addEventListener('keydown', (event) => {
  if (event.key !== 'F1' || !$('viewer').hidden || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  if (!event.repeat) $('help').click();
});
$('done').onclick = () => $('guide').close();
$('profile').innerHTML = $('quality').innerHTML;
$('profile').onchange = () => {
  adaptive = new Quality();
  if (!live || backup) return;
  $('quality').value = $('profile').value;
  $('quality').onchange();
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
  if (live || started) send({ t: 'hangup' });
  api.stop();
};
function resetCopy() {
  clearTimeout(copyNotice);
  $('copySymbol').setAttribute('href', '#copyIcon');
  $('copyLabel').textContent = quickMode
    ? 'Скопировать ID'
    : manual && role === 'view'
      ? 'Скопировать ответ'
      : 'Скопировать приглашение';
}
$('copy').onclick = async () => {
  const generation = version;
  const ok = await api.copy().catch(() => false);
  if (generation !== version || $('copy').hidden) return;
  resetCopy();
  $('copySymbol').setAttribute('href', ok ? '#checkIcon' : '#warn');
  $('copyLabel').textContent = ok ? 'Скопировано на минуту' : 'Не удалось скопировать. Повторить';
  copyNotice = setTimeout(resetCopy, 3000);
};
function start(side) {
  if (role) return;
  let invite = $('invite').value.trim();
  if (/^[0-9 -]+$/.test(invite)) invite = invite.replace(/[ -]/g, '');
  if (side === 'view' && deviceInfo?.id && invite === deviceInfo.id)
    return fieldError('invite', 'Это твой собственный ID. Введи ID другого компьютера.');
  if (side === 'view' && !/^(?:[0-9]{9}|[0-9]{12})$/.test(invite) && !/^(FD1\||FD2\.)/.test(invite))
    return fieldError(
      'invite',
      invite.startsWith('FDR.')
        ? 'Это ответ FDR. Вставь его на ПК, создавшем приглашение.'
        : 'Введи ID из 9 или 12 цифр либо вставь приглашение FD1 или FD2.',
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
  inputEnabled = true;
  uipiBlocked = false;
  quickRetry = 0;
  relayOnly = false;
  peerProof = null;
  activeTargetId = side === 'view' && /^\d{9}$/.test(invite) ? invite : '';
  lastAttemptedNumericId = side === 'view' && /^(?:[0-9]{9}|[0-9]{12})$/.test(invite) ? invite : '';
  audioEnabled = side === 'host' && $('shareAudio').checked && $('network').value !== 'direct';
  clipboardEnabled = side === 'host' && $('shareClipboard').checked;
  remoteClipboardAvailable = false;
  activeDisplayId = Number($('hostDisplay').value) || undefined;
  audioMuted = false;
  $('uipiBanner').hidden = true;
  requestedProfile = 'normal';
  role = side;
  quickMode =
    role === 'host' ? ['id', 'localId'].includes($('network').value) : /^[0-9]+$/.test(invite);
  signalOnly = role === 'host' ? $('network').value === 'id' : quickMode && invite.length === 9;
  manual = role === 'host' ? $('network').value === 'direct' : invite.startsWith('FD2.');
  resetCopy();
  fieldError('invite');
  fieldError('reply');
  cancelAction('Отменить');
  $('replyBox').hidden = $('verify').hidden = $('ownerActions').hidden = true;
  $('reply').value = '';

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
    network: $('network').value,
    role,
    manual,
    own: $('own').checked,
    control: $('control').checked,
    audio: audioEnabled,
    clipboard: clipboardEnabled,
    displayId: activeDisplayId,
    internet: $('network').value === 'cloud',
    url: $('url').value,
    key: role === 'host' && $('network').value === 'cloud' ? $('key').value : '',
    ip: $('ip').value,
    invite: role === 'view' ? invite : '',
  });
  $('invite').value = $('key').value = '';
  $('invite').type = 'password';
}
function dispose(all = false) {
  version++;
  files?.bind(null);
  $('fileTray').hidden = true;
  fileButtons();
  clearTimeout(repairTimer);
  pendingMove = null;
  if (typeof clearTimeout === 'function') clearTimeout(moveFlushTimer);
  moveFlushTimer = null;
  if (paintCallback != null) video.cancelVideoFrameCallback(paintCallback);
  paintCallback = undefined;
  frameExpected = lastRepair = lastPresented = 0;
  refreshing = repairPending = repairFailed = false;
  decodeTicket++;
  quickAcks = 0;
  jpegWidth = 1280;
  uipiBlocked = false;
  $('uipiBanner').hidden = true;
  $('muteAudio').hidden = true;
  $('remoteDisplay').hidden = true;
  $('keysBtn').hidden = true;
  $('clipSync').hidden = true;
  $('liveDisplay').hidden = true;
  toggleKeys(false);
  toggleChat(false);
  setScale(false);
  api.paused?.(false);
  video.muted = true;
  remoteStream = null;
  if (all) {
    repairCount = 0;
    quickRetry = 0;
    relayOnly = false;
    activeTargetId = '';
    peerProof = null;
    remoteClipboardAvailable = false;
    chatHistory = [];
    chatUnread = 0;
    updateChatBadges();
    renderChat();
  }
  replacement?.stop();
  replacement = null;
  tuning = Promise.resolve();
  firstFrame = false;
  $('recovery').hidden = true;
  $('stats').textContent = 'Статистика';
  ignoredPointers.clear();
  for (const key of ['size', 'route', 'loss', 'decode', 'latency', 'frameAge', 'repairs'])
    $(key).textContent = '—';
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
  uipiBlocked = false;
  quickRetry = 0;
  relayOnly = false;
  $('uipiBanner').hidden = true;
  control = false;
  ice = [];
  $('home').hidden = false;
  $('own').checked = false;
  $('start').hidden = false;
  $('viewer').hidden = $('lobby').hidden = true;
  $('status').className = 'status';
  $('status').textContent = 'Доступ закрыт';
  $('grant').textContent = $('channelType').textContent = '';
  $('sessionInfo').hidden = true;
  $('own').onchange();
  const restoreId =
    reason &&
    !['Сеанс завершён', 'Доступ отключён горячей клавишей'].includes(reason) &&
    lastAttemptedNumericId
      ? lastAttemptedNumericId
      : '';
  lastAttemptedNumericId = '';
  notice(
    reason || 'Сеанс остановлен.',
    !!reason && !['Сеанс завершён', 'Доступ отключён горячей клавишей'].includes(reason),
  );
  if (restoreId) {
    $('invite').value = formatId(restoreId);
    $('invite').type = 'text';
  }
  refresh();
}
function hasTurnServers(list = ice) {
  return (
    Array.isArray(list) &&
    list.some((entry) =>
      [].concat(entry?.urls || []).some((u) => typeof u === 'string' && /^turns?:/i.test(u)),
    )
  );
}
function request(restart = false, relay = false) {
  requestTime = Date.now();
  api.signal({
    t: 'request',
    resume,
    restart,
    relay: relay === true,
    mode: $('profile').value,
    ...(peerProof || {}),
  });
}
function fatal(e) {
  console.warn('Session error', e.name, e.message);
  const reason =
    e.name === 'NotAllowedError' ? 'Нет разрешения на захват экрана' : 'Ошибка сеанса — ' + e.message;
  api.stop();
  end(reason);
}
$('fix').onclick = () => {
  if ($('note').textContent.startsWith('L0')) $('lanHelp').open = true;
  $('guide').showModal();
};
$('updates').onclick = () => {
  $('restart').disabled = !!role;
  $('restartHint').hidden = !role || $('restart').hidden;
  $('updateDialog').showModal();
};
$('closeUpdate').onclick = () => $('updateDialog').close();
$('updateBannerOpen').onclick = () => $('updates').click();
$('updateBannerClose').onclick = () => {
  dismissedUpdateVersion = latestUpdateVersion;
  $('updateBanner').hidden = true;
};
function renderChangelog(version, notes, publishedAt) {
  if (typeof document.createElement !== 'function') return '';
  const items = String(notes || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-•*]\s+/, '').trim())
    .filter(Boolean);
  const list = items.length ? items : ['Подробности доступны на странице релиза GitHub.'];
  $('changelogTitle').textContent = version ? 'Что нового в v' + version : 'Что нового';
  let dateLabel = '';
  if (publishedAt) {
    const dt = new Date(publishedAt);
    if (!Number.isNaN(dt.getTime())) {
      dateLabel = dt.toLocaleDateString('ru-RU', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
    }
  }
  $('changelogDate').textContent = dateLabel;
  $('changelogList').replaceChildren(...list.map((text) => makeEl('li', '', text)));
  $('changelogBox').hidden = false;
  return items[0] || '';
}
$('restart').onclick = () => {
  if (!role) api.restart();
};
$('getFull').onclick = () => api.downloadPage();
$('check').onclick = () => api.check();
api.on((m) => {
  if (m.t === 'openUpdate') {
    $('restart').disabled = !!role;
    $('restartHint').hidden = !role || $('restart').hidden;
    $('updateDialog').showModal?.();
    return;
  }
  if (m.t === 'openChat') {
    if (live && role) toggleChat(true);
    return;
  }
  if (m.t === 'standby') {
    if (!role) {
      if (m.state === 'online') {
        $('status').className = 'status on';
        $('status').textContent = 'Готов к подключению';
      } else if (m.state === 'connecting') {
        $('status').className = 'status wait';
        $('status').textContent = 'Подключение ID…';
      } else {
        $('status').className = 'status';
        $('status').textContent = 'Доступ закрыт';
      }
    }
    return;
  }
  if (m.t === 'incoming') {
    if (role) return;
    for (const dlgId of ['devicesDialog', 'renameDialog', 'updateDialog', 'guide']) {
      $(dlgId).close?.();
    }
    role = 'host';
    quickMode = true;
    signalOnly = m.signalOnly !== false;
    manual = false;
    control = m.control === true;
    audioEnabled = m.audio === true;
    clipboardEnabled = m.clipboard === true;
    activeDisplayId = m.displayId ?? activeDisplayId;
    started = deadline = 0;
    paused = false;
    uipiBlocked = false;
    quickRetry = 0;
    $('uipiBanner').hidden = true;
    cancelAction('Отменить');
    $('replyBox').hidden = $('verify').hidden = $('ownerActions').hidden = true;
    $('status').className = 'status wait';
    $('status').textContent = 'Входящий запрос';
    lobby(
      'Этот компьютер',
      'Входящее подключение…',
      'Подтверди доступ во всплывающем окне.',
    );
    return;
  }
  if (m.t === 'device') {
    renderDevice(m);
    return;
  }
  if (m.t === 'clipOut' && live && !paused && clipboardEnabled && typeof m.text === 'string') {
    send({ t: 'clip', text: m.text });
    return;
  }
  if (m.t === 'trayMode') {
    $('minimizeTrayToggle').checked = !!m.enabled;
    preference('minimizeToTray', m.enabled ? 'true' : 'false');
    return;
  }
  if (m.t === 'uipi' && role === 'host' && live) {
    send({ t: 'uipi', blocked: !!m.blocked });
    return;
  }
  if (m.t === 'display') {
    $('displaySize').textContent = m.display;
    if (Array.isArray(m.displays)) renderDisplays(m.displays, activeDisplayId);
    if (role === 'host' && live && !backup && Array.isArray(m.displays)) {
      send({ t: 'displays', list: m.displays, activeId: activeDisplayId });
    }
    return;
  }
  if (m.t === 'update') {
    const text = {
      dev: 'Проверка доступна в сборке Windows x64.',
      checking: 'Проверяю GitHub Releases…',
      current: 'Установлена последняя версия.',
      disk: 'Проверь свободное место и доступ к папке профиля Windows.',
      signature: 'Не удалось подтвердить подпись выпуска. Установка остановлена.',
      integrity: 'Загруженный пакет повреждён. Установка остановлена.',
      failed: 'Не удалось получить или проверить обновление. Текущая версия остаётся активной.',
      full: 'В версии ' + m.version + ' изменились системные компоненты. Скачай новый FlowDesk.exe.',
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
        full: 'Доступен новый EXE',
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
    $('getFull').hidden = !['full', 'disk', 'failed', 'signature', 'integrity'].includes(m.state);
    const available = ['ready', 'full'].includes(m.state);
    $('updates').classList.toggle('new', available);
    $('updateLabel').textContent = available && m.version ? 'Обновление v' + m.version : 'Обновления';
    if (available) {
      latestUpdateVersion = m.version || '';
      const summary = renderChangelog(m.version, m.notes, m.publishedAt);
      $('updateBannerTitle').textContent = 'Вышло обновление v' + m.version;
      $('updateBannerSummary').textContent =
        summary || 'Нажми, чтобы посмотреть список изменений и обновиться.';
      $('updateBanner').hidden = dismissedUpdateVersion === latestUpdateVersion;
    } else if (m.state !== 'checking') {
      $('changelogBox').hidden = true;
      $('updateBanner').hidden = true;
    }
    $('version').textContent = installedVersion;
    return;
  }
  if (m.t === 'fullscreen') {
    fullscreen = m.enabled;
    $('viewer').classList.toggle('fs', fullscreen);
    $('fsHandle').hidden = !fullscreen;
    $('fullscreenSymbol').setAttribute('href', fullscreen ? '#shrink' : '#expand');
    $('full').title = fullscreen ? 'Выйти из полного экрана · F11' : 'На весь экран · F11';
    $('full').setAttribute('aria-pressed', String(fullscreen));
    $('full').setAttribute('aria-label', $('full').title);
    if (fullscreen) scheduleFsHide(2500);
    else {
      if (typeof clearTimeout === 'function') clearTimeout(fsHideTimer);
      setFsNavHidden(false);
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
    deadline = m.expires;
    updateClock();
    msg('Собираю адреса для прямой связи…');
    const generation = version;
    setupManual(m).catch((e) => {
      if (generation === version) fatal(e);
    });
  }
  if (m.t === 'directAnswer') {
    $('replyBox').hidden = $('copy').hidden = true;
    $('status').textContent = 'Подключение';
    cancelAction('Остановить подключение');
    $('reply').value = '';
    msg('Проверяю прямой маршрут…');
    deadline = Date.now() + 35000;
    $('detail').textContent = 'Коды приняты. До соединения экран остаётся закрытым.';
    begin = Date.now();
    finishManual(m.sdp).catch(fatal);
  }
  if (m.t === 'privacy') privacy(m.paused);
  if (m.t === 'restored' && live && role === 'host') privacy(paused);
  if (m.t === 'status') {
    if (role === 'host') $('copy').hidden = true;
    if (!live) {
      $('verify').hidden = true;
      msg(m.text);
      $('detail').textContent = m.detail || '';
      if (!$('viewer').hidden) $('recovery').textContent = m.text;
    } else if (role === 'host') $('detail').textContent = m.text;
  }
  if (m.t === 'waiting') {
    dispose(true);
    paused = false;
    started = 0;
    $('ownerActions').hidden = $('sessionInfo').hidden = true;
    deadline = m.expires || 0;
    $('home').classList.remove('paused');
    resetCopy();
    cancelAction(m.own ? 'Закрыть доступ' : 'Отозвать приглашение', 'power');
    $('status').className = m.own ? 'status on' : 'status wait';
    updateClock();
    $('status').textContent = m.own ? 'Личный доступ' : 'Ожидание';
    lobby(
      'Этот компьютер',
      m.own ? 'Личный доступ включён' : m.permanent ? 'Готов к подключению' : 'Приглашение готово',
      m.own
        ? 'Вход без подтверждения до отключения. Оставь программу открытой и проверь параметры сна Windows.'
        : m.permanent
          ? 'Передай этот постоянный ID другу. Доверенные ПК подключаются без повторного вопроса.'
          : 'Отправь приглашение доверенному человеку. На вход есть 10 минут. Сверь номер и подтверди запрос.',
    );
    $('copy').hidden = false;
    $('verify').hidden = !m.code;
    $('verify').textContent = m.code ? m.code.match(/.{3}/g).join(' ') : '';
    if (m.code) {
      msg(
        m.code.length === 9
          ? m.permanent
            ? 'Твой постоянный ID'
            : 'Твой ID'
          : 'ID в локальной сети',
      );
      $('detail').textContent = m.permanent
        ? 'Этот ID закреплён за твоим ПК. Доверенные устройства входят сразу, остальные — после твоего подтверждения.'
        : 'Назови эти цифры собеседнику. Сверь проверочный номер при входе и разреши подключение.';
      cancelAction('Закрыть доступ', 'power');
    }
  }
  if (m.t === 'paired' && role === 'view') {
    ice = m.ice;
    peerProof = m.proof || null;
    if (typeof m.signalOnly === 'boolean') signalOnly = m.signalOnly;
    if (!live && !started) {
      msg('Жду разрешения…');
      $('detail').textContent = 'Назови этот номер владельцу компьютера';
      $('verify').hidden = false;
      $('verify').textContent = m.check || resume.slice(0, 6).toUpperCase();
    }
    request(backup || (!live && !!sid));
  }
  if (m.t === 'capture' && role === 'host') {
    $('verify').hidden = true;
    $('verify').textContent = '';
    requestedProfile = profile(m.mode);
    ice = m.ice;
    if (typeof m.signalOnly === 'boolean') signalOnly = m.signalOnly;
    control = m.control;
    paused = m.paused;
    audioEnabled = m.audio === true;
    clipboardEnabled = m.clipboard === true;
    activeDisplayId = m.displayId ?? activeDisplayId;
    if (Array.isArray(m.displays)) renderDisplays(m.displays, activeDisplayId);
    lobby(
      'Этот компьютер',
      'Запускаю трансляцию…',
      control ? 'Разрешено удалённое управление' : 'Разрешён только просмотр',
    );
    deadline = 0;
    updateClock();
    const pendingCapture = capture(m.mode, m.relay === true);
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
function waitForFrame(text) {
  firstFrame = false;
  $('recovery').hidden = false;
  $('recovery').textContent = text;
}
function presentedFrame() {
  firstFrame = true;
  lastPresented = Date.now();
  frameExpected = 0;
  if (repairPending || repairFailed) {
    clearTimeout(repairTimer);
    repairPending = repairFailed = false;
    repairCount++;
    $('redraw').disabled = !live || paused;
  }
  if (live) $('recovery').hidden = true;
}
function setLive(ok, restart = true) {
  if (ok === live) return;
  live = ok;
  if (!ok) files?.cancel();
  fileButtons();
  api.live(ok);
  $('retry').disabled = !ok;
  $('redraw').disabled = !ok || paused;
  $('profile').disabled = !ok || backup;
  $('reserve').disabled = !ok || paused;
  if (!ok) {
    clearTimeout(repairTimer);
    repairFailed = repairPending = false;
    if (role === 'view' && control) send({ t: 'release' });
    $('localControl').disabled = true;
    $('ownerActions').hidden = $('sessionInfo').hidden = true;
    if (restart && !manual && role === 'view' && sid) {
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
  const resumed = manual && started && role === 'view';
  recovering = false;
  quickRetry = 0;
  lastAttemptedNumericId = '';
  if (resumed) firstFrame = false;
  if (!started) started = Date.now();
  deadline = 0;
  updateClock();
  lastSeen = progressAt = Date.now();
  $('recovery').hidden = true;
  if (role === 'host') {
    $('replyBox').hidden = $('copy').hidden = true;
    cancelAction('Закрыть доступ', 'power');
    $('ownerActions').hidden = false;
    $('liveDisplay').hidden = displays.length <= 1;
    privacy(paused);
    send({
      t: 'hostInfo',
      name: deviceInfo?.name || '',
      displays,
      activeId: activeDisplayId,
      audio: audioEnabled,
      clipboard: clipboardEnabled,
    });
  } else {
    $('curtain').hidden = !paused;
    $('retry').hidden = manual;
    $('redraw').hidden = backup;
    $('reserve').hidden = backup || manual || signalOnly;
    $('retry').textContent = backup ? 'Вернуться к WebRTC' : 'Переподключиться';
    $('profile').hidden = backup;
    $('profile').title = 'Качество видео';
    $('recovery').hidden = backup || firstFrame;
    $('recovery').textContent = 'Жду первый кадр…';
    if (manual) {
      send({ t: 'quality', mode: $('profile').value });
      // Older hosts ignore quality until capture starts. Resend only if they haven't acknowledged it.
      const connectedPeer = pc;
      qualityConfirmed = false;
      setTimeout(() => {
        if (pc === connectedPeer && live && !qualityConfirmed)
          send({ t: 'quality', mode: $('profile').value });
      }, 1500);
    }
    $('lobby').hidden = $('home').hidden = true;
    $('viewer').hidden = false;
    privacy(paused);
    $('access').classList.add('on');
    $('stats').textContent = 'Статистика';
    stage.focus();
  }
}
function send(m) {
  // Expect a visual response to deliberate input, never to an idle desktop.
  if (
    role === 'view' &&
    live &&
    !paused &&
    !backup &&
    !uipiBlocked &&
    ((m.t === 'button' && !m.down) || (m.t === 'key' && m.down) || m.t === 'wheel')
  )
    frameExpected ||= Date.now();
  if (backup) {
    api.signal({ t: 'action', sid, m });
    return;
  }
  const out = m.t === 'move' ? moves : chan;
  if (out?.readyState !== 'open' || (m.t === 'move' && out.bufferedAmount >= 2048)) return;
  try {
    out.send(JSON.stringify(m));
  } catch {
    // A data channel can close between the state check and send.
    if (out === chan && live) setLive(false);
  }
}
function received(m, unreliable = false) {
  if (!m || typeof m !== 'object') return;
  if (unreliable && m.t !== 'move') return;
  if (m.t === 'uipi' && role === 'view') {
    uipiBlocked = m.blocked === true;
    $('uipiBanner').hidden = !uipiBlocked;
    return;
  }
  if (m.t === 'clip' && live && !paused && clipboardEnabled) {
    if (typeof m.text === 'string' && m.text.length && m.text.length <= 16000) api.clipIn?.(m.text);
    return;
  }
  if (m.t === 'chat' && live && typeof m.text === 'string') {
    appendChat(false, m.text);
    return;
  }
  if (m.t === 'permissions' && role === 'view') {
    if (typeof m.control === 'boolean') {
      if (control && !m.control) send({ t: 'release' });
      control = m.control;
    }
    if (typeof m.clipboard === 'boolean') {
      remoteClipboardAvailable = m.clipboard;
      clipboardEnabled = m.clipboard;
      $('clipSync').hidden = !m.clipboard;
      $('clipSync').setAttribute('aria-pressed', String(m.clipboard));
      api.setClipboard?.(m.clipboard);
    }
    renderInput();
    showToast(
      control ? 'Владелец разрешил управление' : 'Владелец перевёл сеанс в режим просмотра',
    );
    return;
  }
  if (m.t === 'hostInfo' && role === 'view') {
    if (quickMode && activeTargetId && typeof m.name === 'string' && m.name.trim()) {
      void api.contactSave?.({ id: activeTargetId, name: m.name, touchOnly: true }).then((res) => {
        if (res?.device) renderDevice(res.device);
      });
    }
    if (Array.isArray(m.displays)) renderRemoteDisplays(m.displays, m.activeId);
    if (m.clipboard === true) {
      remoteClipboardAvailable = true;
      clipboardEnabled = true;
      $('clipSync').hidden = false;
      $('clipSync').setAttribute('aria-pressed', 'true');
      api.setClipboard?.(true);
    } else {
      remoteClipboardAvailable = false;
      clipboardEnabled = false;
      $('clipSync').hidden = true;
      api.setClipboard?.(false);
    }
    return;
  }
  if (m.t === 'displays' && role === 'view') {
    if (Array.isArray(m.list)) renderRemoteDisplays(m.list, m.activeId);
    return;
  }
  if (m.t === 'selectDisplay' && role === 'host' && live && !backup && !paused) {
    void api.setDisplay?.(Number(m.id)).then(async (res) => {
      if (!res) return;
      activeDisplayId = res.activeId;
      renderDisplays(res.displays, res.activeId);
      await refreshCapture(true).catch(() => {});
      send({ t: 'displays', list: res.displays, activeId: res.activeId });
    });
    return;
  }
  if (m.t === 'privacy' && role === 'view') {
    if (typeof m.paused === 'boolean') privacy(m.paused);
    return;
  }
  if (m.t === 'hangup' && !manual && role === 'host') {
    api.guestLeft();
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
    if (!Number.isSafeInteger(m.at) || m.at > Date.now() || Date.now() - m.at > 60000) return;
    if (role === 'view' && typeof m.paused === 'boolean' && paused !== m.paused) privacy(m.paused);
    rtt = Date.now() - m.at;
    lastSeen = Date.now();
    return;
  }
  if (m.t === 'qualityReceived' && role === 'view') {
    qualityConfirmed = true;
    return;
  }
  if (role !== 'host') return;
  if (m.t === 'refreshVideo') {
    refreshCapture().catch(() => {});
    return;
  }
  if (m.t === 'quality') {
    requestedProfile = profile(m.mode);
    if (manual) send({ t: 'qualityReceived' });
    if (live || (manual && local)) tune(requestedProfile).catch(console.warn);
    return;
  }
  if (!live) return;

  if (!control || paused) return;
  if (m.t === 'move' && m.seq <= lastSeq) return;
  if (Number.isSafeInteger(m.seq)) lastSeq = Math.max(lastSeq, m.seq);
  api.input(m);
}
function channel(c) {
  if (c.label === 'file-v1' && files) {
    files.bind(c, fileButtons);
    fileButtons();
    return;
  }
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
    const limit = c === chan ? 40000 : 1024;
    if ((c !== chan && c !== moves) || typeof e.data !== 'string' || e.data.length > limit) return;
    try {
      received(JSON.parse(e.data), c === moves);
    } catch {}
  };
}
function preferHardwareCodec(p) {
  if (typeof RTCRtpReceiver === 'undefined' || typeof RTCRtpReceiver.getCapabilities !== 'function')
    return;
  const transceiver = p
    .getTransceivers?.()
    .find((t) => t.sender?.track?.kind === 'video' || t.receiver?.track?.kind === 'video');
  if (typeof transceiver?.setCodecPreferences !== 'function') return;
  try {
    const codecs = RTCRtpReceiver.getCapabilities('video')?.codecs || [];
    if (!codecs.length) return;
    const h264 = codecs.filter((c) => /^video\/h264$/i.test(c.mimeType));
    if (!h264.length) return;
    const rest = codecs.filter((c) => !/^video\/h264$/i.test(c.mimeType));
    transceiver.setCodecPreferences([...h264, ...rest]);
  } catch {}
}
function triggerTurnRetry() {
  if (
    role !== 'view' ||
    live ||
    backup ||
    recovering ||
    manual ||
    !hasTurnServers() ||
    quickRetry >= 1
  )
    return false;
  quickRetry++;
  relayOnly = true;
  if (pc) {
    const old = pc;
    pc = null;
    old.close();
  }
  begin = Date.now();
  msg('Переключаюсь на TURN-релей…');
  request(true, true);
  return true;
}
function peer(session, relay = relayOnly) {
  sid = session;
  begin = Date.now();
  const p = (pc = new RTCPeerConnection({
    iceServers: ice,
    ...(relay && hasTurnServers() ? { iceTransportPolicy: 'relay' } : {}),
    bundlePolicy: 'max-bundle',
    iceCandidatePoolSize: 4,
  }));
  // Some adapters produce ICE candidates before setLocalDescription resolves.
  const early = [];
  let announced = false;
  p.onicecandidate = ({ candidate }) => {
    if (manual || !candidate || pc !== p) return;
    const packet = { t: 'ice', sid, candidate: candidate.toJSON() };
    if (announced) api.signal(packet);
    else if (early.length < 100) early.push(packet);
  };
  p.announce = (packet) => {
    if (pc !== p || announced) return;
    api.signal(packet);
    announced = true;
    for (const candidate of early.splice(0)) api.signal(candidate);
  };
  p.ondatachannel = (e) => {
    if (pc === p) channel(e.channel);
  };
  p.ontrack = (e) => {
    if (p !== pc || role !== 'view') return;
    if (!remoteStream) remoteStream = new MediaStream();
    remoteStream.addTrack(e.track);
    video.srcObject = remoteStream;
    if (e.track.kind === 'audio') {
      $('muteAudio').hidden = false;
      video.muted = audioMuted;
      $('audioSymbol').setAttribute('href', audioMuted ? '#volOff' : '#volOn');
      $('muteAudio').setAttribute('aria-pressed', String(audioMuted));
      video.play().catch(() => {});
      return;
    }
    if ('jitterBufferTarget' in e.receiver)
      try {
        e.receiver.jitterBufferTarget = 0;
      } catch {}
    if ('playoutDelayHint' in e.receiver)
      try {
        e.receiver.playoutDelayHint = 0;
      } catch {}
    const presented = () => {
      if (p !== pc) return;
      if (!paused && !video.paused) presentedFrame();
      paintCallback = video.requestVideoFrameCallback(presented);
    };
    paintCallback = video.requestVideoFrameCallback(presented);
    video.play().catch(() => {});
  };
  p.onconnectionstatechange = () => {
    if (pc !== p || p.connectionState !== 'failed' || manual) return;
    if (live) setLive(false);
    else if (role === 'view' && !recovering && !backup && p.localDescription) {
      if (!triggerTurnRetry() && !signalOnly) enableBackup();
    }
  };
  if (role === 'host') {
    channel(p.createDataChannel('control'));
    channel(p.createDataChannel('file-v1'));
    channel(p.createDataChannel('move', { ordered: false, maxRetransmits: 0 }));
  }
  return p;
}
async function captureMedia(withAudio) {
  if (withAudio) {
    try {
      return await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 60, max: 60 } },
        audio: true,
      });
    } catch {
      // Fallback to video-only if audio loopback is unavailable.
    }
  }
  return navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: 60, max: 60 } },
    audio: false,
  });
}
// Keep the authenticated channel and the current capture until the replacement succeeds.
async function refreshCapture(force = false) {
  const p = pc,
    old = local,
    generation = version;
  if (!p || !old || !live || paused || backup || refreshing || (!force && Date.now() - lastRepair < 4000))
    return;
  const sender = p.getSenders().find((s) => s.track === old.getVideoTracks()[0]);
  if (!sender) return;
  refreshing = true;
  lastRepair = Date.now();
  let track, audioTrack;
  try {
    const stream = await captureMedia(audioEnabled);
    track = stream.getVideoTracks()[0];
    audioTrack = stream.getAudioTracks?.()[0] || null;
    if (p !== pc || old !== local || paused || !live) return;
    replacement = track;
    track.contentHint = old.getVideoTracks()[0].contentHint;
    track.onended = () => {
      if (local === stream) api.stop();
    };
    await sender.replaceTrack(track);
    const audioSender = audioTrack
      ? p.getTransceivers?.().find((t) => t.receiver?.track?.kind === 'audio')?.sender ||
        p.getSenders().find((s) => s.track?.kind === 'audio')
      : null;
    if (audioSender) await audioSender.replaceTrack(audioTrack).catch(() => {});
    if (p !== pc || old !== local) return;
    local = stream;
    track = audioTrack = replacement = null;
    old.getTracks().forEach((t) => t.stop());
    await tune(requestedProfile);
  } finally {
    track?.stop();
    audioTrack?.stop();
    if (generation === version) {
      replacement = null;
      refreshing = false;
    }
  }
}
// The previous image is not evidence that the repair worked.
function repairVideo(userRequested = false) {
  if (
    role !== 'view' ||
    !live ||
    !pc ||
    backup ||
    paused ||
    chan?.readyState !== 'open' ||
    repairPending ||
    (!userRequested && (repairFailed || Date.now() - lastRepair < 5000))
  )
    return;
  lastRepair = Date.now();
  repairPending = true;
  repairFailed = false;
  $('redraw').disabled = true;
  frameExpected = 0;
  video.play().catch(() => {});
  if (control) send({ t: 'release' });
  send({ t: 'refreshVideo' });
  $('recovery').textContent = 'Обновляю изображение…';
  $('recovery').hidden = false;
  clearTimeout(repairTimer);
  const current = pc;
  repairTimer = setTimeout(() => {
    if (pc !== current || !live || backup || paused || !repairPending) return;
    repairPending = false;
    repairFailed = true;
    $('redraw').disabled = false;
    if (!manual) {
      setLive(false);
      return;
    }
    $('recovery').textContent = 'Нет нового кадра. Нажми на FPS и выбери «Обновить изображение».';
  }, 5200);
}
function tune(mode) {
  const generation = version;
  tuning = tuning
    .catch(() => {})
    .then(() => {
      if (version === generation) return tuneTrack(mode);
    });
  return tuning;
}
async function tuneTrack(mode) {
  const [width, height, fps, rate] = modes[profile(mode)];
  const track = local?.getVideoTracks()[0];
  if (!track) return;
  const settings = track.getSettings?.();
  const portrait = !!(settings && settings.height > settings.width);
  const resolved = profile(mode);
  track.contentHint = resolved === 'detail' ? 'detail' : 'motion';
  await track
    .applyConstraints({
      width: { max: portrait ? height : width },
      height: { max: portrait ? width : height },
      frameRate: { max: fps, ideal: fps },
    })
    .catch(() => {});
  const sender = pc?.getSenders().find((s) => s.track === track);
  if (!sender) return;
  const opts = sender.getParameters();
  if (opts.encodings?.length) {
    opts.encodings[0].maxBitrate = rate;
    opts.encodings[0].maxFramerate = fps;
    opts.degradationPreference = resolved === 'detail' ? 'balanced' : 'maintain-framerate';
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
      'Передай приглашение',
      'Скопируй FD2 и отправь его в личном чате. Когда собеседник пришлёт ответ FDR, вставь его ниже.',
    );
    $('replyBox').hidden = false;
    cancelAction('Отозвать приглашение');
  } else {
    lobby(
      'Прямое соединение',
      'Верни код ответа',
      'Передай владельцу код FDR и сравни с ним этот номер голосом. После подтверждения откроется экран.',
    );
    $('verify').hidden = false;
    $('verify').textContent = result.number;
    cancelAction('Отменить подключение');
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
    await tune(requestedProfile);
  } catch (e) {
    if (pc !== p) return;
    if (p.connectionState === 'connected') {
      send({ t: 'hangup' });
      api.stop();
      end('D04 · Канал открыт, но захват экрана не запустился. Проверь основной монитор.');
    } else fatal(e);
  }
}
async function capture(mode, relay = false) {
  dispose();
  relayOnly = relay === true;
  const v = version;
  if (!local) {
    const stream = await captureMedia(audioEnabled);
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
  track.contentHint = profile(mode) === 'detail' ? 'detail' : 'motion';
  for (const t of local.getTracks()) t.enabled = !paused;
  const p = peer(id(), relayOnly);
  for (const t of local.getTracks()) p.addTrack(t, local);
  preferHardwareCodec(p);
  if (p !== pc) return;
  const offer = await p.createOffer();
  if (p !== pc) return;
  await p.setLocalDescription(offer);
  if (p !== pc) return;
  p.announce({ t: 'offer', sid, control, sdp: offer.sdp });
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
    const p = peer(m.sid, relayOnly);
    await remote(p, 'offer', m.sdp);
    if (pc !== p) return;
    const answer = await p.createAnswer();
    if (pc !== p) return;
    await p.setLocalDescription(answer);
    if (pc !== p) return;
    p.announce({ t: 'answer', sid, sdp: answer.sdp });
    return;
  }
  if (!sid || m.sid !== sid) return;
  if (m.t === 'backup' && role === 'host' && !backup) {
    enableBackup();
    return;
  }
  if (backup) {
    if (m.t === 'ack' && role === 'host' && !ack) {
      const elapsed = Date.now() - frameTime;
      if (elapsed > 240) {
        quickAcks = 0;
        jpegWidth = Math.max(640, jpegWidth - 160);
      } else if (elapsed < 100) {
        if (++quickAcks >= 20) {
          jpegWidth = Math.min(1280, jpegWidth + 160);
          quickAcks = 0;
        }
      } else quickAcks = 0;
      ack = true;
      lastSeen = Date.now();
    }
    if (m.t === 'chunk' && role === 'view') await showChunk(m);
    if (m.t === 'action') {
      received(m.m);
      // A paused owner sends no image. Acknowledge the pause without enabling input.
      if (role === 'view' && paused && !live && !recovering && m.m?.t === 'privacy') setLive(true);
    }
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
  if (backup || manual || signalOnly || !sid) return;
  clearTimeout(repairTimer);
  if (paintCallback != null) video.cancelVideoFrameCallback(paintCallback);
  paintCallback = undefined;
  backup = true;
  files?.bind(null);
  fileButtons();
  repairFailed = repairPending = recovering = false;
  firstFrame = false;
  lastPresented = 0;
  parts = '';
  ack = true;
  begin = lastSeen = Date.now();
  const old = pc;
  pc = chan = moves = null;
  old?.close();
  if (role === 'view') {
    api.signal({ t: 'backup', sid });
    msg('Пробую резервный канал…');
    if (!$('viewer').hidden) waitForFrame('Включаю резервный канал…');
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
    if (
      !backup ||
      paused ||
      !live ||
      video.readyState < 2 ||
      !video.videoWidth ||
      !video.videoHeight ||
      (!ack && Date.now() - frameTime < 1800)
    )
      return;
    const scale = Math.min(1, jpegWidth / video.videoWidth, (jpegWidth * 9) / 16 / video.videoHeight);
    const w = Math.round(video.videoWidth * scale),
      h = Math.round(video.videoHeight * scale);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    let data = canvas.toDataURL('image/jpeg', 0.55).split(',')[1];
    if (data.length > 120000) data = canvas.toDataURL('image/jpeg', 0.32).split(',')[1];
    // Keep an entire encrypted frame below the broker's 256 KiB queue limit.
    while (data.length > 120000 && canvas.width > 320) {
      canvas.width = Math.floor(canvas.width * 0.75);
      canvas.height = Math.floor(canvas.height * 0.75);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      data = canvas.toDataURL('image/jpeg', 0.42).split(',')[1];
    }
    if (data.length > 120000) return;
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
  }, 50);
  if (live) {
    api.release();
    privacy(paused);
  } else setLive(true);
}
async function showChunk(m) {
  if (recovering || paused || !backup || typeof m.data !== 'string' || m.data.length > 40000) return;
  if (m.first) parts = '';
  else if (!parts) return;
  if (parts.length + m.data.length > 240000) {
    parts = '';
    return;
  }
  parts += m.data;
  if (!m.last) return;
  const ticket = ++decodeTicket;
  const next = new Image();
  next.src = 'data:image/jpeg;base64,' + parts;
  parts = '';
  try {
    await next.decode();
  } catch {
    return;
  }
  if (
    ticket !== decodeTicket ||
    !backup ||
    paused ||
    recovering ||
    !next.naturalWidth ||
    !next.naturalHeight
  )
    return;
  frame.src = next.src;
  painted++;
  lastSeen = Date.now();
  presentedFrame();
  setLive(true);
  api.signal({ t: 'ack', sid });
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
  if ((firstFrame && info.framesDecoded > latestFrame) || paused) {
    latestFrame = info.framesDecoded;
    progressAt = Date.now();
  }
  // Detect both a stalled decoder and a stalled video element.
  if (
    !paused &&
    firstFrame &&
    Date.now() - lastPresented > 3500 &&
    (delta?.mbps > 0.15 || delta?.decode != null)
  ) {
    if (!manual && Date.now() - progressAt > 8500) setLive(false);
    else repairVideo();
  }
}
setInterval(() => {
  if (role) updateClock();
  if (role === 'view' && !$('metrics').hidden) updateMetrics();
  if (!role || !sid) return;
  if (manual && started && (pc?.connectionState === 'failed' || chan?.readyState === 'closed')) {
    api.stop();
    end('D05 · Прямая связь прервалась. Обменяйтесь новыми кодами.');
    return;
  }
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
      if (
        !paused &&
        !backup &&
        ((video.paused && firstFrame) ||
          (frameExpected && now - frameExpected > 2200) ||
          (!firstFrame && now - progressAt > 5000 && lastRepair < progressAt))
      )
        repairVideo();
      if (backup && !paused && now - Math.max(lastPresented, progressAt) > 5500) {
        setLive(false);
        return;
      }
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
    if (
      !backup &&
      hasTurnServers() &&
      quickRetry < 1 &&
      (now - begin > 4500 || pc?.connectionState === 'failed')
    ) {
      triggerTurnRetry();
      return;
    }
    if (signalOnly) {
      const turnAvailable = hasTurnServers();
      if (!turnAvailable && quickRetry < 1 && (now - begin > 12000 || pc?.connectionState === 'failed')) {
        quickRetry++;
        if (pc) {
          const old = pc;
          pc = null;
          old.close();
        }
        begin = now;
        msg('Пробую другой маршрут…');
        request(true, true);
        return;
      }
      if (now - begin > 16000 || pc?.connectionState === 'failed') {
        const sdp = pc?.localDescription?.sdp || '';
        const hasPublic = /a=candidate:.* typ (?:srflx|prflx|relay)(?: |$)/m.test(sdp);
        api.stop();
        end(
          hasPublic
            ? turnAvailable
              ? 'D02 · Не удалось установить видео даже через TURN. Проверь логин/пароль TURN или попробуй другую сеть.'
              : 'D02 · ID найден, но строгий NAT или VPN блокирует прямое видео. Укажи бесплатный TURN (ExpressTURN / Metered.ca) в разделе «Устройства».'
            : 'D01 · Сеть блокирует STUN (VPN, фаервол или строгий NAT). Отключи VPN или укажи TURN в разделе «Устройства».',
        );
      }
      return;
    }
    if (!backup && now - begin > (quickRetry > 0 ? 7500 : 6500)) enableBackup();
    else if (backup && now - begin > 6500 && now - requestTime > 6500) request(true);
  }
}, 1000);
function maySendInput() {
  return (
    role === 'view' &&
    control &&
    inputEnabled &&
    live &&
    !paused &&
    $('recovery').hidden &&
    $('metrics').hidden &&
    $('keysMenu').hidden &&
    $('chatPanel').hidden
  );
}
function position(e, clamp = false) {
  const w = backup ? frame.naturalWidth : video.videoWidth,
    h = backup ? frame.naturalHeight : video.videoHeight;
  if (!w || !h || !$('recovery').hidden) return;
  let vw, vh, x, y;
  if (actualScale) {
    const media = backup ? frame : video;
    const mr = media.getBoundingClientRect();
    vw = mr.width;
    vh = mr.height;
    if (!vw || !vh) return;
    x = (e.clientX - mr.left) / vw;
    y = (e.clientY - mr.top) / vh;
  } else {
    const r = stage.getBoundingClientRect();
    const scale = Math.min(r.width / w, r.height / h);
    vw = w * scale;
    vh = h * scale;
    x = (e.clientX - r.left - r.width / 2) / vw + 0.5;
    y = (e.clientY - r.top - r.height / 2) / vh + 0.5;
  }
  const padX = 8 / vw,
    padY = 8 / vh;
  if (!clamp && (x < -padX || x > 1 + padX || y < -padY || y > 1 + padY)) return;
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), seq: ++seq };
}
let lastMove = 0;
const ignoredPointers = new Set();
function flushPendingMove() {
  if (typeof clearTimeout === 'function') clearTimeout(moveFlushTimer);
  moveFlushTimer = null;
  if (!pendingMove || !maySendInput()) {
    pendingMove = null;
    return;
  }
  const point = pendingMove;
  pendingMove = null;
  lastMove = performance.now();
  send({ t: 'move', ...point });
}
stage.onpointermove = (e) => {
  if (!maySendInput()) return;
  const point = position(e, !!e.buttons);
  if (!point) return;
  const gap = backup ? 14 : 4;
  if (performance.now() - lastMove >= gap) {
    if (typeof clearTimeout === 'function') clearTimeout(moveFlushTimer);
    moveFlushTimer = null;
    pendingMove = null;
    lastMove = performance.now();
    send({ t: 'move', ...point });
  } else {
    pendingMove = point;
    if (!moveFlushTimer && typeof setTimeout === 'function') {
      moveFlushTimer = setTimeout(flushPendingMove, gap);
    }
  }
};
stage.onpointerdown = stage.onpointerup = (e) => {
  if (e.type === 'pointerup' && ignoredPointers.delete(e.pointerId)) return;
  if (e.type === 'pointerdown') ignoredPointers.delete(e.pointerId);
  if (!$('keysMenu').hidden) {
    if (e.type === 'pointerdown') {
      ignoredPointers.add(e.pointerId);
      toggleKeys(false);
    }
    return;
  }
  if (!$('metrics').hidden) {
    if (e.type === 'pointerdown') {
      ignoredPointers.add(e.pointerId);
      toggleStats(false);
    }
    return;
  }
  if (!$('chatPanel').hidden) {
    if (e.type === 'pointerdown') {
      ignoredPointers.add(e.pointerId);
      toggleChat(false);
    }
    return;
  }
  if (!maySendInput()) return;
  if (![0, 1, 2, 3, 4].includes(e.button)) return;
  e.preventDefault();
  stage.focus();
  const down = e.type === 'pointerdown',
    point = position(e, !down);
  if (!down && stage.hasPointerCapture?.(e.pointerId)) stage.releasePointerCapture(e.pointerId);
  if (!point) return;
  if (down) {
    lastMove = performance.now();
    stage.setPointerCapture(e.pointerId);
  }
  if (typeof clearTimeout === 'function') clearTimeout(moveFlushTimer);
  moveFlushTimer = null;
  pendingMove = null;
  send({ t: 'button', down, i: e.button, ...point });
};
stage.oncontextmenu = (e) => e.preventDefault();
stage.onwheel = (e) => {
  if (actualScale && !maySendInput()) return;
  e.preventDefault();
  const p = position(e);
  if (maySendInput() && p && (e.deltaY || e.deltaX)) {
    send({
      t: 'wheel',
      delta: e.deltaY ? (e.deltaY > 0 ? -120 : 120) : 0,
      deltaX: e.deltaX ? (e.deltaX > 0 ? 120 : -120) : 0,
      ...p,
    });
  }
};
document.addEventListener(
  'keydown',
  (event) => {
    if ($('viewer').hidden) return;
    const fsShortcut =
      event.code === 'F11' ||
      (event.ctrlKey && event.altKey && event.shiftKey && event.code === 'KeyF');
    const hasPopup = !$('chatPanel').hidden || !$('keysMenu').hidden || !$('metrics').hidden;
    if (!fsShortcut && !(event.code === 'Escape' && hasPopup)) return;
    if (event.code === 'Escape') localEscape = true;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (event.code === 'Escape') {
      if (!$('chatPanel').hidden) toggleChat(false);
      else if (!$('keysMenu').hidden) toggleKeys(false);
      else if (!$('metrics').hidden) toggleStats(false);
    } else $('full').click();
  },
  true,
);
let localEscape = false;
stage.onkeydown = stage.onkeyup = (e) => {
  if (e.code === 'Escape') {
    if (e.type === 'keyup' && localEscape) {
      localEscape = false;
      return;
    }
    if (e.type === 'keydown') localEscape = false;
  }
  if (e.code === 'F11' || !$('recovery').hidden) return;
  if (!maySendInput()) return;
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

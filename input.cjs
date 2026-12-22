'use strict';
// IBM set 1 scan codes. The receiving Windows keyboard layout decides the letter.
const keys = new Map();
function row(first, list) {
  list.split(' ').forEach((name, i) => keys.set(name, first + i));
}
row(
  1,
  'Escape Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace Tab',
);
row(16, 'KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Enter ControlLeft');
row(30, 'KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backquote ShiftLeft Backslash');
row(
  44,
  'KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight NumpadMultiply AltLeft Space CapsLock',
);
row(
  59,
  'F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 NumLock ScrollLock Numpad7 Numpad8 Numpad9 NumpadSubtract Numpad4 Numpad5 Numpad6 NumpadAdd Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal',
);
row(86, 'IntlBackslash F11 F12');
for (const [k, v] of Object.entries({
  NumpadEnter: 28,
  ControlRight: 29,
  NumpadDivide: 53,
  AltRight: 56,
  Home: 71,
  ArrowUp: 72,
  PageUp: 73,
  ArrowLeft: 75,
  ArrowRight: 77,
  End: 79,
  ArrowDown: 80,
  PageDown: 81,
  Insert: 82,
  Delete: 83,
  MetaLeft: 91,
  MetaRight: 92,
  ContextMenu: 93,
  PrintScreen: 55,
  Pause: 69,
}))
  keys.set(k, 256 + v);
function nativeSend() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('Для управления нужна Windows x64');
  const koffi = require('./deps.cjs')('koffi');
  const user = koffi.load('user32.dll');
  const send = user.func('unsigned int SendInput(unsigned int count, const void *inputs, int size)');
  const writer = (b) => {
    const flags = b.readUInt32LE(20);
    const moveMask = flags & 0xc001;
    if (b.readUInt32LE(0) === 0 && (flags & 0x8001) === 0x8001 && (flags & 0x01fe) !== 0) {
      const pair = Buffer.alloc(80);
      b.copy(pair, 8, 8, 16);
      pair.writeUInt32LE(moveMask, 20);
      b.copy(pair, 56, 16, 20);
      pair.writeUInt32LE(flags & ~0xc001, 60);
      return send(2, pair, 40) === 2;
    }
    return send(1, b, 40) === 1;
  };
  try {
    const kernel = koffi.load('kernel32.dll');
    const getForeground = user.func('void *GetForegroundWindow()');
    const getWindowPid = user.func(
      'unsigned int GetWindowThreadProcessId(void *hwnd, void *pid)',
    );
    const openProcess = kernel.func(
      'void *OpenProcess(uint32_t access, int inherit, uint32_t pid)',
    );
    const closeHandle = kernel.func('int CloseHandle(void *handle)');
    const getLastError = kernel.func('uint32_t GetLastError()');
    const pidBuf = new Uint32Array(1);
    writer.elevated = () => {
      try {
        const hwnd = getForeground();
        if (!hwnd) return false;
        pidBuf[0] = 0;
        getWindowPid(hwnd, pidBuf);
        const pid = pidBuf[0];
        if (!pid || pid === process.pid) return false;
        const handle = openProcess(0x0400, 0, pid);
        if (handle) {
          closeHandle(handle);
          return false;
        }
        return getLastError() === 5;
      } catch {
        return false;
      }
    };
  } catch {
    writer.elevated = () => false;
  }
  return writer;
}
function isAdmin() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return false;
  try {
    const shell = require('./deps.cjs')('koffi').load('shell32.dll');
    const check = shell.func('int IsUserAnAdmin()');
    return Boolean(check());
  } catch {
    return false;
  }
}
function relaunchAsAdmin(file, params = '', dir = '') {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !file) return false;
  try {
    const shell = require('./deps.cjs')('koffi').load('shell32.dll');
    const exec = shell.func('__stdcall', 'ShellExecuteW', 'intptr_t', [
      'void *',
      'str16',
      'str16',
      'str16',
      'str16',
      'int',
    ]);
    const res = exec(null, 'runas', file, params || null, dir || null, 1);
    return Number(res) > 32;
  } catch {
    return false;
  }
}
function controller(write = nativeSend()) {
  const held = new Set(),
    buttons = new Set();
  const mouseFlags = [2, 32, 8];
  let region = null;
  function setRegion(next) {
    if (!next) {
      region = null;
      return;
    }
    if (
      [next.x, next.y, next.width, next.height].every((v) => Number.isFinite(v)) &&
      next.width > 0 &&
      next.height > 0
    ) {
      region = {
        x: Math.min(1, Math.max(0, next.x)),
        y: Math.min(1, Math.max(0, next.y)),
        width: Math.min(1, Math.max(0.01, next.width)),
        height: Math.min(1, Math.max(0.01, next.height)),
      };
    }
  }
  function key(code, down) {
    const scan = keys.get(code);
    if (!scan || (!down && !held.has(code))) return;
    const b = Buffer.alloc(40);
    b.writeUInt32LE(1);
    b.writeUInt16LE(scan & 255, 10);
    b.writeUInt32LE(8 | (scan > 255 ? 1 : 0) | (down ? 0 : 2), 12);
    if (write(b)) down ? held.add(code) : held.delete(code);
  }
  function mouse(flags, x, y, delta = 0) {
    const b = Buffer.alloc(40);
    if (x !== undefined) {
      if (region) {
        const mx = Math.min(1, Math.max(0, region.x + x * region.width));
        const my = Math.min(1, Math.max(0, region.y + y * region.height));
        b.writeInt32LE(Math.round(mx * 65535), 8);
        b.writeInt32LE(Math.round(my * 65535), 12);
        flags |= 0xc001;
      } else {
        b.writeInt32LE(Math.round(x * 65535), 8);
        b.writeInt32LE(Math.round(y * 65535), 12);
        flags |= 0x8001;
      }
    }
    b.writeInt32LE(delta, 16);
    b.writeUInt32LE(flags, 20);
    return write(b);
  }
  function release() {
    for (const k of held) key(k, false);
    for (const i of buttons) {
      if (i < 3) mouse(mouseFlags[i] << 1);
      else mouse(0x0100, undefined, undefined, i === 3 ? 1 : 2);
    }
    buttons.clear();
    held.clear();
  }
  function input(m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'release') return release();
    if (m.t === 'key' && typeof m.down === 'boolean') return key(m.code, m.down);
    const { x, y, i, down } = m;
    if (![x, y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) return;
    if (m.t === 'move') mouse(0, x, y);
    if (m.t === 'wheel') {
      if ([120, -120].includes(m.delta)) mouse(0x0800, x, y, m.delta);
      if ([120, -120].includes(m.deltaX)) mouse(0x1000, x, y, m.deltaX);
    }
    if (
      m.t === 'button' &&
      [0, 1, 2, 3, 4].includes(i) &&
      typeof down === 'boolean' &&
      (down || buttons.has(i))
    ) {
      const ok =
        i < 3
          ? mouse(mouseFlags[i] << (down ? 0 : 1), x, y)
          : mouse(down ? 0x0080 : 0x0100, x, y, i === 3 ? 1 : 2);
      if (down) {
        if (ok) buttons.add(i);
      } else {
        buttons.delete(i);
      }
    }
  }
  return {
    input,
    release,
    setRegion,
    elevated: typeof write.elevated === 'function' ? write.elevated : () => false,
  };
}
module.exports = { controller, isAdmin, relaunchAsAdmin };

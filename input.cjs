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
}))
  keys.set(k, 256 + v);
function nativeSend() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('Для управления нужна Windows x64');
  const user = require('./deps.cjs')('koffi').load('user32.dll');
  const send = user.func('unsigned int SendInput(unsigned int count, const void *inputs, int size)');
  return (b) => send(1, b, 40) === 1;
}
function controller(write = nativeSend()) {
  const held = new Set(),
    buttons = new Set();
  const mouseFlags = [2, 32, 8];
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
      b.writeInt32LE(Math.round(x * 65535), 8);
      b.writeInt32LE(Math.round(y * 65535), 12);
      flags |= 0x8001;
    }
    b.writeInt32LE(delta, 16);
    b.writeUInt32LE(flags, 20);
    return write(b);
  }
  function release() {
    for (const k of held) key(k, false);
    for (const i of buttons) mouse(mouseFlags[i] << 1);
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
    if (m.t === 'wheel' && [120, -120].includes(m.delta)) mouse(2048, x, y, m.delta);
    if (
      m.t === 'button' &&
      [0, 1, 2].includes(i) &&
      typeof down === 'boolean' &&
      (down || buttons.has(i))
    ) {
      if (mouse(mouseFlags[i] << (down ? 0 : 1), x, y)) down ? buttons.add(i) : buttons.delete(i);
    }
  }
  return { input, release };
}
module.exports = { controller };

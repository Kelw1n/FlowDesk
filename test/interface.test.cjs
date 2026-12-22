'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const { createRequire } = require('node:module');
const root = path.join(__dirname, '..');

test('every renderer control and SVG reference points to a unique element', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const all = new Set(ids);
  assert.equal(ids.length, all.size);
  for (const [, id] of js.matchAll(/\$\('([^']+)'\)/g)) assert.ok(all.has(id), id);
  for (const [, id] of html.matchAll(/(?:href="#|for="|aria-labelledby=")([^"]+)"/g))
    assert.ok(all.has(id), id);
});

// Load the real IPC handlers against an asynchronous clipboard, without starting Electron.
function harness() {
  const handlers = new Map();
  const frame = {};
  const event = { senderFrame: frame };
  let focused = true;
  let value = '';
  const electron = {
    app: { getAppPath: () => root, whenReady: () => new Promise(() => {}), on() {} },
    ipcMain: { on() {}, handle: (key, handler) => handlers.set(key, handler) },
    clipboard: {
      async readText() {
        return value;
      },
      async writeText(text) {
        value = text;
      },
      async clear() {
        value = '';
      },
    },
  };
  const entry = path.join(root, 'main.cjs');
  const load = createRequire(entry);
  const context = vm.createContext({
    require: (name) => (name === 'electron' ? electron : load(name)),
    console,
    clearTimeout,
    setTimeout: () => ({}),
    testWindow: {
      isFocused: () => focused,
      isDestroyed: () => false,
      webContents: { mainFrame: frame },
    },
  });
  vm.runInContext(fs.readFileSync(entry, 'utf8') + '\nwin=testWindow;', context);
  return {
    setFocus(flag) {
      focused = flag;
    },
    setSession(session) {
      context.testSession = session;
      vm.runInContext('active=testSession', context);
    },
    paste: (field) => handlers.get('pasteCode')(event, field),
    copy: () => handlers.get('copy')(event),
    uncopy: () => vm.runInContext('uncopy(active)', context),
    clipboard: electron.clipboard,
  };
}
test('paste is limited to the expected code, focused window and current session', async () => {
  const h = harness();
  for (const [text, expected] of [
    ['ordinary text', ''],
    ['FDR.answer', ''],
    ['FD1|bad', ''],
    ['FD2.' + 'X'.repeat(8000), ''],
    [' FD2.code ', 'FD2.code'],
  ]) {
    await h.clipboard.writeText(text);
    assert.equal(await h.paste('invite'), expected);
  }
  h.setFocus(false);
  assert.equal(await h.paste('invite'), '');
  h.setFocus(true);
  const pending = h.paste('invite');
  h.setSession({ role: 'host', manual: true });
  assert.equal(await pending, '');
  assert.equal(await h.paste('reply'), '');
  await h.clipboard.writeText('FDR.answer');
  assert.equal(await h.paste('reply'), 'FDR.answer');
  h.setSession({ role: 'host', manual: true, allowed: true });
  assert.equal(await h.paste('reply'), '');
});
test('clipboard cleanup only clears the code that was copied', async () => {
  const h = harness();
  h.setSession({ role: 'host', manual: true, invite: 'FD2.example' });
  assert.equal(await h.copy(), true);
  assert.equal(await h.clipboard.readText(), 'FD2.example');
  await h.uncopy();
  assert.equal(await h.clipboard.readText(), '');
  await h.copy();
  await h.clipboard.writeText('new user text');
  await h.uncopy();
  assert.equal(await h.clipboard.readText(), 'new user text');
});

// Run the renderer with a recording data channel and no OS access.
function renderer(preferences = {}) {
  const elements = new Map(),
    sent = [];
  function element(id) {
    if (!elements.has(id)) {
      const classes = new Set(id === 'html' ? ['dark'] : []);
      elements.set(id, {
        hidden: true,
        value: id === 'quality' ? 'auto' : '',
        classList: {
          toggle(name, force) {
            const next = force === undefined ? !classes.has(name) : !!force;
            if (next) classes.add(name);
            else classes.delete(name);
            return next;
          },
          contains(name) {
            return classes.has(name);
          },
        },
        focus() {},
        replaceChildren() {},
        add() {},
        setAttribute() {},
        contains: () => false,
        getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
      });
    }
    return elements.get(id);
  }
  const context = vm.createContext({
    Option: class {},
    document: {
      getElementById: element,
      documentElement: element('html'),
      addEventListener() {},
      createElement: (tag) => ({
        tag,
        className: '',
        textContent: '',
        type: '',
        title: '',
        setAttribute() {},
        appendChild() {},
        append() {},
      }),
    },
    window: {
      desk: {
        theme() {},
        tray() {},
        trayMode() {},
        hostPrefs() {},
        paused() {},
        setPermissions: async () => null,
        saveScreenshot: async () => ({ ok: false }),
        revealScreenshot() {},
        setAutostart: async () => ({ supported: false, enabled: false }),
        notifyChat() {},
        relaunchAdmin: async () => ({ ok: false }),
        setDisplay: async () => null,
        setClipboard() {},
        clipIn() {},
        copyDeviceId: async () => true,
        deviceRegenerate: async () => null,
        deviceRename: async () => null,
        contactSave: async () => null,
        contactDelete: async () => null,
        untrustPeer: async () => null,
        setTurn: async () => null,
        setIdServer: async () => null,
        on() {},
        init: () => new Promise(() => {}),
      },
    },
    localStorage: {
      getItem: (key) => preferences[key] ?? null,
      setItem: (key, value) => {
        preferences[key] = value;
      },
    },
    Quality: require('../quality.js').Quality,
    setInterval() {},
    testChannel: { readyState: 'open', send: (json) => sent.push(JSON.parse(json).t) },
  });
  const run = (source) => vm.runInContext(source, context);
  run(fs.readFileSync(path.join(root, 'app.js'), 'utf8'));
  run("role='view'; live=true; chan=testChannel; renderInput()");
  return { element, sent, run };
}
test('view-only never enables control, and disabling input releases held keys', () => {
  const { element, sent, run } = renderer();
  const press = () =>
    element('stage').onkeydown({ type: 'keydown', code: 'KeyA', preventDefault() {} });
  assert.equal(element('localControl').hidden, true);
  element('localControl').onclick();
  press();
  assert.deepEqual(sent, []);
  run('control=true;renderInput()');
  press();
  element('localControl').onclick();
  press();
  assert.deepEqual(sent, ['key', 'release']);
  element('localControl').onclick();
  press();
  assert.deepEqual(sent, ['key', 'release', 'key']);
});
test('input is suppressed when paused, recovering, disconnected or inspecting statistics', () => {
  const { run, element, sent } = renderer();
  run('control=true;renderInput()');
  for (const block of [
    'paused=true',
    'live=false',
    "$('recovery').hidden=false",
    "$('metrics').hidden=false",
  ]) {
    run("paused=false;live=true;$('metrics').hidden=$('recovery').hidden=true;" + block);
    element('stage').onkeydown({ type: 'keydown', code: 'KeyA', preventDefault() {} });
    assert.equal(run('maySendInput()'), false);
  }
  assert.deepEqual(sent, []);
});
test('preferences remember display choices and ignore invalid quality values', () => {
  const prefs = { quality: 'not-a-profile' };
  const { element } = renderer(prefs);
  assert.equal(element('quality').value, 'auto');
  assert.equal(element('html').classList.contains('dark'), true);
  element('quality').value = 'detail';
  element('quality').onchange();
  element('theme').onclick();
  assert.equal(element('html').classList.contains('dark'), false);
  assert.deepEqual(prefs, { quality: 'detail', theme: 'light' });
  const reloaded = renderer(prefs);
  assert.equal(reloaded.element('quality').value, 'detail');
  assert.equal(reloaded.element('html').classList.contains('dark'), false);
  reloaded.element('theme').onclick();
  assert.equal(reloaded.element('html').classList.contains('dark'), true);
  assert.equal(prefs.theme, 'dark');
});
test('video repair stays inside the live session and never triggers on idle or pointer motion', () => {
  const { run, sent } = renderer();
  run(
    'pc = {}; control = true; video.play=async()=>{}; globalThis.clearTimeout=()=>{}; globalThis.setTimeout=()=>{}',
  );
  run("send({t:'ping'});send({t:'move'})");
  assert.equal(run('frameExpected'), 0);
  run("send({t:'button',down:false})");
  assert.ok(run('frameExpected') > 0);
  for (const blocked of ['paused=true', 'live=false', 'backup=true', 'pc=null']) {
    run('pc={}; paused=backup=false; live=true;' + blocked + ';repairVideo()');
  }
  assert.deepEqual(sent, ['ping', 'button']);
  run('pc={};manual=true;repairVideo();repairVideo()');
  assert.deepEqual(sent, ['ping', 'button', 'release', 'refreshVideo']);
  assert.equal(run('frameExpected'), 0);
});
test('a late refresh cannot replace a stopped session or a paused stream', async () => {
  for (const cancel of ['pc=null;version++', 'paused=true']) {
    const { run } = renderer();
    run(`
      role='host'; let stopped=0, replaced=0, deliver;
      const activeTrack={}, newTrack={stop(){stopped++}};
      local={getVideoTracks:()=>[activeTrack]};
      pc={getSenders:()=>[{track:activeTrack,replaceTrack:async()=>replaced++}]};
      const navigator={mediaDevices:{getDisplayMedia:()=>new Promise(resolve=>deliver=resolve)}};
      const result=refreshCapture();
    `);
    await run(cancel + ';deliver({getVideoTracks:()=>[newTrack]}); result');
    assert.equal(run('stopped'), 1);
    assert.equal(run('replaced'), 0);
  }
});
test('a failed sender refresh keeps the old screen track alive', async () => {
  const { run } = renderer();
  await assert.rejects(
    run(`
    role='host'; let disposed=false;
    const activeTrack={}, nextTrack={stop(){disposed=true}};
    const original=local={getVideoTracks:()=>[activeTrack]};
    pc={getSenders:()=>[{track:activeTrack,replaceTrack:async()=>{throw Error('capture failed')}}]};
    const navigator={mediaDevices:{getDisplayMedia:async()=>({getVideoTracks:()=>[nextTrack]})}};
    refreshCapture()
  `),
    /capture failed/,
  );
  assert.equal(run('local === original && disposed && !refreshing && !replacement'), true);
});
test('a repair timeout never grants input over an old image', () => {
  const { run, element } = renderer();
  run(`
    pc={}; manual=control=firstFrame=true;
    video.play=async()=>{};
    globalThis.clearTimeout=()=>{};
    globalThis.setTimeout=f=>{globalThis.expire=f};
    repairVideo();expire();
  `);
  assert.equal(run('maySendInput()'), false);
  assert.match(element('recovery').textContent, /Нет нового кадра/);
  run('presentedFrame()');
  assert.equal(run('maySendInput()'), true);
  assert.equal(run('repairCount'), 1);
});
test('a pending or stale JPEG decode does not send an acknowledgement', async () => {
  const { run } = renderer();
  run(`
    let resolve,acks=0;
    backup=true;
    api.signal=()=>acks++;
    class Image {
      naturalWidth=100;
      naturalHeight=100;
      decode(){return new Promise(f=>{resolve=f})}
    }
    const chunk={first:true,last:true,data:"AA=="};
    const old=showChunk(chunk);
  `);
  assert.equal(run('acks'), 0);
  await run('paused=true; resolve();old');
  assert.equal(run('acks'), 0);
  await run('paused=false;const fresh=showChunk(chunk); resolve();fresh');
  assert.equal(run('acks'), 1);
  assert.equal(run('painted'), 1);
});
test('quick tabs select the network and group IDs without exposing invitation tokens', () => {
  const { element } = renderer();
  element('localMode').onclick();
  assert.equal(element('network').value, 'localId');
  element('internetMode').onclick();
  assert.equal(element('network').value, 'id');
  const field = element('invite');
  field.setSelectionRange = (start) => (field.selectionStart = start);
  for (const raw of ['123456789', '123456789012']) {
    field.value = raw;
    field.selectionStart = raw.length;
    field.oninput();
    assert.equal(field.value, raw.match(/.../g).join(' '));
    assert.equal(field.selectionStart, field.value.length);
  }
  field.value = 'FD2-example';
  field.oninput();
  assert.equal(field.type, 'password');
  assert.equal(field.value, 'FD2-example');
});
test('chat panel blocks remote input while open and sends encrypted chat messages', () => {
  const { element, sent, run } = renderer();
  run('control=true;renderInput()');
  assert.equal(run('maySendInput()'), true);
  element('chatBtn').onclick();
  assert.equal(element('chatPanel').hidden, false);
  assert.equal(run('maySendInput()'), false);
  element('chatInput').value = 'Привет!';
  element('chatForm').onsubmit({ preventDefault() {} });
  assert.deepEqual(sent, ['release', 'chat']);
  assert.equal(element('chatInput').value, '');
  element('chatClose').onclick();
  assert.equal(element('chatPanel').hidden, true);
  assert.equal(run('maySendInput()'), true);
});
test('viewer applies live host permission changes and toggles 1:1 scale mode', () => {
  const { element, sent, run } = renderer();
  run('control=true;renderInput()');
  assert.equal(element('localControl').hidden, false);
  run("received({ t: 'permissions', control: false, clipboard: false })");
  assert.equal(run('control'), false);
  assert.equal(element('localControl').hidden, true);
  assert.deepEqual(sent, ['release']);
  element('scaleBtn').onclick();
  assert.equal(run('actualScale'), true);
  assert.equal(element('scaleLabel').textContent, '1:1');
  element('scaleBtn').onclick();
  assert.equal(run('actualScale'), false);
  assert.equal(element('scaleLabel').textContent, 'По окну');
});
test('hasTurnServers detects TURN entries and request forwards relay retry flag', () => {
  const { run } = renderer();
  assert.equal(run("hasTurnServers([{ urls: 'stun:stun.cloudflare.com:3478' }])"), false);
  assert.equal(
    run("hasTurnServers([{ urls: ['turns:turn.cloudflare.com:443?transport=tcp'] }])"),
    true,
  );
  run('globalThis.sentSignals=[]; api.signal=(m)=>globalThis.sentSignals.push(m); request(true, true)');
  assert.equal(run('globalThis.sentSignals[0].relay'), true);
  assert.equal(run('globalThis.sentSignals[0].restart'), true);
});
test('triggerTurnRetry fires when signalOnly is false and tuneTrack prefers motion for auto/normal', async () => {
  const { run } = renderer();
  run(`
    globalThis.retries = [];
    role = 'view';
    live = false;
    backup = false;
    recovering = false;
    manual = false;
    signalOnly = false;
    quickRetry = 0;
    ice = [{ urls: ['turn:kelw1n-desk.duckdns.org:3478?transport=tcp'], username: 'u', credential: 'p' }];
    api.signal = (m) => globalThis.retries.push(m);
  `);
  assert.equal(run('triggerTurnRetry()'), true);
  assert.equal(run('relayOnly'), true);
  assert.equal(run('quickRetry'), 1);
  assert.equal(run('globalThis.retries[0].t'), 'request');
  assert.equal(run('globalThis.retries[0].relay'), true);
  assert.equal(run('globalThis.retries[0].restart'), true);
  assert.equal(run('triggerTurnRetry()'), false);
  await run(`
    globalThis.trackMock = { contentHint: '', applyConstraints: async () => {} };
    local = { getVideoTracks: () => [globalThis.trackMock] };
    pc = { getSenders: () => [{ track: globalThis.trackMock, getParameters: () => ({ encodings: [{}] }), setParameters: async () => {} }] };
    tuneTrack('auto');
  `);
  assert.equal(run('globalThis.trackMock.contentHint'), 'motion');
  await run("tuneTrack('normal')");
  assert.equal(run('globalThis.trackMock.contentHint'), 'motion');
  await run("tuneTrack('detail')");
  assert.equal(run('globalThis.trackMock.contentHint'), 'detail');
});

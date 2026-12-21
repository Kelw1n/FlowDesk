'use strict';
const { app } = require('electron');
const path = require('node:path');
const updates = require('./updates.cjs');
const root = __dirname;
const packagedWindows = app.isPackaged && process.platform === 'win32';
const storage = packagedWindows
  ? path.join(app.getPath('userData'), 'packages', updates.runtimeID())
  : root;
const store = updates.repository(storage, require('./package.json').version);
updates.store = store;
if (packagedWindows && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let dir = root;
  if (packagedWindows) {
    try {
      const candidate = store.boot();
      if (candidate !== storage) dir = candidate;
    } catch {
      dir = root;
    }
    app.on('second-instance', () => {
      const win = require('electron').BrowserWindow.getAllWindows()[0];
      if (win) {
        win.restore();
        win.show();
        win.focus();
      }
    });
  }
  require(path.join(dir, 'main.cjs'));
}

'use strict';
const { app } = require('electron');
const path = require('node:path');
const updates = require('./updates.cjs');
const root = __dirname;
const store = updates.repository(root, require('./package.json').version);
updates.store = store;
const packagedWindows = app.isPackaged && process.platform === 'win32';
if (packagedWindows && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let dir = root;
  if (packagedWindows) {
    try {
      dir = store.boot();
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

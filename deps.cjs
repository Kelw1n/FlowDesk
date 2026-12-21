'use strict';
// Updates run from the user profile. Dependencies always come from the packaged application.
module.exports = process.versions.electron
  ? require('node:module').createRequire(
      require('node:path').join(require('electron').app.getAppPath(), 'package.json'),
    )
  : require;

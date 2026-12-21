'use strict';
const path = require('node:path');
const version = require('../package.json').version;
require('rcedit')(process.argv[2], {
  icon: path.resolve('assets/flowdesk.ico'),
  'version-string': {
    ProductName: 'FlowDesk',
    CompanyName: 'Kelw1n',
    FileDescription: 'FlowDesk',
    OriginalFilename: 'FlowDesk.exe',
    InternalName: 'FlowDesk',
  },
  'file-version': version,
  'product-version': version,
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

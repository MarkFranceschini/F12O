#!/usr/bin/env node
// Runs before `npm start`: makes sure the factory binary for this machine
// is in bin/, building it from factory/ when it is missing and Go is here.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const here = path.join(__dirname, '..');
const bin = path.join(here, 'bin', `factory-${process.platform}-${process.arch}`);
if (process.env.FACTORY_BIN || fs.existsSync(bin) || fs.existsSync(path.join(here, 'bin', 'factory'))) process.exit(0);

const go = spawnSync('go', ['version'], { encoding: 'utf8' });
if (go.error || go.status !== 0) {
  console.error(`The factory binary is missing (${path.relative(here, bin)}) and Go is not installed to build it.`);
  console.error('Install Go from https://go.dev/dl/ and run: npm run build-factory');
  process.exit(1);
}
console.log('Building the factory binary (first start only)...');
const build = spawnSync('bash', [path.join(__dirname, 'build-factory.sh')], { stdio: 'inherit' });
process.exit(build.status === null ? 1 : build.status);

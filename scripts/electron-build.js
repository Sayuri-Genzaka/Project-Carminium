// 统一打包入口：把 version.json 的四段版本号（X.X.X.X）注入
// CARMINIUM_VERSION 环境变量，供 electron-builder 的 artifactName 使用。
// package.json 的 version 仍保持 semver（X.X.X-X）供 electron-builder 内部使用。
const { spawnSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const { version } = require(path.join(root, 'version.json'));
const env = { ...process.env, CARMINIUM_VERSION: version };
const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');

const res = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: 'inherit',
});
process.exit(res.status == null ? 1 : res.status);

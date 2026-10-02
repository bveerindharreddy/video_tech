const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const files = [
  'Dockerfile', '.dockerignore', 'package.json', 'package-lock.json', 'server.js',
  'src', 'db', 'public', 'docker-compose.internet.yml', 'infra/internet',
  'scripts/create-admin.js', 'scripts/prepare-internet.js', 'scripts/internet-up.sh',
  'web/src', 'web/index.html', 'web/package.json', 'web/package-lock.json', 'web/tsconfig.json', 'web/vite.config.ts',
  'docs/INTERNET_DEPLOYMENT.md', 'docs/VERIFICATION.md'
];
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const output = path.join(root, 'dist', 'vivent-internet.tar.gz');
const result = spawnSync('tar', ['-czf', output, ...files], { cwd: root, env: { ...process.env, COPYFILE_DISABLE: '1' }, stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status || 1);
const hash = createHash('sha256').update(fs.readFileSync(output)).digest('hex');
fs.writeFileSync(`${output}.sha256`, `${hash}  vivent-internet.tar.gz\n`);
console.log(`Deployment archive: ${output}\nIncludes application source and deployment configuration. Excludes credentials, databases, recordings and the Android APK.`);

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = fs.realpathSync(path.join(__dirname, '..'));
const output = path.join(root, 'dist');
const stamp = path.join(output, '.studio-build.json');
const args = process.argv.slice(2).filter((arg) => arg !== '--if-needed');
const defaultBuild = args.length === 0;

function filesUnder(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const file = path.join(directory, entry.name);
      return entry.isDirectory() ? filesUnder(file) : [file];
    });
}

function inputHash() {
  const inputs = ['index.html', 'package.json', 'package-lock.json', 'tsconfig.json',
    'vite.config.ts', 'src', 'public', 'scripts/build-renderer.cjs'];
  const hash = createHash('sha256');
  for (const entry of inputs) {
    const input = path.join(root, entry);
    if (!fs.existsSync(input)) continue;
    const files = fs.statSync(input).isDirectory() ? filesUnder(input) : [input];
    for (const file of files.sort()) {
      const contents = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      hash.update(JSON.stringify([path.relative(root, file), contents]));
    }
  }
  return hash.digest('hex');
}

const current = defaultBuild ? inputHash() : null;
if (defaultBuild && process.argv.includes('--if-needed')) {
  try {
    const previous = JSON.parse(fs.readFileSync(stamp, 'utf8'));
    if (previous.hash === current && Array.isArray(previous.files) &&
        previous.files.includes('index.html') &&
        previous.files.every((file) => fs.existsSync(path.join(output, file)))) {
      console.log('Renderer build is up to date.');
      process.exit(0);
    }
  } catch {
    // A missing or unreadable stamp needs a build.
  }
}

const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
const build = spawnSync(process.execPath, [vite, 'build', root, ...args], { cwd: root, stdio: 'inherit' });
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);
if (defaultBuild) {
  const files = filesUnder(output).filter((file) => file !== stamp)
    .map((file) => path.relative(output, file));
  fs.writeFileSync(stamp, JSON.stringify({ hash: current, files }));
}

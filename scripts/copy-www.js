/**
 * Copy public portal files and published brand PWAs to www/ for static/mobile builds.
 * Never copies dev files, _shared/, _brands/, .github/, firebase/, tests/, or docs.
 */
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const WWW_DIR = path.join(ROOT_DIR, 'www');
const PUBLIC_ROOT_FILES = ['index.html', 'brands.json', 'favicon.ico'];

function copyDirRecursive(sourceDir, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const src = path.join(sourceDir, entry.name);
    const dst = path.join(targetDir, entry.name);
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
      copyDirRecursive(src, dst);
    } else if (stat.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

function getBrandIds() {
  const registryPath = path.join(ROOT_DIR, 'brands.json');
  if (!fs.existsSync(registryPath)) return [];
  const data = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  return (data.brands || [])
    .map((b) => b.id)
    .filter((id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(id));
}

async function main() {
  console.log('Copying public portal and brand PWAs to www/...\n');

  if (fs.existsSync(WWW_DIR)) {
    fs.rmSync(WWW_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(WWW_DIR, { recursive: true });

  for (const file of PUBLIC_ROOT_FILES) {
    const src = path.join(ROOT_DIR, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(WWW_DIR, file));
      console.log(`  + ${file}`);
    }
  }

  const brands = getBrandIds();
  for (const brand of brands) {
    const src = path.join(ROOT_DIR, brand);
    if (fs.existsSync(src) && fs.statSync(src).isDirectory()) {
      copyDirRecursive(src, path.join(WWW_DIR, brand));
      console.log(`  + ${brand}/`);
    }
  }

  console.log(`\nwww/ ready (${brands.length} brand(s)).`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('copy-www failed:', err);
    process.exit(1);
  });
}

module.exports = { getBrandIds, copyDirRecursive };

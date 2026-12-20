import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const METAMASK_VERSION = process.env.METAMASK_VERSION || '13.39.1';
const CACHE_ROOT = path.join(process.cwd(), '.cache-metamask');
const TARGET_DIR = path.join(CACHE_ROOT, `metamask-chrome-${METAMASK_VERSION}`);
const ZIP_PATH = path.join(CACHE_ROOT, `metamask-chrome-${METAMASK_VERSION}.zip`);
const DOWNLOAD_URL = `https://github.com/MetaMask/metamask-extension/releases/download/v${METAMASK_VERSION}/metamask-chrome-${METAMASK_VERSION}.zip`;

function hasManifest(dir) {
  return fs.existsSync(path.join(dir, 'manifest.json'));
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status} ${res.statusText}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return buf.length;
}

function extractZip(zipPath, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });

  if (process.platform === 'win32') {
    const escapedZip = zipPath.replace(/'/g, "''");
    const escapedDest = destDir.replace(/'/g, "''");
    execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedDest}' -Force`,
      ],
      { stdio: 'inherit' },
    );
  } else {
    execFileSync('unzip', ['-oq', zipPath, '-d', destDir], { stdio: 'inherit' });
  }
}

async function main() {
  if (hasManifest(TARGET_DIR)) {
    console.log(`MetaMask v${METAMASK_VERSION} already cached at ${TARGET_DIR}`);
    return;
  }

  fs.mkdirSync(CACHE_ROOT, { recursive: true });
  console.log(`Downloading MetaMask v${METAMASK_VERSION} from ${DOWNLOAD_URL} ...`);
  const bytes = await downloadFile(DOWNLOAD_URL, ZIP_PATH);
  console.log(`Downloaded ${(bytes / (1024 * 1024)).toFixed(2)} MiB -> ${ZIP_PATH}`);

  console.log(`Extracting to ${TARGET_DIR} ...`);
  extractZip(ZIP_PATH, TARGET_DIR);

  if (!hasManifest(TARGET_DIR)) {
    throw new Error(`Extraction completed but manifest.json not found in ${TARGET_DIR}`);
  }
  console.log(`MetaMask v${METAMASK_VERSION} ready at ${TARGET_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

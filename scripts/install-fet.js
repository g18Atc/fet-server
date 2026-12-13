'use strict';

const { createHash } = require('node:crypto');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BASE_URL = 'https://lalescu.ro/liviu/fet/download/bin/';
const DEFAULT_FET_VERSION = '7.14.0';
const FALLBACK_ARCHIVE = `fet-${DEFAULT_FET_VERSION}-bin.tar.xz`;
const PINNED_ARCHIVE_SHA256 = {
  'fet-7.14.0-bin.tar.xz': 'b632e3301113482b0c08b793b0978f1b6b0f3d77fe296bca7725813c904e4935',
};
const XZ_MAGIC = Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]);

function isSafeArchiveEntry(entry) {
  if (!entry || entry.includes('\\') || entry.startsWith('/')) return false;
  if (/^[a-zA-Z]:/.test(entry)) return false;
  return !entry.split('/').includes('..');
}

function validateArchiveListing(listing) {
  const entries = listing.split(/\r?\n/).filter(Boolean);
  if (entries.length === 0) {
    throw new Error('FET archive contains no entries');
  }

  let containsFetBinary = false;
  for (const rawEntry of entries) {
    const entry = rawEntry.replace(/^\.\/+/, '');
    if (!isSafeArchiveEntry(entry)) {
      throw new Error(`Unsafe path in FET archive: ${rawEntry}`);
    }

    const parts = entry.split('/').filter(Boolean);
    if (parts.slice(1).join('/') === 'bin/fet-cl') {
      containsFetBinary = true;
    }
  }

  if (!containsFetBinary) {
    throw new Error('FET archive does not contain bin/fet-cl below its top-level directory');
  }
}

function resolveTarExecutable() {
  const candidates =
    process.platform === 'win32'
      ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')]
      : ['/usr/bin/tar', '/bin/tar'];

  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(`Unable to locate system tar executable in: ${candidates.join(', ')}`);
}

function getSafeSystemPath() {
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    return path.join(systemRoot, 'System32');
  }
  return '/usr/bin:/bin';
}

function runTar(args, maxBuffer) {
  const tarExecutable = resolveTarExecutable();
  return spawnSync(tarExecutable, args, {
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    maxBuffer,
    env: {
      ...process.env,
      PATH: getSafeSystemPath(),
    },
  });
}

function listArchive(archivePath) {
  const result = runTar(['-tJf', archivePath], 64 * 1024 * 1024);
  if (result.error) {
    throw new Error(`Unable to inspect FET archive with tar: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Invalid FET XZ archive: ${(result.stderr || '').trim()}`);
  }

  validateArchiveListing(result.stdout);
  return result.stdout;
}

async function verifyArchiveSha256(archivePath, expectedSha256) {
  const normalizedExpected = expectedSha256.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalizedExpected)) {
    throw new Error('FET_ARCHIVE_SHA256 must be a valid 64-character hex SHA-256 digest');
  }
  const bytes = await fs.readFile(archivePath);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== normalizedExpected) {
    throw new Error(
      `FET archive SHA-256 mismatch: expected ${normalizedExpected}, got ${actual}`
    );
  }
}

function resolveExpectedSha256(archiveName, envSha256 = process.env.FET_ARCHIVE_SHA256) {
  if (typeof envSha256 === 'string' && envSha256.trim().length > 0) {
    return envSha256.trim();
  }
  return PINNED_ARCHIVE_SHA256[archiveName] || null;
}

async function validateArchive(archivePath) {
  const stat = await fs.stat(archivePath);
  if (!stat.isFile() || stat.size < XZ_MAGIC.length) {
    throw new Error('FET archive is empty or too small');
  }

  const handle = await fs.open(archivePath, 'r');
  try {
    const header = Buffer.alloc(XZ_MAGIC.length);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead !== XZ_MAGIC.length || !header.equals(XZ_MAGIC)) {
      throw new Error('Downloaded file is not an XZ archive');
    }
  } finally {
    await handle.close();
  }

  const expectedSha256 = resolveExpectedSha256(path.basename(archivePath));
  if (expectedSha256) {
    await verifyArchiveSha256(archivePath, expectedSha256);
  }

  listArchive(archivePath);
}

function getCacheDir() {
  const cacheRoot =
    process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(cacheRoot, 'fet');
}

async function findCachedArchive(targetName) {
  const cacheDir = getCacheDir();
  let entries;
  try {
    entries = await fs.readdir(cacheDir);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  const candidates = targetName
    ? [targetName]
    : entries.filter((entry) => /^fet-.+-bin\.tar\.xz$/.test(entry)).sort().reverse();

  for (const candidate of candidates) {
    const archivePath = path.join(cacheDir, candidate);
    try {
      await validateArchive(archivePath);
      console.log(`Using cached FET archive: ${archivePath}`);
      return archivePath;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn(`Ignoring invalid cached FET archive ${archivePath}: ${error.message}`);
      }
    }
  }

  return null;
}

async function fetchWithRetries(url, attempts = 2) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    console.log(`Downloading ${url} (attempt ${attempt}/${attempts})...`);
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }

  throw lastError;
}

function archiveNameFromUrl(url) {
  const name = path.posix.basename(new URL(url).pathname);
  if (!name || name === '.' || name === '/') {
    throw new Error(`FET archive URL has no filename: ${url}`);
  }
  return name;
}

async function fetchAvailableArchiveName() {
  try {
    const response = await fetchWithRetries(BASE_URL, 1);
    const html = response.toString('utf8');
    const archives = [...new Set(html.match(/fet-\d+\.\d+\.\d+-bin\.tar\.xz/g) || [])];
    return archives.at(-1) || null;
  } catch (error) {
    console.warn(`Could not detect the latest FET archive: ${error.message}`);
    return null;
  }
}

function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function candidateUrls(archiveName, mirrorEnv = process.env.FET_MIRROR_URLS) {
  const customMirrors = String(mirrorEnv || '')
    .split(',')
    .map((entry) => stripTrailingSlashes(entry.trim()))
    .filter((entry) => entry.length > 0)
    .map((base) => `${base}/${archiveName}`);

  return [
    ...new Set([
      `${BASE_URL}${archiveName}`,
      `${BASE_URL}old/${archiveName}`,
      `https://www.timetabling.de/download/fet/${archiveName}`,
      ...customMirrors,
    ]),
  ];
}

async function downloadArchive(urls, tempDir) {
  const errors = [];
  for (const url of urls) {
    const archivePath = path.join(tempDir, archiveNameFromUrl(url));
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const content = await fetchWithRetries(url, 1);
        await fs.writeFile(archivePath, content);
        await validateArchive(archivePath);

        try {
          const cacheDir = getCacheDir();
          await fs.mkdir(cacheDir, { recursive: true });
          await fs.copyFile(
            archivePath,
            path.join(cacheDir, archiveNameFromUrl(url))
          );
        } catch (error) {
          console.warn(`Could not cache the FET archive: ${error.message}`);
        }

        return archivePath;
      } catch (error) {
        errors.push(`${url}: ${error.message}`);
        console.warn(`FET archive attempt ${attempt} failed: ${error.message}`);
        await fs.rm(archivePath, { force: true });
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }
    }
  }

  throw new Error(`Failed to download a valid FET archive:\n${errors.join('\n')}`);
}

async function isInstalled(binaryPath) {
  try {
    const stat = await fs.stat(binaryPath);
    if (!stat.isFile() || stat.size === 0) return false;
    if (process.platform !== 'win32') {
      await fs.access(binaryPath, fsSync.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

async function installFet() {
  const engineDir = path.resolve(process.cwd(), 'fet-engine');
  const binaryPath = path.join(engineDir, 'bin', 'fet-cl');
  if (await isInstalled(binaryPath)) {
    console.log('fet-cl already installed.');
    return;
  }

  let archivePath;
  const customUrl = process.env.FET_ARCHIVE_URL;
  const version = process.env.FET_VERSION;
  if (customUrl) {
    archivePath = await findCachedArchive(archiveNameFromUrl(customUrl));
  } else if (version) {
    archivePath = await findCachedArchive(`fet-${version}-bin.tar.xz`);
  } else {
    archivePath = await findCachedArchive(null);
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fet-install-'));
  try {
    if (!archivePath) {
      let urls;
      if (customUrl) {
        urls = [customUrl];
      } else if (version) {
        urls = candidateUrls(`fet-${version}-bin.tar.xz`);
      } else {
        const detected = await fetchAvailableArchiveName();
        const names = detected ? [detected] : [];
        if (!detected) {
          console.warn(
            `Could not auto-detect an archive from ${BASE_URL}; falling back to ${FALLBACK_ARCHIVE}.`
          );
        }
        if (!names.includes(FALLBACK_ARCHIVE)) names.push(FALLBACK_ARCHIVE);
        urls = names.flatMap((archiveName) => candidateUrls(archiveName));
      }
      archivePath = await downloadArchive(urls, tempDir);
    }

    await fs.mkdir(engineDir, { recursive: true });
    const extraction = runTar(
      ['-xJf', archivePath, '--strip-components=1', '-C', engineDir],
      16 * 1024 * 1024
    );
    if (extraction.error) {
      throw new Error(`Unable to extract FET archive with tar: ${extraction.error.message}`);
    }
    if (extraction.status !== 0) {
      throw new Error(`FET archive extraction failed: ${(extraction.stderr || '').trim()}`);
    }

    if (process.platform !== 'win32') {
      await fs.chmod(binaryPath, 0o700);
    }
    if (!(await isInstalled(binaryPath))) {
      throw new Error(`FET binary was not installed at ${binaryPath}`);
    }

    console.log(`fet-cl ready at ${binaryPath}`);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  installFet().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_FET_VERSION,
  PINNED_ARCHIVE_SHA256,
  archiveNameFromUrl,
  candidateUrls,
  installFet,
  isInstalled,
  isSafeArchiveEntry,
  resolveExpectedSha256,
  validateArchiveListing,
  verifyArchiveSha256,
};

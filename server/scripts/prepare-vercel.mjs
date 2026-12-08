import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const version = '2026.12.06';
const checksum = 'a8ecb0d968723bfadfe7df1f68153ac9e95f61beec5382b0f5059081b66969f3';
const url = `https://github.com/yt-dlp/yt-dlp/releases/download/${version}/yt-dlp_linux.zip`;
const binaryDirectory = 'dist/vercel/yt-dlp';

const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
if (!response.ok) {
  throw new Error(`yt-dlp download failed with HTTP ${response.status}`);
}
const release = Buffer.from(await response.arrayBuffer());
if (createHash('sha256').update(release).digest('hex') !== checksum) {
  throw new Error(`yt-dlp ${version} release checksum did not match`);
}

await mkdir('dist/vercel', { recursive: true });
const temporaryDirectory = await mkdtemp('dist/vercel/yt-dlp-');
try {
  const archive = join(temporaryDirectory, 'yt-dlp.zip');
  const extracted = join(temporaryDirectory, 'release');
  await writeFile(archive, release);
  execFileSync('unzip', ['-q', archive, '-d', extracted]);
  await chmod(join(extracted, 'yt-dlp_linux'), 0o755);
  try {
    await rename(extracted, binaryDirectory);
  } catch (error) {
    if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}

await mkdir('dist/public', { recursive: true });
await writeFile('dist/public/.keep', '');

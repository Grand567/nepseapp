// proxy/utils/snapshotGuard.mjs
import fs from 'fs';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Determines whether writing broker_matrix_latest.json is safe.
 * Prevents historical date queries or older backfills from overwriting
 * or downgrading the latest session snapshot.
 */
export function shouldWriteLatestBrokerMatrixSnapshot({
  requestedDate = '',
  aggBusinessDate = '',
  latestDbDate = '',
  existingLatestDate = '',
  allowSameDateOverwrite = false,
} = {}) {
  const req = String(requestedDate || '').trim();
  const agg = String(aggBusinessDate || '').trim();
  const latestDb = String(latestDbDate || '').trim();
  const existing = String(existingLatestDate || '').trim();

  if (!ISO_DATE_RE.test(agg)) return false;
  if (req && ISO_DATE_RE.test(req) && agg !== req) return false;
  if (latestDb && ISO_DATE_RE.test(latestDb)) {
    if (req && ISO_DATE_RE.test(req) && req < latestDb) return false;
    if (agg < latestDb) return false;
  }
  if (existing && ISO_DATE_RE.test(existing)) {
    if (agg < existing) return false;
    if (agg === existing && !allowSameDateOverwrite) return false;
  }
  return true;
}

export async function atomicWriteFile(destPath, content) {
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tmpPath, content, 'utf8');
  await fs.promises.rename(tmpPath, destPath);
}

export function atomicWriteFileSync(destPath, content) {
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, destPath);
}

/**
 * Fast head+tail scan (1 KB head + 8 KB tail) to extract businessDate from a snapshot JSON
 * without loading/parsing a multi-megabyte payload. Falls back to full scan if needed.
 */
export function readExistingSnapshotBusinessDate(filePath) {
  let fd = null;
  try {
    if (!fs.existsSync(filePath)) return '';
    const stat = fs.statSync(filePath);
    const size = stat.size;
    if (size === 0) return '';
    fd = fs.openSync(filePath, 'r');

    const tailLen = Math.min(8192, size);
    const tailBuf = Buffer.alloc(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, Math.max(0, size - tailLen));
    const tailMatch = /"businessDate"\s*:\s*"(\d{4}-\d{2}-\d{2})"/.exec(tailBuf.toString('utf8'));
    if (tailMatch) return tailMatch[1];

    const headLen = Math.min(2048, size);
    const headBuf = Buffer.alloc(headLen);
    fs.readSync(fd, headBuf, 0, headLen, 0);
    const headMatch = /"businessDate"\s*:\s*"(\d{4}-\d{2}-\d{2})"/.exec(headBuf.toString('utf8'));
    if (headMatch) return headMatch[1];

    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const dt = String(parsed?.businessDate || '').trim();
    return ISO_DATE_RE.test(dt) ? dt : '';
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

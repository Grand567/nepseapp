// proxy/utils/cloudFloorsheetVault.mjs
/**
 * Multi-Cloud Floorsheet Archive & Streaming Vault
 * 
 * Supports 3 Cloud Providers:
 * 1. GitHub Releases Cloud Archive (Recommended - 100% Free Forever, Zero Card Needed!)
 *    - Repository: Grand567/nepseapp
 *    - Unlimited file releases, up to 2 GB per file
 *    - Public downloads require NO authentication
 *    - Uploading requires GITHUB_TOKEN (Personal Access Token)
 * 
 * 2. Firebase Cloud Storage (Google Cloud Storage)
 *    - 5 GB Free Storage
 *    - Uses drabyashree-nepse-hub-11ef9.firebasestorage.app
 * 
 * 3. Cloudflare R2 Object Storage
 *    - 10 GB Free Storage
 *    - Requires international payment method on file
 * 
 * Architecture:
 * - Compressed tick-by-tick floorsheets stored as:
 *     daily_floorsheets/floorsheet-YYYY-MM-DD.json.gz (~1.2 - 2.5 MB/day)
 * - Render free tier stays ultra-light (< 120 MB RAM) by streaming on-demand.
 * - Local disk cache in proxy/data/daily_floorsheets/ for hot repeat requests.
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import axios from 'axios';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command
} from '@aws-sdk/client-s3';
import { pipeline } from 'stream/promises';
import { DAILY_FLOORSHEETS_DIR } from './floorsheetPaths.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Automatically load environment files if not already populated (e.g. CLI scripts)
function loadEnvFile(envPath) {
  if (fs.existsSync(envPath)) {
    try {
      const lines = fs.readFileSync(envPath, 'utf8').split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx > 0) {
          const k = trimmed.slice(0, eqIdx).trim();
          const v = trimmed.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
          if (process.env[k] === undefined) {
            process.env[k] = v;
          }
        }
      }
    } catch (_) {}
  }
}

loadEnvFile(path.join(__dirname, '..', '.env'));
loadEnvFile(path.join(process.cwd(), 'proxy', '.env'));
loadEnvFile(path.join(process.cwd(), '.env'));

// ─── GitHub Releases Configuration (100% Free Forever, No Credit Card) ───────
export function getGitHubToken() {
  // Strictly enforce environment variables; NEVER extract local developer OS credentials
  return (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
}

export function getGitHubMirrorToken() {
  return (process.env.GITHUB_MIRROR_TOKEN || process.env.GH_PAT || getGitHubToken()).trim();
}

export function getGitHubRepo() {
  return (process.env.GITHUB_REPO || 'Grand567/nepseapp').trim();
}

export function getGitHubMirrorRepos() {
  const primary = getGitHubRepo();
  const raw = process.env.GITHUB_MIRROR_REPOS;
  if (raw !== undefined) {
    return raw
      .split(',')
      .map(s => s.trim())
      .filter(r => r && r !== primary);
  }
  return [];
}

export function isGitHubConfigured() {
  return Boolean(getGitHubToken());
}

async function getOrCreateGitHubRelease(tag, year, repoOverride = null, tokenOverride = null) {
  const token = (tokenOverride || getGitHubToken()).trim();
  if (!token) return null;

  const repo = (repoOverride || getGitHubRepo()).trim();
  const headers = {
    'Authorization': `Bearer ${token}`,
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'DrabyashreeNepseProxy/1.0'
  };

  try {
    const res = await axios.get(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, { headers });
    if (res.data && res.data.id) return res.data;
  } catch (err) {
    if (err.response?.status !== 404) {
      console.warn(`[cloudFloorsheetVault] Warning checking GitHub release tag ${tag} on ${repo}:`, err.message);
    }
  }

  // Create release if it doesn't exist
  try {
    const res = await axios.post(`https://api.github.com/repos/${repo}/releases`, {
      tag_name: tag,
      target_commitish: 'main',
      name: `NEPSE Floorsheet Archive (${year})`,
      body: `Automated tick-by-tick floorsheet data vault for NEPSE trading sessions in ${year}.`,
      draft: false,
      prerelease: false
    }, { headers });
    console.log(`[cloudFloorsheetVault] 📦 Created GitHub release: ${tag} on ${repo}`);
    return res.data;
  } catch (err) {
    console.error(`[cloudFloorsheetVault] Failed to create GitHub release ${tag} on ${repo}:`, err.message, err.response?.data);
    return null;
  }
}

async function uploadAssetToGitHubRelease(release, fileName, bufferToUpload, repoOverride = null, tokenOverride = null) {
  const token = (tokenOverride || getGitHubToken()).trim();
  const repo = (repoOverride || getGitHubRepo()).trim();
  const headers = {
    'Authorization': `Bearer ${token}`,
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'DrabyashreeNepseProxy/1.0'
  };

  // Check if asset already exists in release
  const existingAsset = (release.assets || []).find(a => a.name === fileName);
  if (existingAsset) {
    try {
      await axios.delete(`https://api.github.com/repos/${repo}/releases/assets/${existingAsset.id}`, { headers });
      console.log(`[cloudFloorsheetVault] Overwriting existing asset ${fileName} in GitHub release on ${repo}...`);
    } catch (_) {}
  }

  // Upload URL format: https://uploads.github.com/repos/:owner/:repo/releases/:id/assets{?name,label}
  const uploadUrl = release.upload_url.replace('{?name,label}', '') + `?name=${encodeURIComponent(fileName)}`;

  const uploadRes = await axios.post(uploadUrl, bufferToUpload, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/gzip',
      'Content-Length': bufferToUpload.length,
      'User-Agent': 'DrabyashreeNepseProxy/1.0'
    },
    maxBodyLength: Infinity,
    maxContentLength: Infinity
  });

  return uploadRes.data;
}

// ─── Firebase Storage Configuration ──────────────────────────────────────────
const FIREBASE_BUCKET_NAME = process.env.FIREBASE_STORAGE_BUCKET || 'drabyashree-nepse-hub-11ef9.firebasestorage.app';
let firebaseAppInstance = null;
let firebaseBucketInstance = null;

function resolveFirebaseCredentials() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT.trim();
    try {
      return JSON.parse(raw);
    } catch (_) {
      try {
        return JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
      } catch (_) {}
    }
  }

  const candidatePaths = [
    path.join(__dirname, '..', 'firebase-service-account.json'),
    path.join(process.cwd(), 'proxy', 'firebase-service-account.json'),
    path.join(process.cwd(), 'firebase-service-account.json'),
    path.join(__dirname, 'firebase-service-account.json')
  ];

  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      try {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
      } catch (_) {}
    }
  }

  return null;
}

export function getFirebaseBucket() {
  if (firebaseBucketInstance) return firebaseBucketInstance;

  const creds = resolveFirebaseCredentials();
  if (creds && creds.private_key) {
    try {
      if (getApps().length === 0) {
        firebaseAppInstance = initializeApp({
          credential: cert(creds),
          projectId: creds.project_id || 'drabyashree-nepse-hub-11ef9',
          storageBucket: FIREBASE_BUCKET_NAME
        });
      } else {
        firebaseAppInstance = getApps()[0];
      }
      firebaseBucketInstance = getStorage(firebaseAppInstance).bucket(FIREBASE_BUCKET_NAME);
      console.log(`[cloudFloorsheetVault] ✅ Connected to Firebase Cloud Storage: ${FIREBASE_BUCKET_NAME}`);
      return firebaseBucketInstance;
    } catch (err) {
      console.warn('[cloudFloorsheetVault] Firebase Storage init notice:', err.message);
    }
  }

  return null;
}

export function isFirebaseConfigured() {
  return Boolean(getFirebaseBucket());
}

// ─── Cloudflare R2 Configuration ─────────────────────────────────────────────
export function getR2Config() {
  const accountId = (process.env.R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CLOUDFLARE_R2_ACCOUNT_ID || '').trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || process.env.CLOUDFLARE_R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY || '').trim();
  const bucketName = (process.env.R2_BUCKET_NAME || process.env.CLOUDFLARE_R2_BUCKET || 'drabyashree-floorsheets').trim();
  const publicUrl = (process.env.R2_PUBLIC_URL || process.env.CLOUDFLARE_R2_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return { accountId, accessKeyId, secretAccessKey, bucketName, publicUrl };
}

let s3ClientInstance = null;

export function isR2Configured() {
  const { accountId, accessKeyId, secretAccessKey } = getR2Config();
  return Boolean(accountId && accessKeyId && secretAccessKey);
}

export function getR2Client() {
  if (!isR2Configured()) {
    return null;
  }

  const { accountId, accessKeyId, secretAccessKey, bucketName } = getR2Config();
  if (!s3ClientInstance) {
    const endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
    s3ClientInstance = new S3Client({
      region: 'auto',
      endpoint,
      credentials: {
        accessKeyId,
        secretAccessKey
      }
    });
    console.log(`[cloudFloorsheetVault] ✅ Connected to Cloudflare R2 bucket: ${bucketName}`);
  }

  return s3ClientInstance;
}

export function getActiveCloudProvider() {
  const providers = [];
  if (isR2Configured()) providers.push('R2');
  if (isGitHubConfigured()) providers.push('GITHUB');
  if (isFirebaseConfigured()) providers.push('FIREBASE');
  return providers.length > 0 ? providers.join(' + ') : 'LOCAL_ONLY';
}

/**
 * Universal Cloud Upload: Uploads daily floorsheet to GitHub Releases, Firebase, or R2
 */
export async function uploadDailyFloorsheetToCloud(dateStr, contentOrPath = null) {
  const cleanDate = String(dateStr || '').trim();
  if (!cleanDate) return { success: false, reason: 'Invalid trade date' };

  let bufferToUpload = null;

  if (typeof contentOrPath === 'string' && fs.existsSync(contentOrPath)) {
    const raw = fs.readFileSync(contentOrPath);
    bufferToUpload = contentOrPath.endsWith('.gz') ? raw : zlib.gzipSync(raw);
  } else if (Buffer.isBuffer(contentOrPath)) {
    if (contentOrPath.length >= 2 && contentOrPath[0] === 0x1f && contentOrPath[1] === 0x8b) {
      bufferToUpload = contentOrPath;
    } else {
      bufferToUpload = zlib.gzipSync(contentOrPath);
    }
  } else if (Array.isArray(contentOrPath) || (typeof contentOrPath === 'object' && contentOrPath !== null)) {
    bufferToUpload = zlib.gzipSync(Buffer.from(JSON.stringify(contentOrPath), 'utf8'));
  } else if (typeof contentOrPath === 'string' && contentOrPath.length > 0) {
    bufferToUpload = zlib.gzipSync(Buffer.from(contentOrPath, 'utf8'));
  } else {
    const localGz = path.join(DAILY_FLOORSHEETS_DIR, `floorsheet-${cleanDate}.json.gz`);
    const localJson = path.join(DAILY_FLOORSHEETS_DIR, `floorsheet-${cleanDate}.json`);
    if (fs.existsSync(localGz)) {
      bufferToUpload = fs.readFileSync(localGz);
    } else if (fs.existsSync(localJson)) {
      bufferToUpload = zlib.gzipSync(fs.readFileSync(localJson));
    } else {
      return { success: false, reason: `No local floorsheet file found for date ${cleanDate}` };
    }
  }

  if (!bufferToUpload || bufferToUpload.length === 0) {
    return { success: false, reason: `Empty payload for date ${cleanDate}` };
  }

  const fileName = `floorsheet-${cleanDate}.json.gz`;
  const sizeKb = +(bufferToUpload.length / 1024).toFixed(1);
  const uploadResults = [];

  // 1. Upload to Cloudflare R2 (Ultra-fast Edge CDN, $0 Egress Fees)
  const r2Client = getR2Client();
  if (r2Client) {
    try {
      const { bucketName } = getR2Config();
      const objectKey = `daily_floorsheets/${fileName}`;
      const command = new PutObjectCommand({
        Bucket: bucketName,
        Key: objectKey,
        Body: bufferToUpload,
        ContentType: 'application/gzip',
        ContentEncoding: 'gzip',
        Metadata: { tradeDate: cleanDate, uploadedAt: new Date().toISOString() }
      });
      await r2Client.send(command);
      console.log(`[cloudFloorsheetVault] 🚀 Uploaded floorsheet for ${cleanDate} to Cloudflare R2 (${sizeKb} KB) -> ${objectKey}`);
      uploadResults.push({ provider: 'R2', bucket: bucketName, key: objectKey, sizeKb });
    } catch (err) {
      console.error(`[cloudFloorsheetVault] Cloudflare R2 upload error for ${cleanDate}:`, err.message);
    }
  }

  // 2. Upload to GitHub Releases (Permanent Free Backup & Disaster Recovery + Optional Mirror Repos)
  if (isGitHubConfigured()) {
    const year = cleanDate.slice(0, 4);
    const tag = `floorsheets-${year}`;
    const primaryRepo = getGitHubRepo();
    try {
      const release = await getOrCreateGitHubRelease(tag, year, primaryRepo, getGitHubToken());
      if (release) {
        const asset = await uploadAssetToGitHubRelease(release, fileName, bufferToUpload, primaryRepo, getGitHubToken());
        if (asset) {
          console.log(`[cloudFloorsheetVault] 🚀 Uploaded floorsheet for ${cleanDate} to GitHub Release ${primaryRepo}@${tag} (${sizeKb} KB)`);
          uploadResults.push({
            provider: 'GITHUB',
            repo: primaryRepo,
            releaseTag: tag,
            assetName: fileName,
            sizeKb,
            downloadUrl: asset.browser_download_url
          });
        }
      }
    } catch (err) {
      console.error(`[cloudFloorsheetVault] GitHub upload error for ${cleanDate} (${primaryRepo}):`, err.message);
    }

    const mirrorRepos = getGitHubMirrorRepos();
    const mirrorToken = getGitHubMirrorToken();
    if (mirrorRepos.length > 0 && mirrorToken) {
      for (const mirrorRepo of mirrorRepos) {
        try {
          const mirrorRelease = await getOrCreateGitHubRelease(tag, year, mirrorRepo, mirrorToken);
          if (mirrorRelease) {
            const mirrorAsset = await uploadAssetToGitHubRelease(mirrorRelease, fileName, bufferToUpload, mirrorRepo, mirrorToken);
            if (mirrorAsset) {
              console.log(`[cloudFloorsheetVault] 🚀 Mirrored floorsheet for ${cleanDate} to GitHub Release ${mirrorRepo}@${tag} (${sizeKb} KB)`);
              uploadResults.push({
                provider: 'GITHUB_MIRROR',
                repo: mirrorRepo,
                releaseTag: tag,
                assetName: fileName,
                sizeKb,
                downloadUrl: mirrorAsset.browser_download_url
              });
            }
          }
        } catch (err) {
          console.warn(`[cloudFloorsheetVault] GitHub mirror upload skipped/failed for ${cleanDate} (${mirrorRepo}):`, err.message);
        }
      }
    }
  }

  // 3. Upload to Firebase Storage (if configured)
  const fbBucket = getFirebaseBucket();
  if (fbBucket) {
    try {
      const objectKey = `daily_floorsheets/${fileName}`;
      const file = fbBucket.file(objectKey);
      await file.save(bufferToUpload, {
        resumable: false,
        contentType: 'application/gzip',
        metadata: {
          contentEncoding: 'gzip',
          metadata: { tradeDate: cleanDate, uploadedAt: new Date().toISOString() }
        }
      });
      console.log(`[cloudFloorsheetVault] 🚀 Uploaded floorsheet for ${cleanDate} to Firebase Storage (${sizeKb} KB) -> ${objectKey}`);
      uploadResults.push({
        provider: 'FIREBASE',
        bucket: FIREBASE_BUCKET_NAME,
        key: objectKey,
        sizeKb
      });
    } catch (err) {
      console.error(`[cloudFloorsheetVault] Firebase Storage upload error for ${cleanDate}:`, err.message);
    }
  }

  if (uploadResults.length > 0) {
    const primary = uploadResults[0];
    return {
      success: true,
      provider: uploadResults.map(r => r.provider).join(' + '),
      primaryProvider: primary.provider,
      ...primary,
      allResults: uploadResults
    };
  }

  return { success: false, reason: 'No cloud storage provider configured. Set R2 credentials or GITHUB_TOKEN in Render.' };
}

const inFlightCloudDownloads = new Map();

function atomicWriteFileSync(filePath, data, encoding) {
  const tmpPath = `${filePath}.${Date.now()}.${Math.random().toString(36).substring(2, 8)}.tmp`;
  try {
    if (encoding) {
      fs.writeFileSync(tmpPath, data, encoding);
    } else {
      fs.writeFileSync(tmpPath, data);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
  }
}

/**
 * Universal Cloud Fetch: Checks local disk cache first, then streams from GitHub Releases, Firebase, or R2
 */
export async function fetchFloorsheetFromCloud(dateStr) {
  const cleanDate = String(dateStr || '').trim();
  if (!cleanDate) return null;

  if (inFlightCloudDownloads.has(cleanDate)) {
    return inFlightCloudDownloads.get(cleanDate);
  }

  const downloadPromise = (async () => {
    try {
      return await _fetchFloorsheetFromCloudInternal(cleanDate);
    } finally {
      inFlightCloudDownloads.delete(cleanDate);
    }
  })();

  inFlightCloudDownloads.set(cleanDate, downloadPromise);
  return downloadPromise;
}

async function _fetchFloorsheetFromCloudInternal(cleanDate) {
  // 1. Check local cache
  const localGz = path.join(DAILY_FLOORSHEETS_DIR, `floorsheet-${cleanDate}.json.gz`);
  const localJson = path.join(DAILY_FLOORSHEETS_DIR, `floorsheet-${cleanDate}.json`);

  if (fs.existsSync(localJson)) {
    try {
      const data = JSON.parse(fs.readFileSync(localJson, 'utf8'));
      if (Array.isArray(data) && data.length > 0) return data;
    } catch (_) {}
  }
  if (fs.existsSync(localGz)) {
    try {
      const decompressed = zlib.gunzipSync(fs.readFileSync(localGz));
      const data = JSON.parse(decompressed.toString('utf8'));
      if (Array.isArray(data) && data.length > 0) return data;
    } catch (_) {}
  }

  const fileName = `floorsheet-${cleanDate}.json.gz`;
  const year = cleanDate.slice(0, 4);
  const repo = getGitHubRepo();

  // 2. Stream from Cloudflare R2 / CDN (Ultra-low latency, <30ms edge caching)
  const { bucketName: r2Bucket, publicUrl: r2CdnUrl } = getR2Config();
  if (r2CdnUrl) {
    try {
      const publicUrl = `${r2CdnUrl}/daily_floorsheets/${fileName}`;
      const res = await axios.get(publicUrl, {
        responseType: 'arraybuffer',
        timeout: 8000,
        headers: { 'User-Agent': 'DrabyashreeNepseProxy/1.0' }
      });
      if (res.data) {
        const gzBuffer = Buffer.from(res.data);
        atomicWriteFileSync(localGz, gzBuffer);
        const unzipped = zlib.gunzipSync(gzBuffer);
        const trades = JSON.parse(unzipped.toString('utf8'));
        if (Array.isArray(trades) && trades.length > 0) {
          atomicWriteFileSync(localJson, JSON.stringify(trades), 'utf8');
          console.log(`[cloudFloorsheetVault] ⚡ Fast-streamed ${trades.length} contracts for ${cleanDate} via Cloudflare CDN edge.`);
          return trades;
        }
      }
    } catch (_) {}
  }

  const r2Client = getR2Client();
  if (r2Client) {
    try {
      const objectKey = `daily_floorsheets/${fileName}`;
      const command = new GetObjectCommand({
        Bucket: r2Bucket,
        Key: objectKey
      });
      const response = await r2Client.send(command);
      if (response.Body) {
        const byteArray = await response.Body.transformToByteArray();
        const gzBuffer = Buffer.from(byteArray);
        atomicWriteFileSync(localGz, gzBuffer);
        const unzipped = zlib.gunzipSync(gzBuffer);
        const trades = JSON.parse(unzipped.toString('utf8'));
        if (Array.isArray(trades) && trades.length > 0) {
          atomicWriteFileSync(localJson, JSON.stringify(trades), 'utf8');
          console.log(`[cloudFloorsheetVault] 📥 Streamed ${trades.length} contracts for ${cleanDate} from Cloudflare R2.`);
          return trades;
        }
      }
    } catch (_) {}
  }

  // 3. Fallback: Stream from GitHub Releases (Public download URL - requires NO token if repo is public!)
  try {
    const downloadUrl = `https://github.com/${repo}/releases/download/floorsheets-${year}/${fileName}`;
    const res = await axios.get(downloadUrl, {
      responseType: 'arraybuffer',
      timeout: 15000,
      headers: { 'User-Agent': 'DrabyashreeNepseProxy/1.0' }
    });

    if (res.data) {
      const gzBuffer = Buffer.from(res.data);
      atomicWriteFileSync(localGz, gzBuffer);
      const unzipped = zlib.gunzipSync(gzBuffer);
      const trades = JSON.parse(unzipped.toString('utf8'));
      if (Array.isArray(trades) && trades.length > 0) {
        atomicWriteFileSync(localJson, JSON.stringify(trades), 'utf8');
        console.log(`[cloudFloorsheetVault] 📥 Streamed ${trades.length} contracts for ${cleanDate} from GitHub Releases.`);
        return trades;
      }
    }
  } catch (err) {
    if (err.response?.status !== 404) {
      // Release not found or other non-fatal code
    }
  }

  // 4. Fallback: Stream from Firebase Storage (if available)
  const fbBucket = getFirebaseBucket();
  if (fbBucket) {
    try {
      const objectKey = `daily_floorsheets/${fileName}`;
      const file = fbBucket.file(objectKey);
      const [exists] = await file.exists();
      if (exists) {
        const [gzBuffer] = await file.download();
        atomicWriteFileSync(localGz, gzBuffer);
        const unzipped = zlib.gunzipSync(gzBuffer);
        const trades = JSON.parse(unzipped.toString('utf8'));
        if (Array.isArray(trades) && trades.length > 0) {
          atomicWriteFileSync(localJson, JSON.stringify(trades), 'utf8');
          console.log(`[cloudFloorsheetVault] 📥 Streamed ${trades.length} contracts for ${cleanDate} from Firebase Storage.`);
          return trades;
        }
      }
    } catch (_) {}
  }

  return null;
}

/**
 * Universal Dates Listing: Lists all dates archived across GitHub Releases, Firebase, and R2
 */
export async function listAvailableCloudFloorsheetDates() {
  const dates = new Set();
  const repo = getGitHubRepo();

  // 1. Check GitHub Releases
  try {
    const token = getGitHubToken();
    const headers = {
      'Accept': 'application/vnd.github.v3+json',
      'User-Agent': 'DrabyashreeNepseProxy/1.0',
      ...(token ? { 'Authorization': `Bearer ${token}` } : {})
    };
    const res = await axios.get(`https://api.github.com/repos/${repo}/releases`, { headers, timeout: 10000 });
    if (Array.isArray(res.data)) {
      for (const rel of res.data) {
        if (rel.tag_name?.startsWith('floorsheet')) {
          for (const asset of (rel.assets || [])) {
            const match = asset.name?.match(/floorsheet-(\d{4}-\d{2}-\d{2})\.json/);
            if (match && match[1]) dates.add(match[1]);
          }
        }
      }
    }
  } catch (err) {
    if (err.response?.status !== 404) {
      console.warn('[cloudFloorsheetVault] Notice listing GitHub releases:', err.message);
    }
  }

  // 2. Check Firebase Storage
  const fbBucket = getFirebaseBucket();
  if (fbBucket) {
    try {
      const [files] = await fbBucket.getFiles({ prefix: 'daily_floorsheets/floorsheet-' });
      for (const file of files) {
        const match = file.name.match(/floorsheet-(\d{4}-\d{2}-\d{2})\.json/);
        if (match && match[1]) dates.add(match[1]);
      }
    } catch (_) {}
  }

  // 3. Check Cloudflare R2
  const r2Client = getR2Client();
  if (r2Client) {
    try {
      const { bucketName } = getR2Config();
      const command = new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: 'daily_floorsheets/floorsheet-'
      });
      const response = await r2Client.send(command);
      if (response.Contents && Array.isArray(response.Contents)) {
        for (const obj of response.Contents) {
          const match = obj.Key?.match(/floorsheet-(\d{4}-\d{2}-\d{2})\.json/);
          if (match && match[1]) dates.add(match[1]);
        }
      }
    } catch (_) {}
  }

  return Array.from(dates).sort((a, b) => b.localeCompare(a));
}

/**
 * Syncs all local floorsheet files in DAILY_FLOORSHEETS_DIR to Cloud Storage (GitHub, Firebase, or R2)
 */
export async function syncLocalFloorsheetsToCloud() {
  const provider = getActiveCloudProvider();
  if (provider === 'LOCAL_ONLY') {
    return { success: false, reason: 'No cloud storage credentials found (set GITHUB_TOKEN in Render).' };
  }

  if (!fs.existsSync(DAILY_FLOORSHEETS_DIR)) {
    return { success: true, uploaded: 0, skipped: 0 };
  }

  try {
    const cloudDates = new Set(await listAvailableCloudFloorsheetDates());
    const files = fs.readdirSync(DAILY_FLOORSHEETS_DIR);
    const dateFileMap = new Map();
    for (const file of files) {
      const match = file.match(/^floorsheet-(\d{4}-\d{2}-\d{2})\.(json|json\.gz)$/);
      if (!match) continue;
      const dateStr = match[1];
      const isGz = file.endsWith('.json.gz');
      // Prefer .json.gz over uncompressed .json to avoid redundant gzip compression
      if (!dateFileMap.has(dateStr) || isGz) {
        dateFileMap.set(dateStr, path.join(DAILY_FLOORSHEETS_DIR, file));
      }
    }

    let uploadedCount = 0;
    let skippedCount = 0;

    for (const [dateStr, filePath] of dateFileMap.entries()) {
      if (cloudDates.has(dateStr)) {
        skippedCount++;
        continue;
      }

      const res = await uploadDailyFloorsheetToCloud(dateStr, filePath);
      if (res.success) {
        uploadedCount++;
        cloudDates.add(dateStr);
      }
    }

    console.log(`[cloudFloorsheetVault] Sync complete (${provider}): ${uploadedCount} uploaded, ${skippedCount} already in cloud.`);
    return { success: true, provider, uploaded: uploadedCount, skipped: skippedCount };
  } catch (err) {
    console.error('[cloudFloorsheetVault] Sync error:', err.message);
    return { success: false, error: err.message };
  }
}

// ─── SQLite Ledger Snapshot Sync via Cloudflare R2 (Bypasses GitHub 100MB Limit) ─
const R2_LEDGER_SNAPSHOT_KEY = 'system/drabyashree_ledger.db.gz';

export async function uploadLedgerSnapshotToR2(localGzPath) {
  const r2Client = getR2Client();
  if (!r2Client) {
    return { success: false, reason: 'R2 not configured' };
  }
  if (!localGzPath || !fs.existsSync(localGzPath)) {
    return { success: false, reason: 'Local snapshot not found' };
  }
  try {
    const { bucketName } = getR2Config();
    const stat = fs.statSync(localGzPath);
    const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
    const bodyBuffer = fs.readFileSync(localGzPath);
    await r2Client.send(new PutObjectCommand({
      Bucket: bucketName,
      Key: R2_LEDGER_SNAPSHOT_KEY,
      Body: bodyBuffer,
      ContentLength: stat.size,
      ContentType: 'application/gzip'
    }));
    console.log(`[cloudFloorsheetVault] 🚀 Uploaded SQLite ledger snapshot to R2 (${sizeMb} MB) -> ${R2_LEDGER_SNAPSHOT_KEY}`);
    return { success: true, key: R2_LEDGER_SNAPSHOT_KEY, sizeBytes: stat.size };
  } catch (err) {
    console.warn(`[cloudFloorsheetVault] R2 ledger snapshot upload notice:`, err?.message || err);
    return { success: false, reason: err?.message || String(err) };
  }
}

export async function downloadLedgerSnapshotFromR2(destGzPath, { onlyIfNewer = true } = {}) {
  const r2Client = getR2Client();
  if (!r2Client) {
    return { success: false, reason: 'R2 not configured' };
  }
  const tmpPath = `${destGzPath}.r2.${process.pid}.tmp`;
  try {
    const { bucketName } = getR2Config();
    const head = await r2Client.send(new HeadObjectCommand({
      Bucket: bucketName,
      Key: R2_LEDGER_SNAPSHOT_KEY
    }));
    const remoteTime = head?.LastModified ? new Date(head.LastModified).getTime() : 0;
    const remoteSize = Number(head?.ContentLength || 0);
    if (remoteSize < 100000) {
      return { success: false, reason: 'Remote snapshot too small or missing' };
    }
    if (onlyIfNewer && fs.existsSync(destGzPath)) {
      const localStat = fs.statSync(destGzPath);
      if (localStat.size >= 100000 && localStat.mtimeMs >= remoteTime && localStat.size === remoteSize) {
        return { success: true, skipped: true, reason: 'Local snapshot already up-to-date' };
      }
      if (localStat.size >= 100000 && localStat.mtimeMs >= remoteTime + 5000) {
        return { success: true, skipped: true, reason: 'Local snapshot is newer than R2' };
      }
    }

    const t0 = Date.now();
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await r2Client.send(new GetObjectCommand({
          Bucket: bucketName,
          Key: R2_LEDGER_SNAPSHOT_KEY
        }));
        if (!res?.Body) {
          throw new Error('Empty R2 response body');
        }
        const dir = path.dirname(destGzPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

        await pipeline(res.Body, fs.createWriteStream(tmpPath));
        fs.renameSync(tmpPath, destGzPath);
        const sizeMb = (fs.statSync(destGzPath).size / (1024 * 1024)).toFixed(2);
        console.log(`[cloudFloorsheetVault] ☁️ Restored SQLite ledger snapshot from R2 (${sizeMb} MB) in ${Date.now() - t0}ms`);
        return { success: true, restored: true, sizeBytes: remoteSize };
      } catch (dlErr) {
        lastErr = dlErr;
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
        if (attempt < 2) {
          await new Promise(r => setTimeout(r, 1500));
        }
      }
    }
    throw lastErr || new Error('Failed to download R2 snapshot');
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    if (err?.name !== 'NotFound' && err?.$metadata?.httpStatusCode !== 404) {
      console.warn(`[cloudFloorsheetVault] R2 ledger snapshot download notice:`, err?.message || err);
    }
    return { success: false, reason: err?.message || String(err) };
  }
}

export async function uploadSystemJsonToR2(key, payload) {
  const r2Client = getR2Client();
  if (!r2Client || !key) {
    return { success: false, reason: 'R2 not configured' };
  }
  try {
    const { bucketName } = getR2Config();
    const jsonStr = JSON.stringify(payload ?? {});
    const bodyBuffer = Buffer.from(jsonStr, 'utf8');
    await r2Client.send(new PutObjectCommand({
      Bucket: bucketName,
      Key: String(key),
      Body: bodyBuffer,
      ContentLength: bodyBuffer.length,
      ContentType: 'application/json'
    }), { abortSignal: AbortSignal.timeout(4000) });
    return { success: true, key: String(key), sizeBytes: bodyBuffer.length };
  } catch (err) {
    console.warn(`[cloudFloorsheetVault] R2 system JSON upload notice (${key}):`, err?.message || err);
    return { success: false, reason: err?.message || String(err) };
  }
}

export async function downloadSystemJsonFromR2(key) {
  const r2Client = getR2Client();
  if (!r2Client || !key) {
    return { success: false, reason: 'R2 not configured' };
  }
  try {
    const { bucketName } = getR2Config();
    const res = await r2Client.send(new GetObjectCommand({
      Bucket: bucketName,
      Key: String(key)
    }), { abortSignal: AbortSignal.timeout(4000) });
    if (!res?.Body) return { success: false, reason: 'Empty R2 response body' };
    const text = await res.Body.transformToString('utf8');
    const data = JSON.parse(text);
    return { success: true, data };
  } catch (err) {
    if (err?.name !== 'NoSuchKey' && err?.name !== 'NotFound' && err?.$metadata?.httpStatusCode !== 404) {
      console.warn(`[cloudFloorsheetVault] R2 system JSON download notice (${key}):`, err?.message || err);
    }
    return { success: false, reason: err?.message || String(err) };
  }
}

// ─── Backwards-Compatible Aliases ────────────────────────────────────────────
export const uploadDailyFloorsheetToR2 = uploadDailyFloorsheetToCloud;
export const fetchFloorsheetFromR2 = fetchFloorsheetFromCloud;
export const listAvailableR2FloorsheetDates = listAvailableCloudFloorsheetDates;
export const syncLocalFloorsheetsToR2 = syncLocalFloorsheetsToCloud;
export const uploadDailyFloorsheetToGitHub = uploadDailyFloorsheetToCloud;
export const fetchFloorsheetFromGitHub = fetchFloorsheetFromCloud;
export const listAvailableGitHubFloorsheetDates = listAvailableCloudFloorsheetDates;
export const syncLocalFloorsheetsToGitHub = syncLocalFloorsheetsToCloud;

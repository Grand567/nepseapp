// scripts/setVaultPassword.mjs
// Local interactive CLI to securely set an Email/Password verifier on a Cloud Sync vault
// (matches src/utils/firebase.js PBKDF2-v2 + proxy/utils/syncSessionToken.mjs salted scrypt).
// Usage: node scripts/setVaultPassword.mjs shreeksuwal@gmail.com

import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { webcrypto } from 'crypto';
import { fileURLToPath } from 'url';
import { hashPasswordServer } from '../proxy/utils/syncSessionToken.mjs';
import { stripSensitiveCredentials } from '../proxy/syncRouter.mjs';
import {
  isR2Configured,
  uploadSystemJsonToR2,
  downloadSystemJsonFromR2,
} from '../proxy/utils/cloudFloorsheetVault.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VAULTS_DIR = path.resolve(__dirname, '..', 'proxy', 'data', 'sync_vaults');

const getSafeKey = (app = 'nepse', email = '') => {
  const cleanApp = String(app).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  const cleanEmail = String(email).trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '_');
  return `${cleanApp}___${cleanEmail}`;
};

async function hashPasswordClient(password, emailKey) {
  const enc = new TextEncoder();
  const baseKey = await webcrypto.subtle.importKey(
    'raw',
    enc.encode(String(password)),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await webcrypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(`drabyashree-auth-v2:${emailKey}`), iterations: 100000, hash: 'SHA-256' },
    baseKey,
    256
  );
  return 'pbkdf2_v2_' + Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function askHidden(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.stdoutMuted = true;
    const origWrite = rl._writeToOutput.bind(rl);
    rl._writeToOutput = (str) => {
      if (rl.stdoutMuted && str !== '\n' && str !== '\r\n' && str !== '\r') {
        rl.output.write('*');
      } else {
        origWrite(str);
      }
    };
    rl.question(prompt, (ans) => {
      rl.stdoutMuted = false;
      rl.output.write('\n');
      rl.close();
      resolve(ans);
    });
  });
}

async function main() {
  const rawEmail = process.argv[2] || 'shreeksuwal@gmail.com';
  const email = String(rawEmail).trim().toLowerCase();
  if (!email.includes('@')) {
    console.error('Usage: node scripts/setVaultPassword.mjs <email>');
    process.exit(1);
  }

  const pw1 = await askHidden(`Enter new password for ${email} (hidden, min 6 chars): `);
  if (!pw1 || pw1.length < 6) {
    console.error('Aborted: Password must be at least 6 characters.');
    process.exit(1);
  }
  const pw2 = await askHidden('Confirm new password: ');
  if (pw1 !== pw2) {
    console.error('Aborted: Passwords do not match.');
    process.exit(1);
  }

  const key = getSafeKey('nepse', email);
  const r2Key = `system/sync_vaults/${key}.json`;
  const localPath = path.join(VAULTS_DIR, `${key}.json`);

  let vault = null;
  if (isR2Configured()) {
    const r2Res = await downloadSystemJsonFromR2(r2Key);
    if (r2Res?.success && r2Res.data?.email) {
      vault = r2Res.data;
      console.log(`Loaded existing vault from R2 (${r2Key}).`);
    }
  }
  if (!vault && fs.existsSync(localPath)) {
    vault = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    console.log(`Loaded existing vault from local disk (${localPath}).`);
  }
  if (!vault) {
    console.error(`No vault found for ${email} in R2 or ${localPath}.`);
    process.exit(1);
  }

  const clientVerifier = await hashPasswordClient(pw1, email);
  const serverHash = hashPasswordServer(clientVerifier);

  const updatedVault = {
    ...vault,
    app: vault.app || 'nepse',
    email,
    passwordHash: serverHash,
    data: stripSensitiveCredentials(vault.data || {}),
    updatedAt: new Date().toISOString(),
  };

  if (!fs.existsSync(VAULTS_DIR)) fs.mkdirSync(VAULTS_DIR, { recursive: true });
  const tmpPath = `${localPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(updatedVault, null, 2), 'utf8');
  fs.renameSync(tmpPath, localPath);
  console.log(`Saved updated local vault: ${localPath}`);

  if (isR2Configured()) {
    const up = await uploadSystemJsonToR2(r2Key, updatedVault);
    if (!up?.success) {
      console.error(`R2 upload failed: ${up?.reason || 'unknown error'}`);
      process.exit(1);
    }
    console.log(`Uploaded updated vault to Cloudflare R2 (${r2Key}, ${up.sizeBytes} bytes).`);
  } else {
    console.warn('R2 is not configured locally; only updated local disk.');
  }

  console.log(`Done! You can now sign in on Android APK / Web with ${email} and your new password.`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Error:', err?.message || err);
  process.exit(1);
});

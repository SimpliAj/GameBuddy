// Uploads a zip to the Chrome Web Store and submits it for review.
// env: CWS_SERVICE_ACCOUNT (the service account's JSON key), CWS_PUBLISHER_ID, CWS_EXTENSION_ID,
//      CWS_REPLACE_PENDING=true to cancel a version that is still in review first (Google refuses a new one until then)
// usage: node cws.mjs <store zip>
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const API = 'https://chromewebstore.googleapis.com';
const { CWS_SERVICE_ACCOUNT, CWS_PUBLISHER_ID, CWS_EXTENSION_ID } = process.env;
const item = `publishers/${CWS_PUBLISHER_ID}/items/${CWS_EXTENSION_ID}`;
const b64 = (data) => Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)).toString('base64url');

async function call(method, url, token, body) {
  const res = await fetch(url, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url.replace(API, '')} answered ${res.status}: ${text}`);
  return JSON.parse(text || '{}');
}

// A service account signs a JWT and trades it for an access token.
async function accessToken() {
  const key = JSON.parse(CWS_SERVICE_ACCOUNT);
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: key.client_email, scope: 'https://www.googleapis.com/auth/chromewebstore',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 600,
  })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url');
  const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` });
  return (await call('POST', 'https://oauth2.googleapis.com/token', null, body)).access_token;
}

const token = await accessToken();
if (process.env.CWS_REPLACE_PENDING === 'true') {
  const status = await call('GET', `${API}/v2/${item}:fetchStatus`, token);
  const pending = status.submittedItemRevisionStatus?.state === 'PENDING_REVIEW';
  if (pending) {
    await call('POST', `${API}/v2/${item}:cancelSubmission`, token, '{}');
    console.log('Cancelled the version that was still in review');
  }
}
let upload = await call('POST', `${API}/upload/v2/${item}:upload`, token, readFileSync(process.argv[2]));
for (let i = 0; upload.uploadState === 'IN_PROGRESS' && i < 30; i++) {
  await new Promise((r) => setTimeout(r, 10000));
  upload = { ...upload, uploadState: (await call('GET', `${API}/v2/${item}:fetchStatus`, token)).lastAsyncUploadState };
}
if (upload.uploadState !== 'SUCCEEDED') throw new Error(`Upload did not finish: ${JSON.stringify(upload)}`);
console.log(`Uploaded version ${upload.crxVersion ?? '(see dashboard)'}`);
const published = await call('POST', `${API}/v2/${item}:publish`, token, '{}');
console.log(`Submitted for review: ${published.state}`);
if (published.warningInfo) console.log('Warnings:', JSON.stringify(published.warningInfo));

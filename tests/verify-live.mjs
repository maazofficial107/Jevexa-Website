import http from 'node:http';
import https from 'node:https';

const urls = [
  // Root and Landing
  'https://jevexa.net/',
  // All 10 Service Workspaces
  'https://jevexa.net/tools/chatbot',
  'https://jevexa.net/tools/content',
  'https://jevexa.net/tools/ocr',
  'https://jevexa.net/tools/social',
  'https://jevexa.net/tools/analytics',
  'https://jevexa.net/tools/admin',
  'https://jevexa.net/tools/workflows',
  'https://jevexa.net/tools/data',
  'https://jevexa.net/tools/crm',
  'https://jevexa.net/tools/outreach',
  // Canonical Clean Subpages
  'https://jevexa.net/pricing',
  'https://jevexa.net/login',
  'https://jevexa.net/signup',
  'https://jevexa.net/forgot-password',
  'https://jevexa.net/reset-password',
  'https://jevexa.net/about',
  'https://jevexa.net/security',
  'https://jevexa.net/contact',
  'https://jevexa.net/privacy-policy',
  'https://jevexa.net/terms',
  'https://jevexa.net/refund-policy',
  'https://jevexa.net/service-delivery-policy',
  'https://jevexa.net/checkout',
  'https://jevexa.net/admin',
  // Minified Bundle & Client Controllers
  'https://jevexa.net/assets/bundle.min.css',
  'https://jevexa.net/assets/js/nav-auth.min.js',
  'https://jevexa.net/assets/js/script.min.js',
  'https://jevexa.net/assets/js/credits.min.js',
  // CSS Assets
  'https://jevexa.net/styles.css',
  'https://jevexa.net/premium.css',
  // Client Controllers for all 10 Services
  'https://jevexa.net/script.js',
  'https://jevexa.net/credits.js',
  'https://jevexa.net/content.js',
  'https://jevexa.net/crm.js',
  'https://jevexa.net/outreach.js',
  'https://jevexa.net/ocr.js',
  'https://jevexa.net/social.js',
  'https://jevexa.net/analytics.js',
  'https://jevexa.net/team.js',
  'https://jevexa.net/workflows.js',
  'https://jevexa.net/data-mgmt.js',
  'https://jevexa.net/support.js',
  'https://jevexa.net/premium.js',
  // Dynamic Worker Endpoints
  'https://jevexa.net/config.js',
  'https://jevexa.net/api/health'
];

async function checkUrlRaw(url, options = {}) {
  const method = options.method || 'GET';
  const customHeaders = options.headers || {};
  const transport = url.startsWith('http://') ? http : https;
  return new Promise((resolve) => {
    const req = transport.request(url, {
      method,
      headers: {
        'User-Agent': 'JevexaLiveVerification/2.0',
        ...customHeaders
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => { if (data.length < 5000) data += chunk; });
      res.on('end', () => {
        resolve({
          url,
          method,
          status: res.statusCode,
          location: res.headers['location'] || null,
          contentType: res.headers['content-type'] || 'none',
          data
        });
      });
    });
    req.on('error', (err) => {
      resolve({ url, method, status: 'ERROR', error: err.message, data: '' });
    });
    req.end();
  });
}

async function checkUrl(url, options = {}, maxRedirects = 3) {
  const method = options.method || 'GET';
  const customHeaders = options.headers || {};
  return new Promise((resolve) => {
    const req = https.request(url, {
      method,
      headers: {
        'User-Agent': 'JevexaLiveVerification/2.0',
        ...customHeaders
      }
    }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && maxRedirects > 0) {
        const nextUrl = new URL(res.headers.location, url).toString();
        return resolve(checkUrl(nextUrl, options, maxRedirects - 1));
      }

      let data = '';
      res.on('data', chunk => { if (data.length < 5000) data += chunk; });
      res.on('end', () => {
        resolve({
          url,
          method,
          status: res.statusCode,
          contentType: res.headers['content-type'] || 'none',
          etag: res.headers['etag'] || null,
          data,
          bytes: data.length
        });
      });
    });
    req.on('error', (err) => {
      resolve({ url, method, status: 'ERROR', error: err.message, data: '' });
    });
    req.end();
  });
}

async function verifyLive() {
  console.log('=== Checking Live Status of jevexa.net across All 10 Services & Assets ===');
  let allOk = true;

  // 1. GET Requests across all endpoints and assets
  console.log('\n--- 1. GET Requests: Core Routes, 10 Workspaces & Client Scripts ---');
  let stylesEtag = null;
  for (const url of urls) {
    const res = await checkUrl(url);
    const pass = res.status === 200 || res.status === 304;
    if (!pass) allOk = false;
    if (url.endsWith('styles.css') && res.etag) {
      stylesEtag = res.etag;
    }
    console.log(`${pass ? '✅' : '❌'} ${res.status} [${res.contentType}] ${url}`);
  }

  // 2. HEAD Requests
  console.log('\n--- 2. HEAD Requests: Verification Probes ---');
  const headUrls = [
    'https://jevexa.net/',
    'https://jevexa.net/config.js',
    'https://jevexa.net/api/health',
    'https://jevexa.net/tools/chatbot',
    'https://jevexa.net/tools/content',
    'https://jevexa.net/tools/ocr',
    'https://jevexa.net/tools/social',
    'https://jevexa.net/tools/analytics',
    'https://jevexa.net/tools/admin',
    'https://jevexa.net/tools/workflows',
    'https://jevexa.net/tools/data',
    'https://jevexa.net/tools/crm',
    'https://jevexa.net/tools/outreach',
    'https://jevexa.net/pricing',
    'https://jevexa.net/about',
    'https://jevexa.net/security',
    'https://jevexa.net/contact',
    'https://jevexa.net/privacy-policy',
    'https://jevexa.net/terms',
    'https://jevexa.net/refund-policy',
    'https://jevexa.net/service-delivery-policy',
    'https://jevexa.net/checkout',
    'https://jevexa.net/admin',
    'https://jevexa.net/styles.css',
    'https://jevexa.net/premium.css'
  ];
  for (const hUrl of headUrls) {
    const res = await checkUrl(hUrl, { method: 'HEAD' });
    const pass = res.status === 200 && res.bytes === 0;
    if (!pass) allOk = false;
    console.log(`${pass ? '✅' : '❌'} HEAD ${res.status} [${res.contentType}] ${hUrl} (Body: ${res.bytes}b)`);
  }

  // 3. CORS Preflight OPTIONS
  console.log('\n--- 3. CORS Preflight & Health Payload Integrity ---');
  const optRes = await checkUrl('https://jevexa.net/api/health', { method: 'OPTIONS' });
  const optPass = optRes.status === 204 || optRes.status === 200;
  if (!optPass) allOk = false;
  console.log(`${optPass ? '✅' : '❌'} OPTIONS ${optRes.status} https://jevexa.net/api/health`);

  // 4. Conditional Request 304
  if (stylesEtag) {
    const condRes = await checkUrl('https://jevexa.net/styles.css', {
      headers: { 'If-None-Match': stylesEtag }
    });
    const condPass = condRes.status === 304 || condRes.status === 200;
    if (!condPass) allOk = false;
    console.log(`${condPass ? '✅' : '❌'} CONDITIONAL ${condRes.status} https://jevexa.net/styles.css`);
  }

  // 5. Payload Validation
  const healthRes = await checkUrl('https://jevexa.net/api/health');
  let healthOk = false;
  let healthParsed = null;
  try {
    healthParsed = JSON.parse(healthRes.data);
    healthOk = healthParsed.ok === true && healthParsed.service === 'jevexa-worker';
  } catch (_) {}
  if (!healthOk) allOk = false;
  console.log(`${healthOk ? '✅' : '❌'} Health Payload Integrity: ${healthOk ? JSON.stringify(healthParsed) : 'Invalid'}`);

  const configRes = await checkUrl('https://jevexa.net/config.js');
  const configOk = configRes.data.includes('window.JEVEXA_SUPABASE_CONFIG') && configRes.data.includes('"paymentsPaused":true');
  if (!configOk) allOk = false;
  console.log(`${configOk ? '✅' : '❌'} Config Script Content (paymentsPaused:true): ${configOk ? 'Valid' : 'Invalid'}`);

  // 6. www.jevexa.net -> https://jevexa.net 301 Redirects, No-307 HTML Checks & Auth Bootstrap 401 Gate
  console.log('\n--- 4. www -> apex 301 Redirects, Zero-307 HTML & Auth Gate ---');
  const httpWwwChecks = [
    { url: 'http://www.jevexa.net/', expectedFinalUrl: 'https://jevexa.net/' },
    { url: 'http://www.jevexa.net/pricing?plan=pro', expectedFinalUrl: 'https://jevexa.net/pricing?plan=pro' }
  ];
  for (const hw of httpWwwChecks) {
    let curr = hw.url;
    const hops = [];
    for (let i = 0; i < 4; i++) {
      const r = await checkUrlRaw(curr);
      hops.push(`${r.status}:${curr}`);
      if (r.status === 301 && r.location) {
        curr = new URL(r.location, curr).toString();
      } else {
        const pass = r.status === 200 && curr === hw.expectedFinalUrl && hops.slice(0, -1).every(h => h.startsWith('301:'));
        if (!pass) allOk = false;
        console.log(`${pass ? '✅' : '❌'} ${hops.join(' -> ')}`);
        break;
      }
    }
  }

  const wwwChecks = [
    { url: 'https://www.jevexa.net/', expectedLocation: 'https://jevexa.net/' },
    { url: 'https://www.jevexa.net/pricing?plan=pro', expectedLocation: 'https://jevexa.net/pricing?plan=pro' },
    { url: 'https://www.jevexa.net/login', expectedLocation: 'https://jevexa.net/login' }
  ];
  for (const w of wwwChecks) {
    const r = await checkUrlRaw(w.url);
    const pass = r.status === 301 && r.location === w.expectedLocation;
    if (!pass) allOk = false;
    console.log(`${pass ? '✅' : '❌'} ${r.status} ${w.url} -> ${r.location}`);
  }

  for (const htmlUrl of ['https://jevexa.net/index.html', 'https://jevexa.net/pricing.html']) {
    const r = await checkUrlRaw(htmlUrl);
    const pass = r.status === 200;
    if (!pass) allOk = false;
    console.log(`${pass ? '✅' : '❌'} RAW ${r.status} ${htmlUrl} (no 307)`);
  }

  const notFoundRes = await checkUrlRaw('https://jevexa.net/404.html');
  const notFoundOk = notFoundRes.status === 404;
  if (!notFoundOk) allOk = false;
  console.log(`${notFoundOk ? '✅' : '❌'} RAW ${notFoundRes.status} https://jevexa.net/404.html`);

  const unauthBootstrap = await checkUrlRaw('https://jevexa.net/api/auth/bootstrap', { method: 'POST' });
  const bootstrapGateOk = unauthBootstrap.status === 401;
  if (!bootstrapGateOk) allOk = false;
  console.log(`${bootstrapGateOk ? '✅' : '❌'} POST https://jevexa.net/api/auth/bootstrap (unauthenticated) -> ${unauthBootstrap.status}`);

  console.log('\n==========================================================================');
  console.log(allOk ? 'ALL LIVE ENDPOINTS, WORKSPACES, HEAD & ASSETS VERIFIED (200 OK)!' : 'SOME CHECKS RETURNED NON-200');
  process.exit(allOk ? 0 : 1);
}

verifyLive();

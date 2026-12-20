import http from 'node:http';
import https from 'node:https';

const urls = [
  // Root and Landing
  'https://jevexaai.com/',
  // All 10 Service Workspaces
  'https://jevexaai.com/tools/chatbot',
  'https://jevexaai.com/tools/content',
  'https://jevexaai.com/tools/ocr',
  'https://jevexaai.com/tools/social',
  'https://jevexaai.com/tools/analytics',
  'https://jevexaai.com/tools/admin',
  'https://jevexaai.com/tools/workflows',
  'https://jevexaai.com/tools/data',
  'https://jevexaai.com/tools/crm',
  'https://jevexaai.com/tools/outreach',
  // Canonical Clean Subpages
  'https://jevexaai.com/pricing',
  'https://jevexaai.com/login',
  'https://jevexaai.com/signup',
  'https://jevexaai.com/forgot-password',
  'https://jevexaai.com/reset-password',
  'https://jevexaai.com/about',
  'https://jevexaai.com/security',
  'https://jevexaai.com/contact',
  'https://jevexaai.com/privacy-policy',
  'https://jevexaai.com/terms',
  'https://jevexaai.com/disclaimer',
  'https://jevexaai.com/refund-policy',
  'https://jevexaai.com/service-delivery-policy',
  'https://jevexaai.com/checkout',
  'https://jevexaai.com/admin',
  // Minified Bundle & Client Controllers
  'https://jevexaai.com/assets/bundle.min.css',
  'https://jevexaai.com/assets/js/nav-auth.min.js',
  'https://jevexaai.com/assets/js/script.min.js',
  'https://jevexaai.com/assets/js/credits.min.js',
  ...['content', 'crm', 'outreach', 'ocr', 'social', 'analytics', 'team', 'workflows', 'data-mgmt', 'support', 'premium', 'studio-truth']
    .map(name => `https://jevexaai.com/assets/js/${name}.min.js`),
  // Dynamic Worker Endpoints
  'https://jevexaai.com/config.js',
  'https://jevexaai.com/api/health'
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
    req.setTimeout(15000, () => req.destroy(new Error('Verification timed out')));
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
    req.setTimeout(15000, () => req.destroy(new Error('Verification timed out')));
    req.end();
  });
}

async function verifyLive() {
  console.log('=== Checking Live Status of jevexaai.com across All 10 Services & Assets ===');
  let allOk = true;

  // 1. GET Requests across all endpoints and assets
  console.log('\n--- 1. GET Requests: Core Routes, 10 Workspaces & Client Scripts ---');
  let stylesEtag = null;
  for (const url of urls) {
    const res = await checkUrl(url);
    const pass = res.status === 200 || res.status === 304;
    if (!pass) allOk = false;
    if (url.endsWith('bundle.min.css') && res.etag) {
      stylesEtag = res.etag;
    }
    console.log(`${pass ? '✅' : '❌'} ${res.status} [${res.contentType}] ${url}`);
  }

  // 2. HEAD Requests
  console.log('\n--- 2. HEAD Requests: Verification Probes ---');
  const headUrls = [
    'https://jevexaai.com/',
    'https://jevexaai.com/config.js',
    'https://jevexaai.com/api/health',
    'https://jevexaai.com/tools/chatbot',
    'https://jevexaai.com/tools/content',
    'https://jevexaai.com/tools/ocr',
    'https://jevexaai.com/tools/social',
    'https://jevexaai.com/tools/analytics',
    'https://jevexaai.com/tools/admin',
    'https://jevexaai.com/tools/workflows',
    'https://jevexaai.com/tools/data',
    'https://jevexaai.com/tools/crm',
    'https://jevexaai.com/tools/outreach',
    'https://jevexaai.com/pricing',
    'https://jevexaai.com/about',
    'https://jevexaai.com/security',
    'https://jevexaai.com/contact',
    'https://jevexaai.com/privacy-policy',
    'https://jevexaai.com/terms',
    'https://jevexaai.com/disclaimer',
    'https://jevexaai.com/refund-policy',
    'https://jevexaai.com/service-delivery-policy',
    'https://jevexaai.com/checkout',
    'https://jevexaai.com/admin',
    'https://jevexaai.com/assets/bundle.min.css'
  ];
  for (const hUrl of headUrls) {
    const res = await checkUrl(hUrl, { method: 'HEAD' });
    const pass = res.status === 200 && res.bytes === 0;
    if (!pass) allOk = false;
    console.log(`${pass ? '✅' : '❌'} HEAD ${res.status} [${res.contentType}] ${hUrl} (Body: ${res.bytes}b)`);
  }

  // 3. CORS Preflight OPTIONS
  console.log('\n--- 3. CORS Preflight & Health Payload Integrity ---');
  const optRes = await checkUrl('https://jevexaai.com/api/health', { method: 'OPTIONS' });
  const optPass = optRes.status === 204 || optRes.status === 200;
  if (!optPass) allOk = false;
  console.log(`${optPass ? '✅' : '❌'} OPTIONS ${optRes.status} https://jevexaai.com/api/health`);

  // 4. Conditional Request 304
  if (stylesEtag) {
    const condRes = await checkUrl('https://jevexaai.com/assets/bundle.min.css', {
      headers: { 'If-None-Match': stylesEtag }
    });
    const condPass = condRes.status === 304 || condRes.status === 200;
    if (!condPass) allOk = false;
    console.log(`${condPass ? '✅' : '❌'} CONDITIONAL ${condRes.status} https://jevexaai.com/assets/bundle.min.css`);
  }

  // 5. Payload Validation
  const healthRes = await checkUrl('https://jevexaai.com/api/health');
  let healthOk = false;
  let healthParsed = null;
  try {
    healthParsed = JSON.parse(healthRes.data);
    healthOk = healthParsed.ok === true && healthParsed.service === 'jevexa-worker';
  } catch (_) {}
  if (!healthOk) allOk = false;
  console.log(`${healthOk ? '✅' : '❌'} Health Payload Integrity: ${healthOk ? JSON.stringify(healthParsed) : 'Invalid'}`);

  const configRes = await checkUrl('https://jevexaai.com/config.js');
  const configOk = configRes.data.includes('window.JEVEXA_SUPABASE_CONFIG') && configRes.data.includes('"polar":true');
  if (!configOk) allOk = false;
  console.log(`${configOk ? '✅' : '❌'} Config Script Content (Polar enabled): ${configOk ? 'Valid' : 'Invalid'}`);

  // 6. www.jevexaai.com -> https://jevexaai.com 301 Redirects, No-307 HTML Checks & Auth Bootstrap 401 Gate
  console.log('\n--- 4. www -> apex 301 Redirects, Zero-307 HTML & Auth Gate ---');
  const httpWwwChecks = [
    { url: 'http://www.jevexaai.com/', expectedFinalUrl: 'https://jevexaai.com/' },
    { url: 'http://www.jevexaai.com/pricing?plan=pro', expectedFinalUrl: 'https://jevexaai.com/pricing?plan=pro' }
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
    { url: 'https://www.jevexaai.com/', expectedLocation: 'https://jevexaai.com/' },
    { url: 'https://www.jevexaai.com/pricing?plan=pro', expectedLocation: 'https://jevexaai.com/pricing?plan=pro' },
    { url: 'https://www.jevexaai.com/login', expectedLocation: 'https://jevexaai.com/login' }
  ];
  for (const w of wwwChecks) {
    const r = await checkUrlRaw(w.url);
    const pass = r.status === 301 && r.location === w.expectedLocation;
    if (!pass) allOk = false;
    console.log(`${pass ? '✅' : '❌'} ${r.status} ${w.url} -> ${r.location}`);
  }

  for (const { htmlUrl, expectedLocation } of [
    { htmlUrl: 'https://jevexaai.com/index.html', expectedLocation: 'https://jevexaai.com/' },
    { htmlUrl: 'https://jevexaai.com/pricing.html', expectedLocation: 'https://jevexaai.com/pricing' }
  ]) {
    const r = await checkUrlRaw(htmlUrl);
    const pass = r.status === 301 && r.location === expectedLocation;
    if (!pass) allOk = false;
    console.log(`${pass ? '✅' : '❌'} RAW ${r.status} ${htmlUrl} -> ${r.location}`);
  }

  const notFoundRes = await checkUrlRaw('https://jevexaai.com/404.html');
  const notFoundOk = notFoundRes.status === 404;
  if (!notFoundOk) allOk = false;
  console.log(`${notFoundOk ? '✅' : '❌'} RAW ${notFoundRes.status} https://jevexaai.com/404.html`);

  const unauthBootstrap = await checkUrlRaw('https://jevexaai.com/api/auth/bootstrap', { method: 'POST' });
  const bootstrapGateOk = unauthBootstrap.status === 401;
  if (!bootstrapGateOk) allOk = false;
  console.log(`${bootstrapGateOk ? '✅' : '❌'} POST https://jevexaai.com/api/auth/bootstrap (unauthenticated) -> ${unauthBootstrap.status}`);

  console.log('\n==========================================================================');
  console.log(allOk ? 'ALL LIVE ENDPOINTS, WORKSPACES, HEAD & ASSETS VERIFIED (200 OK)!' : 'SOME CHECKS RETURNED NON-200');
  process.exit(allOk ? 0 : 1);
}

verifyLive();

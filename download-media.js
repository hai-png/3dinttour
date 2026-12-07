#!/usr/bin/env node
/**
 * Download logos and media assets for all brands
 * Usage: node download-media.js
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const BRANDS = [
  {
    id: 'demahope',
    name: 'Dema Hope Real Estate',
    website: 'https://demahoperealestate.com/',
    logoPath: '_brands/demahope/project/demahope-logo.png'
  },
  {
    id: 'metropolitan',
    name: 'Metropolitan Real Estate',
    website: 'https://metropolitanaddis.com/',
    logoPath: '_brands/metropolitan/project/metropolitan-logo.png'
  },
  {
    id: 'gift',
    name: 'GIFT Real Estate',
    website: 'https://giftrealestate.com.et/',
    logoPath: '_brands/gift/project/gift-logo.png'
  },
  {
    id: 'ayat',
    name: 'Ayat Real Estate',
    website: 'https://ayatrealestate.com/',
    logoPath: '_brands/ayat/project/ayat-logo.png'
  }
];

const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 15000;

function downloadFile(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > MAX_REDIRECTS) {
      return reject(new Error(`Too many redirects (${MAX_REDIRECTS}) for ${url}`));
    }
    let parsed;
    try {
      parsed = new URL(url);
    } catch (e) {
      return reject(new Error(`Invalid URL: ${url}`));
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return reject(new Error(`Unsupported protocol: ${parsed.protocol}`));
    }
    const protocol = parsed.protocol === 'https:' ? https : http;

    const dir = path.dirname(dest);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const req = protocol.get(parsed.href, {
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; 3dinttour-asset-fetcher/1.0)',
        'Accept': 'image/*,*/*;q=0.8'
      }
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsed.href).href;
        return downloadFile(nextUrl, dest, redirects + 1).then(resolve, reject);
      }

      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }

      const contentType = String(res.headers['content-type'] || '').toLowerCase();
      if (contentType.includes('text/html')) {
        res.resume();
        return reject(new Error(`Unexpected HTML response (${contentType}) instead of media`));
      }

      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => {
        file.close(() => resolve());
      });
      file.on('error', (err) => {
        file.close(() => {
          fs.unlink(dest, () => {});
          reject(err);
        });
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${REQUEST_TIMEOUT_MS}ms`));
    });
    req.on('error', reject);
  });
}

async function fetchURL(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > MAX_REDIRECTS) {
      return reject(new Error(`Too many redirects (${MAX_REDIRECTS}) for ${url}`));
    }
    let parsed;
    try {
      parsed = new URL(url);
    } catch (e) {
      return reject(new Error(`Invalid URL: ${url}`));
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return reject(new Error(`Unsupported protocol: ${parsed.protocol}`));
    }
    const protocol = parsed.protocol === 'https:' ? https : http;
    const req = protocol.get(parsed.href, {
      timeout: REQUEST_TIMEOUT_MS,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; 3dinttour-asset-fetcher/1.0)' }
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsed.href).href;
        return fetchURL(nextUrl, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve(data));
    });
    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${REQUEST_TIMEOUT_MS}ms`));
    });
    req.on('error', reject);
  });
}

function extractLogoURL(html, baseUrl) {
  const patterns = [
    /<img[^>]+class=["'][^"']*logo[^"']*["'][^>]+src=["']([^"']+)["']/i,
    /<img[^>]+id=["'][^"']*logo[^"']*["'][^>]+src=["']([^"']+)["']/i,
    /<a[^>]+class=["'][^"']*logo[^"']*["'][^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["']/i,
    /class=["'][^"']*site-logo[^"']*["'][^>]*src=["']([^"']+)["']/i,
    /class=["'][^"']*custom-logo-link[^"']*["'][^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["']/i,
    /<img[^>]+src=["']([^"']*logo[^"']*)["']/i
  ];
  
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) {
      let src = match[1];
      if (src.startsWith('//')) {
        return 'https:' + src;
      } else if (src.startsWith('/')) {
        const url = new URL(baseUrl);
        return url.origin + src;
      } else if (!src.startsWith('http')) {
        const url = new URL(baseUrl);
        return url.origin + '/' + src;
      }
      return src;
    }
  }
  return null;
}

function extractFavicon(url) {
  return new URL('/favicon.ico', url).href;
}

async function downloadBrandMedia(brand) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`Downloading media for: ${brand.name}`);
  console.log('='.repeat(60));
  
  try {
    // Fetch website HTML
    console.log(`\nFetching ${brand.website}...`);
    const html = await fetchURL(brand.website);
    console.log(`✓ Fetched HTML (${(html.length / 1024).toFixed(1)} KB)`);
    
    // Extract logo
    const logoURL = extractLogoURL(html, brand.website);
    if (logoURL) {
      console.log(`\nFound logo: ${logoURL}`);
      try {
        await downloadFile(logoURL, brand.logoPath);
        const size = fs.statSync(brand.logoPath).size;
        console.log(`✓ Logo downloaded: ${brand.logoPath} (${(size / 1024).toFixed(1)} KB)`);
      } catch (err) {
        console.error(`✗ Failed to download logo: ${err.message}`);
      }
    } else {
      console.log(`\n⚠ Logo not found, using placeholder`);
    }
    
    // Try favicon as fallback
    if (!fs.existsSync(brand.logoPath) || fs.statSync(brand.logoPath).size < 1000) {
      const faviconURL = extractFavicon(brand.website);
      console.log(`\nTrying favicon: ${faviconURL}`);
      try {
        const faviconPath = brand.logoPath.replace('.png', '-favicon.png');
        await downloadFile(faviconURL, faviconPath);
        const size = fs.statSync(faviconPath).size;
        console.log(`✓ Favicon downloaded: ${faviconPath} (${(size / 1024).toFixed(1)} KB)`);
      } catch (err) {
        console.log(`✗ Favicon not available`);
      }
    }
    
    return true;
  } catch (err) {
    console.error(`✗ Error processing ${brand.name}: ${err.message}`);
    return false;
  }
}

async function main() {
  console.log('Starting media download for all brands...\n');
  
  let successCount = 0;
  
  for (const brand of BRANDS) {
    const success = await downloadBrandMedia(brand);
    if (success) successCount++;
    
    // Be polite to servers - wait 2 seconds between requests
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  
  console.log(`\n${'='.repeat(60)}`);
  console.log('Media download complete!');
  console.log(`Successfully processed ${successCount}/${BRANDS.length} brands`);
  console.log('='.repeat(60));
  
  // Check which logos exist
  console.log('\nLogo status:');
  for (const brand of BRANDS) {
    if (fs.existsSync(brand.logoPath)) {
      const size = fs.statSync(brand.logoPath).size;
      console.log(`  ✓ ${brand.id}: ${brand.logoPath} (${(size / 1024).toFixed(1)} KB)`);
    } else {
      console.log(`  ✗ ${brand.id}: Logo not found`);
    }
  }
}

main().catch(console.error);

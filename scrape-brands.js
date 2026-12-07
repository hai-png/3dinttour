#!/usr/bin/env node
/**
 * Scrape real estate websites and update brand data
 * Usage: node scrape-brands.js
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
    primaryColor: '#2D4CF5',
    existingFolder: '_brands/demahope'
  },
  {
    id: 'metropolitan',
    name: 'Metropolitan Real Estate PLC',
    website: 'https://metropolitanaddis.com/',
    primaryColor: '#0B1B35',
    existingFolder: '_brands/metropolitan'
  },
  {
    id: 'gift',
    name: 'GIFT Real Estate',
    website: 'https://giftrealestate.com.et/',
    primaryColor: '#2E7D32',
    existingFolder: '_brands/gift'
  },
  {
    id: 'ayat',
    name: 'Ayat Real Estate',
    website: 'https://ayatrealestate.com/',
    primaryColor: '#7B1E1E',
    existingFolder: '_brands/ayat'
  }
];

const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 15000;

function fetchURL(url, redirects = 0) {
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
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; 3dinttour-scraper/1.0)' }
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
    req.on('timeout', () => req.destroy(new Error(`Request timed out after ${REQUEST_TIMEOUT_MS}ms`)));
    req.on('error', reject);
  });
}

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
    const req = protocol.get(parsed.href, {
      timeout: REQUEST_TIMEOUT_MS,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; 3dinttour-scraper/1.0)' }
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
        return reject(new Error(`Refusing to save HTML response (${contentType}) as media`));
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve()));
      file.on('error', (err) => {
        file.close(() => {
          fs.unlink(dest, () => {});
          reject(err);
        });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`Request timed out after ${REQUEST_TIMEOUT_MS}ms`)));
    req.on('error', reject);
  });
}

function extractImages(html, baseUrl) {
  const imgRegex = /<img[^>]+src=["']([^"']+)["']/gi;
  const images = [];
  let match;
  while ((match = imgRegex.exec(html)) !== null) {
    let src = match[1];
    if (src.startsWith('//')) {
      src = 'https:' + src;
    } else if (src.startsWith('/')) {
      const url = new URL(baseUrl);
      src = url.origin + src;
    } else if (!src.startsWith('http')) {
      const url = new URL(baseUrl);
      src = url.origin + '/' + src;
    }
    images.push(src);
  }
  return images;
}

function extractMetaImage(html) {
  const match = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
                html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
  return match ? match[1] : null;
}

function extractLogo(html, baseUrl) {
  // Try to find logo in various patterns
  const patterns = [
    /<img[^>]+class=["'][^"']*logo[^"']*["'][^>]+src=["']([^"']+)["']/i,
    /<img[^>]+src=["']([^"']*logo[^"']*)["']/i,
    /<a[^>]+class=["'][^"']*logo[^"']*["'][^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["']/i,
    /class=["'][^"']*logo[^"']*["'][^>]*src=["']([^"']+)["']/i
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

async function scrapeBrand(brand) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`Scraping: ${brand.name}`);
  console.log(`Website: ${brand.website}`);
  console.log('='.repeat(60));
  
  try {
    const html = await fetchURL(brand.website);
    
    // Extract images
    const images = extractImages(html, brand.website);
    const metaImage = extractMetaImage(html);
    const logo = extractLogo(html, brand.website);
    
    console.log(`\n✓ Fetched HTML (${html.length} bytes)`);
    console.log(`Found ${images.length} images`);
    if (metaImage) console.log(`Meta image: ${metaImage}`);
    if (logo) console.log(`Logo: ${logo}`);
    
    // Create temp directory for this brand
    const tempDir = path.join('temp-scrapes', brand.id);
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
    
    // Download logo if found
    if (logo) {
      const logoPath = path.join(tempDir, 'logo.png');
      console.log(`\nDownloading logo: ${logo}`);
      try {
        await downloadFile(logo, logoPath);
        console.log(`✓ Logo downloaded: ${logoPath}`);
      } catch (err) {
        console.error(`✗ Failed to download logo: ${err.message}`);
      }
    }
    
    // Download first few project images
    const projectImages = images.slice(0, 10);
    for (let i = 0; i < projectImages.length; i++) {
      const imgUrl = projectImages[i];
      const ext = path.extname(new URL(imgUrl).pathname) || '.jpg';
      const imgPath = path.join(tempDir, `project-image-${i}${ext}`);
      try {
        await downloadFile(imgUrl, imgPath);
        console.log(`✓ Downloaded image ${i + 1}: ${imgPath}`);
      } catch (err) {
        console.error(`✗ Failed to download image ${i + 1}: ${err.message}`);
      }
    }
    
    return { html, images, logo, metaImage };
  } catch (err) {
    console.error(`✗ Failed to scrape ${brand.name}: ${err.message}`);
    return null;
  }
}

async function main() {
  console.log('Starting brand scraping...\n');
  
  const results = {};
  
  for (const brand of BRANDS) {
    const result = await scrapeBrand(brand);
    if (result) {
      results[brand.id] = result;
    }
    // Be polite to servers
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  
  console.log(`\n${'='.repeat(60)}`);
  console.log('Scraping complete!');
  console.log(`Successfully scraped ${Object.keys(results).length} brands`);
  console.log('='.repeat(60));
  
  // Summary
  for (const [id, data] of Object.entries(results)) {
    console.log(`\n${id}:`);
    console.log(`  - Logo: ${data.logo || 'Not found'}`);
    console.log(`  - Images: ${data.images.length}`);
    console.log(`  - Meta image: ${data.metaImage || 'Not found'}`);
  }
}

main().catch(console.error);

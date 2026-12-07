/**
 * Initialize Firebase Realtime Database Availability Data
 *
 * Usage:
 *   node scripts/init-availability.js --brand hosea
 *   node scripts/init-availability.js --brand ayat --key ./serviceAccountKey.json
 *   node scripts/init-availability.js --brand hosea --legacy   # writes to /availability
 */

const fs = require('fs');
const path = require('path');
const sharedFirebase = require('../_shared/firebase-config.js');

const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    brand: 'hosea',
    key: process.env.GOOGLE_APPLICATION_CREDENTIALS || path.join(ROOT_DIR, 'serviceAccountKey.json'),
    legacy: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--brand' && argv[i + 1]) {
      opts.brand = argv[++i];
    } else if (arg === '--key' && argv[i + 1]) {
      opts.key = path.resolve(argv[++i]);
    } else if (arg === '--legacy') {
      opts.legacy = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    }
  }
  return opts;
}

async function initializeAvailability() {
  const opts = parseArgs(process.argv.slice(2));
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(opts.brand)) {
    console.error(`Error: invalid brand slug "${opts.brand}".`);
    process.exit(1);
  }

  const tourDataCandidates = [
    path.join(ROOT_DIR, '_brands', opts.brand, 'tour-data.json'),
    path.join(ROOT_DIR, opts.brand, 'tour-data.json'),
    path.join(ROOT_DIR, 'tour-data.json'),
  ];
  const tourDataPath = tourDataCandidates.find((p) => fs.existsSync(p));
  if (!tourDataPath) {
    console.error(`Error: tour-data.json not found for brand "${opts.brand}".`);
    process.exit(1);
  }

  const tourData = JSON.parse(fs.readFileSync(tourDataPath, 'utf8'));
  const units = Array.isArray(tourData.units) ? tourData.units : [];
  if (units.length === 0) {
    console.error(`Error: no units found in ${tourDataPath}`);
    process.exit(1);
  }

  const targetPath = opts.legacy
    ? 'availability'
    : `brands/${opts.brand.toLowerCase()}/availability`;

  const now = Date.now();
  const payload = {};
  for (const unit of units) {
    const rawId = unit.id || unit.unitNumber || unit.unit_id || `unit-${Math.random().toString(36).slice(2, 11)}`;
    const unitId = String(rawId).replace(/[.#$[\]/]/g, '_');
    const rawStatus = String(unit.status || 'available').toLowerCase();
    const status = ['available', 'reserved', 'sold', 'unavailable'].includes(rawStatus)
      ? rawStatus
      : 'available';

    payload[unitId] = {
      name: String(unit.name || unit.unit_name || unitId).slice(0, 120),
      status,
      notes: String(unit.notes || '').slice(0, 500),
      updatedAt: now,
      updatedBy: 'system',
    };
  }

  console.log(`Brand:      ${opts.brand}`);
  console.log(`Source:     ${tourDataPath}`);
  console.log(`RTDB path:  /${targetPath}`);
  console.log(`Units:      ${Object.keys(payload).length}`);

  if (opts.dryRun) {
    console.log('Dry run complete — no writes sent to Firebase.');
    return;
  }

  if (!fs.existsSync(opts.key)) {
    console.error(`\nError: Service account key not found at: ${opts.key}`);
    console.error('Download from Firebase Console → Project Settings → Service Accounts,');
    console.error('save as serviceAccountKey.json (gitignored), or pass --key <path>.');
    process.exit(1);
  }

  let admin;
  try {
    admin = require('firebase-admin');
  } catch (_) {
    console.error('\nError: firebase-admin is not installed. Run `npm install` first.');
    process.exit(1);
  }

  const serviceAccount = JSON.parse(fs.readFileSync(opts.key, 'utf8'));
  const databaseURL = sharedFirebase.firebase.databaseURL;

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    databaseURL,
  });

  await admin.database().ref(targetPath).update(payload);
  console.log(`\nInitialized ${Object.keys(payload).length} units at ${databaseURL}${targetPath}`);
  process.exit(0);
}

if (require.main === module) {
  initializeAvailability().catch((error) => {
    console.error('Initialization failed:', error);
    process.exit(1);
  });
}

module.exports = { parseArgs };

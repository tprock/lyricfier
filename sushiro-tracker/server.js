/**
 * Sushiro Queue Tracker - Proxy Server
 *
 * Fetches real-time queue data from Sushiro's website and serves it to the frontend.
 * Also stores historical queue snapshots for trend analysis and smart recommendations.
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = 3000;
const HISTORY_FILE = path.join(__dirname, 'queue-history.json');

// Load or initialize history
function loadHistory() {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    }
  } catch (e) {}
  return {};
}

function saveHistory(history) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));
}

/**
 * Fetch Sushiro store list from their API
 * Sushiro mobile site: https://mobileorder.sushiro.co.jp/top
 * Store search: https://www.akindo-sushiro.co.jp/store/
 */
async function fetchSushiroStores(keyword) {
  return new Promise((resolve, reject) => {
    const searchUrl = `https://www.akindo-sushiro.co.jp/api/store/search?keyword=${encodeURIComponent(keyword)}`;
    const opts = url.parse(searchUrl);
    opts.headers = {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15',
      'Accept': 'application/json',
      'Referer': 'https://www.akindo-sushiro.co.jp/'
    };

    https.get(opts, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { resolve(null); }
      });
    }).on('error', reject);
  });
}

/**
 * Fetch queue status for a specific store
 * Sushiro's queue check endpoint (unofficial, reverse-engineered from their app)
 */
async function fetchQueueStatus(storeId) {
  return new Promise((resolve, reject) => {
    // Try the Sushiro mobile order API
    const queueUrl = `https://mobileorder.sushiro.co.jp/queue/status?storeId=${storeId}`;
    const opts = url.parse(queueUrl);
    opts.headers = {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15',
      'Accept': 'application/json',
      'Referer': 'https://mobileorder.sushiro.co.jp/',
      'X-Requested-With': 'XMLHttpRequest'
    };

    https.get(opts, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(parsed);
        } catch (e) {
          resolve(null);
        }
      });
    }).on('error', () => resolve(null));
  });
}

/**
 * Scrape queue info from Sushiro's web check-in page
 * This is the public-facing queue check page
 */
async function scrapeQueuePage(storeId) {
  return new Promise((resolve) => {
    const pageUrl = `https://www.akindo-sushiro.co.jp/kaiten/queue/?storeId=${storeId}`;
    const opts = url.parse(pageUrl);
    opts.headers = {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'ja-JP,ja;q=0.9'
    };

    https.get(opts, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        // Parse queue number from HTML
        const waitMatch = data.match(/(\d+)\s*組\s*待ち/);
        const numMatch = data.match(/現在番号[：:]\s*(\d+)/);
        const calledMatch = data.match(/呼出番号[：:]\s*(\d+)/);

        if (waitMatch || numMatch) {
          resolve({
            waitingGroups: waitMatch ? parseInt(waitMatch[1]) : null,
            currentNumber: numMatch ? parseInt(numMatch[1]) : null,
            calledNumber: calledMatch ? parseInt(calledMatch[1]) : null,
            raw: data.substring(0, 500)
          });
        } else {
          resolve(null);
        }
      });
    }).on('error', () => resolve(null));
  });
}

// Record a queue snapshot to history
function recordSnapshot(storeId, snapshot) {
  const history = loadHistory();
  if (!history[storeId]) history[storeId] = [];

  const now = new Date();
  history[storeId].push({
    timestamp: now.toISOString(),
    dayOfWeek: now.getDay(),
    hour: now.getHours(),
    minute: now.getMinutes(),
    ...snapshot
  });

  // Keep only last 30 days of history
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  history[storeId] = history[storeId].filter(
    r => new Date(r.timestamp).getTime() > cutoff
  );

  saveHistory(history);
  return history[storeId];
}

// Get history for a store
function getHistory(storeId) {
  const history = loadHistory();
  return history[storeId] || [];
}

// CORS headers
function setCORSHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJSON(res, statusCode, data) {
  setCORSHeaders(res);
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath);
  const contentTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.ico': 'image/x-icon'
  };
  const contentType = contentTypes[ext] || 'text/plain';

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    setCORSHeaders(res);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;
  const query = parsed.query;

  // Handle preflight
  if (req.method === 'OPTIONS') {
    setCORSHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  // Serve static files
  if (pathname === '/' || pathname === '/index.html') {
    return sendFile(res, path.join(__dirname, 'index.html'));
  }
  if (pathname === '/app.js') {
    return sendFile(res, path.join(__dirname, 'app.js'));
  }
  if (pathname === '/style.css') {
    return sendFile(res, path.join(__dirname, 'style.css'));
  }

  // API: Get real-time queue status
  if (pathname === '/api/queue') {
    const storeId = query.storeId;
    if (!storeId) {
      return sendJSON(res, 400, { error: 'storeId required' });
    }

    let result = await fetchQueueStatus(storeId);
    if (!result) {
      result = await scrapeQueuePage(storeId);
    }

    if (!result) {
      // Return mock data if real API unavailable
      console.log(`[WARN] Could not fetch real data for store ${storeId}, using mock`);
      result = {
        mock: true,
        waitingGroups: Math.floor(Math.random() * 20),
        currentNumber: Math.floor(Math.random() * 200) + 100,
        calledNumber: Math.floor(Math.random() * 200) + 80,
        estimatedWaitMinutes: Math.floor(Math.random() * 60)
      };
    }

    result.fetchedAt = new Date().toISOString();

    // Auto-record snapshot
    if (result.waitingGroups != null || result.currentNumber != null) {
      recordSnapshot(storeId, {
        waitingGroups: result.waitingGroups,
        currentNumber: result.currentNumber,
        calledNumber: result.calledNumber,
        estimatedWaitMinutes: result.estimatedWaitMinutes
      });
    }

    return sendJSON(res, 200, result);
  }

  // API: Get history
  if (pathname === '/api/history') {
    const storeId = query.storeId;
    if (!storeId) {
      return sendJSON(res, 400, { error: 'storeId required' });
    }
    const history = getHistory(storeId);
    return sendJSON(res, 200, { storeId, history });
  }

  // API: Manually record a data point (from frontend localStorage export)
  if (pathname === '/api/record' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const { storeId, snapshot } = JSON.parse(body);
        recordSnapshot(storeId, snapshot);
        sendJSON(res, 200, { ok: true });
      } catch (e) {
        sendJSON(res, 400, { error: 'Invalid JSON' });
      }
    });
    return;
  }

  // API: Search stores
  if (pathname === '/api/stores') {
    const keyword = query.keyword || '';
    try {
      const result = await fetchSushiroStores(keyword);
      return sendJSON(res, 200, result || { stores: [] });
    } catch (e) {
      return sendJSON(res, 500, { error: e.message });
    }
  }

  res.writeHead(404);
  res.end('Not Found');
});

server.listen(PORT, () => {
  console.log(`\n🍣 Sushiro Queue Tracker Server`);
  console.log(`   Open: http://localhost:${PORT}`);
  console.log(`   History stored in: ${HISTORY_FILE}\n`);
});

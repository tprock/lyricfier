/**
 * Sushiro Queue Tracker - Frontend App
 *
 * Features:
 * - Real-time queue display (via proxy server, direct API, or demo mode)
 * - localStorage-based history for offline/standalone use
 * - Chart.js trend visualization (today / same weekday / hourly average)
 * - Smart recommendation: calculates optimal queue time for a desired meal time
 */

'use strict';

// ─── Config ──────────────────────────────────────────────────────────────────

const PROXY_BASE = 'http://localhost:3000';
const DEMO_STORE_ID = 'demo';
const STORAGE_KEY = 'sushiro_queue_history';

// Average table turnover time (minutes) per party size – used when no history
const TURNOVER_BY_SIZE = { 1: 25, 2: 30, 3: 35, 4: 40, 5: 50 };

// Numbers called per hour at various busyness levels (fallback when no history)
const BASE_CALL_RATE = 12; // groups/hour baseline

// ─── State ───────────────────────────────────────────────────────────────────

let currentStoreId = '';
let currentStoreName = '';
let dataMode = 'proxy'; // 'proxy' | 'local' | 'demo'
let autoRefreshTimer = null;
let trendChart = null;
let currentChartTab = 'today';
let latestSnapshot = null;

// ─── Initialization ───────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  updateModeDesc();
  renderHistoryTable();
  initChart();
  // Pre-fill last used store
  const last = localStorage.getItem('sushiro_last_store');
  if (last) {
    try {
      const s = JSON.parse(last);
      document.getElementById('store-id-input').value = s.id || '';
      document.getElementById('store-name-input').value = s.name || '';
    } catch (e) {}
  }
});

// ─── Mode ─────────────────────────────────────────────────────────────────────

function setMode(mode) {
  dataMode = mode;
  document.querySelectorAll('.mode-btn[id^="mode-"]').forEach(b => b.classList.remove('active'));
  document.getElementById('mode-' + mode).classList.add('active');
  updateModeDesc();
}

function updateModeDesc() {
  const el = document.getElementById('mode-desc');
  el.classList.add('show');
  const msgs = {
    proxy: '<b>代理服务器模式：</b>通过本地 Node.js 服务器获取寿司郎实时排队数据，需先执行 <code>node server.js</code>',
    local: '<b>本地记录模式：</b>使用浏览器 localStorage 存储历史，数据需手动输入或从代理同步。适合离线分析。',
    demo: '<b>演示模式：</b>使用模拟数据演示所有功能，无需网络连接。'
  };
  el.innerHTML = msgs[dataMode] || '';
}

// ─── Core: Fetch Queue Data ───────────────────────────────────────────────────

async function fetchQueue(storeId) {
  if (dataMode === 'demo') {
    return generateDemoSnapshot();
  }
  if (dataMode === 'proxy') {
    try {
      const res = await fetch(`${PROXY_BASE}/api/queue?storeId=${encodeURIComponent(storeId)}`);
      if (!res.ok) throw new Error('Proxy error ' + res.status);
      return await res.json();
    } catch (e) {
      console.warn('Proxy unavailable, falling back to demo data:', e.message);
      showAlert('proxy-warn', 'alert-warning',
        '无法连接代理服务器，已切换为演示数据。请确认已运行 <code>node server.js</code>');
      return generateDemoSnapshot();
    }
  }
  // local mode: just return null (user records manually)
  return null;
}

// ─── Demo Data Generator ─────────────────────────────────────────────────────

function generateDemoSnapshot() {
  const hour = new Date().getHours();
  // Realistic busy curve: lunch 11-14, dinner 17-20
  const busyness = getBusynessForHour(hour);
  const baseWaiting = Math.round(busyness * 20);
  const jitter = (Math.random() - 0.5) * 4;
  const waitingGroups = Math.max(0, Math.round(baseWaiting + jitter));
  const calledNumber = 1000 + Math.floor(Math.random() * 200);
  const currentNumber = calledNumber + waitingGroups;
  const estimatedWaitMinutes = Math.round(waitingGroups * (60 / BASE_CALL_RATE));

  return {
    mock: true,
    waitingGroups,
    currentNumber,
    calledNumber,
    estimatedWaitMinutes,
    fetchedAt: new Date().toISOString()
  };
}

// Returns 0–1 busyness factor for a given hour
function getBusynessForHour(hour) {
  const curve = {
    10: 0.2, 11: 0.6, 12: 1.0, 13: 0.9, 14: 0.6,
    15: 0.2, 16: 0.3, 17: 0.7, 18: 1.0, 19: 0.9,
    20: 0.7, 21: 0.4
  };
  return curve[hour] ?? 0.1;
}

// ─── Tracking ─────────────────────────────────────────────────────────────────

async function startTracking() {
  currentStoreId = document.getElementById('store-id-input').value.trim() || DEMO_STORE_ID;
  currentStoreName = document.getElementById('store-name-input').value.trim() || currentStoreId;

  localStorage.setItem('sushiro_last_store', JSON.stringify({ id: currentStoreId, name: currentStoreName }));
  document.getElementById('store-display').textContent = currentStoreName;

  setFetchLoading(true);
  await refreshData();
  setFetchLoading(false);

  // Set up auto-refresh
  if (document.getElementById('auto-refresh').checked) {
    scheduleAutoRefresh();
  }
}

async function refreshData() {
  const snapshot = await fetchQueue(currentStoreId);
  if (!snapshot) return;

  latestSnapshot = snapshot;
  latestSnapshot.fetchedAt = latestSnapshot.fetchedAt || new Date().toISOString();

  // Save to localStorage history
  saveSnapshot(currentStoreId, snapshot);

  // Update UI
  updateStatusDisplay(snapshot);
  renderHistoryTable();
  refreshChart();
  updateLastUpdateTime();
}

function scheduleAutoRefresh() {
  clearInterval(autoRefreshTimer);
  autoRefreshTimer = setInterval(refreshData, 60 * 1000);
}

function toggleAutoRefresh() {
  if (document.getElementById('auto-refresh').checked) {
    scheduleAutoRefresh();
  } else {
    clearInterval(autoRefreshTimer);
  }
}

// ─── Status Display ───────────────────────────────────────────────────────────

function updateStatusDisplay(snapshot) {
  const { waitingGroups, calledNumber, currentNumber, estimatedWaitMinutes, mock } = snapshot;

  setText('stat-waiting', waitingGroups ?? '--');
  setText('stat-current', calledNumber ?? '--');
  setText('stat-latest', currentNumber ?? '--');
  setText('stat-wait-min', estimatedWaitMinutes ?? (waitingGroups != null ? estimateWait(waitingGroups) : '--'));

  // Wait badge
  const wait = estimatedWaitMinutes ?? estimateWait(waitingGroups ?? 0);
  const badge = document.getElementById('wait-badge-container');
  let cls = 'low', emoji = '🟢', msg;
  if (wait < 15) { cls = 'low'; emoji = '🟢'; msg = `等候约 ${wait} 分钟，现在去刚好！`; }
  else if (wait < 40) { cls = 'medium'; emoji = '🟡'; msg = `等候约 ${wait} 分钟，稍微等一下。`; }
  else { cls = 'high'; emoji = '🔴'; msg = `等候约 ${wait} 分钟，人比较多，注意安排时间。`; }
  badge.innerHTML = `<div class="wait-badge ${cls}">${emoji} ${msg}</div>`;

  // Data source info
  const info = document.getElementById('data-source-info');
  if (mock) {
    info.style.display = 'block';
    info.innerHTML = `<span class="mock-badge">模拟数据</span> 代理服务器不可用，正在显示演示数据。实际使用时请运行 node server.js`;
  } else {
    info.style.display = 'none';
  }
}

function estimateWait(waitingGroups) {
  return Math.round(waitingGroups * (60 / BASE_CALL_RATE));
}

// ─── History (localStorage) ───────────────────────────────────────────────────

function loadAllHistory() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch (e) { return {}; }
}

function saveAllHistory(h) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(h));
}

function saveSnapshot(storeId, snapshot) {
  const h = loadAllHistory();
  if (!h[storeId]) h[storeId] = [];
  const now = new Date();
  h[storeId].push({
    timestamp: now.toISOString(),
    dayOfWeek: now.getDay(),
    hour: now.getHours(),
    minute: now.getMinutes(),
    waitingGroups: snapshot.waitingGroups,
    calledNumber: snapshot.calledNumber,
    currentNumber: snapshot.currentNumber,
    estimatedWaitMinutes: snapshot.estimatedWaitMinutes ?? estimateWait(snapshot.waitingGroups ?? 0)
  });
  // Keep 90 days
  const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
  h[storeId] = h[storeId].filter(r => new Date(r.timestamp).getTime() > cutoff);
  saveAllHistory(h);
}

function getStoreHistory(storeId) {
  const h = loadAllHistory();
  return h[storeId] || [];
}

function clearHistory() {
  if (!currentStoreId) return;
  if (!confirm(`确认清除 ${currentStoreName} 的所有历史数据？`)) return;
  const h = loadAllHistory();
  delete h[currentStoreId];
  saveAllHistory(h);
  renderHistoryTable();
  refreshChart();
}

function renderHistoryTable() {
  const storeId = currentStoreId || DEMO_STORE_ID;
  const history = getStoreHistory(storeId).slice().reverse();
  const tbody = document.getElementById('history-tbody');
  if (history.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--gray-400);padding:20px;">暂无记录</td></tr>';
    return;
  }
  tbody.innerHTML = history.slice(0, 50).map(r => {
    const t = new Date(r.timestamp);
    const ts = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
    return `<tr>
      <td>${ts}</td>
      <td>${r.waitingGroups ?? '--'}</td>
      <td>${r.calledNumber ?? '--'}</td>
      <td>${r.currentNumber ?? '--'}</td>
      <td>${r.estimatedWaitMinutes ?? '--'} 分</td>
    </tr>`;
  }).join('');
}

// ─── Chart ────────────────────────────────────────────────────────────────────

function initChart() {
  const ctx = document.getElementById('trend-chart').getContext('2d');
  trendChart = new Chart(ctx, {
    type: 'line',
    data: { labels: [], datasets: [] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', labels: { boxWidth: 12, font: { size: 12 } } },
        tooltip: {
          callbacks: {
            label: ctx => `${ctx.dataset.label}: ${ctx.parsed.y} 组`
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxRotation: 0, font: { size: 11 } } },
        y: {
          min: 0,
          title: { display: true, text: '等候组数', font: { size: 11 } },
          ticks: { font: { size: 11 } }
        }
      }
    }
  });
}

function switchChart(tab) {
  currentChartTab = tab;
  document.querySelectorAll('[id^="chart-tab-"]').forEach(b => b.classList.remove('active'));
  document.getElementById('chart-tab-' + tab).classList.add('active');
  refreshChart();
}

function refreshChart() {
  if (!trendChart) return;
  const storeId = currentStoreId || DEMO_STORE_ID;
  const history = getStoreHistory(storeId);

  if (currentChartTab === 'today') {
    renderTodayChart(history);
  } else if (currentChartTab === 'week') {
    renderWeekChart(history);
  } else {
    renderHourlyChart(history);
  }
}

function renderTodayChart(history) {
  const today = new Date().toDateString();
  const todayRecords = history.filter(r => new Date(r.timestamp).toDateString() === today);

  const labels = todayRecords.map(r => {
    const t = new Date(r.timestamp);
    return `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  });
  const data = todayRecords.map(r => r.waitingGroups ?? 0);

  trendChart.data = {
    labels,
    datasets: [{
      label: '今日等候组数',
      data,
      borderColor: '#e63329',
      backgroundColor: 'rgba(230,51,41,0.08)',
      borderWidth: 2,
      fill: true,
      tension: 0.4,
      pointRadius: 3
    }]
  };
  trendChart.update();
}

function renderWeekChart(history) {
  const now = new Date();
  const todayDow = now.getDay();
  const todayStr = now.toDateString();

  // Get same weekday records from past 4 weeks
  const pastSameDayRecords = history.filter(r => {
    const d = new Date(r.timestamp);
    return d.getDay() === todayDow && d.toDateString() !== todayStr;
  });
  const todayRecords = history.filter(r => new Date(r.timestamp).toDateString() === todayStr);

  const hourlyAvgPast = computeHourlyAverage(pastSameDayRecords);
  const hourlyToday = computeHourlyFromRecords(todayRecords);

  const allHours = [...new Set([...Object.keys(hourlyAvgPast), ...Object.keys(hourlyToday)])].sort();

  trendChart.data = {
    labels: allHours.map(h => `${h}:00`),
    datasets: [
      {
        label: '历史同周几均值',
        data: allHours.map(h => hourlyAvgPast[h] ?? null),
        borderColor: '#9ca3af',
        backgroundColor: 'rgba(156,163,175,0.08)',
        borderWidth: 1.5,
        borderDash: [5, 3],
        fill: false,
        tension: 0.4,
        pointRadius: 2,
        spanGaps: true
      },
      {
        label: '今日',
        data: allHours.map(h => hourlyToday[h] ?? null),
        borderColor: '#e63329',
        backgroundColor: 'rgba(230,51,41,0.08)',
        borderWidth: 2,
        fill: true,
        tension: 0.4,
        pointRadius: 3,
        spanGaps: true
      }
    ]
  };
  trendChart.update();
}

function renderHourlyChart(history) {
  const hourlyAvg = computeHourlyAverage(history);
  const hours = Array.from({ length: 14 }, (_, i) => i + 9); // 9–22

  trendChart.data = {
    labels: hours.map(h => `${h}:00`),
    datasets: [{
      label: '各时段平均等候组数',
      data: hours.map(h => hourlyAvg[h] ?? null),
      borderColor: '#2563eb',
      backgroundColor: 'rgba(37,99,235,0.08)',
      borderWidth: 2,
      fill: true,
      tension: 0.4,
      pointRadius: 4,
      spanGaps: true
    }]
  };
  trendChart.update();
}

function computeHourlyAverage(records) {
  const byHour = {};
  for (const r of records) {
    const h = new Date(r.timestamp).getHours();
    if (!byHour[h]) byHour[h] = [];
    if (r.waitingGroups != null) byHour[h].push(r.waitingGroups);
  }
  const avg = {};
  for (const [h, vals] of Object.entries(byHour)) {
    avg[h] = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  }
  return avg;
}

function computeHourlyFromRecords(records) {
  const byHour = {};
  for (const r of records) {
    const h = new Date(r.timestamp).getHours();
    if (!byHour[h]) byHour[h] = [];
    if (r.waitingGroups != null) byHour[h].push(r.waitingGroups);
  }
  const result = {};
  for (const [h, vals] of Object.entries(byHour)) {
    result[h] = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  }
  return result;
}

// ─── Smart Recommendation Engine ─────────────────────────────────────────────

function calculateRecommendation() {
  const timeInput = document.getElementById('desired-time').value;
  const partySize = parseInt(document.getElementById('party-size').value);
  if (!timeInput) return;

  const [desiredHour, desiredMin] = timeInput.split(':').map(Number);
  const now = new Date();
  const desiredMs = new Date(now).setHours(desiredHour, desiredMin, 0, 0);
  const nowMs = now.getTime();

  const storeId = currentStoreId || DEMO_STORE_ID;
  const history = getStoreHistory(storeId);

  // Build hourly avg queue (from history + busyness curve as fallback)
  const hourlyAvg = buildHourlyModel(history);

  // Estimate wait time at any given hour
  function getWaitAtHour(hour) {
    const avgGroups = hourlyAvg[hour] ?? (getBusynessForHour(hour) * 12);
    const callRate = getCallRateForHour(history, hour); // groups/hour
    const turnover = TURNOVER_BY_SIZE[partySize] || 30;
    // Wait = (groups ahead) / call_rate * 60 minutes
    const rawWait = (avgGroups / callRate) * 60;
    return Math.max(5, Math.round(rawWait));
  }

  // Scan from now to desiredTime to find best take-number window
  const recommendations = [];
  const scanStepMs = 15 * 60 * 1000; // 15 min increments
  let scanMs = nowMs;

  while (scanMs < desiredMs) {
    const scanDate = new Date(scanMs);
    const scanHour = scanDate.getHours();
    const scanMin = scanDate.getMinutes();
    const waitMin = getWaitAtHour(scanHour);
    const arrivalMs = scanMs + waitMin * 60 * 1000;
    const arrivalDate = new Date(arrivalMs);

    // Score: how close is arrival to desired time? (penalize being early, much penalize being late)
    const diffMin = (arrivalMs - desiredMs) / 60000;
    let score;
    if (Math.abs(diffMin) <= 10) score = 100;
    else if (diffMin < 0) score = 100 - Math.abs(diffMin) * 1.5; // too early (eat before desired)
    else score = 100 - diffMin * 3; // too late
    score = Math.max(0, score);

    recommendations.push({
      takeNumberAt: `${pad(scanHour)}:${pad(scanMin)}`,
      takeNumberMs: scanMs,
      waitMin,
      arriveAt: `${pad(arrivalDate.getHours())}:${pad(arrivalDate.getMinutes())}`,
      arriveMs: arrivalMs,
      score,
      diffMin: Math.round(diffMin)
    });

    scanMs += scanStepMs;
  }

  if (recommendations.length === 0) {
    // Desired time already passed
    showRecResult('⚠️ 您选择的时间已过，请更新时间重试。', '', []);
    return;
  }

  // Pick best
  recommendations.sort((a, b) => b.score - a.score);
  const best = recommendations[0];

  // Also find alternatives (closest times with good scores)
  const alternatives = recommendations.filter(r => r !== best && r.score > 60).slice(0, 3);

  // Check if best is "now"
  const diffFromNowMin = Math.round((best.takeNumberMs - nowMs) / 60000);
  let headline, detail;

  if (diffFromNowMin <= 5) {
    headline = `🚨 建议现在立刻去取号！`;
  } else if (diffFromNowMin < 30) {
    headline = `⏰ 建议 ${best.takeNumberAt} 去取号`;
  } else {
    headline = `📅 建议 ${best.takeNumberAt} 去取号`;
  }

  const waitHour = getWaitAtHour(new Date(best.takeNumberMs).getHours());
  detail = `取号后预计等候 <b>${best.waitMin} 分钟</b>，估计 <b>${best.arriveAt}</b> 前后可以入座。
你想在 ${timeInput} 吃饭，取号时间 ${best.takeNumberAt} 最为合适。`;

  const timelineItems = [
    { dot: 'dot-orange', text: `${best.takeNumberAt}  前往门店取号` },
    { dot: 'dot-red', text: `等候约 ${best.waitMin} 分钟` },
    { dot: 'dot-green', text: `${best.arriveAt}  入座用餐 🍣` }
  ];

  if (alternatives.length > 0) {
    const altText = alternatives.map(a => {
      const sign = a.diffMin > 0 ? `晚约 ${a.diffMin} 分` : `早约 ${Math.abs(a.diffMin)} 分`;
      return `${a.takeNumberAt} 取号（到达时间 ${a.arriveAt}，${sign}）`;
    }).join('；');
    detail += `\n\n备选方案：${altText}`;
  }

  showRecResult(headline, detail, timelineItems);
}

function buildHourlyModel(history) {
  if (history.length < 5) {
    // Not enough data: use busyness curve * 12 groups
    const model = {};
    for (let h = 9; h <= 22; h++) {
      model[h] = Math.round(getBusynessForHour(h) * 12);
    }
    return model;
  }
  return computeHourlyAverage(history);
}

function getCallRateForHour(history, hour) {
  // Estimate how many groups are called per hour at this hour
  // Derived from consecutive snapshots: delta(calledNumber) / delta(time)
  if (history.length < 2) return BASE_CALL_RATE;

  const sameHour = history.filter(r => r.hour === hour);
  if (sameHour.length < 2) return BASE_CALL_RATE;

  // Compute rate from consecutive pairs
  let totalDelta = 0, totalTime = 0;
  for (let i = 1; i < sameHour.length; i++) {
    const prev = sameHour[i - 1];
    const curr = sameHour[i];
    const dt = (new Date(curr.timestamp) - new Date(prev.timestamp)) / 3600000; // hours
    if (dt <= 0 || dt > 1) continue;
    const dn = (curr.calledNumber ?? 0) - (prev.calledNumber ?? 0);
    if (dn > 0) { totalDelta += dn; totalTime += dt; }
  }
  if (totalTime === 0) return BASE_CALL_RATE;
  return Math.max(4, Math.round(totalDelta / totalTime));
}

function showRecResult(headline, detail, timelineItems) {
  const el = document.getElementById('rec-result');
  document.getElementById('rec-headline').innerHTML = headline;
  document.getElementById('rec-detail').innerHTML = detail.replace(/\n/g, '<br>');
  document.getElementById('rec-timeline').innerHTML = timelineItems.map(item =>
    `<div class="timeline-item">
      <span class="timeline-dot ${item.dot}"></span>
      <span>${item.text}</span>
    </div>`
  ).join('');
  el.classList.add('show');
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function setFetchLoading(loading) {
  const btn = document.getElementById('fetch-btn');
  const spinner = document.getElementById('fetch-spinner');
  const label = document.getElementById('fetch-label');
  btn.disabled = loading;
  spinner.classList.toggle('hidden', !loading);
  label.textContent = loading ? '获取中...' : '开始追踪';
}

function updateLastUpdateTime() {
  const el = document.getElementById('last-update');
  const now = new Date();
  el.textContent = `最后更新：${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function pad(n) { return String(n).padStart(2, '0'); }

function showAlert(id, cls, msg) {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement('div');
    el.id = id;
    el.className = `alert ${cls}`;
    document.querySelector('.store-form').appendChild(el);
  }
  el.innerHTML = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 8000);
}

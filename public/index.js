document.addEventListener('DOMContentLoaded', () => {
  // ========================= Toast System =========================
  const toastContainer = document.getElementById('toast-container');
  
  function showToast(message, type = 'info', duration = 4000) {
    const icons = { success: '✅', error: '❌', info: 'ℹ️', warning: '⚠️' };
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `<span class="toast-icon">${icons[type] || '📌'}</span><span>${message}</span>`;
    toast.addEventListener('click', () => removeToast(toast));
    toastContainer.appendChild(toast);
    
    setTimeout(() => removeToast(toast), duration);
  }

  function removeToast(toast) {
    if (!toast.parentNode) return;
    toast.classList.add('removing');
    setTimeout(() => toast.remove(), 300);
  }

  // ========================= Animated Counter =========================
  function animateCounter(element, target) {
    const current = parseInt(element.textContent.replace(/,/g, ''), 10) || 0;
    if (current === target) return;
    
    const duration = 600;
    const startTime = performance.now();
    
    function update(now) {
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1);
      // Ease out cubic
      const eased = 1 - Math.pow(1 - progress, 3);
      const value = Math.round(current + (target - current) * eased);
      element.textContent = value.toLocaleString();
      
      if (progress < 1) {
        requestAnimationFrame(update);
      }
    }
    
    requestAnimationFrame(update);
  }

  // ========================= Copy to Clipboard =========================
  async function copyToClipboard(text, buttonEl) {
    try {
      await navigator.clipboard.writeText(text);
      const original = buttonEl.textContent;
      buttonEl.textContent = '✓';
      showToast('Copied to clipboard!', 'success', 2000);
      setTimeout(() => { buttonEl.textContent = original; }, 1500);
    } catch {
      showToast('Failed to copy', 'error');
    }
  }

  // ========================= WebSocket =========================
  const wsStatus = document.getElementById('ws-status');
  const logsContainer = document.getElementById('logs-container');
  const autoScrollCheck = document.getElementById('auto-scroll-check');
  let ws = null;

  function connectWebSocket() {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${location.host}`);

    ws.onopen = () => {
      wsStatus.innerHTML = '<span class="ws-dot connected"></span><span>Connected</span>';
      addLogEntry('WebSocket connected', 'success');
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        
        if (data.event === 'log') {
          addLogEntry(data.message, data.type);
        } else if (data.event === 'process_start') {
          showToast(`Started: ${data.process}`, 'info');
          checkProcessStatus();
        } else if (data.event === 'process_stop') {
          showToast(`Process finished: ${data.process}`, data.code === 0 ? 'success' : 'warning');
          checkProcessStatus();
          loadStats();
        }
      } catch { /* ignore parse errors */ }
    };

    ws.onclose = () => {
      wsStatus.innerHTML = '<span class="ws-dot disconnected"></span><span>Disconnected</span>';
      addLogEntry('WebSocket disconnected. Reconnecting...', 'warning');
      setTimeout(connectWebSocket, 3000);
    };

    ws.onerror = () => {
      addLogEntry('WebSocket error', 'error');
    };
  }

  function addLogEntry(message, type = 'info') {
    const entry = document.createElement('div');
    entry.className = `log-entry ${type}`;
    const now = new Date();
    const time = now.toLocaleTimeString('en-US', { hour12: false });
    entry.innerHTML = `<span class="log-time">${time}</span><span class="log-msg">${escapeHtml(message)}</span>`;
    logsContainer.appendChild(entry);
    
    // Keep max 500 entries
    while (logsContainer.children.length > 500) {
      logsContainer.removeChild(logsContainer.firstChild);
    }
    
    if (autoScrollCheck.checked) {
      logsContainer.scrollTop = logsContainer.scrollHeight;
    }
  }

  document.getElementById('clear-logs-btn').addEventListener('click', () => {
    logsContainer.innerHTML = '';
    addLogEntry('Logs cleared', 'info');
  });

  connectWebSocket();

  // ========================= Tabs Navigation =========================
  const navButtons = document.querySelectorAll('.nav-btn');
  const panels = document.querySelectorAll('.tab-panel');
  const pageTitle = document.getElementById('page-title');
  const pageSubtitle = document.getElementById('page-subtitle');

  const tabMeta = {
    overview: { title: 'Overview', subtitle: 'Real-time statistics and provider breakdown' },
    candidates: { title: 'Candidates', subtitle: 'Potential API keys discovered from GitHub' },
    validated: { title: 'Valid Keys', subtitle: 'Verified active API keys' },
    invalidated: { title: 'Invalid Keys', subtitle: 'Inactive, expired, or rate-limited keys' },
    logs: { title: 'Live Logs', subtitle: 'Real-time activity feed via WebSocket' },
    controls: { title: 'Control Panel', subtitle: 'Launch scans and manage background processes' }
  };

  navButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      switchTab(tab);
    });
  });

  function switchTab(tab) {
    navButtons.forEach(b => b.classList.remove('active'));
    panels.forEach(p => p.classList.remove('active'));

    const activeBtn = document.querySelector(`.nav-btn[data-tab="${tab}"]`);
    if (activeBtn) activeBtn.classList.add('active');
    
    const targetPanel = document.getElementById(`panel-${tab}`);
    if (targetPanel) targetPanel.classList.add('active');

    const meta = tabMeta[tab] || {};
    pageTitle.textContent = meta.title || tab;
    pageSubtitle.textContent = meta.subtitle || '';

    // Close mobile sidebar
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebar-overlay').classList.remove('active');

    // Load data
    if (tab === 'overview') loadStats();
    else if (tab === 'candidates') loadCandidates();
    else if (tab === 'validated') loadValidated();
    else if (tab === 'invalidated') loadInvalidated();
  }

  // Mobile sidebar
  document.getElementById('hamburger-btn').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
    document.getElementById('sidebar-overlay').classList.toggle('active');
  });

  document.getElementById('sidebar-overlay').addEventListener('click', () => {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebar-overlay').classList.remove('active');
  });

  // ========================= Process Status =========================
  const statusDot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const stopBtn = document.getElementById('stop-btn');

  async function checkProcessStatus() {
    try {
      const res = await fetch('/api/action/status');
      const data = await res.json();
      if (data.success) {
        if (data.running) {
          statusDot.className = 'pulse-dot running';
          statusText.textContent = `Running ${data.process}`;
          stopBtn.style.display = 'inline-block';
          disableActionButtons(true);
        } else {
          statusDot.className = 'pulse-dot idle';
          statusText.textContent = 'System Idle';
          stopBtn.style.display = 'none';
          disableActionButtons(false);
        }
      }
    } catch { /* silently fail */ }
  }

  function disableActionButtons(disabled) {
    const btns = ['run-search-btn', 'run-validate-btn'];
    btns.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.disabled = disabled;
    });
  }

  stopBtn.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/action/stop', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast(data.message, 'success');
        checkProcessStatus();
      } else {
        showToast('Error: ' + data.error, 'error');
      }
    } catch (err) {
      showToast('Failed to stop process', 'error');
    }
  });

  setInterval(checkProcessStatus, 5000);
  checkProcessStatus();

  // ========================= Chart.js Setup =========================
  let statusChart = null;

  function initOrUpdateChart(statusData) {
    const canvas = document.getElementById('status-chart');
    const chartEmpty = document.getElementById('chart-empty');

    if (!statusData || statusData.length === 0) {
      chartEmpty.style.display = 'block';
      if (statusChart) { statusChart.destroy(); statusChart = null; }
      return;
    }

    chartEmpty.style.display = 'none';

    const labels = statusData.map(d => d.status);
    const values = statusData.map(d => d.count);
    
    const colorMap = {
      'VALID': '#10b981',
      'QUOTA_OK': '#3b82f6',
      'INVALID': '#ef4444',
      'RATE_LIMIT': '#f59e0b',
      'TIMEOUT': '#f97316',
      'ERROR': '#dc2626',
      'UNKNOWN': '#6b7280'
    };

    const colors = labels.map(l => colorMap[l] || '#6b7280');

    if (statusChart) {
      statusChart.data.labels = labels;
      statusChart.data.datasets[0].data = values;
      statusChart.data.datasets[0].backgroundColor = colors;
      statusChart.update('none');
    } else {
      statusChart = new Chart(canvas, {
        type: 'doughnut',
        data: {
          labels,
          datasets: [{
            data: values,
            backgroundColor: colors,
            borderWidth: 0,
            hoverOffset: 6
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '65%',
          plugins: {
            legend: {
              position: 'bottom',
              labels: {
                color: '#94a3b8',
                padding: 12,
                font: { family: 'Inter', size: 11, weight: 600 },
                usePointStyle: true,
                pointStyleWidth: 8
              }
            }
          }
        }
      });
    }
  }

  // ========================= Stats / Overview =========================
  async function loadStats() {
    try {
      const res = await fetch('/api/stats');
      const data = await res.json();

      if (data.success) {
        animateCounter(document.getElementById('stat-candidates-count'), data.data.candidates);
        animateCounter(document.getElementById('stat-valid-count'), data.data.valid);
        animateCounter(document.getElementById('stat-invalid-count'), data.data.invalid || 0);

        // Chart
        initOrUpdateChart(data.data.statusDistribution);

        // Provider breakdown
        const container = document.getElementById('provider-breakdown-container');
        container.innerHTML = '';

        if (!data.data.breakdown || data.data.breakdown.length === 0) {
          container.innerHTML = '<div class="no-data">No valid keys registered yet.</div>';
          return;
        }

        data.data.breakdown.forEach(item => {
          const div = document.createElement('div');
          div.className = 'provider-item';
          div.innerHTML = `
            <div class="provider-left">
              <span class="provider-emoji">${item.icon || '🔑'}</span>
              <span class="provider-name">${escapeHtml(item.provider)}</span>
            </div>
            <span class="provider-count-badge" style="background:${item.color}15;color:${item.color}">${item.count}</span>
          `;
          container.appendChild(div);
        });
      }
    } catch (err) {
      showToast('Failed to load stats', 'error');
    }
  }

  // ========================= Candidates =========================
  let candidatesSearch = '';
  let candidatesPage = 1;
  const searchCandidatesInput = document.getElementById('search-candidates');
  const candidatesTbody = document.getElementById('candidates-tbody');
  const prevPageBtn = document.getElementById('prev-page-btn');
  const nextPageBtn = document.getElementById('next-page-btn');
  const pageInfo = document.getElementById('page-info');

  async function loadCandidates() {
    candidatesTbody.innerHTML = '<tr><td colspan="4" class="no-data"><div class="skeleton-row"></div></td></tr>'.repeat(3);
    
    try {
      const url = `/api/candidates?search=${encodeURIComponent(candidatesSearch)}&page=${candidatesPage}&limit=20`;
      const res = await fetch(url);
      const data = await res.json();

      if (data.success) {
        candidatesTbody.innerHTML = '';
        const items = data.data.items;

        if (items.length === 0) {
          candidatesTbody.innerHTML = '<tr><td colspan="4" class="no-data">No candidates found.</td></tr>';
          prevPageBtn.disabled = true;
          nextPageBtn.disabled = true;
          pageInfo.textContent = 'Page 1 of 1';
          return;
        }

        items.forEach(item => {
          const tr = document.createElement('tr');
          tr.innerHTML = `
            <td><span class="code-inline">${escapeHtml(item.search_query)}</span></td>
            <td><a href="https://github.com/${escapeHtml(item.repository)}" target="_blank" rel="noopener" style="color:var(--accent-hover);text-decoration:none">${escapeHtml(item.repository)}</a></td>
            <td><span class="code-inline">${escapeHtml(item.file_path)}</span></td>
            <td><span class="code-inline">${escapeHtml(item.matched_line || '-')}</span></td>
          `;
          candidatesTbody.appendChild(tr);
        });

        const pagination = data.data.pagination;
        prevPageBtn.disabled = pagination.page <= 1;
        nextPageBtn.disabled = pagination.page >= pagination.pages;
        pageInfo.textContent = `Page ${pagination.page} of ${pagination.pages || 1}`;
      }
    } catch (err) {
      showToast('Failed to load candidates', 'error');
    }
  }

  let candSearchTimeout;
  searchCandidatesInput.addEventListener('input', () => {
    clearTimeout(candSearchTimeout);
    candSearchTimeout = setTimeout(() => {
      candidatesSearch = searchCandidatesInput.value;
      candidatesPage = 1;
      loadCandidates();
    }, 400);
  });

  prevPageBtn.addEventListener('click', () => { if (candidatesPage > 1) { candidatesPage--; loadCandidates(); } });
  nextPageBtn.addEventListener('click', () => { candidatesPage++; loadCandidates(); });

  // ========================= Validated Keys =========================
  let validatedSearch = '';
  const searchValidatedInput = document.getElementById('search-validated');
  const validatedTbody = document.getElementById('validated-tbody');

  async function loadValidated() {
    validatedTbody.innerHTML = '<tr><td colspan="5" class="no-data"><div class="skeleton-row"></div></td></tr>'.repeat(3);

    try {
      const url = `/api/validated?search=${encodeURIComponent(validatedSearch)}`;
      const res = await fetch(url);
      const data = await res.json();

      if (data.success) {
        validatedTbody.innerHTML = '';
        const items = data.data;

        if (items.length === 0) {
          validatedTbody.innerHTML = '<tr><td colspan="5" class="no-data">No valid keys found.</td></tr>';
          return;
        }

        items.forEach(item => {
          const tr = document.createElement('tr');
          const dateStr = item.validated_at ? new Date(item.validated_at).toLocaleString() : '-';
          tr.innerHTML = `
            <td><strong>${escapeHtml(item.provider.toUpperCase())}</strong></td>
            <td><span class="code-inline" title="${escapeHtml(item.api_key)}">${escapeHtml(item.api_key)}</span></td>
            <td><span class="status-badge status-${item.status.toLowerCase()}">${escapeHtml(item.status)}</span></td>
            <td>${escapeHtml(dateStr)}</td>
            <td>
              <div class="actions-cell">
                <button class="btn-row btn-copy" data-key="${escapeHtml(item.api_key)}">📋</button>
                <button class="btn-row btn-revalidate" data-id="${item.id}">🔄</button>
                <button class="btn-row btn-delete" data-id="${item.id}">🗑️</button>
              </div>
            </td>
          `;

          tr.querySelector('.btn-copy').addEventListener('click', (e) => {
            copyToClipboard(item.api_key, e.currentTarget);
          });

          tr.querySelector('.btn-revalidate').addEventListener('click', async (e) => {
            await handleSingleRevalidate(item.id, e.currentTarget, 'validated');
          });

          tr.querySelector('.btn-delete').addEventListener('click', async (e) => {
            await handleDelete(item.id, e.currentTarget, 'validated');
          });

          validatedTbody.appendChild(tr);
        });
      }
    } catch (err) {
      showToast('Failed to load valid keys', 'error');
    }
  }

  let valSearchTimeout;
  searchValidatedInput.addEventListener('input', () => {
    clearTimeout(valSearchTimeout);
    valSearchTimeout = setTimeout(() => {
      validatedSearch = searchValidatedInput.value;
      loadValidated();
    }, 400);
  });

  // ========================= Invalidated Keys =========================
  let invalidatedSearch = '';
  const searchInvalidatedInput = document.getElementById('search-invalidated');
  const invalidatedTbody = document.getElementById('invalidated-tbody');

  async function loadInvalidated() {
    invalidatedTbody.innerHTML = '<tr><td colspan="5" class="no-data"><div class="skeleton-row"></div></td></tr>'.repeat(3);

    try {
      const url = `/api/invalidated?search=${encodeURIComponent(invalidatedSearch)}`;
      const res = await fetch(url);
      const data = await res.json();

      if (data.success) {
        invalidatedTbody.innerHTML = '';
        const items = data.data;

        if (items.length === 0) {
          invalidatedTbody.innerHTML = '<tr><td colspan="5" class="no-data">No invalid keys found.</td></tr>';
          return;
        }

        items.forEach(item => {
          const tr = document.createElement('tr');
          const dateStr = item.validated_at ? new Date(item.validated_at).toLocaleString() : '-';
          tr.innerHTML = `
            <td><strong>${escapeHtml(item.provider.toUpperCase())}</strong></td>
            <td><span class="code-inline" title="${escapeHtml(item.api_key)}">${escapeHtml(item.api_key)}</span></td>
            <td><span class="status-badge status-${item.status.toLowerCase()}">${escapeHtml(item.status)}</span></td>
            <td>${escapeHtml(dateStr)}</td>
            <td>
              <div class="actions-cell">
                <button class="btn-row btn-copy" data-key="${escapeHtml(item.api_key)}">📋</button>
                <button class="btn-row btn-revalidate" data-id="${item.id}">🔄</button>
                <button class="btn-row btn-delete" data-id="${item.id}">🗑️</button>
              </div>
            </td>
          `;

          tr.querySelector('.btn-copy').addEventListener('click', (e) => {
            copyToClipboard(item.api_key, e.currentTarget);
          });

          tr.querySelector('.btn-revalidate').addEventListener('click', async (e) => {
            await handleSingleRevalidate(item.id, e.currentTarget, 'invalidated');
          });

          tr.querySelector('.btn-delete').addEventListener('click', async (e) => {
            await handleDelete(item.id, e.currentTarget, 'invalidated');
          });

          invalidatedTbody.appendChild(tr);
        });
      }
    } catch (err) {
      showToast('Failed to load invalid keys', 'error');
    }
  }

  let invSearchTimeout;
  searchInvalidatedInput.addEventListener('input', () => {
    clearTimeout(invSearchTimeout);
    invSearchTimeout = setTimeout(() => {
      invalidatedSearch = searchInvalidatedInput.value;
      loadInvalidated();
    }, 400);
  });

  // ========================= Revalidate / Delete Handlers =========================
  async function handleSingleRevalidate(id, buttonEl, activeTab) {
    const original = buttonEl.textContent;
    buttonEl.textContent = '⏳';
    buttonEl.disabled = true;

    try {
      const res = await fetch('/api/revalidate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id })
      });
      const data = await res.json();
      if (data.success) {
        showToast(`Key revalidated: ${data.data.status}`, data.data.status === 'VALID' ? 'success' : 'warning');
        loadStats();
        if (activeTab === 'validated') loadValidated();
        else if (activeTab === 'invalidated') loadInvalidated();
      } else {
        showToast('Revalidation failed: ' + (data.error || 'Unknown error'), 'error');
        buttonEl.textContent = original;
        buttonEl.disabled = false;
      }
    } catch {
      showToast('Revalidation error', 'error');
      buttonEl.textContent = original;
      buttonEl.disabled = false;
    }
  }

  async function handleDelete(id, buttonEl, activeTab) {
    if (!confirm('Delete this key permanently?')) return;
    
    buttonEl.textContent = '⏳';
    buttonEl.disabled = true;

    try {
      const res = await fetch(`/api/keys/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        showToast('Key deleted successfully', 'success');
        loadStats();
        if (activeTab === 'validated') loadValidated();
        else if (activeTab === 'invalidated') loadInvalidated();
      } else {
        showToast('Delete failed: ' + (data.error || 'Unknown error'), 'error');
        buttonEl.textContent = '🗑️';
        buttonEl.disabled = false;
      }
    } catch {
      showToast('Delete error', 'error');
      buttonEl.textContent = '🗑️';
      buttonEl.disabled = false;
    }
  }

  // ========================= Bulk Revalidation =========================
  async function handleBulkRevalidate(type, buttonEl, refreshFn) {
    const original = buttonEl.textContent;
    buttonEl.textContent = '⏳ Processing...';
    buttonEl.disabled = true;

    try {
      const res = await fetch('/api/revalidate-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type })
      });
      const data = await res.json();
      if (data.success) {
        showToast(data.message, 'success');
        loadStats();
        refreshFn();
      } else {
        showToast('Bulk validation failed: ' + (data.error || 'Unknown'), 'error');
      }
    } catch {
      showToast('Bulk revalidation error', 'error');
    } finally {
      buttonEl.textContent = original;
      buttonEl.disabled = false;
    }
  }

  document.getElementById('revalidate-all-valid-btn').addEventListener('click', function() {
    handleBulkRevalidate('valid', this, loadValidated);
  });

  document.getElementById('revalidate-all-invalid-btn').addEventListener('click', function() {
    handleBulkRevalidate('invalid', this, loadInvalidated);
  });

  // ========================= Control Panel Actions =========================
  document.getElementById('run-search-btn').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/action/search', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast('🚀 GitHub Crawler started!', 'success');
        checkProcessStatus();
      } else {
        showToast('Error: ' + data.error, 'error');
      }
    } catch {
      showToast('Failed to start crawler', 'error');
    }
  });

  document.getElementById('run-validate-btn').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/action/validate', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast('🔬 Key Verification started!', 'success');
        checkProcessStatus();
      } else {
        showToast('Error: ' + data.error, 'error');
      }
    } catch {
      showToast('Failed to start verification', 'error');
    }
  });

  // ========================= Export =========================
  function downloadFile(url) {
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast('Export download started', 'success', 2000);
  }

  document.getElementById('export-candidates-csv').addEventListener('click', () => downloadFile('/api/export/candidates?format=csv'));
  document.getElementById('export-candidates-json').addEventListener('click', () => downloadFile('/api/export/candidates?format=json'));
  document.getElementById('export-valid-csv').addEventListener('click', () => downloadFile('/api/export/validated?format=csv'));
  document.getElementById('export-valid-json').addEventListener('click', () => downloadFile('/api/export/validated?format=json'));

  // ========================= Keyboard Shortcuts =========================
  document.addEventListener('keydown', (e) => {
    // Don't trigger in inputs
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    const tabKeys = { '1': 'overview', '2': 'candidates', '3': 'validated', '4': 'invalidated', '5': 'logs', '6': 'controls' };

    if (tabKeys[e.key]) {
      e.preventDefault();
      switchTab(tabKeys[e.key]);
    } else if (e.key.toLowerCase() === 'r') {
      e.preventDefault();
      loadStats();
      showToast('Data refreshed', 'info', 1500);
    }
  });

  // ========================= Utility =========================
  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // ========================= Initial Load =========================
  loadStats();
});

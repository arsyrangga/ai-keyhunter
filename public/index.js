document.addEventListener('DOMContentLoaded', () => {
  // Tabs Navigation
  const navButtons = document.querySelectorAll('.nav-btn');
  const panels = document.querySelectorAll('.tab-panel');
  const pageTitle = document.getElementById('page-title');

  navButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;

      navButtons.forEach(b => b.classList.remove('active'));
      panels.forEach(p => p.classList.remove('active'));

      btn.classList.add('active');
      const targetPanel = document.getElementById(`panel-${tab}`);
      if (targetPanel) targetPanel.classList.add('active');

      // Update Top Title
      pageTitle.textContent = btn.textContent.trim().replace(/^[^\w]+/, '');

      // Trigger loads based on active tab
      if (tab === 'overview') {
        loadStats();
      } else if (tab === 'candidates') {
        loadCandidates();
      } else if (tab === 'validated') {
        loadValidated();
      } else if (tab === 'invalidated') {
        loadInvalidated();
      }
    });
  });

  // State / Process indicators polling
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
    } catch (err) {
      console.error('Failed to query status:', err);
    }
  }

  function disableActionButtons(disabled) {
    document.getElementById('run-search-btn').disabled = disabled;
    document.getElementById('run-validate-btn').disabled = disabled;
  }

  stopBtn.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/action/stop', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        alert(data.message);
        checkProcessStatus();
      } else {
        alert('Error: ' + data.error);
      }
    } catch (err) {
      console.error('Failed to stop process:', err);
    }
  });

  // Poll status every 4 seconds
  setInterval(checkProcessStatus, 4000);
  checkProcessStatus();

  // OVERVIEW DATA
  const statCandidatesCount = document.getElementById('stat-candidates-count');
  const statValidCount = document.getElementById('stat-valid-count');
  const statInvalidCount = document.getElementById('stat-invalid-count');
  const providerBreakdownContainer = document.getElementById('provider-breakdown-container');

  async function loadStats() {
    try {
      const res = await fetch('/api/stats');
      const data = await res.json();

      if (data.success) {
        statCandidatesCount.textContent = data.data.candidates;
        statValidCount.textContent = data.data.valid;
        statInvalidCount.textContent = data.data.invalid || 0;

        providerBreakdownContainer.innerHTML = '';
        if (data.data.breakdown.length === 0) {
          providerBreakdownContainer.innerHTML = '<div class="no-data">No valid keys registered yet.</div>';
          return;
        }

        data.data.breakdown.forEach(item => {
          const card = document.createElement('div');
          card.className = 'provider-card';
          card.innerHTML = `
            <span class="provider-name">${item.provider}</span>
            <span class="provider-count">${item.count}</span>
          `;
          providerBreakdownContainer.appendChild(card);
        });
      }
    } catch (err) {
      console.error('Failed to load stats:', err);
    }
  }

  // CANDIDATES DATA & PAGINATION
  let candidatesSearch = '';
  let candidatesPage = 1;
  const searchCandidatesInput = document.getElementById('search-candidates');
  const candidatesTbody = document.getElementById('candidates-tbody');
  const prevPageBtn = document.getElementById('prev-page-btn');
  const nextPageBtn = document.getElementById('next-page-btn');
  const pageInfo = document.getElementById('page-info');

  async function loadCandidates() {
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
            <td>${escapeHtml(item.repository)}</td>
            <td>${escapeHtml(item.file_path)}</td>
            <td><span class="code-inline">${escapeHtml(item.matched_line || '-')}</span></td>
          `;
          candidatesTbody.appendChild(tr);
        });

        // Set Pagination UI
        const pagination = data.data.pagination;
        prevPageBtn.disabled = pagination.page <= 1;
        nextPageBtn.disabled = pagination.page >= pagination.pages;
        pageInfo.textContent = `Page ${pagination.page} of ${pagination.pages || 1}`;
      }
    } catch (err) {
      console.error('Failed to load candidates:', err);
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

  prevPageBtn.addEventListener('click', () => {
    if (candidatesPage > 1) {
      candidatesPage--;
      loadCandidates();
    }
  });

  nextPageBtn.addEventListener('click', () => {
    candidatesPage++;
    loadCandidates();
  });


  // SINGLE REVALIDATION HELPER
  async function handleSingleRevalidate(id, buttonEl, activeTab) {
    const originalText = buttonEl.textContent;
    buttonEl.textContent = 'Verifying...';
    buttonEl.disabled = true;
    buttonEl.style.opacity = '0.6';

    try {
      const res = await fetch('/api/revalidate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id })
      });
      const data = await res.json();
      if (data.success) {
        loadStats();
        if (activeTab === 'validated') {
          loadValidated();
        } else if (activeTab === 'invalidated') {
          loadInvalidated();
        }
      } else {
        alert('Validation failed: ' + (data.error || 'Unknown error'));
        buttonEl.textContent = originalText;
        buttonEl.disabled = false;
        buttonEl.style.opacity = '1';
      }
    } catch (err) {
      console.error('Failed to revalidate key:', err);
      alert('Error during revalidation');
      buttonEl.textContent = originalText;
      buttonEl.disabled = false;
      buttonEl.style.opacity = '1';
    }
  }

  // VALIDATED DATA
  let validatedSearch = '';
  const searchValidatedInput = document.getElementById('search-validated');
  const validatedTbody = document.getElementById('validated-tbody');

  async function loadValidated() {
    try {
      const url = `/api/validated?search=${encodeURIComponent(validatedSearch)}`;
      const res = await fetch(url);
      const data = await res.json();

      if (data.success) {
        validatedTbody.innerHTML = '';
        const items = data.data;

        if (items.length === 0) {
          validatedTbody.innerHTML = '<tr><td colspan="5" class="no-data">No validated keys found.</td></tr>';
          return;
        }

        items.forEach(item => {
          const tr = document.createElement('tr');
          const dateStr = item.validated_at ? new Date(item.validated_at).toLocaleString() : '-';
          tr.innerHTML = `
            <td><strong>${escapeHtml(item.provider.toUpperCase())}</strong></td>
            <td><span class="code-inline">${escapeHtml(item.api_key)}</span></td>
            <td><span class="provider-count status-badge-${item.status.toLowerCase()}">${escapeHtml(item.status)}</span></td>
            <td>${escapeHtml(dateStr)}</td>
            <td>
              <button class="revalidate-btn action-btn-row" data-id="${item.id}">Revalidate</button>
            </td>
          `;
          tr.querySelector('.revalidate-btn').addEventListener('click', async (e) => {
            await handleSingleRevalidate(item.id, e.target, 'validated');
          });
          validatedTbody.appendChild(tr);
        });
      }
    } catch (err) {
      console.error('Failed to load validated keys:', err);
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

  // INVALIDATED DATA
  let invalidatedSearch = '';
  const searchInvalidatedInput = document.getElementById('search-invalidated');
  const invalidatedTbody = document.getElementById('invalidated-tbody');

  async function loadInvalidated() {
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
            <td><span class="code-inline">${escapeHtml(item.api_key)}</span></td>
            <td><span class="provider-count status-badge-${item.status.toLowerCase()}">${escapeHtml(item.status)}</span></td>
            <td>${escapeHtml(dateStr)}</td>
            <td>
              <button class="revalidate-btn action-btn-row" data-id="${item.id}">Revalidate</button>
            </td>
          `;
          tr.querySelector('.revalidate-btn').addEventListener('click', async (e) => {
            await handleSingleRevalidate(item.id, e.target, 'invalidated');
          });
          invalidatedTbody.appendChild(tr);
        });
      }
    } catch (err) {
      console.error('Failed to load invalidated keys:', err);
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


  // CONTROLS INTERFACES
  const runSearchBtn = document.getElementById('run-search-btn');
  const runValidateBtn = document.getElementById('run-validate-btn');

  runSearchBtn.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/action/search', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        alert('GitHub Crawler started successfully in the background!');
        checkProcessStatus();
      } else {
        alert('Error: ' + data.error);
      }
    } catch (err) {
      console.error('Failed to start crawler:', err);
    }
  });

  runValidateBtn.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/action/validate', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        alert('Key Verification started successfully in the background!');
        checkProcessStatus();
      } else {
        alert('Error: ' + data.error);
      }
    } catch (err) {
      console.error('Failed to start verification:', err);
    }
  });

  // Bulk Revalidation Buttons
  const revalidateAllValidBtn = document.getElementById('revalidate-all-valid-btn');
  const revalidateAllInvalidBtn = document.getElementById('revalidate-all-invalid-btn');

  async function handleBulkRevalidate(type, buttonEl, refreshFn) {
    const originalText = buttonEl.textContent;
    buttonEl.textContent = 'Revalidating All...';
    buttonEl.disabled = true;
    buttonEl.style.opacity = '0.6';

    try {
      const res = await fetch('/api/revalidate-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type })
      });
      const data = await res.json();
      if (data.success) {
        alert(data.message);
        loadStats();
        refreshFn();
      } else {
        alert('Bulk validation failed: ' + (data.error || 'Unknown error'));
      }
    } catch (err) {
      console.error('Failed bulk revalidation:', err);
      alert('Error during bulk revalidation');
    } finally {
      buttonEl.textContent = originalText;
      buttonEl.disabled = false;
      buttonEl.style.opacity = '1';
    }
  }

  revalidateAllValidBtn.addEventListener('click', () => {
    handleBulkRevalidate('valid', revalidateAllValidBtn, loadValidated);
  });

  revalidateAllInvalidBtn.addEventListener('click', () => {
    handleBulkRevalidate('invalid', revalidateAllInvalidBtn, loadInvalidated);
  });


  // Utility escape HTML
  function escapeHtml(str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // Load first screen data
  loadStats();
});

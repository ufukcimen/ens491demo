const form = document.getElementById('add-form');
const errorBox = document.getElementById('form-error');
const balanceEl = document.getElementById('balance');
const listEl = document.getElementById('transactions');

const fmt = (n) => Number(n).toFixed(2) + ' TL';

function renderList(items) {
  listEl.replaceChildren();
  for (const t of items) {
    const tr = document.createElement('tr');
    for (const v of [t.date, t.type, t.category, Number(t.amount).toFixed(2), t.note || '']) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.appendChild(td);
    }
    listEl.appendChild(tr);
  }
}

async function reload() {
  const [txRes, balRes] = await Promise.all([fetch('/api/transactions'), fetch('/api/balance')]);
  renderList(await txRes.json());
  balanceEl.textContent = fmt((await balRes.json()).balance);
}

const monthEl = document.getElementById('report-month');
const reportErrorEl = document.getElementById('report-error');
const reportCatsEl = document.getElementById('report-categories');

function currentMonth() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

function renderReport(r) {
  document.getElementById('report-income').textContent = fmt(r.income);
  document.getElementById('report-expense').textContent = fmt(r.expense);
  document.getElementById('report-balance').textContent = fmt(r.balance);
  reportCatsEl.replaceChildren();
  for (const [cat, total] of Object.entries(r.categories || {})) {
    const tr = document.createElement('tr');
    for (const v of [cat, Number(total).toFixed(2)]) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.appendChild(td);
    }
    reportCatsEl.appendChild(tr);
  }
}

async function loadReport() {
  const month = monthEl.value;
  if (!month) return;
  try {
    const res = await fetch('/api/reports/monthly?month=' + encodeURIComponent(month));
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      reportErrorEl.textContent = '';
      renderReport(data);
    } else {
      reportErrorEl.textContent = data.error || 'Request failed';
    }
  } catch {
    reportErrorEl.textContent = 'Network error';
  }
}

monthEl.value = currentMonth();
monthEl.addEventListener('change', loadReport);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const body = {
    type: form.elements.type.value,
    amount: Number(form.elements.amount.value),
    category: form.elements.category.value,
    date: form.elements.date.value,
  };
  const note = form.elements.note.value;
  if (note) body.note = note;
  try {
    const res = await fetch('/api/transactions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 201) {
      errorBox.textContent = '';
      form.reset();
      await reload();
      await loadReport();
    } else {
      const data = await res.json().catch(() => ({}));
      errorBox.textContent = data.error || 'Request failed';
    }
  } catch {
    errorBox.textContent = 'Network error';
  }
});

reload();
loadReport();

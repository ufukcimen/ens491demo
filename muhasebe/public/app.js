const $ = (id) => document.getElementById(id);
const fmt = (n) => `${Number(n).toFixed(2)} TL`;

function cell(tr, text, cls) {
  const td = document.createElement('td');
  td.textContent = text;
  if (cls) td.className = cls;
  tr.appendChild(td);
}

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return res.json();
}

async function loadTransactions() {
  const list = await getJson('/api/transactions');
  const body = $('transactions').querySelector('tbody');
  body.replaceChildren();
  for (const t of list) {
    const tr = document.createElement('tr');
    cell(tr, t.date);
    cell(tr, t.type);
    cell(tr, t.category);
    cell(tr, fmt(t.amount), 'num');
    cell(tr, t.note ?? '');
    body.appendChild(tr);
  }
}

async function loadBalance() {
  const { balance } = await getJson('/api/balance');
  $('balance-value').textContent = fmt(balance);
}

async function loadReport() {
  const month = $('report-month').value;
  if (!month) return;
  const r = await getJson(`/api/reports/monthly?month=${encodeURIComponent(month)}`);
  $('report-income').textContent = fmt(r.income);
  $('report-expense').textContent = fmt(r.expense);
  $('report-balance').textContent = fmt(r.balance);
  const body = $('report-categories').querySelector('tbody');
  body.replaceChildren();
  for (const [cat, total] of Object.entries(r.categories)) {
    const tr = document.createElement('tr');
    cell(tr, cat);
    cell(tr, fmt(total), 'num');
    body.appendChild(tr);
  }
}

const reloadAll = () => Promise.all([loadTransactions(), loadBalance(), loadReport()]);

$('transaction-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    type: $('type').value,
    amount: Number($('amount').value),
    category: $('category').value,
    date: $('date').value,
    note: $('note').value,
  };
  try {
    const res = await fetch('/api/transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 400) {
      const data = await res.json().catch(() => ({}));
      $('form-error').textContent = data.error ?? 'Invalid transaction';
      return;
    }
    if (!res.ok) {
      $('form-error').textContent = `Request failed: ${res.status}`;
      return;
    }
    $('form-error').textContent = '';
    $('amount').value = '';
    $('category').value = '';
    $('note').value = '';
    await reloadAll();
  } catch (err) {
    $('form-error').textContent = String(err.message ?? err);
  }
});

$('report-month').addEventListener('change', () => loadReport().catch(() => {}));

const today = new Date();
const pad = (n) => String(n).padStart(2, '0');
const month = `${today.getFullYear()}-${pad(today.getMonth() + 1)}`;
$('date').value = `${month}-${pad(today.getDate())}`;
$('report-month').value = month;
reloadAll().catch(() => {});

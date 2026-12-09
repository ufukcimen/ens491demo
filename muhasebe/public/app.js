const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toFixed(2) + ' TL';

function pad(n) {
  return String(n).padStart(2, '0');
}
const now = new Date();
$('date').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
$('report-month').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;

function cell(tr, text, cls) {
  const td = document.createElement('td');
  td.textContent = text;
  if (cls) td.className = cls;
  tr.appendChild(td);
}

async function getJson(url) {
  const res = await fetch(url);
  return res.json();
}

async function loadTransactions() {
  const list = await getJson('/api/transactions');
  const tbody = $('transactions').querySelector('tbody');
  tbody.replaceChildren();
  for (const t of [...list].reverse()) {
    const tr = document.createElement('tr');
    cell(tr, t.date);
    cell(tr, t.type, t.type);
    cell(tr, t.category);
    cell(tr, fmt(t.amount), 'num');
    cell(tr, t.note || '');
    tbody.appendChild(tr);
  }
}

async function loadBalance() {
  const data = await getJson('/api/balance');
  $('balance-value').textContent = fmt(data.balance);
}

async function loadReport() {
  const month = $('report-month').value;
  if (!month) return;
  const res = await fetch('/api/reports/monthly?month=' + encodeURIComponent(month));
  if (!res.ok) return;
  const r = await res.json();
  $('report-income').textContent = fmt(r.income);
  $('report-expense').textContent = fmt(r.expense);
  $('report-balance').textContent = fmt(r.balance);
  const tbody = $('report-categories').querySelector('tbody');
  tbody.replaceChildren();
  for (const [cat, total] of Object.entries(r.categories)) {
    const tr = document.createElement('tr');
    cell(tr, cat);
    cell(tr, fmt(total), 'num');
    tbody.appendChild(tr);
  }
}

const reloadAll = () => Promise.all([loadTransactions(), loadBalance(), loadReport()]);

$('transaction-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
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
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let msg = 'request failed (' + res.status + ')';
      try {
        msg = (await res.json()).error || msg;
      } catch (err) {
        // keep the generic message
      }
      $('form-error').textContent = msg;
      return;
    }
    $('form-error').textContent = '';
    $('amount').value = '';
    $('category').value = '';
    $('note').value = '';
    await reloadAll();
  } catch (err) {
    $('form-error').textContent = 'could not reach the server';
  }
});

$('report-month').addEventListener('change', loadReport);
reloadAll();

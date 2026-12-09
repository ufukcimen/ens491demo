const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toFixed(2) + ' TL';
const pad = (n) => String(n).padStart(2, '0');

const now = new Date();
const thisMonth = now.getFullYear() + '-' + pad(now.getMonth() + 1);
$('date').value = thisMonth + '-' + pad(now.getDate());
$('report-month').value = thisMonth;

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
  const body = $('transactions').querySelector('tbody');
  body.replaceChildren();
  for (const tx of list) {
    const tr = document.createElement('tr');
    cell(tr, tx.date);
    cell(tr, tx.type);
    cell(tr, tx.category);
    cell(tr, fmt(tx.amount), 'num');
    cell(tr, tx.note ?? '');
    body.appendChild(tr);
  }
}

async function loadBalance() {
  const data = await getJson('/api/balance');
  $('balance').textContent = fmt(data.balance);
}

async function loadReport() {
  const month = $('report-month').value;
  if (!month) return;
  const res = await fetch('/api/reports/monthly?month=' + encodeURIComponent(month));
  const report = await res.json();
  if (!res.ok) return;
  $('report-income').textContent = fmt(report.income);
  $('report-expense').textContent = fmt(report.expense);
  $('report-balance').textContent = fmt(report.balance);
  const body = $('report-categories').querySelector('tbody');
  body.replaceChildren();
  for (const [name, total] of Object.entries(report.categories)) {
    const tr = document.createElement('tr');
    cell(tr, name);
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
  let res;
  try {
    res = await fetch('/api/transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    $('form-error').textContent = 'Could not reach the server';
    return;
  }
  if (res.status === 400) {
    const data = await res.json();
    $('form-error').textContent = data.error;
    return;
  }
  if (!res.ok) {
    $('form-error').textContent = 'Unexpected error (' + res.status + ')';
    return;
  }
  $('form-error').textContent = '';
  $('amount').value = '';
  $('category').value = '';
  $('note').value = '';
  await reloadAll();
});

$('report-month').addEventListener('change', loadReport);

reloadAll();

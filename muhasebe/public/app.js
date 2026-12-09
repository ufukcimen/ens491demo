const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toFixed(2) + ' TL';
const pad = (n) => String(n).padStart(2, '0');

const now = new Date();
$('date').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
$('report-month').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;

function cell(tr, text, cls) {
  const td = document.createElement('td');
  td.textContent = text;
  if (cls) td.className = cls;
  tr.appendChild(td);
}

async function loadTransactions() {
  const res = await fetch('/api/transactions');
  const list = await res.json();
  const body = $('transactions').querySelector('tbody');
  body.replaceChildren();
  for (const t of list) {
    const tr = document.createElement('tr');
    cell(tr, t.date);
    cell(tr, t.type, t.type);
    cell(tr, t.category);
    cell(tr, fmt(t.amount), 'num');
    cell(tr, t.note || '');
    body.appendChild(tr);
  }
}

async function loadBalance() {
  const res = await fetch('/api/balance');
  const { balance } = await res.json();
  $('balance').textContent = fmt(balance);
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
  const body = $('report-categories').querySelector('tbody');
  body.replaceChildren();
  for (const [name, total] of Object.entries(r.categories)) {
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
  } catch (err) {
    $('form-error').textContent = 'network error';
    return;
  }
  if (res.ok) {
    $('form-error').textContent = '';
    $('amount').value = '';
    $('category').value = '';
    $('note').value = '';
    await reloadAll();
  } else {
    let msg = 'request failed';
    try {
      msg = (await res.json()).error || msg;
    } catch (err) {
      // keep default message
    }
    $('form-error').textContent = msg;
  }
});

$('report-month').addEventListener('change', loadReport);
reloadAll();

const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toFixed(2) + ' TL';

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const thisMonth = now.getFullYear() + '-' + pad(now.getMonth() + 1);
$('date').value = thisMonth + '-' + pad(now.getDate());
$('report-month').value = thisMonth;

function cell(tag, text, cls) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

async function loadTransactions() {
  const res = await fetch('/api/transactions');
  const list = await res.json();
  const body = $('transactions').querySelector('tbody');
  body.replaceChildren();
  for (const t of list) {
    const tr = document.createElement('tr');
    tr.append(cell('td', t.date), cell('td', t.type), cell('td', t.category),
      cell('td', fmt(t.amount), 'num'), cell('td', t.note ?? ''));
    body.append(tr);
  }
}

async function loadBalance() {
  const res = await fetch('/api/balance');
  const data = await res.json();
  $('balance').textContent = fmt(data.balance);
}

async function loadReport() {
  const month = $('report-month').value;
  const body = $('report-categories').querySelector('tbody');
  if (!month) return;
  const res = await fetch('/api/reports/monthly?month=' + encodeURIComponent(month));
  if (!res.ok) return;
  const r = await res.json();
  $('report-income').textContent = fmt(r.income);
  $('report-expense').textContent = fmt(r.expense);
  $('report-balance').textContent = fmt(r.balance);
  body.replaceChildren();
  for (const [cat, total] of Object.entries(r.categories)) {
    const tr = document.createElement('tr');
    tr.append(cell('td', cat), cell('td', fmt(total), 'num'));
    body.append(tr);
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
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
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
  } catch {
    $('form-error').textContent = 'Could not reach the server';
  }
});

$('report-month').addEventListener('change', loadReport);

reloadAll();

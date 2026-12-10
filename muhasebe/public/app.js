const form = document.getElementById('transaction-form');
const errorBox = document.getElementById('form-error');
const balanceEl = document.getElementById('balance');
const listEl = document.getElementById('transactions');

const formatTl = (n) =>
  Number(n).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' TL';

async function load() {
  const [txRes, balRes] = await Promise.all([fetch('/api/transactions'), fetch('/api/balance')]);
  const transactions = await txRes.json();
  const { balance } = await balRes.json();
  balanceEl.textContent = formatTl(balance);
  listEl.replaceChildren();
  for (const t of transactions) {
    const tr = document.createElement('tr');
    for (const value of [t.date, t.type, t.category, formatTl(t.amount), t.note ?? '']) {
      const td = document.createElement('td');
      td.textContent = String(value);
      tr.appendChild(td);
    }
    listEl.appendChild(tr);
  }
}

const monthInput = document.getElementById('report-month');
const reportError = document.getElementById('report-error');
const reportIncome = document.getElementById('report-income');
const reportExpense = document.getElementById('report-expense');
const reportBalance = document.getElementById('report-balance');
const reportEmpty = document.getElementById('report-empty');
const reportCategories = document.getElementById('report-categories');

const now = new Date();
monthInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

let reportSeq = 0;
async function loadReport() {
  const seq = ++reportSeq;
  const month = monthInput.value;
  const res = await fetch(`/api/reports/monthly?month=${encodeURIComponent(month)}`);
  const data = await res.json().catch(() => ({}));
  if (seq !== reportSeq) return;
  reportCategories.replaceChildren();
  reportEmpty.textContent = '';
  if (!res.ok) {
    reportError.textContent = data.error || 'Request failed';
    reportIncome.textContent = '';
    reportExpense.textContent = '';
    reportBalance.textContent = '';
    return;
  }
  reportError.textContent = '';
  reportIncome.textContent = formatTl(data.income);
  reportExpense.textContent = formatTl(data.expense);
  reportBalance.textContent = formatTl(data.balance);
  const entries = Object.entries(data.categories || {});
  if (entries.length === 0) {
    reportEmpty.textContent = 'No expenses this month';
    return;
  }
  for (const [name, total] of entries) {
    const li = document.createElement('li');
    li.textContent = `${name}: ${formatTl(total)}`;
    reportCategories.appendChild(li);
  }
}

monthInput.addEventListener('change', () => {
  loadReport().catch(() => {
    reportError.textContent = 'Could not load report';
  });
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const rawAmount = String(data.get('amount'));
  const body = {
    type: data.get('type'),
    amount: rawAmount === '' ? rawAmount : Number(rawAmount),
    category: data.get('category'),
    date: data.get('date'),
  };
  const note = String(data.get('note'));
  if (note !== '') body.note = note;
  try {
    const res = await fetch('/api/transactions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      errorBox.textContent = err.error || 'Request failed';
      return;
    }
    errorBox.textContent = '';
    form.reset();
    await load();
    await loadReport();
  } catch {
    errorBox.textContent = 'Could not reach the server';
  }
});

load().catch(() => {
  errorBox.textContent = 'Could not load data';
});
loadReport().catch(() => {
  reportError.textContent = 'Could not load report';
});

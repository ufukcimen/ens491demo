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
  } catch {
    errorBox.textContent = 'Could not reach the server';
  }
});

load().catch(() => {
  errorBox.textContent = 'Could not load data';
});

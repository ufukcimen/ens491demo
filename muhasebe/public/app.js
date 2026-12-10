const form = document.getElementById('transaction-form');
const errorBox = document.getElementById('form-error');
const balanceEl = document.getElementById('balance');
const listEl = document.getElementById('transactions');

const formatTL = (n) => Number(n).toFixed(2) + ' TL';

function renderTransactions(items) {
  listEl.replaceChildren();
  for (const t of items) {
    const row = document.createElement('tr');
    const cells = [
      t.date,
      t.type === 'income' ? 'Gelir' : 'Gider',
      t.category,
      formatTL(t.amount),
      t.note || '',
    ];
    cells.forEach((text, i) => {
      const td = document.createElement('td');
      td.textContent = text;
      if (i === 3) td.className = t.type;
      row.appendChild(td);
    });
    listEl.appendChild(row);
  }
}

const monthInput = document.getElementById('report-month');
const reportEl = document.getElementById('report');
const reportCatsEl = document.getElementById('report-categories');

const now = new Date();
monthInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

async function loadReport() {
  reportCatsEl.replaceChildren();
  try {
    const res = await fetch('/api/reports/monthly?month=' + encodeURIComponent(monthInput.value));
    const data = await res.json();
    if (res.status !== 200) {
      reportEl.textContent = data.error || 'Rapor alınamadı.';
      return;
    }
    reportEl.textContent =
      `Gelir: ${formatTL(data.income)} | Gider: ${formatTL(data.expense)} | Bakiye: ${formatTL(data.balance)}`;
    const entries = Object.entries(data.categories);
    if (entries.length === 0) {
      const li = document.createElement('li');
      li.textContent = 'Bu ay gider yok';
      reportCatsEl.appendChild(li);
    }
    for (const [name, total] of entries) {
      const li = document.createElement('li');
      li.textContent = `${name}: ${formatTL(total)}`;
      reportCatsEl.appendChild(li);
    }
  } catch {
    reportEl.textContent = 'Rapor yüklenemedi.';
  }
}

monthInput.addEventListener('change', loadReport);

async function refresh() {
  const [txRes, balRes] = await Promise.all([fetch('/api/transactions'), fetch('/api/balance')]);
  renderTransactions(await txRes.json());
  balanceEl.textContent = formatTL((await balRes.json()).balance);
  await loadReport();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const body = {
    type: data.get('type'),
    amount: Number(data.get('amount')),
    category: data.get('category'),
    date: data.get('date'),
    note: data.get('note'),
  };
  try {
    const res = await fetch('/api/transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 201) {
      errorBox.textContent = '';
      form.reset();
      await refresh();
    } else if (res.status === 400) {
      errorBox.textContent = (await res.json()).error;
    } else {
      errorBox.textContent = 'Beklenmeyen bir hata oluştu.';
    }
  } catch {
    errorBox.textContent = 'Sunucuya ulaşılamadı.';
  }
});

refresh().catch(() => {
  errorBox.textContent = 'Veriler yüklenemedi.';
});

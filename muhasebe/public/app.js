const form = document.getElementById('transaction-form');
const errorBox = document.getElementById('form-error');
const balanceEl = document.getElementById('balance');
const listEl = document.getElementById('transactions');

const fmt = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const tl = (n) => fmt.format(n) + ' TL';

function cell(text, className) {
  const td = document.createElement('td');
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

function renderList(items) {
  listEl.textContent = '';
  for (const t of items) {
    const tr = document.createElement('tr');
    tr.append(
      cell(t.date),
      cell(t.type === 'income' ? 'Gelir' : 'Gider', t.type),
      cell(t.category),
      cell(tl(t.amount), 'amount'),
      cell(t.note ?? ''),
    );
    listEl.append(tr);
  }
}

async function refresh() {
  const [txRes, balRes] = await Promise.all([fetch('/api/transactions'), fetch('/api/balance')]);
  renderList(await txRes.json());
  balanceEl.textContent = tl((await balRes.json()).balance);
}

const monthInput = document.getElementById('report-month');
const reportErrorEl = document.getElementById('report-error');
const reportIncomeEl = document.getElementById('report-income');
const reportExpenseEl = document.getElementById('report-expense');
const reportBalanceEl = document.getElementById('report-balance');
const reportCategoriesEl = document.getElementById('report-categories');

if (!monthInput.value) {
  const now = new Date();
  monthInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

async function loadReport() {
  const month = monthInput.value;
  try {
    const res = await fetch('/api/reports/monthly?month=' + encodeURIComponent(month));
    const body = await res.json().catch(() => ({}));
    if (res.status === 400) {
      reportErrorEl.textContent = body.error || 'Geçersiz ay';
      return;
    }
    if (!res.ok) {
      reportErrorEl.textContent = body.error || 'Rapor yüklenemedi';
      return;
    }
    reportErrorEl.textContent = '';
    reportIncomeEl.textContent = tl(body.income);
    reportExpenseEl.textContent = tl(body.expense);
    reportBalanceEl.textContent = tl(body.balance);
    reportCategoriesEl.textContent = '';
    for (const [name, total] of Object.entries(body.categories || {})) {
      const li = document.createElement('li');
      li.textContent = `${name}: ${tl(total)}`;
      reportCategoriesEl.append(li);
    }
  } catch {
    reportErrorEl.textContent = 'Sunucuya ulaşılamadı';
  }
}

monthInput.addEventListener('change', loadReport);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const payload = {
    type: data.get('type'),
    amount: Number(data.get('amount')),
    category: data.get('category'),
    date: data.get('date'),
  };
  const note = data.get('note');
  if (note) payload.note = note;
  try {
    const res = await fetch('/api/transactions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 201) {
      form.reset();
      errorBox.textContent = '';
      await refresh();
      await loadReport();
    } else {
      const body = await res.json().catch(() => ({}));
      errorBox.textContent = body.error || 'İstek başarısız oldu';
    }
  } catch {
    errorBox.textContent = 'Sunucuya ulaşılamadı';
  }
});

loadReport();
refresh().catch(() => { errorBox.textContent = 'Veriler yüklenemedi'; });

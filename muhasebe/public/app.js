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
    } else {
      const body = await res.json().catch(() => ({}));
      errorBox.textContent = body.error || 'İstek başarısız oldu';
    }
  } catch {
    errorBox.textContent = 'Sunucuya ulaşılamadı';
  }
});

refresh().catch(() => { errorBox.textContent = 'Veriler yüklenemedi'; });

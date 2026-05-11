const express = require('express');
const { Pool } = require('pg');
const path = require('path');

const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false,
});

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));

// ── Database setup ────────────────────────────────────────────────────────────
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS records (
      id                      SERIAL PRIMARY KEY,
      date                    TEXT UNIQUE NOT NULL,
      counter_gasoline        REAL NOT NULL,
      counter_diesel          REAL NOT NULL,
      gasoline_price          REAL NOT NULL,
      diesel_price            REAL NOT NULL,
      expenses                REAL NOT NULL DEFAULT 0,
      opening_stock_gasoline  REAL NOT NULL,
      opening_stock_diesel    REAL NOT NULL,
      invoice_liters_gasoline REAL NOT NULL DEFAULT 0,
      invoice_amount_gasoline REAL NOT NULL DEFAULT 0,
      invoice_liters_diesel   REAL NOT NULL DEFAULT 0,
      invoice_amount_diesel   REAL NOT NULL DEFAULT 0
    )
  `);
}

// ── Helpers ───────────────────────────────────────────────────────────────────
async function getRecord(date) {
  const { rows } = await pool.query('SELECT * FROM records WHERE date = $1', [date]);
  return rows[0] || null;
}

async function getPrev(beforeDate) {
  const { rows } = await pool.query(
    'SELECT * FROM records WHERE date < $1 ORDER BY date DESC LIMIT 1',
    [beforeDate]
  );
  return rows[0] || null;
}

function calcRecord(rec, prev) {
  const r = { ...rec };
  r.sold_g  = prev ? r.counter_gasoline - prev.counter_gasoline : 0;
  r.sold_d  = prev ? r.counter_diesel   - prev.counter_diesel   : 0;
  r.close_g = r.opening_stock_gasoline - r.sold_g + r.invoice_liters_gasoline;
  r.close_d = r.opening_stock_diesel   - r.sold_d + r.invoice_liters_diesel;
  r.rev_g   = r.sold_g * r.gasoline_price;
  r.rev_d   = r.sold_d * r.diesel_price;
  r.revenue = r.rev_g + r.rev_d;
  r.money   = r.revenue - r.expenses;
  return r;
}

async function allCalced() {
  const { rows } = await pool.query('SELECT * FROM records ORDER BY date DESC');
  const results = [];
  for (const row of rows) {
    const prev = await getPrev(row.date);
    results.push(calcRecord(row, prev));
  }
  return results;
}

const fmt2 = n => Number(n).toFixed(2);
const fmt1 = n => Number(n).toFixed(1);
const fmt0 = n => Number(n).toFixed(0);
const today = () => new Date().toISOString().slice(0, 10);

// ── Routes ────────────────────────────────────────────────────────────────────
app.get('/', async (req, res) => {
  const sel  = req.query.date || today();
  const rec  = await getRecord(sel);
  const prev = await getPrev(sel);

  let sug_g = null, sug_d = null;
  if (prev) {
    const pc = calcRecord(prev, await getPrev(prev.date));
    sug_g = pc.close_g;
    sug_d = pc.close_d;
  }

  res.render('index', {
    sel, today: today(), rec: rec || null,
    result: rec ? calcRecord(rec, prev) : null,
    sug_g, sug_d, need_opening: !prev,
    flash: req.query.flash || null,
    flashType: req.query.flashType || 'success',
    fmt2, fmt1,
  });
});

app.post('/save', async (req, res) => {
  const { date } = req.body;
  const prev = await getPrev(date);

  let open_g, open_d;
  if (prev) {
    const pc = calcRecord(prev, await getPrev(prev.date));
    open_g = pc.close_g;
    open_d = pc.close_d;
  } else {
    open_g = parseFloat(req.body.opening_stock_gasoline || 0);
    open_d = parseFloat(req.body.opening_stock_diesel   || 0);
  }

  try {
    await pool.query(`
      INSERT INTO records
        (date, counter_gasoline, counter_diesel,
         gasoline_price, diesel_price, expenses,
         opening_stock_gasoline, opening_stock_diesel,
         invoice_liters_gasoline, invoice_amount_gasoline,
         invoice_liters_diesel, invoice_amount_diesel)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT (date) DO UPDATE SET
        counter_gasoline        = EXCLUDED.counter_gasoline,
        counter_diesel          = EXCLUDED.counter_diesel,
        gasoline_price          = EXCLUDED.gasoline_price,
        diesel_price            = EXCLUDED.diesel_price,
        expenses                = EXCLUDED.expenses,
        opening_stock_gasoline  = EXCLUDED.opening_stock_gasoline,
        opening_stock_diesel    = EXCLUDED.opening_stock_diesel,
        invoice_liters_gasoline = EXCLUDED.invoice_liters_gasoline,
        invoice_amount_gasoline = EXCLUDED.invoice_amount_gasoline,
        invoice_liters_diesel   = EXCLUDED.invoice_liters_diesel,
        invoice_amount_diesel   = EXCLUDED.invoice_amount_diesel
    `, [
      date,
      parseFloat(req.body.counter_gasoline),
      parseFloat(req.body.counter_diesel),
      parseFloat(req.body.gasoline_price),
      parseFloat(req.body.diesel_price),
      parseFloat(req.body.expenses || 0),
      open_g, open_d,
      parseFloat(req.body.inv_liters_g || 0),
      parseFloat(req.body.inv_amount_g || 0),
      parseFloat(req.body.inv_liters_d || 0),
      parseFloat(req.body.inv_amount_d || 0),
    ]);
    res.redirect(`/?date=${date}&flash=Record+saved!&flashType=success`);
  } catch (e) {
    res.redirect(`/?date=${date}&flash=${encodeURIComponent(e.message)}&flashType=danger`);
  }
});

app.get('/history', async (req, res) => {
  res.render('history', { records: await allCalced(), fmt2, fmt1 });
});

app.post('/delete/:date', async (req, res) => {
  await pool.query('DELETE FROM records WHERE date = $1', [req.params.date]);
  res.redirect('/history');
});

app.get('/report', async (req, res) => {
  const months = {};
  const sorted = (await allCalced()).sort((a, b) => a.date.localeCompare(b.date));
  for (const r of sorted) {
    const m = r.date.slice(0, 7);
    if (!months[m]) months[m] = { month: m, days: 0, liters_g: 0, liters_d: 0,
                                   revenue: 0, expenses: 0, money: 0, inv_g: 0, inv_d: 0 };
    months[m].days++;
    months[m].liters_g += r.sold_g;
    months[m].liters_d += r.sold_d;
    months[m].revenue  += r.revenue;
    months[m].expenses += r.expenses;
    months[m].money    += r.money;
    months[m].inv_g    += r.invoice_amount_gasoline;
    months[m].inv_d    += r.invoice_amount_diesel;
  }
  res.render('report', { months: Object.values(months).reverse(), fmt2, fmt0 });
});

// ── Start ─────────────────────────────────────────────────────────────────────
initDb().then(() => {
  app.listen(process.env.PORT || 5000, () => {
    console.log(`Petrol Station running on port ${process.env.PORT || 5000}`);
  });
}).catch(err => {
  console.error('DB init failed:', err);
  process.exit(1);
});

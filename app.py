from flask import Flask, render_template, request, redirect, url_for, flash
import sqlite3
from datetime import date

app = Flask(__name__)
app.secret_key = 'petrol_secret_2024'
DB = 'petrol.db'


def get_db():
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with get_db() as conn:
        conn.execute('''
            CREATE TABLE IF NOT EXISTS records (
                id                      INTEGER PRIMARY KEY AUTOINCREMENT,
                date                    TEXT    UNIQUE NOT NULL,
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
        ''')


init_db()


def get_record(d):
    with get_db() as conn:
        return conn.execute('SELECT * FROM records WHERE date = ?', (d,)).fetchone()


def get_prev(before_date):
    with get_db() as conn:
        return conn.execute(
            'SELECT * FROM records WHERE date < ? ORDER BY date DESC LIMIT 1',
            (before_date,)
        ).fetchone()


def calc(record, prev):
    r = dict(record)
    if prev:
        r['sold_g'] = r['counter_gasoline'] - prev['counter_gasoline']
        r['sold_d'] = r['counter_diesel']   - prev['counter_diesel']
    else:
        r['sold_g'] = 0.0
        r['sold_d'] = 0.0

    r['close_g'] = r['opening_stock_gasoline'] - r['sold_g'] + r['invoice_liters_gasoline']
    r['close_d'] = r['opening_stock_diesel']   - r['sold_d'] + r['invoice_liters_diesel']

    r['rev_g']   = r['sold_g'] * r['gasoline_price']
    r['rev_d']   = r['sold_d'] * r['diesel_price']
    r['revenue'] = r['rev_g'] + r['rev_d']
    r['money']   = r['revenue'] - r['expenses']
    return r


def all_calced():
    with get_db() as conn:
        rows = conn.execute('SELECT * FROM records ORDER BY date DESC').fetchall()
    return [calc(r, get_prev(r['date'])) for r in rows]


# ── Routes ────────────────────────────────────────────────────────────────────

@app.route('/')
def index():
    sel  = request.args.get('date', date.today().isoformat())
    rec  = get_record(sel)
    prev = get_prev(sel)

    sug_g = sug_d = None
    if prev:
        pc = calc(prev, get_prev(prev['date']))
        sug_g, sug_d = pc['close_g'], pc['close_d']

    return render_template('index.html',
        sel=sel,
        today=date.today().isoformat(),
        rec=rec,
        result=calc(rec, prev) if rec else None,
        sug_g=sug_g,
        sug_d=sug_d,
        need_opening=(prev is None),
    )


@app.route('/save', methods=['POST'])
def save():
    f    = request.form
    d    = f['date']
    prev = get_prev(d)

    if prev:
        pc     = calc(prev, get_prev(prev['date']))
        open_g = pc['close_g']
        open_d = pc['close_d']
    else:
        open_g = float(f.get('opening_stock_gasoline') or 0)
        open_d = float(f.get('opening_stock_diesel')   or 0)

    try:
        with get_db() as conn:
            conn.execute('''
                INSERT OR REPLACE INTO records
                (date, counter_gasoline, counter_diesel,
                 gasoline_price, diesel_price, expenses,
                 opening_stock_gasoline, opening_stock_diesel,
                 invoice_liters_gasoline, invoice_amount_gasoline,
                 invoice_liters_diesel,   invoice_amount_diesel)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            ''', (
                d,
                float(f['counter_gasoline']),
                float(f['counter_diesel']),
                float(f['gasoline_price']),
                float(f['diesel_price']),
                float(f.get('expenses') or 0),
                open_g, open_d,
                float(f.get('inv_liters_g') or 0),
                float(f.get('inv_amount_g') or 0),
                float(f.get('inv_liters_d') or 0),
                float(f.get('inv_amount_d') or 0),
            ))
        flash('Record saved successfully!', 'success')
    except Exception as e:
        flash(f'Error: {e}', 'danger')

    return redirect(url_for('index') + f'?date={d}')


@app.route('/history')
def history():
    return render_template('history.html', records=all_calced())


@app.route('/report')
def report():
    months = {}
    for r in sorted(all_calced(), key=lambda x: x['date']):
        m = r['date'][:7]
        if m not in months:
            months[m] = dict(month=m, days=0, liters_g=0, liters_d=0,
                             revenue=0, expenses=0, money=0, inv_g=0, inv_d=0)
        months[m]['days']     += 1
        months[m]['liters_g'] += r['sold_g']
        months[m]['liters_d'] += r['sold_d']
        months[m]['revenue']  += r['revenue']
        months[m]['expenses'] += r['expenses']
        months[m]['money']    += r['money']
        months[m]['inv_g']    += r['invoice_amount_gasoline']
        months[m]['inv_d']    += r['invoice_amount_diesel']
    return render_template('report.html', months=list(reversed(list(months.values()))))


@app.route('/delete/<d>', methods=['POST'])
def delete(d):
    with get_db() as conn:
        conn.execute('DELETE FROM records WHERE date = ?', (d,))
    flash(f'Record {d} deleted.', 'warning')
    return redirect(url_for('history'))


if __name__ == '__main__':
    app.run(debug=True, host='0.0.0.0', port=5000)

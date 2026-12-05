const express = require('express');
const path = require('path');
const { Pool } = require('pg');

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

if (!process.env.DATABASE_URL) {
  console.error('Falta configurar DATABASE_URL.');
  process.exit(1);
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'true' || (process.env.NODE_ENV === 'production' && process.env.PGSSL !== 'false')
    ? { rejectUnauthorized: false } : undefined,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isoDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const daysBetween = (start, end) => Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
const todayUtc = () => new Date().toISOString().slice(0, 10);

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS employees (
      id BIGSERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      vacation_days INTEGER NOT NULL DEFAULT 0 CHECK (vacation_days >= 0),
      sick_days INTEGER NOT NULL DEFAULT 0 CHECK (sick_days >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS vacation_requests (
      id BIGSERIAL PRIMARY KEY,
      employee_id BIGINT NOT NULL REFERENCES employees(id),
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      days_requested INTEGER NOT NULL CHECK (days_requested > 0),
      comments TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      reviewer_note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ,
      CHECK (end_date >= start_date)
    );
    CREATE INDEX IF NOT EXISTS vacation_requests_status_created_idx ON vacation_requests(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS vacation_requests_employee_idx ON vacation_requests(employee_id, created_at DESC);
  `);
}

function requireAdmin(req, res, next) {
  const expected = process.env.ADMIN_API_KEY;
  if (!expected) return res.status(503).json({ error: 'El administrador no está configurado.' });
  const supplied = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!supplied || supplied !== expected) return res.status(401).json({ error: 'Clave de administrador inválida.' });
  next();
}

app.get('/api/health', asyncRoute(async (_req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true, database: 'connected' });
}));

// Public balance lookup to support employee self-service; returns only the supplied employee's balances.
app.get('/api/balances/:email', asyncRoute(async (req, res) => {
  const email = String(req.params.email).trim().toLowerCase();
  if (!emailPattern.test(email)) return res.status(400).json({ error: 'Correo electrónico inválido.' });
  const { rows } = await pool.query(`SELECT e.full_name, e.email, e.vacation_days, e.sick_days,
    GREATEST(e.vacation_days - COALESCE((SELECT SUM(r.days_requested) FROM vacation_requests r WHERE r.employee_id = e.id AND r.status = 'pending'), 0), 0)::int AS available_vacation_days,
    COALESCE((SELECT SUM(r.days_requested) FROM vacation_requests r WHERE r.employee_id = e.id AND r.status = 'pending'), 0)::int AS pending_days
    FROM employees e WHERE e.email = $1`, [email]);
  if (!rows.length) return res.status(404).json({ error: 'No encontramos un saldo para ese correo. Contacta a Recursos Humanos.' });
  res.json(rows[0]);
}));

app.post('/api/requests', asyncRoute(async (req, res) => {
  const fullName = String(req.body.fullName || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const startDate = String(req.body.startDate || '');
  const endDate = String(req.body.endDate || '');
  const comments = String(req.body.comments || '').trim();
  if (!fullName || fullName.length > 180 || !emailPattern.test(email) || !isoDate(startDate) || !isoDate(endDate) || !comments || comments.length > 3000) {
    return res.status(400).json({ error: 'Completa nombre, correo, fechas y comentarios con datos válidos.' });
  }
  if (endDate < startDate) return res.status(400).json({ error: 'La fecha de retorno debe ser igual o posterior a la fecha de inicio.' });
  const earliest = new Date(); earliest.setUTCHours(0, 0, 0, 0); earliest.setUTCDate(earliest.getUTCDate() + 7);
  if (Date.parse(`${startDate}T00:00:00Z`) < earliest.getTime()) return res.status(400).json({ error: 'Se debe solicitar con al menos 7 días de anticipación.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const employee = await client.query('SELECT id, vacation_days FROM employees WHERE email = $1 FOR UPDATE', [email]);
    if (!employee.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No hay un saldo registrado para este correo. Solicita a Recursos Humanos que lo registre.' });
    }
    const daysRequested = daysBetween(startDate, endDate);
    const pending = await client.query("SELECT COALESCE(SUM(days_requested), 0)::int AS days FROM vacation_requests WHERE employee_id = $1 AND status = 'pending'", [employee.rows[0].id]);
    const available = employee.rows[0].vacation_days - pending.rows[0].days;
    if (daysRequested > available) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Saldo insuficiente. Disponible para nuevas solicitudes: ${available} días.` });
    }
    const inserted = await client.query(`INSERT INTO vacation_requests (employee_id, full_name, email, start_date, end_date, days_requested, comments)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, status, days_requested`, [employee.rows[0].id, fullName, email, startDate, endDate, daysRequested, comments]);
    await client.query('COMMIT');
    res.status(201).json({ message: 'Solicitud enviada a Recursos Humanos.', request: inserted.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK'); throw error;
  } finally { client.release(); }
}));

app.get('/api/admin/summary', requireAdmin, asyncRoute(async (_req, res) => {
  const [employees, requests] = await Promise.all([
    pool.query('SELECT COUNT(*)::int AS total, COALESCE(SUM(vacation_days), 0)::int AS vacation_days FROM employees'),
    pool.query("SELECT COUNT(*) FILTER (WHERE status = 'pending')::int AS pending, COUNT(*) FILTER (WHERE status = 'approved')::int AS approved, COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected FROM vacation_requests")
  ]);
  res.json({ ...employees.rows[0], ...requests.rows[0] });
}));

app.get('/api/admin/employees', requireAdmin, asyncRoute(async (_req, res) => {
  const { rows } = await pool.query('SELECT id, full_name, email, vacation_days, sick_days, updated_at FROM employees ORDER BY full_name');
  res.json(rows);
}));

app.post('/api/admin/employees', requireAdmin, asyncRoute(async (req, res) => {
  const fullName = String(req.body.fullName || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const vacationDays = Number(req.body.vacationDays);
  const sickDays = Number(req.body.sickDays ?? 0);
  if (!fullName || fullName.length > 180 || !emailPattern.test(email) || !Number.isInteger(vacationDays) || vacationDays < 0 || !Number.isInteger(sickDays) || sickDays < 0) return res.status(400).json({ error: 'Verifica nombre, correo y días (números enteros no negativos).' });
  const { rows } = await pool.query(`INSERT INTO employees (full_name, email, vacation_days, sick_days) VALUES ($1, $2, $3, $4)
    ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name, vacation_days = EXCLUDED.vacation_days, sick_days = EXCLUDED.sick_days, updated_at = NOW()
    RETURNING id, full_name, email, vacation_days, sick_days`, [fullName, email, vacationDays, sickDays]);
  res.status(200).json(rows[0]);
}));

app.patch('/api/admin/employees/:id/balances', requireAdmin, asyncRoute(async (req, res) => {
  const vacationDays = Number(req.body.vacationDays);
  const sickDays = Number(req.body.sickDays);
  if (!Number.isInteger(vacationDays) || vacationDays < 0 || !Number.isInteger(sickDays) || sickDays < 0) return res.status(400).json({ error: 'Los saldos deben ser números enteros no negativos.' });
  const { rows } = await pool.query('UPDATE employees SET vacation_days = $1, sick_days = $2, updated_at = NOW() WHERE id = $3 RETURNING id, full_name, email, vacation_days, sick_days', [vacationDays, sickDays, req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Empleado no encontrado.' });
  res.json(rows[0]);
}));

app.get('/api/admin/requests', requireAdmin, asyncRoute(async (req, res) => {
  const status = req.query.status;
  if (status && !['pending', 'approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Filtro de estado inválido.' });
  const { rows } = await pool.query(`SELECT id, full_name, email, start_date, end_date, days_requested, comments, status, reviewer_note, created_at, reviewed_at
    FROM vacation_requests ${status ? 'WHERE status = $1' : ''} ORDER BY created_at DESC LIMIT 250`, status ? [status] : []);
  res.json(rows);
}));

app.post('/api/admin/requests/:id/decision', requireAdmin, asyncRoute(async (req, res) => {
  const decision = req.body.decision;
  const note = String(req.body.note || '').trim().slice(0, 3000);
  if (!['approved', 'rejected'].includes(decision)) return res.status(400).json({ error: 'Decisión inválida.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT * FROM vacation_requests WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Solicitud no encontrada.' }); }
    const request = found.rows[0];
    if (request.status !== 'pending') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Esta solicitud ya fue revisada.' }); }
    if (decision === 'approved') {
      const employee = await client.query('SELECT vacation_days FROM employees WHERE id = $1 FOR UPDATE', [request.employee_id]);
      if (!employee.rowCount || employee.rows[0].vacation_days < request.days_requested) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'El saldo cambió y ya no cubre esta solicitud.' }); }
      await client.query('UPDATE employees SET vacation_days = vacation_days - $1, updated_at = NOW() WHERE id = $2', [request.days_requested, request.employee_id]);
    }
    const { rows } = await client.query('UPDATE vacation_requests SET status = $1, reviewer_note = $2, reviewed_at = NOW() WHERE id = $3 RETURNING id, status, reviewer_note, reviewed_at', [decision, note || null, request.id]);
    await client.query('COMMIT');
    res.json({ message: decision === 'approved' ? 'Solicitud aprobada y días descontados.' : 'Solicitud rechazada.', request: rows[0] });
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint no encontrado.' }));
app.get('*splat', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: 'Ocurrió un error interno. Intenta nuevamente.' });
});

const port = Number(process.env.PORT || 3000);
initializeDatabase().then(() => app.listen(port, () => console.log(`API y dashboard listos en puerto ${port}`)))
  .catch((error) => { console.error('No fue posible inicializar la base de datos:', error); process.exit(1); });

process.on('SIGTERM', async () => { await pool.end(); process.exit(0); });

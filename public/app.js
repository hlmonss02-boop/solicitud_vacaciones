const $ = (selector) => document.querySelector(selector);
const requestForm = $('#request-form');
const formMessage = $('#form-message');
let adminKey = sessionStorage.getItem('vacaciones-admin-key') || '';

async function api(url, options = {}, useAdmin = false) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
  if (useAdmin && adminKey) headers.Authorization = `Bearer ${adminKey}`;
  const response = await fetch(url, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'No se pudo completar la solicitud.');
  return data;
}
function showNotice(element, message, error = false) { element.textContent = message; element.hidden = false; element.classList.toggle('error', error); }
function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function formatDate(value) { return new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${String(value).slice(0, 10)}T00:00:00Z`)); }
$('#year').textContent = new Date().getFullYear();

$('#lookup').addEventListener('click', async () => {
  const email = $('#email').value.trim();
  const box = $('#balance'); box.hidden = false; box.textContent = 'Consultando saldo…';
  try {
    const employee = await api(`/api/balances/${encodeURIComponent(email)}`);
    box.innerHTML = `<strong>${escapeHtml(employee.available_vacation_days)} días</strong> disponibles para ${escapeHtml(employee.full_name)} · ${escapeHtml(employee.pending_days)} días pendientes de aprobación · ${escapeHtml(employee.sick_days)} días por enfermedad.`;
  } catch (error) { box.textContent = error.message; box.classList.add('error'); }
});

requestForm.addEventListener('submit', async (event) => {
  event.preventDefault(); formMessage.hidden = true;
  const data = Object.fromEntries(new FormData(requestForm));
  try {
    const result = await api('/api/requests', { method: 'POST', body: JSON.stringify(data) });
    showNotice(formMessage, `${result.message} Folio #${result.request.id}. ${result.request.days_requested} días solicitados.`);
    requestForm.reset(); $('#balance').hidden = true;
  } catch (error) { showNotice(formMessage, error.message, true); }
});

const modal = $('#admin-modal');
function openModal() { modal.hidden = false; document.body.style.overflow = 'hidden'; }
function closeModal() { modal.hidden = true; document.body.style.overflow = ''; }
$('#admin-open').addEventListener('click', openModal);
$('#admin-close').addEventListener('click', closeModal);
modal.addEventListener('click', (event) => { if (event.target === modal) closeModal(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeModal(); });

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault(); adminKey = $('#admin-key').value;
  try {
    await loadAdmin(); sessionStorage.setItem('vacaciones-admin-key', adminKey);
    $('#admin-login').hidden = true; $('#admin-dashboard').hidden = false;
  } catch (error) { adminKey = ''; showNotice($('#login-message'), error.message, true); }
});
$('#logout').addEventListener('click', () => { adminKey = ''; sessionStorage.removeItem('vacaciones-admin-key'); $('#admin-dashboard').hidden = true; $('#admin-login').hidden = false; $('#admin-key').value = ''; });

async function loadAdmin() {
  const [summary] = await Promise.all([api('/api/admin/summary', {}, true), loadRequests(), loadEmployees()]);
  $('#stats').innerHTML = `<div class="stat-card"><span>Empleados</span><strong>${summary.total}</strong></div><div class="stat-card"><span>Pendientes</span><strong>${summary.pending}</strong></div><div class="stat-card"><span>Aprobadas</span><strong>${summary.approved}</strong></div><div class="stat-card"><span>Días disponibles</span><strong>${summary.vacation_days}</strong></div>`;
}
async function loadRequests() {
  const status = $('#request-filter').value;
  const requests = await api(`/api/admin/requests${status ? `?status=${status}` : ''}`, {}, true);
  const list = $('#requests-list');
  if (!requests.length) { list.innerHTML = '<div class="empty-state">No hay solicitudes para mostrar.</div>'; return; }
  list.innerHTML = requests.map((r) => `<article class="request-card"><div class="request-head"><div><strong>${escapeHtml(r.full_name)}</strong><small>${escapeHtml(r.email)}</small></div><span class="status-pill ${r.status}">${({ pending: 'Pendiente', approved: 'Aprobada', rejected: 'Rechazada' })[r.status]}</span></div><div class="request-meta">${formatDate(r.start_date)} — ${formatDate(r.end_date)} · ${r.days_requested} días · recibida ${formatDate(r.created_at)}</div><div class="request-comments">${escapeHtml(r.comments)}</div>${r.reviewer_note ? `<div class="request-comments"><b>Nota RH:</b> ${escapeHtml(r.reviewer_note)}</div>` : ''}${r.status === 'pending' ? `<div class="decision-row"><input aria-label="Nota de revisión" placeholder="Nota para el expediente (opcional)" data-note="${r.id}"><button class="approve" data-decision="approved" data-id="${r.id}">Aprobar</button><button class="reject" data-decision="rejected" data-id="${r.id}">Rechazar</button></div>` : ''}</article>`).join('');
  list.querySelectorAll('[data-decision]').forEach((button) => button.addEventListener('click', async () => {
    const id = button.dataset.id; const note = list.querySelector(`[data-note="${id}"]`)?.value || '';
    try { await api(`/api/admin/requests/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision: button.dataset.decision, note }) }, true); showNotice($('#admin-message'), button.dataset.decision === 'approved' ? 'Solicitud aprobada y saldo actualizado.' : 'Solicitud rechazada.'); await loadAdmin(); }
    catch (error) { showNotice($('#admin-message'), error.message, true); }
  }));
}
async function loadEmployees() {
  const employees = await api('/api/admin/employees', {}, true); const list = $('#employees-list');
  if (!employees.length) { list.innerHTML = '<div class="empty-state">Aún no hay empleados. Registra el primer saldo arriba.</div>'; return; }
  list.innerHTML = employees.map((e) => `<div class="employee-row"><div class="employee-info"><strong>${escapeHtml(e.full_name)}</strong><small>${escapeHtml(e.email)}</small></div><div class="employee-balances"><span>${e.vacation_days} días vacaciones</span><span>${e.sick_days} días enfermedad</span></div><button class="balance-edit" data-edit="${e.id}" data-name="${escapeHtml(e.full_name)}" data-email="${escapeHtml(e.email)}" data-vacation="${e.vacation_days}" data-sick="${e.sick_days}">Editar</button></div>`).join('');
  list.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', async () => {
    const vacationDays = prompt(`Días de vacaciones para ${button.dataset.name}:`, button.dataset.vacation); if (vacationDays === null) return;
    const sickDays = prompt(`Días por enfermedad para ${button.dataset.name}:`, button.dataset.sick); if (sickDays === null) return;
    try { await api(`/api/admin/employees/${button.dataset.edit}/balances`, { method: 'PATCH', body: JSON.stringify({ vacationDays: Number(vacationDays), sickDays: Number(sickDays) }) }, true); showNotice($('#admin-message'), 'Saldo actualizado.'); await loadAdmin(); }
    catch (error) { showNotice($('#admin-message'), error.message, true); }
  }));
}
$('#employee-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const form = event.currentTarget; const data = Object.fromEntries(new FormData(form)); data.vacationDays = Number(data.vacationDays); data.sickDays = Number(data.sickDays);
  try { await api('/api/admin/employees', { method: 'POST', body: JSON.stringify(data) }, true); form.reset(); form.sickDays.value = 0; showNotice($('#admin-message'), 'Empleado y saldo guardados.'); await loadAdmin(); }
  catch (error) { showNotice($('#admin-message'), error.message, true); }
});
$('#request-filter').addEventListener('change', () => loadRequests().catch((e) => showNotice($('#admin-message'), e.message, true)));
document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((item) => item.classList.toggle('active', item === tab));
  $('#requests-panel').hidden = tab.dataset.tab !== 'requests'; $('#employees-panel').hidden = tab.dataset.tab !== 'employees';
}));
if (adminKey) { openModal(); loadAdmin().then(() => { $('#admin-login').hidden = true; $('#admin-dashboard').hidden = false; }).catch(() => { adminKey = ''; sessionStorage.removeItem('vacaciones-admin-key'); }); }

/**
 * Yurguen: Bitácora — captura y tablero kanban para admin de condominios.
 * Persistencia JSON por usuario en data/foco/ (local; no cifra).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FOCO_DIR = path.join(__dirname, '..', 'data', 'foco');
const RECEIPT_DIR = path.join(__dirname, '..', 'data', 'foco-receipts');
const RETENTION_DAYS = 90;

const STATUSES = ['inbox', 'hoy', 'esperando', 'despues', 'hecho'];

/** Paleta pastel para diferenciar condominios en las listas. */
const CONDO_COLOR_PRESETS = [
  '#a8dadc', '#ffc8dd', '#bde0fe', '#caffbf', '#ffd6a5',
  '#e2cfea', '#f1c0e8', '#fdffb6', '#d0f4de', '#cddafd',
  '#fde2e4', '#ffc9b9', '#d8f3dc', '#e0c3fc', '#caf0f8',
  '#ffe5d9',
];

/** Orígenes iniciales (id estable para migrar source string legacy). */
const DEFAULT_ORIGENES = [
  { id: 'src_correo', key: 'correo', name: 'Correo' },
  { id: 'src_mensaje', key: 'mensaje', name: 'Mensaje' },
  { id: 'src_llamada', key: 'llamada', name: 'Llamada' },
  { id: 'src_evento', key: 'evento', name: 'Evento' },
  { id: 'src_otro', key: 'otro', name: 'Otro' },
];

/** Roles de contacto iniciales. */
const DEFAULT_ROLES = [
  { id: 'role_vecino', key: 'vecino', name: 'Vecino' },
  { id: 'role_junta', key: 'junta', name: 'Junta' },
  { id: 'role_proveedor', key: 'proveedor', name: 'Proveedor' },
  { id: 'role_otro', key: 'otro', name: 'Otro' },
];

/** Formas de pago iniciales (caja chica solo registra egresos). */
const DEFAULT_FORMAS_PAGO = [
  { id: 'fp_efectivo', key: 'efectivo', name: 'Efectivo' },
  { id: 'fp_transferencia', key: 'transferencia', name: 'Transferencia' },
  { id: 'fp_sinpe', key: 'sinpe', name: 'Sinpe' },
];

function uid(prefix) {
  return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function nowIso() {
  return new Date().toISOString();
}

/** Fecha civil en Costa Rica (UTC-6, sin horario de verano). */
function todayIsoDate() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Costa_Rica' });
}

/** Frecuencia de tarea periódica: null | weekly | monthly. */
function normalizeFrequency(raw) {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (s === 'weekly' || s === 'monthly') return s;
  return null;
}

/** Suma días a YYYY-MM-DD (UTC calendario). */
function addDaysIso(iso, days) {
  const parts = String(iso || '')
    .slice(0, 10)
    .split('-')
    .map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  dt.setUTCDate(dt.getUTCDate() + (Number(days) || 0));
  return dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate());
}

/** Suma meses a YYYY-MM-DD; si el día no existe, usa el último del mes. */
function addMonthsIso(iso, months) {
  const parts = String(iso || '')
    .slice(0, 10)
    .split('-')
    .map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  const target = new Date(Date.UTC(y, m - 1 + (Number(months) || 0), 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return (
    target.getUTCFullYear() +
    '-' +
    pad2(target.getUTCMonth() + 1) +
    '-' +
    pad2(day)
  );
}

/** Próxima fecha según frecuencia, anclada al dueDate de la corrida. */
function nextDueDate(fromIso, frequency) {
  const freq = normalizeFrequency(frequency);
  const base = String(fromIso || '').slice(0, 10);
  if (!freq || !/^\d{4}-\d{2}-\d{2}$/.test(base)) return null;
  if (freq === 'weekly') return addDaysIso(base, 7);
  if (freq === 'monthly') return addMonthsIso(base, 1);
  return null;
}

/**
 * Al completar una periódica: clona título/meta/frecuencia con dueDate siguiente.
 * Status Después (o Hoy si la fecha es hoy). Acciones copiadas en pendiente.
 */
function spawnRecurringFrom(data, item, baseDue) {
  const freq = normalizeFrequency(item.frequency);
  if (!freq) return null;
  const base = String(baseDue || todayIsoDate()).slice(0, 10);
  let next = nextDueDate(base, freq);
  if (!next) return null;
  const today = todayIsoDate();
  // Si se cerró tarde, avanzar hasta una fecha de hoy o futura (no nacer atrasada).
  let guard = 0;
  while (next < today && guard < 120) {
    next = nextDueDate(next, freq);
    guard += 1;
  }
  if (!next) return null;
  const spawned = {
    id: uid('item'),
    source: item.source,
    title: item.title,
    body: item.body || '',
    condoId: item.condoId || null,
    contactIds: Array.isArray(item.contactIds) ? item.contactIds.slice() : [],
    status: next <= today ? 'hoy' : 'despues',
    nextActions: normalizeNextActions(
      (item.nextActions || []).map((a) => (a && a.text ? a.text : '')).filter(Boolean)
    ),
    waitFors: [],
    dueDate: next,
    frequency: freq,
    doneAt: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  data.items.unshift(spawned);
  return spawned;
}

/** Color de condominio: #RRGGBB o null. */
function normalizeCondoColor(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const hex = s.charAt(0) === '#' ? s : '#' + s;
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
  return hex.toLowerCase();
}

function ensureDir() {
  if (!fs.existsSync(FOCO_DIR)) fs.mkdirSync(FOCO_DIR, { recursive: true });
}

function filePath(userId) {
  return path.join(FOCO_DIR, String(userId) + '.json');
}

function slugKey(name) {
  var s = String(name || '').trim().toLowerCase();
  try {
    if (typeof s.normalize === 'function') {
      s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }
  } catch (e) {
    /* ignore */
  }
  s = s.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  return s || 'origen';
}

/** Clave única en un catálogo con key. */
function uniqueCatalogKey(list, desiredKey, exceptId, fallback) {
  var base = desiredKey || fallback || 'item';
  var key = base;
  var n = 2;
  while (list.some(function (o) {
    return o.id !== exceptId && o.key === key;
  })) {
    key = base + '_' + n;
    n += 1;
  }
  return key;
}

function defaultOrigenes() {
  const t = nowIso();
  return DEFAULT_ORIGENES.map((o, i) => ({
    id: o.id,
    key: o.key,
    name: o.name,
    sortOrder: i,
    createdAt: t,
    updatedAt: t,
  }));
}

function defaultRoles() {
  const t = nowIso();
  return DEFAULT_ROLES.map((o, i) => ({
    id: o.id,
    key: o.key,
    name: o.name,
    sortOrder: i,
    createdAt: t,
    updatedAt: t,
  }));
}

function defaultFormasPago() {
  const t = nowIso();
  return DEFAULT_FORMAS_PAGO.map((o, i) => ({
    id: o.id,
    key: o.key,
    name: o.name,
    sortOrder: i,
    createdAt: t,
    updatedAt: t,
  }));
}

function emptyData() {
  return {
    origenes: defaultOrigenes(),
    roles: defaultRoles(),
    formasPago: defaultFormasPago(),
    condominios: [],
    contactos: [],
    items: [],
    cajaMovimientos: [],
  };
}

/** Reinicia un usuario: sin ítems/condos/contactos; catálogos básicos precargados. */
function resetUserData(userId) {
  return save(userId, emptyData());
}

/** Reinicia todos los JSON de Bitácora a defaults (mantiene separación por usuario). */
function wipeAllToDefaults() {
  ensureDir();
  const files = fs.readdirSync(FOCO_DIR).filter((f) => f.endsWith('.json'));
  files.forEach((f) => {
    const userId = f.replace(/\.json$/i, '');
    save(userId, emptyData());
  });
  return files.length;
}

function normalizeStatus(s) {
  const v = String(s || 'inbox').toLowerCase();
  return STATUSES.includes(v) ? v : 'inbox';
}

function normalizeNamedCatalog(raw, defaultsFn, idPrefix) {
  if (!Array.isArray(raw) || !raw.length) return defaultsFn();
  const list = raw
    .map((o, i) => {
      const name = String(o.name || '').trim();
      if (!name) return null;
      const key = String(o.key || slugKey(name)).toLowerCase();
      return {
        id: o.id || uid(idPrefix),
        key,
        name,
        sortOrder: Number.isFinite(Number(o.sortOrder)) ? Number(o.sortOrder) : i,
        createdAt: o.createdAt || nowIso(),
        updatedAt: o.updatedAt || o.createdAt || nowIso(),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  list.forEach((o, i) => {
    o.sortOrder = i;
  });
  return list;
}

function normalizeOrigenes(raw) {
  return normalizeNamedCatalog(raw, defaultOrigenes, 'src');
}

function normalizeRoles(raw) {
  return normalizeNamedCatalog(raw, defaultRoles, 'role');
}

function normalizeFormasPago(raw) {
  return normalizeNamedCatalog(raw, defaultFormasPago, 'fp');
}

function resolveCatalogId(list, defaultsFn, value, idPrefix) {
  const items = list && list.length ? list : defaultsFn();
  const s = String(value || '').trim();
  if (!s) return items[0] ? items[0].id : null;
  if (items.some((o) => o.id === s)) return s;
  const lower = s.toLowerCase();
  const byKey = items.find((o) => o.key === lower || o.name.toLowerCase() === lower);
  if (byKey) return byKey.id;
  const legacy = items.find((o) => o.id === idPrefix + '_' + lower);
  if (legacy) return legacy.id;
  return items[0] ? items[0].id : null;
}

function normalizeMonto(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

/** Caja chica: solo egresos (se ignoran ingresos legacy). */
function normalizeCajaMovimientos(raw, data) {
  if (!Array.isArray(raw)) return [];
  const fpIds = new Set((data.formasPago || []).map((c) => c.id));
  const condoIds = new Set((data.condominios || []).map((c) => c.id));
  const fallbackFp = data.formasPago[0] ? data.formasPago[0].id : null;
  return raw
    .map((m) => {
      const tipoLegacy = String(m.tipo || 'egreso').toLowerCase();
      if (tipoLegacy === 'ingreso') return null;
      const monto = normalizeMonto(m.monto);
      if (monto == null) return null;
      let formaPagoId = String(m.formaPagoId || '');
      if (!fpIds.has(formaPagoId)) formaPagoId = fallbackFp;
      if (!formaPagoId) return null;
      let condoId = m.condoId || null;
      if (condoId && !condoIds.has(condoId)) condoId = null;
      return {
        id: m.id || uid('caja'),
        tipo: 'egreso',
        monto,
        fecha: m.fecha ? String(m.fecha).slice(0, 10) : todayIsoDate(),
        formaPagoId,
        condoId,
        concepto: String(m.concepto || '').trim(),
        reembolsado: !!m.reembolsado,
        reembolsadoAt: m.reembolsado ? (m.reembolsadoAt || m.updatedAt || nowIso()) : null,
        createdAt: m.createdAt || nowIso(),
        updatedAt: m.updatedAt || m.createdAt || nowIso(),
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      const fd = String(b.fecha).localeCompare(String(a.fecha));
      if (fd) return fd;
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
}

function resolveRoleId(roles, roleOrId) {
  const list = roles && roles.length ? roles : defaultRoles();
  const s = String(roleOrId || '').trim();
  if (!s) return list[0].id;
  if (list.some((o) => o.id === s)) return s;
  const lower = s.toLowerCase();
  const byKey = list.find((o) => o.key === lower || o.name.toLowerCase() === lower);
  if (byKey) return byKey.id;
  const legacy = list.find((o) => o.id === 'role_' + lower);
  if (legacy) return legacy.id;
  return list[0].id;
}

function resolveSourceId(origenes, source) {
  const list = origenes && origenes.length ? origenes : defaultOrigenes();
  const s = String(source || '').trim();
  if (!s) return list[0].id;
  if (list.some((o) => o.id === s)) return s;
  const lower = s.toLowerCase();
  const byKey = list.find((o) => o.key === lower || o.name.toLowerCase() === lower);
  if (byKey) return byKey.id;
  const legacy = list.find((o) => o.id === 'src_' + lower);
  if (legacy) return legacy.id;
  return list[0].id;
}

function normalizeContactIds(raw, legacy) {
  let ids = [];
  if (Array.isArray(raw)) ids = raw;
  else if (legacy) ids = [legacy];
  return [...new Set(ids.map((x) => String(x || '').trim()).filter(Boolean))];
}

/**
 * Checklist: { id, text, done }. Migra string / array legacy.
 */
function normalizeChecklist(raw, legacy, idPrefix) {
  const prefix = idPrefix || 'act';
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string' && raw.trim()) list = [raw];
  else if (legacy != null && String(legacy).trim()) list = [String(legacy)];
  return list
    .map((entry) => {
      if (entry && typeof entry === 'object') {
        const text = String(entry.text != null ? entry.text : entry.title || '').trim();
        if (!text) return null;
        return {
          id: entry.id || uid(prefix),
          text,
          done: !!entry.done,
        };
      }
      const text = String(entry || '').trim();
      if (!text) return null;
      return { id: uid(prefix), text, done: false };
    })
    .filter(Boolean);
}

function normalizeNextActions(raw, legacy) {
  return normalizeChecklist(raw, legacy, 'act');
}

function normalizeWaitFors(raw, legacy) {
  return normalizeChecklist(raw, legacy, 'wait');
}

function hasChecklist(list) {
  return Array.isArray(list) && list.some((a) => a && a.text);
}

function hasNextActions(item) {
  return hasChecklist(item.nextActions);
}

function hasWaitFors(item) {
  return hasChecklist(item.waitFors);
}

function waitForsSummary(item) {
  return (item.waitFors || []).map((w) => w.text).filter(Boolean);
}

function normalizeData(raw) {
  const data = raw && typeof raw === 'object' ? raw : emptyData();
  data.origenes = normalizeOrigenes(data.origenes);
  data.roles = normalizeRoles(data.roles);
  data.formasPago = normalizeFormasPago(data.formasPago);
  delete data.cuentas;
  if (!Array.isArray(data.condominios)) data.condominios = [];
  if (!Array.isArray(data.contactos)) data.contactos = [];
  if (!Array.isArray(data.items)) data.items = [];
  if (!Array.isArray(data.cajaMovimientos)) data.cajaMovimientos = [];
  data.condominios = data.condominios
    .map((c, i) => ({
      id: c.id || uid('condo'),
      name: String(c.name || '').trim() || 'Sin nombre',
      notes: String(c.notes || ''),
      color: normalizeCondoColor(c.color),
      sortOrder: Number.isFinite(Number(c.sortOrder)) ? Number(c.sortOrder) : i,
      createdAt: c.createdAt || nowIso(),
      updatedAt: c.updatedAt || c.createdAt || nowIso(),
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
  data.condominios.forEach((c, i) => {
    c.sortOrder = i;
  });
  data.contactos = data.contactos
    .map((c, i) => ({
      id: c.id || uid('ct'),
      name: String(c.name || '').trim() || 'Sin nombre',
      roleId: resolveRoleId(data.roles, c.roleId != null ? c.roleId : c.role),
      condoId: c.condoId || null,
      phone: String(c.phone || ''),
      notes: String(c.notes || ''),
      sortOrder: Number.isFinite(Number(c.sortOrder)) ? Number(c.sortOrder) : i,
      createdAt: c.createdAt || nowIso(),
      updatedAt: c.updatedAt || c.createdAt || nowIso(),
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
  data.contactos.forEach((c, i) => {
    c.sortOrder = i;
  });
  const contactIdsSet = new Set(data.contactos.map((c) => c.id));
  data.items = data.items.map((it) => {
    const contactIds = normalizeContactIds(it.contactIds, it.contactId).filter((id) =>
      contactIdsSet.has(id)
    );
    return {
      id: it.id || uid('item'),
      source: resolveSourceId(data.origenes, it.source),
      title: String(it.title || '').trim() || 'Sin título',
      body: String(it.body || ''),
      condoId: it.condoId || null,
      contactIds,
      status: normalizeStatus(it.status),
      nextActions: normalizeNextActions(it.nextActions, it.nextAction),
      waitFors: normalizeWaitFors(it.waitFors, it.waitFor),
      dueDate: it.dueDate ? String(it.dueDate).slice(0, 10) : null,
      frequency: normalizeFrequency(it.frequency),
      doneAt: it.doneAt || null,
      createdAt: it.createdAt || nowIso(),
      updatedAt: it.updatedAt || it.createdAt || nowIso(),
    };
  });
  data.cajaMovimientos = normalizeCajaMovimientos(data.cajaMovimientos, data);
  return data;
}

function load(userId) {
  ensureDir();
  const fp = filePath(userId);
  if (!fs.existsSync(fp)) {
    const empty = emptyData();
    save(userId, empty);
    return empty;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
    return normalizeData(raw);
  } catch (e) {
    console.error('foco-store load failed', userId, e.message);
    return emptyData();
  }
}

function save(userId, data) {
  ensureDir();
  const normalized = normalizeData(data);
  fs.writeFileSync(filePath(userId), JSON.stringify(normalized, null, 2), 'utf8');
  return normalized;
}

/** Fecha civil CR a partir de un ISO. */
function crDateFromIso(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Costa_Rica' });
}

/**
 * Al abrir: fecha límite de hoy o pasada pasa a Hoy.
 * Hechas y Caja reembolsada caducan a los 90 días. Caja pendiente no caduca.
 */
function applyBoardRules(data) {
  const today = todayIsoDate();
  let changed = false;

  data.items.forEach((it) => {
    if (it.status === 'hecho') return;
    const due = it.dueDate ? String(it.dueDate).slice(0, 10) : '';
    if (!due) return;
    const nextStatus = due <= today ? 'hoy' : 'despues';
    if (it.status !== nextStatus && it.status !== 'esperando') {
      it.status = nextStatus;
      it.updatedAt = nowIso();
      changed = true;
    }
  });

  const cutoff = addDaysIso(today, -RETENTION_DAYS);
  const beforeItems = data.items.length;
  data.items = data.items.filter((it) => {
    if (it.status !== 'hecho') return true;
    const done = crDateFromIso(it.doneAt || it.updatedAt || '');
    if (!done || !cutoff) return true;
    return done >= cutoff;
  });
  if (data.items.length !== beforeItems) changed = true;

  const beforeCaja = data.cajaMovimientos.length;
  data.cajaMovimientos = data.cajaMovimientos.filter((m) => {
    if (!m.reembolsado) return true;
    const paid = crDateFromIso(m.reembolsadoAt || m.updatedAt || '');
    if (!paid || !cutoff) return true;
    return paid >= cutoff;
  });
  if (data.cajaMovimientos.length !== beforeCaja) changed = true;

  return changed;
}

/** Borra archivos viejos de comprobante si quedaron de una versión anterior. */
function purgeOrphanReceipts(userId, data) {
  const dir = path.join(RECEIPT_DIR, String(userId));
  if (!fs.existsSync(dir)) return;
  const keep = new Set((data.cajaMovimientos || []).map((m) => String(m.id)));
  fs.readdirSync(dir).forEach((name) => {
    if (keep.has(name)) return;
    try { fs.unlinkSync(path.join(dir, name)); } catch (e) { /* ignore */ }
  });
}

function getSnapshot(userId) {
  const data = load(userId);
  const saved = applyBoardRules(data) ? save(userId, data) : data;
  purgeOrphanReceipts(userId, saved);
  return saved;
}

const MAX_CONDOMINIOS = 11;

function saveCondo(userId, payload) {
  const data = load(userId);
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('Nombre del condominio obligatorio');
  const id = payload.id ? String(payload.id) : null;
  let condo = id ? data.condominios.find((c) => c.id === id) : null;
  if (id && !condo) throw new Error('Condominio no encontrado');
  if (!condo) {
    if (data.condominios.length >= MAX_CONDOMINIOS) {
      throw new Error('Máximo ' + MAX_CONDOMINIOS + ' condominios');
    }
    const used = new Set(data.condominios.map((c) => c.color).filter(Boolean));
    const preset = CONDO_COLOR_PRESETS.find((hex) => !used.has(hex)) || CONDO_COLOR_PRESETS[0];
    condo = {
      id: uid('condo'),
      name,
      notes: String(payload.notes || ''),
      color: normalizeCondoColor(payload.color) || preset,
      sortOrder: data.condominios.length,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    data.condominios.push(condo);
  } else {
    condo.name = name;
    if (payload.notes != null) condo.notes = String(payload.notes);
    if (payload.color !== undefined) condo.color = normalizeCondoColor(payload.color);
    condo.updatedAt = nowIso();
  }
  save(userId, data);
  return condo;
}

function deleteCondo(userId, condoId) {
  const data = load(userId);
  const before = data.condominios.length;
  data.condominios = data.condominios.filter((c) => c.id !== condoId);
  if (data.condominios.length === before) throw new Error('Condominio no encontrado');
  data.contactos.forEach((c) => {
    if (c.condoId === condoId) c.condoId = null;
  });
  data.items.forEach((it) => {
    if (it.condoId === condoId) it.condoId = null;
  });
  data.cajaMovimientos.forEach((m) => {
    if (m.condoId === condoId) m.condoId = null;
  });
  data.condominios.forEach((c, i) => {
    c.sortOrder = i;
  });
  save(userId, data);
  return true;
}

function saveNamedCatalogItem(userId, listKey, idPrefix, label, payload) {
  const data = load(userId);
  const list = data[listKey];
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('Nombre de ' + label + ' obligatorio');
  const id = payload.id ? String(payload.id) : null;
  let row = id ? list.find((o) => o.id === id) : null;
  if (id && !row) throw new Error(label.charAt(0).toUpperCase() + label.slice(1) + ' no encontrado');
  const dupName = list.find(
    (o) => o.id !== id && o.name.toLowerCase() === name.toLowerCase()
  );
  if (dupName) throw new Error('Ya existe un registro con ese nombre');
  const key = uniqueCatalogKey(list, slugKey(payload.key || name), id, idPrefix);
  if (!row) {
    row = {
      id: uid(idPrefix),
      key,
      name,
      sortOrder: list.length,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    list.push(row);
  } else {
    row.name = name;
    row.key = key;
    row.updatedAt = nowIso();
  }
  save(userId, data);
  return row;
}

function saveFormaPago(userId, payload) {
  return saveNamedCatalogItem(userId, 'formasPago', 'fp', 'forma de pago', payload);
}

function deleteFormaPago(userId, formaPagoId) {
  const data = load(userId);
  if (data.formasPago.length <= 1) {
    throw new Error('Debe quedar al menos una forma de pago');
  }
  const before = data.formasPago.length;
  data.formasPago = data.formasPago.filter((o) => o.id !== formaPagoId);
  if (data.formasPago.length === before) throw new Error('Forma de pago no encontrada');
  const fallback = data.formasPago[0].id;
  data.cajaMovimientos.forEach((m) => {
    if (m.formaPagoId === formaPagoId) m.formaPagoId = fallback;
  });
  data.formasPago.forEach((o, i) => {
    o.sortOrder = i;
  });
  save(userId, data);
  return true;
}

function saveCajaMov(userId, payload) {
  const data = load(userId);
  const monto = normalizeMonto(payload.monto);
  if (monto == null) throw new Error('Monto obligatorio y mayor a cero');
  const formaPagoId = resolveCatalogId(
    data.formasPago,
    defaultFormasPago,
    payload.formaPagoId,
    'fp'
  );
  if (!formaPagoId || !data.formasPago.some((c) => c.id === formaPagoId)) {
    throw new Error('Forma de pago no encontrada');
  }
  let condoId = payload.condoId || null;
  if (!condoId) throw new Error('Condominio obligatorio');
  if (!data.condominios.some((c) => c.id === condoId)) {
    throw new Error('Condominio no encontrado');
  }
  const fecha = payload.fecha ? String(payload.fecha).slice(0, 10) : todayIsoDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new Error('Fecha inválida');
  const concepto = String(payload.concepto || '').trim();
  const id = payload.id ? String(payload.id) : null;
  let mov = id ? data.cajaMovimientos.find((m) => m.id === id) : null;
  if (id && !mov) throw new Error('Movimiento no encontrado');
  if (!mov) {
    mov = {
      id: uid('caja'),
      tipo: 'egreso',
      monto,
      fecha,
      formaPagoId,
      condoId,
      concepto,
      reembolsado: !!payload.reembolsado,
      reembolsadoAt: payload.reembolsado ? nowIso() : null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    data.cajaMovimientos.unshift(mov);
  } else {
    mov.tipo = 'egreso';
    mov.monto = monto;
    mov.fecha = fecha;
    mov.formaPagoId = formaPagoId;
    if (payload.condoId !== undefined) mov.condoId = condoId;
    if (payload.concepto != null) mov.concepto = concepto;
    if (payload.reembolsado !== undefined) {
      mov.reembolsado = !!payload.reembolsado;
      mov.reembolsadoAt = mov.reembolsado ? nowIso() : null;
    }
    delete mov.cuentaId;
    mov.updatedAt = nowIso();
  }
  save(userId, data);
  return mov;
}

function setCajaReembolso(userId, payload) {
  const data = load(userId);
  const id = String(payload.id || '');
  const mov = data.cajaMovimientos.find((m) => m.id === id);
  if (!mov) throw new Error('Movimiento no encontrado');
  mov.reembolsado = payload.reembolsado !== undefined ? !!payload.reembolsado : !mov.reembolsado;
  mov.reembolsadoAt = mov.reembolsado ? nowIso() : null;
  mov.updatedAt = nowIso();
  save(userId, data);
  return mov;
}

function deleteCajaMov(userId, movId) {
  const data = load(userId);
  const before = data.cajaMovimientos.length;
  data.cajaMovimientos = data.cajaMovimientos.filter((m) => m.id !== movId);
  if (data.cajaMovimientos.length === before) throw new Error('Movimiento no encontrado');
  save(userId, data);
  purgeOrphanReceipts(userId, data);
  return true;
}

function saveOrigen(userId, payload) {
  const data = load(userId);
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('Nombre del origen obligatorio');
  const id = payload.id ? String(payload.id) : null;
  let origen = id ? data.origenes.find((o) => o.id === id) : null;
  if (id && !origen) throw new Error('Origen no encontrado');
  const dupName = data.origenes.find(
    (o) => o.id !== id && o.name.toLowerCase() === name.toLowerCase()
  );
  if (dupName) throw new Error('Ya existe un origen con ese nombre');
  const key = uniqueCatalogKey(data.origenes, slugKey(payload.key || name), id, 'origen');
  if (!origen) {
    origen = {
      id: uid('src'),
      key,
      name,
      sortOrder: data.origenes.length,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    data.origenes.push(origen);
  } else {
    origen.name = name;
    origen.key = key;
    origen.updatedAt = nowIso();
  }
  save(userId, data);
  return origen;
}

function saveRole(userId, payload) {
  const data = load(userId);
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('Nombre del rol obligatorio');
  const id = payload.id ? String(payload.id) : null;
  let role = id ? data.roles.find((o) => o.id === id) : null;
  if (id && !role) throw new Error('Rol no encontrado');
  const dupName = data.roles.find(
    (o) => o.id !== id && o.name.toLowerCase() === name.toLowerCase()
  );
  if (dupName) throw new Error('Ya existe un rol con ese nombre');
  const key = uniqueCatalogKey(data.roles, slugKey(payload.key || name), id, 'rol');
  if (!role) {
    role = {
      id: uid('role'),
      key,
      name,
      sortOrder: data.roles.length,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    data.roles.push(role);
  } else {
    role.name = name;
    role.key = key;
    role.updatedAt = nowIso();
  }
  save(userId, data);
  return role;
}

function deleteRole(userId, roleId) {
  const data = load(userId);
  if (data.roles.length <= 1) {
    throw new Error('Debe quedar al menos un rol');
  }
  const before = data.roles.length;
  data.roles = data.roles.filter((o) => o.id !== roleId);
  if (data.roles.length === before) throw new Error('Rol no encontrado');
  const fallback = data.roles[0].id;
  data.contactos.forEach((c) => {
    if (c.roleId === roleId) c.roleId = fallback;
  });
  data.roles.forEach((o, i) => {
    o.sortOrder = i;
  });
  save(userId, data);
  return true;
}

function deleteOrigen(userId, origenId) {
  const data = load(userId);
  if (data.origenes.length <= 1) {
    throw new Error('Debe quedar al menos un origen');
  }
  const before = data.origenes.length;
  data.origenes = data.origenes.filter((o) => o.id !== origenId);
  if (data.origenes.length === before) throw new Error('Origen no encontrado');
  const fallback = data.origenes[0].id;
  data.items.forEach((it) => {
    if (it.source === origenId) it.source = fallback;
  });
  data.origenes.forEach((o, i) => {
    o.sortOrder = i;
  });
  save(userId, data);
  return true;
}

function saveContact(userId, payload) {
  const data = load(userId);
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('Nombre del contacto obligatorio');
  const id = payload.id ? String(payload.id) : null;
  let contact = id ? data.contactos.find((c) => c.id === id) : null;
  if (id && !contact) throw new Error('Contacto no encontrado');
  const condoId = payload.condoId || null;
  if (condoId && !data.condominios.some((c) => c.id === condoId)) {
    throw new Error('Condominio no encontrado');
  }
  const roleId = resolveRoleId(
    data.roles,
    payload.roleId != null ? payload.roleId : payload.role
  );
  if (!contact) {
    contact = {
      id: uid('ct'),
      name,
      roleId,
      condoId,
      phone: String(payload.phone || ''),
      notes: String(payload.notes || ''),
      sortOrder: data.contactos.length,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    data.contactos.push(contact);
  } else {
    contact.name = name;
    if (payload.roleId != null || payload.role != null) {
      contact.roleId = roleId;
    }
    if (payload.condoId !== undefined) contact.condoId = condoId;
    if (payload.phone != null) contact.phone = String(payload.phone);
    if (payload.notes != null) contact.notes = String(payload.notes);
    contact.updatedAt = nowIso();
  }
  save(userId, data);
  return contact;
}

function deleteContact(userId, contactId) {
  const data = load(userId);
  const before = data.contactos.length;
  data.contactos = data.contactos.filter((c) => c.id !== contactId);
  if (data.contactos.length === before) throw new Error('Contacto no encontrado');
  data.items.forEach((it) => {
    it.contactIds = (it.contactIds || []).filter((id) => id !== contactId);
  });
  data.contactos.forEach((c, i) => {
    c.sortOrder = i;
  });
  save(userId, data);
  return true;
}

const CATALOG_LISTS = ['origenes', 'roles', 'condominios', 'contactos', 'formasPago'];

/**
 * Sube / baja un ítem de catálogo. Los combos usan este orden.
 */
function moveCatalog(userId, payload) {
  const listName = String(payload.list || '');
  if (!CATALOG_LISTS.includes(listName)) {
    throw new Error('Catálogo inválido');
  }
  const direction = String(payload.direction || '').toLowerCase();
  if (direction !== 'up' && direction !== 'down') {
    throw new Error('Dirección inválida (up/down)');
  }
  const id = String(payload.id || '');
  if (!id) throw new Error('Id obligatorio');

  const data = load(userId);
  const list = data[listName] || [];
  const idx = list.findIndex((x) => x.id === id);
  if (idx < 0) throw new Error('Elemento no encontrado');

  const swapWith = direction === 'up' ? idx - 1 : idx + 1;
  if (swapWith < 0 || swapWith >= list.length) {
    return data;
  }

  const tmp = list[idx];
  list[idx] = list[swapWith];
  list[swapWith] = tmp;
  list.forEach((item, i) => {
    item.sortOrder = i;
    item.updatedAt = nowIso();
  });
  data[listName] = list;
  return save(userId, data);
}

function applyNextActionsFromPayload(item, payload) {
  if (payload.nextActions != null) {
    item.nextActions = normalizeNextActions(payload.nextActions);
  } else if (payload.nextAction != null) {
    item.nextActions = normalizeNextActions([payload.nextAction]);
  }
}

function applyWaitForsFromPayload(item, payload) {
  if (payload.waitFors != null) {
    item.waitFors = normalizeWaitFors(payload.waitFors);
  } else if (payload.waitFor != null) {
    item.waitFors = normalizeWaitFors(
      typeof payload.waitFor === 'string' ? [payload.waitFor] : payload.waitFor
    );
  }
}

function resolveContactIds(data, payload) {
  let ids = [];
  if (payload.contactIds != null) ids = normalizeContactIds(payload.contactIds);
  else if (payload.contactId != null) ids = normalizeContactIds(null, payload.contactId);
  else return null;
  for (const id of ids) {
    if (!data.contactos.some((c) => c.id === id)) {
      throw new Error('Contacto no encontrado');
    }
  }
  return ids;
}

/** Status abierto según fecha límite: hoy/pasado = hoy; futuro = despues. */
function openStatusForDue(dueDate) {
  const due = String(dueDate || '').slice(0, 10);
  if (!due) return 'hoy';
  return due <= todayIsoDate() ? 'hoy' : 'despues';
}

function createItem(userId, payload) {
  const data = load(userId);
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('Título obligatorio');
  const dueDate = payload.dueDate ? String(payload.dueDate).slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error('Fecha límite obligatoria');
  const condoId = payload.condoId || null;
  if (!condoId) throw new Error('Condominio obligatorio');
  if (!data.condominios.some((c) => c.id === condoId)) {
    throw new Error('Condominio no encontrado');
  }
  const contactIds = resolveContactIds(data, payload) || [];
  const item = {
    id: uid('item'),
    source: resolveSourceId(data.origenes, payload.source),
    title,
    body: String(payload.body || ''),
    condoId,
    contactIds,
    status: openStatusForDue(dueDate),
    nextActions: normalizeNextActions(payload.nextActions, payload.nextAction),
    waitFors: normalizeWaitFors(payload.waitFors, payload.waitFor),
    dueDate,
    frequency: normalizeFrequency(payload.frequency),
    doneAt: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  data.items.unshift(item);
  save(userId, data);
  return item;
}

function updateItem(userId, payload) {
  const data = load(userId);
  const id = String(payload.id || '');
  const item = data.items.find((it) => it.id === id);
  if (!item) throw new Error('Ítem no encontrado');
  if (payload.title != null) {
    const title = String(payload.title).trim();
    if (!title) throw new Error('Título obligatorio');
    item.title = title;
  }
  if (payload.body != null) item.body = String(payload.body);
  if (payload.source != null) item.source = resolveSourceId(data.origenes, payload.source);
  applyNextActionsFromPayload(item, payload);
  applyWaitForsFromPayload(item, payload);
  if (payload.dueDate !== undefined && item.status !== 'hecho') {
    const dueDate = payload.dueDate ? String(payload.dueDate).slice(0, 10) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error('Fecha límite obligatoria');
    item.dueDate = dueDate;
    item.status = openStatusForDue(dueDate);
  }
  if (payload.frequency !== undefined && item.status !== 'hecho') {
    item.frequency = normalizeFrequency(payload.frequency);
  }
  if (payload.condoId !== undefined) {
    const condoId = payload.condoId || null;
    if (item.status !== 'hecho' && !condoId) throw new Error('Condominio obligatorio');
    if (condoId && !data.condominios.some((c) => c.id === condoId)) {
      throw new Error('Condominio no encontrado');
    }
    item.condoId = condoId;
  }
  const contactIds = resolveContactIds(data, payload);
  if (contactIds) item.contactIds = contactIds;
  item.updatedAt = nowIso();
  save(userId, data);
  return item;
}

/**
 * Mueve tarjeta. Limpia waitFors al salir de Esperando.
 * Siguientes acciones: opcionales.
 * Después exige dueDate; si es hoy → Hoy (sin pisar la fecha a menos que sea Hecho).
 * Hecho: congela dueDate = día del cierre y setea doneAt.
 * Si frequency weekly/monthly: spawnea la siguiente con dueDate + intervalo.
 */
function moveItem(userId, payload) {
  const data = load(userId);
  const id = String(payload.id || '');
  const item = data.items.find((it) => it.id === id);
  if (!item) throw new Error('Ítem no encontrado');

  let status = normalizeStatus(payload.status);
  const prevStatus = item.status;
  // Guardar dueDate de esta corrida antes de congelar en Hecho (ancla de la próxima).
  const prevDue = item.dueDate ? String(item.dueDate).slice(0, 10) : null;
  applyNextActionsFromPayload(item, payload);
  if (status === 'esperando') {
    applyWaitForsFromPayload(item, payload);
  }
  if (status !== 'hecho' && payload.dueDate != null) {
    item.dueDate = String(payload.dueDate).slice(0, 10) || null;
  }

  if (status === 'esperando' && !hasWaitFors(item)) {
    throw new Error('En Esperando, agregá al menos un pendiente de espera');
  }

  if (status === 'despues') {
    if (!item.dueDate) {
      throw new Error('En Después, poné una fecha');
    }
    if (item.dueDate === todayIsoDate()) {
      status = 'hoy';
    }
  }

  let clearedWait = null;
  if (prevStatus === 'esperando' && status !== 'esperando') {
    const summary = waitForsSummary(item);
    if (summary.length) clearedWait = summary.join('; ');
    item.waitFors = [];
  }

  let spawned = null;
  if (status === 'hecho') {
    const baseForNext = prevDue || todayIsoDate();
    item.doneAt = nowIso();
    // Conservar dueDate original para reabrir y para ver la fecha límite en Hechas.
    if (prevStatus !== 'hecho') {
      spawned = spawnRecurringFrom(data, item, baseForNext);
    }
  } else if (prevStatus === 'hecho' && status !== 'hecho') {
    item.doneAt = null;
    item.status = openStatusForDue(item.dueDate);
    status = item.status;
  }

  item.status = status;
  item.updatedAt = nowIso();
  save(userId, data);
  return { item, clearedWait, spawned };
}

/** list: nextActions | waitFors */
function toggleAction(userId, payload) {
  const data = load(userId);
  const item = data.items.find((it) => it.id === String(payload.id || ''));
  if (!item) throw new Error('Ítem no encontrado');
  const listName = payload.list === 'waitFors' ? 'waitFors' : 'nextActions';
  const actionId = String(payload.actionId || '');
  const act = (item[listName] || []).find((a) => a.id === actionId);
  if (!act) throw new Error(listName === 'waitFors' ? 'Pendiente no encontrado' : 'Acción no encontrada');
  if (payload.done === undefined) act.done = !act.done;
  else act.done = !!payload.done;
  item.updatedAt = nowIso();
  save(userId, data);
  return item;
}

function deleteItem(userId, itemId) {
  const data = load(userId);
  const before = data.items.length;
  data.items = data.items.filter((it) => it.id !== itemId);
  if (data.items.length === before) throw new Error('Ítem no encontrado');
  save(userId, data);
  return true;
}

module.exports = {
  STATUSES,
  RETENTION_DAYS,
  DEFAULT_ORIGENES,
  DEFAULT_ROLES,
  DEFAULT_FORMAS_PAGO,
  emptyData,
  resetUserData,
  wipeAllToDefaults,
  getSnapshot,
  saveCondo,
  deleteCondo,
  saveOrigen,
  deleteOrigen,
  saveRole,
  deleteRole,
  saveFormaPago,
  deleteFormaPago,
  saveCajaMov,
  setCajaReembolso,
  deleteCajaMov,
  saveContact,
  deleteContact,
  moveCatalog,
  createItem,
  updateItem,
  moveItem,
  toggleAction,
  deleteItem,
};

/**
 * Yurguen: reset local de cuentas (desarrollo).
 * Uso: node scripts/reset-dev-users.js
 * Crea yurguen_hernandez (opera y administra). Borra budgets.
 */
const fs = require('fs');
const path = require('path');
const usersAuth = require('../lib/users-auth');

const ROOT = path.join(__dirname, '..');
const USERS_FILE = path.join(ROOT, 'data', 'users.local.json');
const BUDGETS_DIR = path.join(ROOT, 'data', 'budgets');

function wipeBudgets() {
  if (!fs.existsSync(BUDGETS_DIR)) {
    fs.mkdirSync(BUDGETS_DIR, { recursive: true });
    return;
  }
  fs.readdirSync(BUDGETS_DIR).forEach((f) => {
    if (f.endsWith('.json')) fs.unlinkSync(path.join(BUDGETS_DIR, f));
  });
}

function makeUser(opts) {
  const cred = usersAuth.hashPassword(opts.password);
  const u = {
    id: usersAuth.uid(),
    username: opts.username,
    displayName: opts.displayName,
    role: 'user',
    active: true,
    email: usersAuth.normalizeEmail(opts.email || ''),
    phone: usersAuth.normalizePhone(opts.phone || ''),
    modules: usersAuth.normalizeModules(opts.modules, 'user', opts.username),
    billingDayStart: 1,
    passwordSalt: cred.salt,
    passwordHash: cred.hash,
    createdAt: new Date().toISOString(),
  };
  return usersAuth.normalizeUserRecord(u);
}

wipeBudgets();
const store = {
  seedVersion: 6,
  users: [
    makeUser({
      username: usersAuth.OWNER_USERNAME,
      displayName: 'Yurguen',
      password: 'Gunner00',
      email: 'yurguen@exhatech.com',
      modules: { contabilidad: true, bitacora: true, inventario: false },
    }),
  ],
};
fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
fs.writeFileSync(USERS_FILE, JSON.stringify(store, null, 2), 'utf8');
console.log('OK — cuentas reseteadas (seed v6):');
console.log('  yurguen_hernandez → Contabilidad + Bitácora + Administración / Gunner00');
console.log('Budgets borrados.');

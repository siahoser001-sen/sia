// scripts/limpiar-datos.js
// Uso:
//   node scripts/limpiar-datos.js             -> DRY-RUN (no borra nada)
//   node scripts/limpiar-datos.js --confirmar -> ejecuta limpieza real
//
// Deja solo el usuario superadmin y elimina datos generados por demás roles,
// deduciendo tablas/FKs desde la BD (esquema aplicado por database/*.sql).
// No expone rutas/endpoints.

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
require('dotenv').config();

const CONFIRMAR = process.argv.includes('--confirmar');
const ROOT = path.resolve(__dirname, '..');
const STORAGE_DIRS = [path.join(ROOT, 'storage'), path.join(ROOT, 'storage_privado')];
const STATIC_FONDOS = path.resolve(ROOT, 'frontend', 'static', 'fondos');

function qid(name) { return '`' + String(name).replace(/`/g, '``') + '`'; }

async function main() {
  const dbName = process.env.DB_NAME || 'sia_db';
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: dbName,
    charset: 'utf8mb4',
  });

  let inTx = false;
  try {
    const [tableRows] = await conn.query(
      "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'",
      [dbName]
    );
    const tables = tableRows.map(r => r.TABLE_NAME).sort();
    if (!tables.length) { console.error('No se encontraron tablas.'); process.exit(1); }
    const hasUsuarios = tables.includes('usuarios');

    let superadmins = [];
    if (hasUsuarios) {
      const [sa] = await conn.query("SELECT id, nombres, apellidos, email, rol, activo FROM usuarios WHERE rol = 'superadmin' ORDER BY created_at, id");
      superadmins = sa;
    }
    if (superadmins.length !== 1) {
      console.log('ABORTADO: se esperaba exactamente 1 superadmin.');
      if (hasUsuarios) {
        const [all] = await conn.query('SELECT id, nombres, apellidos, email, rol, activo FROM usuarios ORDER BY rol, email');
        console.table(all);
      } else { console.log('No existe tabla usuarios.'); }
      await conn.end(); process.exit(2);
    }
    const superId = superadmins[0].id;

    const [cols] = await conn.query(
      "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?",
      [dbName]
    );
    const colsByTable = new Map();
    for (const c of cols) {
      if (!colsByTable.has(c.TABLE_NAME)) colsByTable.set(c.TABLE_NAME, []);
      colsByTable.get(c.TABLE_NAME).push(c);
    }
    const [fks] = await conn.query(
      `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
       FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
      [dbName]
    );

    const userRefCols = new Map();
    for (const fk of fks) {
      if (fk.REFERENCED_TABLE_NAME === 'usuarios') {
        if (!userRefCols.has(fk.TABLE_NAME)) userRefCols.set(fk.TABLE_NAME, new Set());
        userRefCols.get(fk.TABLE_NAME).add(fk.COLUMN_NAME);
      }
    }
    for (const [t, tcols] of colsByTable.entries()) {
      for (const c of tcols) {
        if (/(_id|Id)$/.test(c.COLUMN_NAME) && /usuario|docente|estudiante|acudiente|autor|destinatario|remitente|creado_por|subido_por|registrado_por|revisado_por|emisor|receptor|invitado_por|expulsado_por|solicitante|aprobado_por/i.test(c.COLUMN_NAME)) {
          if (!userRefCols.has(t)) userRefCols.set(t, new Set());
          userRefCols.get(t).add(c.COLUMN_NAME);
        }
      }
    }

    const PRESERVE_DATA = new Set(['areas','instituciones','configuracion','grados','grupos','materias','periodos_academicos','schema_migrations','roles'].filter(t => tables.includes(t)));
    const NEVER_TOUCH = new Set(['schema_migrations'].filter(t => tables.includes(t)));

    const before = {};
    for (const t of tables) {
      const [[r]] = await conn.query('SELECT COUNT(*) AS c FROM ' + qid(t));
      before[t] = Number(r.c);
    }

    // refs de archivos a conservar (superadmin / catálogo)
    const referencedPaths = new Set();
    const addRef = (pval) => {
      if (!pval || typeof pval !== 'string') return;
      const norm = pval.replace(/\\/g, '/');
      referencedPaths.add(path.resolve(ROOT, norm));
      referencedPaths.add(path.basename(norm));
    };
    if (tables.includes('archivos')) {
      try {
        const acols = (colsByTable.get('archivos') || []).map(c => c.COLUMN_NAME);
        const pick = ['ruta_storage','nombre_storage','ruta','path','url','archivo'].filter(c => acols.includes(c));
        if (pick.length) {
          const [ars] = await conn.query('SELECT ' + pick.map(qid).join(',') + ' FROM archivos');
          for (const r of ars) for (const k of pick) addRef(r[k]);
        }
      } catch (_) {}
    }
    if (hasUsuarios) {
      const ucols = (colsByTable.get('usuarios') || []).map(c => c.COLUMN_NAME);
      const pickU = ['foto_url','avatar','foto'].filter(c => ucols.includes(c));
      if (pickU.length) {
        const [ur] = await conn.query('SELECT ' + pickU.map(qid).join(',') + ' FROM usuarios WHERE id = ?', [superId]);
        for (const r of ur) for (const k of pickU) addRef(r[k]);
      }
    }
    if (tables.includes('instituciones')) {
      try {
        const icols = (colsByTable.get('instituciones') || []).map(c => c.COLUMN_NAME);
        const pickI = ['logo_url','logo'].filter(c => icols.includes(c));
        if (pickI.length) {
          const [ir] = await conn.query('SELECT ' + pickI.map(qid).join(',') + ' FROM instituciones');
          for (const r of ir) for (const k of pickI) addRef(r[k]);
        }
      } catch (_) {}
    }

    const actions = [];
    await conn.beginTransaction(); inTx = true;
    await conn.query('SET FOREIGN_KEY_CHECKS=0');

    // 1) Nullificar referencias a usuarios no-superadmin en tablas preservadas y grupos.director_id
    for (const t of tables) {
      if (NEVER_TOUCH.has(t) || t === 'usuarios') continue;
      const refs = userRefCols.get(t);
      if (!refs || !refs.size) continue;
      for (const col of refs) {
        try {
          const [res] = await conn.query(
            'UPDATE ' + qid(t) + ' SET ' + qid(col) + ' = NULL WHERE ' + qid(col) + ' IS NOT NULL AND ' + qid(col) + ' <> ?',
            [superId]
          );
          if (res.affectedRows) actions.push({ tabla: t, tipo: 'NULL', detalle: col, afectadas: res.affectedRows });
        } catch (_) { /* NOT NULL u otra restricción: se resolverá borrando filas */ }
      }
    }

    // 2) Borrar filas dependientes de usuarios no-superadmin en tablas NO preservadas
    for (const t of tables) {
      if (NEVER_TOUCH.has(t) || PRESERVE_DATA.has(t) || t === 'usuarios') continue;
      const refs = userRefCols.get(t);
      if (refs && refs.size) {
        const conds = [...refs].map(c => qid(c) + ' IS NOT NULL AND ' + qid(c) + ' <> ?').join(' OR ');
        const params = [...refs].map(() => superId);
        const [res] = await conn.query('DELETE FROM ' + qid(t) + ' WHERE ' + conds, params);
        if (res.affectedRows) actions.push({ tabla: t, tipo: 'DELETE', detalle: 'filas no-superadmin', afectadas: res.affectedRows });
      } else {
        const [res] = await conn.query('DELETE FROM ' + qid(t));
        if (res.affectedRows) actions.push({ tabla: t, tipo: 'DELETE', detalle: 'vaciar datos de roles', afectadas: res.affectedRows });
      }
    }

    // 3) Borrar usuarios no-superadmin
    if (hasUsuarios) {
      const [res] = await conn.query('DELETE FROM usuarios WHERE id <> ?', [superId]);
      actions.push({ tabla: 'usuarios', tipo: 'DELETE', detalle: 'usuarios no superadmin', afectadas: res.affectedRows });
    }

    const after = {};
    for (const t of tables) {
      const [[r]] = await conn.query('SELECT COUNT(*) AS c FROM ' + qid(t));
      after[t] = Number(r.c);
    }

    let removedFilesCount = 0;
    if (!CONFIRMAR) {
      await conn.rollback(); inTx = false;
      await conn.query('SET FOREIGN_KEY_CHECKS=1');
    } else {
      await conn.query('SET FOREIGN_KEY_CHECKS=1');
      await conn.commit(); inTx = false;

      // 6) Reset AUTO_INCREMENT de tablas vaciadas
      for (const t of tables) {
        if (after[t] === 0 && before[t] > 0) {
          try { await conn.query('ALTER TABLE ' + qid(t) + ' AUTO_INCREMENT = 1'); } catch (_) {}
        }
      }

      // 5) Borrar archivos en storage* sin registro (conservar fondos estáticos y referenciados)
      const walk = (dir) => {
        if (!fs.existsSync(dir)) return [];
        let out = [];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) out = out.concat(walk(full)); else out.push(full);
        }
        return out;
      };
      for (const dir of STORAGE_DIRS) {
        if (!fs.existsSync(dir)) continue;
        for (const file of walk(dir)) {
          const abs = path.resolve(file);
          if (abs.startsWith(STATIC_FONDOS)) continue;
          if (referencedPaths.has(abs) || referencedPaths.has(path.basename(abs))) continue;
          try { fs.unlinkSync(abs); removedFilesCount++; } catch (_) {}
        }
      }
      const pruneEmpty = (dir, rootDir) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) pruneEmpty(path.join(dir, entry.name), rootDir);
        }
        if (path.resolve(dir) !== path.resolve(rootDir)) {
          try { if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir); } catch (_) {}
        }
      };
      for (const dir of STORAGE_DIRS) pruneEmpty(dir, dir);
    }

    const report = tables.map(t => ({
      tabla: t,
      filas_antes: before[t],
      se_borrarian: Math.max(0, before[t] - after[t]),
      filas_despues: CONFIRMAR ? after[t] : before[t],
    }));

    console.log(CONFIRMAR ? '\nEJECUTADO (--confirmar): limpieza aplicada.' : '\nDRY-RUN (sin cambios). Use --confirmar para aplicar.');
    console.log('Superadmin conservado: ' + superadmins[0].email + ' (' + superadmins[0].id + ')');
    console.table(report);

    if (CONFIRMAR) console.log('\nArchivos de storage eliminados (sin registro): ' + removedFilesCount);

    const [[saCheck]] = await conn.query("SELECT id, email, rol, activo, (password_hash IS NOT NULL AND password_hash <> '') AS tiene_hash FROM usuarios WHERE id = ?", [superId]);
    const [[saCount]] = await conn.query('SELECT COUNT(*) AS c FROM usuarios');
    console.log('\nVerificacion superadmin (consulta, clave no modificada):');
    console.table([{ id: saCheck?.id, email: saCheck?.email, rol: saCheck?.rol, activo: !!saCheck?.activo, tiene_hash: !!saCheck?.tiene_hash, total_usuarios: Number(saCount.c) }]);
    console.log('Solo existe el superadmin: ' + (Number(saCount.c) === 1 && saCheck?.rol === 'superadmin' ? 'SI' : 'NO'));

    await conn.end();
    process.exit(0);
  } catch (err) {
    try { if (inTx) await conn.rollback(); } catch (_) {}
    try { await conn.query('SET FOREIGN_KEY_CHECKS=1'); } catch (_) {}
    console.error('ERROR: ' + err.message);
    console.error(err.stack);
    try { await conn.end(); } catch (_) {}
    process.exit(1);
  }
}

main();

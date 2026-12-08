// ============================================================
//  tareas-entrega.util.js — Reglas compartidas por las entregas
//  de tareas y sus archivos (tareas.controller.js y
//  tareas-entrega-archivos.controller.js).
// ============================================================

const pool = require('../config/db');
const fs   = require('fs');
const {
  materiaPerteneceAlGrado,
  docenteAsignadoEnGrado,
} = require('./materias-grado.util');

const MAX_ARCHIVOS_ENTREGA = 5;

// Borra archivos temporales de multer (o binarios ya guardados) sin
// romper si no existen. Acepta un archivo o un arreglo de archivos.
async function limpiarArchivosTemporales(files = []) {
  const lista = Array.isArray(files) ? files : [files];
  for (const file of lista) {
    if (!file?.path) continue;
    try {
      await fs.promises.unlink(file.path);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error('No se pudo limpiar el archivo temporal:', err.message);
      }
    }
  }
}

function soloFecha(valor) {
  if (!valor) return null;
  if (valor instanceof Date) return valor.toISOString().slice(0, 10);
  return String(valor).slice(0, 10);
}

function hoyISO() {
  return new Date().toISOString().slice(0, 10);
}

function normalizarFechaHora(valor) {
  const texto = String(valor || '').trim();
  const partes = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(texto);
  if (!partes) return null;

  const anio = Number(partes[1]);
  const mes = Number(partes[2]);
  const dia = Number(partes[3]);
  const tieneHora = partes[4] !== undefined;
  const hora = tieneHora ? Number(partes[4]) : 23;
  const minuto = tieneHora ? Number(partes[5]) : 59;
  const segundo = tieneHora ? (partes[6] === undefined ? 0 : Number(partes[6])) : 59;
  const fecha = new Date(anio, mes - 1, dia, hora, minuto, segundo);
  if (fecha.getFullYear() !== anio || fecha.getMonth() !== mes - 1 || fecha.getDate() !== dia
    || fecha.getHours() !== hora || fecha.getMinutes() !== minuto || fecha.getSeconds() !== segundo) {
    return null;
  }

  return `${partes[1]}-${partes[2]}-${partes[3]} ${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}:${String(segundo).padStart(2, '0')}`;
}

function fechaLimitePasada(valor, ahora = new Date()) {
  const limite = valor instanceof Date
    ? valor
    : new Date(String(valor || '').replace(' ', 'T'));
  if (Number.isNaN(limite.getTime())) throw new Error('La fecha límite almacenada no es válida.');
  return ahora.getTime() > limite.getTime();
}

async function obtenerTarea(tareaId) {
  const [rows] = await pool.query(`SELECT * FROM tareas WHERE id = ? LIMIT 1`, [tareaId]);
  return rows.length ? rows[0] : null;
}

async function obtenerPeriodo(periodoId) {
  if (!periodoId) return null;
  const [rows] = await pool.query(
    `SELECT id, nombre, anio_lectivo, fecha_inicio, fecha_fin
     FROM periodos_academicos WHERE id = ? LIMIT 1`,
    [periodoId]
  );
  return rows.length ? rows[0] : null;
}

function periodoAbierto(periodo, hoy = hoyISO()) {
  if (!periodo) return false;
  return hoy >= soloFecha(periodo.fecha_inicio) && hoy <= soloFecha(periodo.fecha_fin);
}

async function estudianteMatriculado(estudianteId, gradoId) {
  const [rows] = await pool.query(
    `SELECT 1 FROM matriculas
     WHERE estudiante_id = ? AND grado_id = ? AND estado = 'activa' LIMIT 1`,
    [estudianteId, gradoId]
  );
  return rows.length > 0;
}

async function tareaDelGradoMateria(tarea, materiaId, gradoId) {
  if (!tarea) return false;
  if (gradoId && tarea.grado_id !== gradoId) return false;
  if (materiaId && tarea.materia_id !== materiaId) return false;
  return true;
}

// Mismo criterio que _puedeVerTareas de tareas.controller.js:
// admin/superadmin de la institución, docente asignado a la materia
// en el grado de la tarea o director de ese grado.
async function puedeVerEntregas(usuario, tarea) {
  const [rows] = await pool.query(
    `SELECT m.id, m.institucion_id FROM materias m WHERE m.id = ? LIMIT 1`,
    [tarea.materia_id]
  );
  if (!rows.length) return false;
  const materia = rows[0];
  if (usuario.rol === 'superadmin') return true;
  if (usuario.rol === 'admin') return materia.institucion_id === usuario.institucion_id;
  if (usuario.rol === 'docente') {
    const [director] = await pool.query(
      `SELECT 1 FROM grados WHERE id = ? AND director_id = ? LIMIT 1`,
      [tarea.grado_id, usuario.id]
    );
    if (director.length) return true;
    if (!(await materiaPerteneceAlGrado(pool, materia.id, tarea.grado_id))) return false;
    return docenteAsignadoEnGrado(pool, materia.id, usuario.id, tarea.grado_id);
  }
  return false;
}

function normalizarArchivo(row) {
  return {
    id: row.id,
    nombre_original: row.nombre_original,
    mime_type: row.mime_type,
    extension: String(row.nombre_original || '').split('.').pop().toLowerCase(),
    tamanio_bytes: row.tamanio_bytes,
    creado_en: row.creado_en,
    url: `/api/tareas/${row.tarea_id}/entrega/archivos/${row.id}`,
  };
}

// Archivos de una entrega concreta.
async function archivosDeEntrega(entregaId) {
  const [rows] = await pool.query(
    `SELECT ea.archivo_id AS id, ar.nombre_original, ar.mime_type, ar.tamanio_bytes,
            ea.creado_en, e.tarea_id
     FROM entregas_archivos ea
     JOIN archivos ar ON ar.id = ea.archivo_id
     JOIN entregas_tareas e ON e.id = ea.entrega_id
     WHERE ea.entrega_id = ?
     ORDER BY ea.creado_en ASC`,
    [entregaId]
  );
  return rows.map(normalizarArchivo);
}

// Archivos de todas las entregas de una tarea, agrupados por estudiante.
async function archivosPorTarea(tareaId, gradoId = null, materiaId = null) {
  const condiciones = ['e.tarea_id = ?'];
  const params = [tareaId];
  if (gradoId) { condiciones.push('e.grado_id = ?'); params.push(gradoId); }
  if (materiaId) { condiciones.push('e.materia_id = ?'); params.push(materiaId); }
  const [rows] = await pool.query(
    `SELECT e.estudiante_id, ea.archivo_id AS id, ar.nombre_original, ar.mime_type,
            ar.tamanio_bytes, ea.creado_en, e.tarea_id
     FROM entregas_tareas e
     JOIN entregas_archivos ea ON ea.entrega_id = e.id
     JOIN archivos ar ON ar.id = ea.archivo_id
     WHERE ${condiciones.join(' AND ')}
     ORDER BY ea.creado_en ASC`,
    params
  );
  const mapa = {};
  for (const row of rows) {
    if (!mapa[row.estudiante_id]) mapa[row.estudiante_id] = [];
    mapa[row.estudiante_id].push(normalizarArchivo(row));
  }
  return mapa;
}

// Archivos del estudiante en todas las tareas publicadas de su grado,
// agrupados por tarea (una sola consulta para el listado del estudiante).
async function archivosPorEstudianteGrado(estudianteId, gradoId, materiaId = null) {
  const condiciones = ['e.estudiante_id = ?', 'e.grado_id = ?'];
  const params = [estudianteId, gradoId];
  if (materiaId) { condiciones.push('e.materia_id = ?'); params.push(materiaId); }
  const [rows] = await pool.query(
    `SELECT e.tarea_id, ea.archivo_id AS id, ar.nombre_original, ar.mime_type,
            ar.tamanio_bytes, ea.creado_en
     FROM entregas_tareas e
     JOIN entregas_archivos ea ON ea.entrega_id = e.id
     JOIN archivos ar ON ar.id = ea.archivo_id
     WHERE ${condiciones.join(' AND ')}
     ORDER BY ea.creado_en ASC`,
    params
  );
  const mapa = {};
  for (const row of rows) {
    if (!mapa[row.tarea_id]) mapa[row.tarea_id] = [];
    mapa[row.tarea_id].push(normalizarArchivo(row));
  }
  return mapa;
}

async function contarArchivosEntrega(entregaId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS total FROM entregas_archivos WHERE entrega_id = ?`,
    [entregaId]
  );
  return Number(rows[0]?.total || 0);
}

module.exports = {
  MAX_ARCHIVOS_ENTREGA,
  limpiarArchivosTemporales,
  soloFecha,
  hoyISO,
  normalizarFechaHora,
  fechaLimitePasada,
  obtenerTarea,
  obtenerPeriodo,
  periodoAbierto,
  estudianteMatriculado,
  tareaDelGradoMateria,
  puedeVerEntregas,
  archivosDeEntrega,
  archivosPorTarea,
  archivosPorEstudianteGrado,
  contarArchivosEntrega,
};

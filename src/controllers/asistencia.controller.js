// ============================================================
//  asistencia.controller.js — MySQL
//  Registro diario de asistencia por materia, con upsert
//  (un docente puede corregir la asistencia del mismo día).
// ============================================================

const pool = require('../config/db');
const { randomUUID } = require('crypto');
const { notificarReporte } = require('../services/reporte-update.service');
const {
  materiaPerteneceAlGrado,
  docenteAsignadoEnGrado,
} = require('../utils/materias-grado.util');

const ESTADOS_VALIDOS = ['presente', 'ausente', 'tarde', 'excusado'];

// ────────────────────────────────────────────────────────────
//  POST /api/asistencia  (docente)
//  body: { materia_id, grado_id, fecha, registros: [{ estudiante_id, estado, observacion? }] }
//  Registro masivo — un docente pasa lista completa de una vez.
// ────────────────────────────────────────────────────────────
exports.registrarMasivo = async (req, res) => {
  const { materia_id, grado_id, fecha, registros } = req.body;

  if (!materia_id || !grado_id || !fecha || !Array.isArray(registros) || registros.length === 0) {
    return res.status(400).json({ ok: false, mensaje: 'materia_id, grado_id, fecha y registros[] son obligatorios.' });
  }
  for (const r of registros) {
    if (!r.estudiante_id || !ESTADOS_VALIDOS.includes(r.estado)) {
      return res.status(400).json({
        ok: false,
        mensaje: `Cada registro necesita estudiante_id y un estado válido (${ESTADOS_VALIDOS.join(', ')}).`,
      });
    }
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    if (!(await docenteAsignadoEnGrado(conn, materia_id, req.usuario.id, grado_id))
      || !(await materiaPerteneceAlGrado(conn, materia_id, grado_id))) {
      await conn.rollback();
      return res.status(403).json({ ok: false, mensaje: 'No dictas esta materia en ese grado.' });
    }

    const [matriculados] = await conn.query(
      `SELECT estudiante_id FROM matriculas WHERE grado_id = ? AND estado = 'activa'`,
      [grado_id]
    );
    const idsValidos = new Set(matriculados.map((m) => m.estudiante_id));

    const invalidos = registros.filter((r) => !idsValidos.has(r.estudiante_id));
    if (invalidos.length) {
      await conn.rollback();
      return res.status(400).json({
        ok: false,
        mensaje: 'Algunos estudiantes no están matriculados activos en ese grado.',
        estudiantes_invalidos: invalidos.map((r) => r.estudiante_id),
      });
    }

    // Una sola sentencia multi-fila con upsert en lugar de un INSERT por
    // estudiante: para un grado de 30+ estudiantes esto reduce 30+ round-trips
    // a la BD a uno solo (menos CPU/red del servidor de BD y del backend).
    const params = [];
    for (const r of registros) {
      params.push(randomUUID(), r.estudiante_id, materia_id, grado_id, req.usuario.id, fecha, r.estado, r.observacion || null);
    }
    await conn.query(
      `INSERT INTO asistencia (id, estudiante_id, materia_id, grado_id, docente_id, fecha, estado, observacion)
       VALUES ${registros.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
       ON DUPLICATE KEY UPDATE
         estado = VALUES(estado),
         observacion = VALUES(observacion),
         docente_id = VALUES(docente_id)`,
      params
    );

    await conn.commit();

    // El reporte de cada estudiante (y el de sus acudientes) se refresca
    // en vivo. Se deduplica porque un mismo estudiante puede repetirse.
    const io = req.app.get('io');
    for (const estId of new Set(registros.map((r) => r.estudiante_id))) {
      await notificarReporte(io, estId, { motivo: 'asistencia', materia_id });
    }

    return res.status(201).json({ ok: true, mensaje: `Asistencia registrada para ${registros.length} estudiante(s).` });

  } catch (err) {
    await conn.rollback();
    console.error('registrarMasivo asistencia:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/asistencia/materia/:materiaId?fecha=YYYY-MM-DD&grado_id=  (docente dueño, admin)
// ────────────────────────────────────────────────────────────
exports.obtenerPorFecha = async (req, res) => {
  const { materiaId } = req.params;
  const { fecha, grado_id: gradoId } = req.query;

  if (!fecha || !gradoId) {
    return res.status(400).json({ ok: false, mensaje: 'Los parámetros fecha y grado_id son obligatorios.' });
  }

  try {
    if (!(await materiaPerteneceAlGrado(pool, materiaId, gradoId))) {
      return res.status(404).json({ ok: false, mensaje: 'La materia no pertenece a ese grado.' });
    }
    if (req.usuario.rol === 'docente') {
      const dicta = await docenteAsignadoEnGrado(pool, materiaId, req.usuario.id, gradoId);
      if (!dicta) {
        return res.status(403).json({ ok: false, mensaje: 'No dictas esta materia en ese grado.' });
      }
    }

    const [rows] = await pool.query(
      `SELECT a.id, a.estado, a.observacion, a.grado_id, u.id AS estudiante_id, u.nombres, u.apellidos
       FROM asistencia a
       JOIN usuarios u ON u.id = a.estudiante_id
       WHERE a.materia_id = ? AND a.grado_id = ? AND a.fecha = ?
       ORDER BY u.apellidos, u.nombres`,
      [materiaId, gradoId, fecha]
    );
    return res.json({ ok: true, total: rows.length, asistencia: rows });
  } catch (err) {
    console.error('obtenerPorFecha:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/asistencia/estudiante/:estudianteId?materia_id=&grado_id=&desde=&hasta=
//  admin/superadmin, docente (dueño materia), acudiente (su hijo), estudiante (self)
// ────────────────────────────────────────────────────────────
exports.historialEstudiante = async (req, res) => {
  const { estudianteId } = req.params;
  const { materia_id, grado_id: gradoId, desde, hasta } = req.query;
  const { rol, id: usuarioId } = req.usuario;

  try {
    if (rol === 'estudiante' && usuarioId !== estudianteId) {
      return res.status(403).json({ ok: false, mensaje: 'No puedes ver la asistencia de otro estudiante.' });
    }
    if (rol === 'acudiente') {
      const [rel] = await pool.query(
        `SELECT 1 FROM acudientes_estudiantes WHERE acudiente_id = ? AND estudiante_id = ?`,
        [usuarioId, estudianteId]
      );
      if (!rel.length) {
        return res.status(403).json({ ok: false, mensaje: 'No eres acudiente registrado de este estudiante.' });
      }
    }
    if (materia_id && gradoId && !(await materiaPerteneceAlGrado(pool, materia_id, gradoId))) {
      return res.status(404).json({ ok: false, mensaje: 'La materia no pertenece a ese grado.' });
    }
    if (rol === 'docente' && materia_id) {
      if (!gradoId) {
        return res.status(400).json({ ok: false, mensaje: 'grado_id es obligatorio para consultar esta materia.' });
      }
      if (!(await docenteAsignadoEnGrado(pool, materia_id, usuarioId, gradoId))) {
        return res.status(403).json({ ok: false, mensaje: 'No dictas esta materia en ese grado.' });
      }
    }

    let sql = `SELECT id, materia_id, grado_id, fecha, estado, observacion FROM asistencia WHERE estudiante_id = ?`;
    const params = [estudianteId];
    if (materia_id) { sql += ` AND materia_id = ?`; params.push(materia_id); }
    if (gradoId) { sql += ` AND grado_id = ?`; params.push(gradoId); }
    if (desde)      { sql += ` AND fecha >= ?`;      params.push(desde); }
    if (hasta)      { sql += ` AND fecha <= ?`;      params.push(hasta); }
    sql += ` ORDER BY fecha DESC`;

    const [rows] = await pool.query(sql, params);
    return res.json({ ok: true, total: rows.length, asistencia: rows });
  } catch (err) {
    console.error('historialEstudiante:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/asistencia/resumen/:estudianteId/materia/:materiaId
//  Conteo por estado + % de asistencia (presente+tarde sobre el total).
// ────────────────────────────────────────────────────────────
exports.resumenEstudiante = async (req, res) => {
  const { estudianteId, materiaId } = req.params;
  const { grado_id: gradoId } = req.query;
  const { rol, id: usuarioId } = req.usuario;

  try {
    if (!gradoId) {
      return res.status(400).json({ ok: false, mensaje: 'grado_id es obligatorio para resumir la asistencia de esta materia.' });
    }
    if (!(await materiaPerteneceAlGrado(pool, materiaId, gradoId))) {
      return res.status(404).json({ ok: false, mensaje: 'La materia no pertenece a ese grado.' });
    }
    // Mismas reglas de autorización que historialEstudiante
    if (rol === 'estudiante' && usuarioId !== estudianteId) {
      return res.status(403).json({ ok: false, mensaje: 'No puedes ver la asistencia de otro estudiante.' });
    }
    if (rol === 'acudiente') {
      const [rel] = await pool.query(
        `SELECT 1 FROM acudientes_estudiantes WHERE acudiente_id = ? AND estudiante_id = ?`,
        [usuarioId, estudianteId]
      );
      if (!rel.length) {
        return res.status(403).json({ ok: false, mensaje: 'No eres acudiente registrado de este estudiante.' });
      }
    }
    if (rol === 'docente') {
      const dicta = await docenteAsignadoEnGrado(pool, materiaId, usuarioId, gradoId);
      if (!dicta) {
        return res.status(403).json({ ok: false, mensaje: 'No dictas esta materia en ese grado.' });
      }
    }

    const [rows] = await pool.query(
      `SELECT estado, COUNT(*) AS total FROM asistencia
       WHERE estudiante_id = ? AND materia_id = ? AND grado_id = ?
       GROUP BY estado`,
      [estudianteId, materiaId, gradoId]
    );

    const conteo = { presente: 0, ausente: 0, tarde: 0, excusado: 0 };
    let totalClases = 0;
    for (const r of rows) {
      conteo[r.estado] = r.total;
      totalClases += r.total;
    }
    const porcentaje = totalClases > 0
      ? Number((((conteo.presente + conteo.tarde) / totalClases) * 100).toFixed(1))
      : null;

    return res.json({ ok: true, total_clases: totalClases, conteo, porcentaje_asistencia: porcentaje });
  } catch (err) {
    console.error('resumenEstudiante:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

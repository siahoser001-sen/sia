// ============================================================
//  notas.controller.js — MySQL
//  Registro de notas por estudiante/materia/periodo.
//  Regla de negocio clave: la suma de peso_pct de todas las notas
//  de un mismo estudiante+materia+periodo no puede superar 100.
// ============================================================

const pool = require('../config/db');
const { randomUUID } = require('crypto');
const { crearNotificacion } = require('../services/notificacion.service');
const { notificarReporte } = require('../services/reporte-update.service');
const { publicarMensajeSistema } = require('../services/chat-grado.service'); // Ronda F (F5)
const {
  materiaPerteneceAlGrado,
  docenteAsignadoEnGrado,
  gradosDocenteMateria,
  gradosActivosEstudianteEnMateria,
} = require('../utils/materias-grado.util');

// Verifica que el docente autenticado dicte esa materia en ese periodo,
// y devuelve el grado_id correspondiente (lo necesitamos para validar
// que el estudiante esté matriculado ahí).
async function obtenerGradoDeDocente(conn, docenteId, materiaId, periodoId, estudianteId) {
  const grados = await gradosDocenteMateria(conn, materiaId, docenteId, periodoId);
  if (!grados.length) return null;
  const [matriculas] = await conn.query(
    `SELECT grado_id FROM matriculas
     WHERE estudiante_id = ? AND estado = 'activa'`,
    [estudianteId]
  );
  return grados.find(gradoId => matriculas.some(m => m.grado_id === gradoId)) || null;
}

async function sumaPesoActual(conn, estudianteId, materiaId, gradoId, periodoId, excluirNotaId = null) {
  const params = [estudianteId, materiaId, gradoId, periodoId];
  let sql = `SELECT COALESCE(SUM(peso_pct), 0) AS total FROM notas
             WHERE estudiante_id = ? AND materia_id = ? AND grado_id = ? AND periodo_id = ?`;
  if (excluirNotaId) {
    sql += ` AND id != ?`;
    params.push(excluirNotaId);
  }
  const [[{ total }]] = await conn.query(sql, params);
  return Number(total);
}

// ────────────────────────────────────────────────────────────
//  POST /api/notas  (docente)
// ────────────────────────────────────────────────────────────
exports.crear = async (req, res) => {
  const {
    estudiante_id, materia_id, periodo_id,
    tipo_nota, descripcion, valor, valor_max, peso_pct, fecha_eval, observacion,
  } = req.body;

  if (!estudiante_id || !materia_id || !periodo_id || !tipo_nota || valor === undefined || peso_pct === undefined) {
    return res.status(400).json({
      ok: false,
      mensaje: 'estudiante_id, materia_id, periodo_id, tipo_nota, valor y peso_pct son obligatorios.',
    });
  }
  if (peso_pct <= 0 || peso_pct > 100) {
    return res.status(400).json({ ok: false, mensaje: 'peso_pct debe estar entre 1 y 100.' });
  }
  if ((descripcion || '').length > 255 || (observacion || '').length > 500) {
    return res.status(400).json({ ok: false, mensaje: 'El texto de la descripción u observación es demasiado largo.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const gradoId = await obtenerGradoDeDocente(conn, req.usuario.id, materia_id, periodo_id, estudiante_id);
    if (!gradoId) {
      await conn.rollback();
      return res.status(403).json({ ok: false, mensaje: 'No dictas esta materia en este periodo.' });
    }

    const [matriculado] = await conn.query(
      `SELECT id FROM matriculas WHERE estudiante_id = ? AND grado_id = ? AND estado = 'activa'`,
      [estudiante_id, gradoId]
    );
    if (!matriculado.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'El estudiante no está matriculado activo en tu grado.' });
    }

    const pesoActual = await sumaPesoActual(conn, estudiante_id, materia_id, gradoId, periodo_id);
    if (pesoActual + Number(peso_pct) > 100) {
      await conn.rollback();
      return res.status(400).json({
        ok: false,
        mensaje: `Los pesos de este estudiante en esta materia/periodo ya suman ${pesoActual}%. Con este ítem se pasarían de 100%.`,
      });
    }

    const id = randomUUID();
    await conn.query(
      `INSERT INTO notas
        (id, estudiante_id, materia_id, grado_id, periodo_id, docente_id, tipo_nota, descripcion, valor, valor_max, peso_pct, fecha_eval, observacion)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_DATE), ?)`,
      [id, estudiante_id, materia_id, gradoId, periodo_id, req.usuario.id, tipo_nota, descripcion || null,
       valor, valor_max || 10.00, peso_pct, fecha_eval || null, observacion || null]
    );

    await conn.commit();

    // Aviso al estudiante de su nueva nota (punto 6).
    await crearNotificacion({
      destinatario: estudiante_id,
      tipo:         'nota_publicada',
      titulo:       `Registraron una nota en ${tipo_nota}`,
      mensaje:      `Te registraron una nota de ${valor} en "${descripcion || tipo_nota}" en #nombreinstitucion.`,
      ref_id:       id,
      ref_tabla:    'notas',
    });

    // Chat del grado (Ronda F, F5): aviso de notas publicadas.
    const [[mat]] = await pool.query(`SELECT nombre FROM materias WHERE id = ? LIMIT 1`, [materia_id]);
    await publicarMensajeSistema(gradoId, {
      evento: 'nota_publicada',
      texto: `📝 Notas publicadas de ${mat ? mat.nombre : 'la materia'}: "${descripcion || tipo_nota}" (${valor}/${valor_max || 10}).`,
    });

    // El reporte del estudiante (y el de sus acudientes) se refresca en vivo.
    await notificarReporte(req.app.get('io'), estudiante_id, { motivo: 'nota', ref_id: id });

    return res.status(201).json({ ok: true, mensaje: 'Nota registrada.', id });

  } catch (err) {
    await conn.rollback();
    if (err.errno === 3819 || /chk_valor|chk_peso/.test(err.message || '')) {
      return res.status(400).json({ ok: false, mensaje: 'El valor o el peso no cumplen las reglas de validación.' });
    }
    console.error('crear nota:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// ────────────────────────────────────────────────────────────
//  PUT /api/notas/:id  (docente dueño de la nota)
// ────────────────────────────────────────────────────────────
exports.actualizar = async (req, res) => {
  const { id } = req.params;
  const { valor, valor_max, peso_pct, descripcion, observacion, fecha_eval } = req.body;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [notaActual] = await conn.query(
      `SELECT * FROM notas WHERE id = ? AND docente_id = ?`,
      [id, req.usuario.id]
    );
    if (!notaActual.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Nota no encontrada o no te pertenece.' });
    }
    const nota = notaActual[0];
    const grados = await gradosDocenteMateria(conn, nota.materia_id, req.usuario.id, nota.periodo_id);
    if (!grados.includes(nota.grado_id)) {
      await conn.rollback();
      return res.status(403).json({ ok: false, mensaje: 'Ya no dictas esta materia en el grado activo del estudiante.' });
    }

    if (peso_pct !== undefined) {
      const { estudiante_id, materia_id, periodo_id } = nota;
      const pesoActual = await sumaPesoActual(conn, estudiante_id, materia_id, nota.grado_id, periodo_id, id);
      if (pesoActual + Number(peso_pct) > 100) {
        await conn.rollback();
        return res.status(400).json({
          ok: false,
          mensaje: `Con este cambio, los pesos sumarían más de 100% (actualmente ${pesoActual}% sin contar esta nota).`,
        });
      }
    }

    await conn.query(
      `UPDATE notas
       SET valor = COALESCE(?, valor),
           valor_max = COALESCE(?, valor_max),
           peso_pct = COALESCE(?, peso_pct),
           descripcion = COALESCE(?, descripcion),
           observacion = COALESCE(?, observacion),
           fecha_eval = COALESCE(?, fecha_eval)
       WHERE id = ?`,
      [valor, valor_max, peso_pct, descripcion, observacion, fecha_eval, id]
    );

    await conn.commit();

    await notificarReporte(req.app.get('io'), nota.estudiante_id, { motivo: 'nota', ref_id: id });

    return res.json({ ok: true, mensaje: 'Nota actualizada.' });

  } catch (err) {
    await conn.rollback();
    console.error('actualizar nota:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// ────────────────────────────────────────────────────────────
//  DELETE /api/notas/:id  (docente dueño)
// ────────────────────────────────────────────────────────────
exports.eliminar = async (req, res) => {
  try {
    const [notas] = await pool.query(
      `SELECT estudiante_id, materia_id, grado_id, periodo_id
       FROM notas WHERE id = ? AND docente_id = ?`,
      [req.params.id, req.usuario.id]
    );
    if (!notas.length) {
      return res.status(404).json({ ok: false, mensaje: 'Nota no encontrada o no te pertenece.' });
    }
    const nota = notas[0];
    const grados = await gradosDocenteMateria(pool, nota.materia_id, req.usuario.id, nota.periodo_id);
    if (!grados.includes(nota.grado_id)) {
      return res.status(403).json({ ok: false, mensaje: 'Ya no dictas esta materia en el grado activo del estudiante.' });
    }
    const [result] = await pool.query(
      `DELETE FROM notas WHERE id = ? AND docente_id = ?`,
      [req.params.id, req.usuario.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, mensaje: 'Nota no encontrada o no te pertenece.' });
    }

    await notificarReporte(req.app.get('io'), nota.estudiante_id, { motivo: 'nota', ref_id: req.params.id });

    return res.json({ ok: true, mensaje: 'Nota eliminada.' });
  } catch (err) {
    console.error('eliminar nota:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/notas/estudiante/:estudianteId/materia/:materiaId?periodo_id=
//  admin/superadmin, docente (dueño), acudiente (su hijo), estudiante (self)
// ────────────────────────────────────────────────────────────
exports.listarPorEstudianteMateria = async (req, res) => {
  const { estudianteId, materiaId } = req.params;
  const { periodo_id, grado_id: gradoSolicitado } = req.query;
  const { rol, id: usuarioId } = req.usuario;

  try {
    if (rol === 'estudiante' && usuarioId !== estudianteId) {
      return res.status(403).json({ ok: false, mensaje: 'No puedes ver notas de otro estudiante.' });
    }
    const gradosActivos = await gradosActivosEstudianteEnMateria(pool, estudianteId, materiaId);
    const gradoId = gradoSolicitado || (gradosActivos.length === 1 ? gradosActivos[0] : null);
    if (!gradoId) {
      return res.status(400).json({ ok: false, mensaje: 'grado_id es obligatorio para elegir las notas de esta materia.' });
    }
    if (!(await materiaPerteneceAlGrado(pool, materiaId, gradoId))) {
      return res.status(404).json({ ok: false, mensaje: 'La materia no pertenece a ese grado.' });
    }
    if ((rol === 'estudiante' || rol === 'acudiente') && !gradosActivos.length) {
      return res.status(403).json({ ok: false, mensaje: 'El estudiante no tiene matrícula activa en el grado de esta materia.' });
    }
    if ((rol === 'estudiante' || rol === 'acudiente') && !gradosActivos.includes(gradoId)) {
      return res.status(403).json({ ok: false, mensaje: 'El estudiante no está matriculado en ese grado.' });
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
      const autorizado = await docenteAsignadoEnGrado(pool, materiaId, usuarioId, gradoId, periodo_id || null);
      if (!autorizado) {
        return res.status(403).json({ ok: false, mensaje: 'No dictas esta materia.' });
      }
    }

    let sql = `SELECT id, tipo_nota, descripcion, valor, valor_max, peso_pct, fecha_eval, observacion, periodo_id
               FROM notas WHERE estudiante_id = ? AND materia_id = ? AND grado_id = ?`;
    const params = [estudianteId, materiaId, gradoId];
    if (periodo_id) {
      sql += ` AND periodo_id = ?`;
      params.push(periodo_id);
    }
    sql += ` ORDER BY fecha_eval ASC`;

    const [rows] = await pool.query(sql, params);
    return res.json({ ok: true, total: rows.length, notas: rows });
  } catch (err) {
    console.error('listarPorEstudianteMateria:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/notas/promedio/:estudianteId/materia/:materiaId/periodo/:periodoId
//  Promedio ponderado por peso_pct, escalado a base 10.
// ────────────────────────────────────────────────────────────
exports.promedioEstudiante = async (req, res) => {
  const { estudianteId, materiaId, periodoId } = req.params;
  const { rol, id: usuarioId, institucion_id } = req.usuario;

  try {
    // Solo estudiante (self), acudiente (hijo), docente (materia asignada) o admin pueden ver esto.
    if (rol === 'estudiante' && usuarioId !== estudianteId) {
      return res.status(403).json({ ok: false, mensaje: 'No puedes ver el promedio de otro estudiante.' });
    }
    const gradosActivos = await gradosActivosEstudianteEnMateria(pool, estudianteId, materiaId);
    const gradoId = req.query.grado_id || (gradosActivos.length === 1 ? gradosActivos[0] : null);
    if (!gradoId) {
      return res.status(400).json({ ok: false, mensaje: 'grado_id es obligatorio para elegir el promedio de esta materia.' });
    }
    if (!(await materiaPerteneceAlGrado(pool, materiaId, gradoId))) {
      return res.status(404).json({ ok: false, mensaje: 'La materia no pertenece a ese grado.' });
    }
    if ((rol === 'estudiante' || rol === 'acudiente') && !gradosActivos.length) {
      return res.status(403).json({ ok: false, mensaje: 'El estudiante no tiene matrícula activa en el grado de esta materia.' });
    }
    if ((rol === 'estudiante' || rol === 'acudiente') && !gradosActivos.includes(gradoId)) {
      return res.status(403).json({ ok: false, mensaje: 'El estudiante no está matriculado en ese grado.' });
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
      const autorizado = await docenteAsignadoEnGrado(pool, materiaId, usuarioId, gradoId, periodoId);
      if (!autorizado) {
        return res.status(403).json({ ok: false, mensaje: 'No dictas esta materia para este estudiante.' });
      }
    }

    const [rows] = await pool.query(
      `SELECT valor, valor_max, peso_pct FROM notas
       WHERE estudiante_id = ? AND materia_id = ? AND grado_id = ? AND periodo_id = ?`,
      [estudianteId, materiaId, gradoId, periodoId]
    );
    if (!rows.length) {
      return res.json({ ok: true, promedio: null, mensaje: 'Sin notas registradas para ese periodo.' });
    }
    let sumaPonderada = 0;
    let sumaPesos = 0;
    for (const n of rows) {
      sumaPonderada += (Number(n.valor) / Number(n.valor_max)) * Number(n.peso_pct);
      sumaPesos += Number(n.peso_pct);
    }
    const promedio = sumaPesos > 0 ? (sumaPonderada / sumaPesos) * 10 : null;
    return res.json({
      ok: true,
      promedio: promedio !== null ? Number(promedio.toFixed(2)) : null,
      pesos_registrados: sumaPesos,
      completo: sumaPesos >= 100,
    });
  } catch (err) {
    console.error('promedioEstudiante:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/notas/promedios-grado/:gradoId/materia/:materiaId/periodo/:periodoId
//  admin/superadmin/docente (dueño) — vista de promedios de todo el grado,
//  útil para el reporte de fin de periodo.
// ────────────────────────────────────────────────────────────
exports.promediosGrado = async (req, res) => {
  const { gradoId, materiaId, periodoId } = req.params;

  try {
    if (!(await materiaPerteneceAlGrado(pool, materiaId, gradoId))) {
      return res.status(404).json({ ok: false, mensaje: 'La materia no pertenece a ese grado.' });
    }
    if (req.usuario.rol === 'docente') {
      if (!(await docenteAsignadoEnGrado(pool, materiaId, req.usuario.id, gradoId, periodoId))) {
        return res.status(403).json({ ok: false, mensaje: 'No dictas esta materia en este grado/periodo.' });
      }
    }

    const [estudiantes] = await pool.query(
      `SELECT u.id, u.nombres, u.apellidos
       FROM matriculas mt JOIN usuarios u ON u.id = mt.estudiante_id
       WHERE mt.grado_id = ? AND mt.estado = 'activa'
       ORDER BY u.apellidos, u.nombres`,
      [gradoId]
    );

    const [notas] = await pool.query(
      `SELECT estudiante_id, valor, valor_max, peso_pct FROM notas
       WHERE materia_id = ? AND grado_id = ? AND periodo_id = ?
         AND estudiante_id IN (SELECT estudiante_id FROM matriculas WHERE grado_id = ? AND estado = 'activa')`,
      [materiaId, gradoId, periodoId, gradoId]
    );

    const acumulado = {};
    for (const n of notas) {
      if (!acumulado[n.estudiante_id]) acumulado[n.estudiante_id] = { ponderada: 0, pesos: 0 };
      acumulado[n.estudiante_id].ponderada += (Number(n.valor) / Number(n.valor_max)) * Number(n.peso_pct);
      acumulado[n.estudiante_id].pesos += Number(n.peso_pct);
    }

    const resultado = estudiantes.map((est) => {
      const acc = acumulado[est.id];
      const promedio = acc && acc.pesos > 0 ? Number(((acc.ponderada / acc.pesos) * 10).toFixed(2)) : null;
      return {
        estudiante_id: est.id,
        nombres: est.nombres,
        apellidos: est.apellidos,
        promedio,
        pesos_registrados: acc ? acc.pesos : 0,
      };
    });

    return res.json({ ok: true, total: resultado.length, promedios: resultado });
  } catch (err) {
    console.error('promediosGrado:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

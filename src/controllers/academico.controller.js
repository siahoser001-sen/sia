// ============================================================
//  academico.controller.js — MySQL
//  CRUD de cursos, grados y materias.
//  Todo está limitado a la institución del admin autenticado
//  (req.usuario.institucion_id viene del JWT).
// ============================================================

const pool = require('../config/db');
const {
  condicionMateriaEnGrado,
  condicionDocenteEnGrado,
  condicionDocenteDictaMateriaEnGrado,
  condicionDocentePerteneceAlGrado,
  parametrosDocentePerteneceAlGrado,
  parametrosMateriaEnGrado,
  docentePerteneceAlGrado,
} = require('../utils/materias-grado.util');
const { randomUUID, randomBytes } = require('crypto');
const { obtenerCiclo } = require('../utils/ciclo.util');

// Charset sin caracteres confundibles (sin 0/O, 1/I/L)
const CHARSET_CODIGO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function generarCodigo(longitud = 8) {
  const bytes = randomBytes(longitud);
  let codigo = '';
  for (let i = 0; i < longitud; i++) {
    codigo += CHARSET_CODIGO[bytes[i] % CHARSET_CODIGO.length];
  }
  return codigo;
}

// ────────────────────────────────────────────────────────────
//  ÁREAS (globales, solo lectura)
// ────────────────────────────────────────────────────────────

// GET /api/academico/areas
exports.listarAreas = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, nombre, color_hex, icono FROM areas ORDER BY nombre`
    );
    return res.json({ ok: true, areas: rows });
  } catch (err) {
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// POST /api/academico/areas  { nombre, color_hex?, icono? }
// Las áreas son globales (no por institución) — cualquier admin puede
// crear una nueva desde el mismo formulario de materia, sin salir de ahí.
exports.crearArea = async (req, res) => {
  const { nombre, color_hex, icono } = req.body;
  if (!nombre || !nombre.trim()) {
    return res.status(400).json({ ok: false, mensaje: 'El nombre del área es obligatorio.' });
  }
  try {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO areas (id, nombre, color_hex, icono) VALUES (?, ?, ?, ?)`,
      [id, nombre.trim(), color_hex || '#4A90D9', icono || null]
    );
    return res.status(201).json({ ok: true, mensaje: 'Área creada.', id, nombre: nombre.trim(), color_hex: color_hex || '#4A90D9', icono: icono || null });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Ya existe un área con ese nombre.' });
    }
    console.error('crearArea:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  CURSOS: niveles numéricos de una institución
// ────────────────────────────────────────────────────────────

exports.listarCursos = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT c.id AS curso_id, c.numero AS curso_numero, c.activo AS curso_activo,
              g.id AS grado_id, g.numero AS grado_numero, g.capacidad_max,
              g.activo AS grado_activo, g.director_id, g.codigo_matricula, g.codigo_activo,
              CASE WHEN g.id IS NULL THEN NULL
                   ELSE CONCAT(c.numero, LPAD(g.numero, 2, '0')) END AS codigo,
              (SELECT COUNT(*) FROM matriculas mt
               WHERE mt.grado_id = g.id AND mt.estado = 'activa') AS total_estudiantes,
              CASE WHEN g.director_id IS NOT NULL
                   THEN CONCAT(d.nombres, ' ', d.apellidos) END AS director_nombre
       FROM cursos c
       LEFT JOIN grados g ON g.curso_id = c.id
       LEFT JOIN usuarios d ON d.id = g.director_id
       WHERE c.institucion_id = ?
       ORDER BY c.numero ASC, g.numero ASC`,
      [req.usuario.institucion_id]
    );
    const cursosPorId = new Map();
    for (const row of rows) {
      if (!cursosPorId.has(row.curso_id)) {
        cursosPorId.set(row.curso_id, {
          id: row.curso_id,
          numero: row.curso_numero,
          activo: row.curso_activo,
          grados: [],
        });
      }
      if (row.grado_id) {
        cursosPorId.get(row.curso_id).grados.push({
          id: row.grado_id,
          numero: row.grado_numero,
          codigo: row.codigo,
          capacidad_max: row.capacidad_max,
          activo: row.grado_activo,
          director_id: row.director_id,
          director_nombre: row.director_nombre,
          codigo_matricula: row.codigo_matricula,
          codigo_activo: row.codigo_activo,
          total_estudiantes: row.total_estudiantes,
        });
      }
    }
    const cursos = [...cursosPorId.values()];
    return res.json({ ok: true, total: cursos.length, cursos });
  } catch (err) {
    console.error('listarCursos:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

exports.crearCurso = async (req, res) => {
  const numero = Number(req.body.numero);
  const numeroPrimerGrado = String(req.body.numero_primer_grado || '').trim().padStart(2, '0');
  if (!Number.isInteger(numero) || numero < 1 || numero > 99) {
    return res.status(400).json({ ok: false, mensaje: 'El número del curso debe ser un entero entre 1 y 99.' });
  }
  if (!/^\d{2}$/.test(numeroPrimerGrado) || Number(numeroPrimerGrado) < 1) {
    return res.status(400).json({ ok: false, mensaje: 'numero_primer_grado debe estar entre 01 y 99.' });
  }
  const conn = await pool.getConnection();
  let transaccionAbierta = false;
  try {
    await conn.beginTransaction();
    transaccionAbierta = true;
    const cursoId = randomUUID();
    const gradoId = randomUUID();
    await conn.query(
      `INSERT INTO cursos (id, institucion_id, numero) VALUES (?, ?, ?)`,
      [cursoId, req.usuario.institucion_id, numero]
    );
    await conn.query(
      `INSERT INTO grados (id, curso_id, numero) VALUES (?, ?, ?)`,
      [gradoId, cursoId, numeroPrimerGrado]
    );
    await conn.commit();
    transaccionAbierta = false;
    return res.status(201).json({
      ok: true,
      mensaje: 'Curso y primer grado creados.',
      id: cursoId,
      numero,
      grado: {
        id: gradoId,
        numero: numeroPrimerGrado,
        codigo: `${numero}${numeroPrimerGrado}`,
      },
    });
  } catch (err) {
    if (transaccionAbierta) await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Ese curso ya existe en tu institución.' });
    }
    console.error('crearCurso:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

exports.actualizarCurso = async (req, res) => {
  const numero = req.body.numero === undefined ? null : Number(req.body.numero);
  const activo = req.body.activo;
  if (numero === null && activo === undefined) {
    return res.status(400).json({ ok: false, mensaje: 'Indica numero o activo para actualizar el curso.' });
  }
  if (numero !== null && (!Number.isInteger(numero) || numero < 1 || numero > 99)) {
    return res.status(400).json({ ok: false, mensaje: 'El número del curso debe ser un entero entre 1 y 99.' });
  }
  if (activo !== undefined && typeof activo !== 'boolean') {
    return res.status(400).json({ ok: false, mensaje: 'activo debe ser true o false.' });
  }
  try {
    const [existente] = await pool.query(
      `SELECT id FROM cursos WHERE id = ? AND institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (!existente.length) return res.status(404).json({ ok: false, mensaje: 'Curso no encontrado.' });
    await pool.query(
      `UPDATE cursos
       SET numero = COALESCE(?, numero), activo = COALESCE(?, activo)
       WHERE id = ? AND institucion_id = ?`,
      [numero, activo, req.params.id, req.usuario.institucion_id]
    );
    return res.json({ ok: true, mensaje: 'Curso actualizado.' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Ese número de curso ya existe en tu institución.' });
    }
    console.error('actualizarCurso:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

exports.eliminarCurso = async (req, res) => {
  try {
    const [existente] = await pool.query(
      `SELECT id FROM cursos WHERE id = ? AND institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (!existente.length) return res.status(404).json({ ok: false, mensaje: 'Curso no encontrado.' });
    await pool.query(
      `UPDATE cursos SET activo = FALSE WHERE id = ? AND institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    return res.json({ ok: true, mensaje: 'Curso desactivado.' });
  } catch (err) {
    console.error('eliminarCurso:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GRADOS: divisiones dentro de un curso
// ────────────────────────────────────────────────────────────

exports.listarGrados = async (req, res) => {
  const { curso_id } = req.query;
  try {
    let sql = `
      SELECT g.id AS grado_id, g.numero AS grado_numero,
             g.capacidad_max, g.activo, g.curso_id,
             c.numero AS curso_numero,
             CONCAT(c.numero, LPAD(g.numero, 2, '0')) AS codigo,
             g.director_id, g.codigo_matricula, g.codigo_activo,
             (SELECT COUNT(*) FROM matriculas mt
              WHERE mt.grado_id = g.id AND mt.estado = 'activa') AS total_estudiantes,
             CASE WHEN g.director_id IS NOT NULL
                  THEN CONCAT(d.nombres, ' ', d.apellidos) END AS director_nombre
      FROM grados g
      JOIN cursos c ON c.id = g.curso_id
      LEFT JOIN usuarios d ON d.id = g.director_id
      WHERE c.institucion_id = ?`;
    const params = [req.usuario.institucion_id];
    if (curso_id) {
      sql += ` AND g.curso_id = ?`;
      params.push(curso_id);
    }
    sql += ` ORDER BY c.numero ASC, g.numero ASC`;
    const [rows] = await pool.query(sql, params);
    return res.json({ ok: true, total: rows.length, grados: rows });
  } catch (err) {
    console.error('listarGrados:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

exports.crearGrado = async (req, res) => {
  const cursoId = req.params.curso_id || req.body.curso_id;
  const capacidadMax = req.body.capacidad_max === undefined ? 35 : Number(req.body.capacidad_max);
  if (!cursoId) return res.status(400).json({ ok: false, mensaje: 'curso_id es obligatorio.' });
  if (Object.prototype.hasOwnProperty.call(req.body, 'numero')) {
    return res.status(400).json({ ok: false, mensaje: 'El número del nuevo grado se calcula automáticamente.' });
  }
  if (!Number.isInteger(capacidadMax) || capacidadMax < 1 || capacidadMax > 65535) {
    return res.status(400).json({ ok: false, mensaje: 'capacidad_max debe ser un entero positivo.' });
  }
  const conn = await pool.getConnection();
  let transaccionAbierta = false;
  try {
    await conn.beginTransaction();
    transaccionAbierta = true;
    const [cursos] = await conn.query(
      `SELECT id, numero FROM cursos
       WHERE id = ? AND institucion_id = ? AND activo = TRUE
       FOR UPDATE`,
      [cursoId, req.usuario.institucion_id]
    );
    if (!cursos.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Curso no encontrado en tu institución.' });
    }

    const [[{ siguiente_numero: siguienteNumero }]] = await conn.query(
      `SELECT COALESCE(MAX(CAST(numero AS UNSIGNED)), 0) + 1 AS siguiente_numero
       FROM grados WHERE curso_id = ?`,
      [cursoId]
    );
    if (siguienteNumero > 99) {
      await conn.rollback();
      return res.status(409).json({ ok: false, mensaje: 'El curso ya alcanzó el máximo de 99 grados.' });
    }
    const numero = String(siguienteNumero).padStart(2, '0');
    const id = randomUUID();
    await conn.query(
      `INSERT INTO grados (id, curso_id, numero, capacidad_max)
       VALUES (?, ?, ?, ?)`,
      [id, cursoId, numero, capacidadMax]
    );
    await conn.commit();
    transaccionAbierta = false;
    return res.status(201).json({
      ok: true,
      mensaje: 'Grado creado.',
      id,
      numero,
      codigo: `${cursos[0].numero}${numero}`,
    });
  } catch (err) {
    if (transaccionAbierta) await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Ese número de grado ya existe dentro del curso.' });
    }
    console.error('crearGrado:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

exports.actualizarGrado = async (req, res) => {
  const { numero, capacidad_max, activo } = req.body;
  const numeroNormalizado = numero === undefined ? undefined : String(numero).trim().padStart(2, '0');
  if (numero === undefined && capacidad_max === undefined && activo === undefined) {
    return res.status(400).json({ ok: false, mensaje: 'Indica al menos un campo para actualizar.' });
  }
  if (numeroNormalizado !== undefined
    && (!/^\d{2}$/.test(numeroNormalizado) || Number(numeroNormalizado) < 1)) {
    return res.status(400).json({ ok: false, mensaje: 'El número de grado debe estar entre 01 y 99.' });
  }
  if (activo !== undefined && typeof activo !== 'boolean') {
    return res.status(400).json({ ok: false, mensaje: 'activo debe ser true o false.' });
  }
  if (capacidad_max !== undefined
    && (!Number.isInteger(Number(capacidad_max)) || Number(capacidad_max) < 1 || Number(capacidad_max) > 65535)) {
    return res.status(400).json({ ok: false, mensaje: 'capacidad_max debe ser un entero positivo.' });
  }
  try {
    const [existente] = await pool.query(
      `SELECT g.id FROM grados g
       JOIN cursos c ON c.id = g.curso_id
       WHERE g.id = ? AND c.institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (!existente.length) return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado.' });
    await pool.query(
      `UPDATE grados g
       JOIN cursos c ON c.id = g.curso_id
       SET g.numero = COALESCE(?, g.numero),
           g.capacidad_max = COALESCE(?, g.capacidad_max),
           g.activo = COALESCE(?, g.activo),
           g.codigo_activo = CASE WHEN ? = 0 THEN FALSE ELSE g.codigo_activo END,
           g.director_id = CASE WHEN ? = 0 THEN NULL ELSE g.director_id END
       WHERE g.id = ? AND c.institucion_id = ?`,
      [numeroNormalizado ?? null, capacidad_max ?? null, activo ?? null,
        activo === undefined ? null : Number(activo), activo === undefined ? null : Number(activo),
        req.params.id, req.usuario.institucion_id]
    );
    return res.json({ ok: true, mensaje: 'Grado actualizado.' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Ese número de grado ya existe dentro del curso.' });
    }
    console.error('actualizarGrado:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// PUT /api/academico/grados/:id/director  { docente_id: string | null }
exports.asignarDirector = async (req, res) => {
  const { docente_id } = req.body;
  const institucionId = req.usuario.institucion_id;

  const conn = await pool.getConnection();
  let transaccionAbierta = false;
  try {
    await conn.beginTransaction();
    transaccionAbierta = true;
    const [grado] = await conn.query(
      `SELECT g.id FROM grados g
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE g.id = ? AND gr.institucion_id = ?
       FOR UPDATE`,
      [req.params.id, institucionId]
    );
    if (!grado.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado.' });
    }

    // Quitar director: docente_id llega explícitamente en null
    if (docente_id === null) {
      await conn.query(`UPDATE grados SET director_id = NULL WHERE id = ?`, [req.params.id]);
      await conn.commit();
      transaccionAbierta = false;
      return res.json({ ok: true, mensaje: 'Director removido del grado.' });
    }

    if (!docente_id) {
      await conn.rollback();
      return res.status(400).json({ ok: false, mensaje: 'docente_id es obligatorio (o null para quitar el director).' });
    }

    const [docente] = await conn.query(
      `SELECT id FROM usuarios
       WHERE id = ? AND institucion_id = ? AND rol = 'docente' AND activo = TRUE`,
      [docente_id, institucionId]
    );
    if (!docente.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Ese docente no pertenece a tu institución.' });
    }

    const [yaDirige] = await conn.query(
      `SELECT id, numero FROM grados
       WHERE director_id = ? AND id != ?
       LIMIT 1`,
      [docente_id, req.params.id]
    );
    if (yaDirige.length) {
      await conn.rollback();
      return res.status(409).json({ ok: false, mensaje: `Este docente ya dirige el grado "${yaDirige[0].numero}". Quítalo de ahí primero.` });
    }

    await conn.query(`UPDATE grados SET director_id = ? WHERE id = ?`, [docente_id, req.params.id]);
    await conn.commit();
    transaccionAbierta = false;
    return res.json({ ok: true, mensaje: 'Director de grado asignado.' });
  } catch (err) {
    if (transaccionAbierta) await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Este docente ya dirige otro grado.' });
    }
    console.error('asignarDirector error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// ────────────────────────────────────────────────────────────
//  DIRECTOR DE GRADO — endpoints propios del docente director
//  (no es un rol aparte: es rol 'docente' + grados.director_id)
// ────────────────────────────────────────────────────────────

// GET /api/academico/mi-grado  (docente que dirige un grado)
exports.miGradoDirector = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT g.id AS grado_id, g.numero AS grado_numero, g.capacidad_max,
              g.codigo_matricula, g.codigo_activo,
              gr.numero AS curso_numero,
              CONCAT(gr.numero, g.numero) AS codigo,
              (SELECT COUNT(*) FROM matriculas mt WHERE mt.grado_id = g.id AND mt.estado = 'activa') AS total_estudiantes
       FROM grados g
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE g.director_id = ? AND g.activo = TRUE
       LIMIT 1`,
      [req.usuario.id]
    );
    if (!rows.length) {
      return res.status(404).json({ ok: false, mensaje: 'No diriges ningún grado actualmente.' });
    }
    return res.json({ ok: true, grado: rows[0] });
  } catch (err) {
    console.error('miGradoDirector error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// Verifica que el grado pertenezca a la institución del usuario y,
// si es docente, que además sea el director de ese grado específico.
async function _gradoAccesible(req, gradoId) {
  const { rol, id: usuarioId, institucion_id: institucionId } = req.usuario;
  const [rows] = await pool.query(
    `SELECT g.id, g.director_id FROM grados g
     JOIN cursos gr ON gr.id = g.curso_id
     WHERE g.id = ? AND gr.institucion_id = ?`,
    [gradoId, institucionId]
  );
  if (!rows.length) return { ok: false, status: 404, mensaje: 'Grado no encontrado en tu institución.' };
  if (rol === 'docente' && rows[0].director_id !== usuarioId) {
    return { ok: false, status: 403, mensaje: 'No eres el director de este grado.' };
  }
  return { ok: true };
}

// POST /api/academico/grados/:id/generar-codigo  (admin, superadmin, docente-director)
exports.generarCodigoGrado = async (req, res) => {
  try {
    const acceso = await _gradoAccesible(req, req.params.id);
    if (!acceso.ok) return res.status(acceso.status).json({ ok: false, mensaje: acceso.mensaje });

    // Reintenta si por azar choca con el índice único (muy improbable con 8 chars)
    for (let intento = 0; intento < 5; intento++) {
      const codigo = generarCodigo(8);
      try {
        await pool.query(
          `UPDATE grados SET codigo_matricula = ?, codigo_activo = TRUE WHERE id = ?`,
          [codigo, req.params.id]
        );
        return res.json({ ok: true, mensaje: 'Código generado.', codigo });
      } catch (err) {
        if (err.code !== 'ER_DUP_ENTRY') throw err;
      }
    }
    return res.status(500).json({ ok: false, mensaje: 'No se pudo generar un código único, intenta de nuevo.' });
  } catch (err) {
    console.error('generarCodigoGrado error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// PUT /api/academico/grados/:id/codigo-estado  { activo: boolean }  (admin, superadmin, docente-director)
exports.cambiarEstadoCodigo = async (req, res) => {
  const { activo } = req.body;
  if (typeof activo !== 'boolean') {
    return res.status(400).json({ ok: false, mensaje: 'activo debe ser true o false.' });
  }
  try {
    const acceso = await _gradoAccesible(req, req.params.id);
    if (!acceso.ok) return res.status(acceso.status).json({ ok: false, mensaje: acceso.mensaje });

    await pool.query(`UPDATE grados SET codigo_activo = ? WHERE id = ?`, [activo, req.params.id]);
    return res.json({ ok: true, mensaje: activo ? 'Código activado.' : 'Código desactivado.' });
  } catch (err) {
    console.error('cambiarEstadoCodigo error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// GET /api/academico/mis-grados  (docente)
// Los grados del docente: el que dirige (si dirige) y los grados donde
// dicta materias. Cada grado trae estudiantes, total de materias del
// grado y las materias que el docente dicta ahí.
exports.misGradosDocente = async (req, res) => {
  const { id: usuarioId, institucion_id: institucionId } = req.usuario;
  try {
    const [rows] = await pool.query(
      `SELECT g.id AS grado_id, g.numero AS grado_numero, g.capacidad_max,
              gr.id AS curso_id, gr.numero AS curso_numero,
              g.director_id,
              (SELECT COUNT(*) FROM matriculas mt WHERE mt.grado_id = g.id AND mt.estado = 'activa') AS total_estudiantes,
              (SELECT COUNT(DISTINCT m2.id) FROM materias m2
               WHERE m2.activa = TRUE AND ${condicionMateriaEnGrado('m2', 'g.id')}) AS total_materias
       FROM grados g
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE gr.institucion_id = ?
         AND ${condicionDocentePerteneceAlGrado('g')}
         AND g.activo = TRUE
       ORDER BY (g.director_id = ?) DESC, gr.numero ASC, g.numero ASC`,
      [institucionId, ...parametrosDocentePerteneceAlGrado(usuarioId), usuarioId]
    );

    const [mats] = await pool.query(
      `SELECT g.id AS grado_id, m.id AS materia_id, m.nombre AS materia_nombre
       FROM docentes_materias dm
       JOIN materias m ON m.id = dm.materia_id
      JOIN grados g   ON ${condicionDocenteDictaMateriaEnGrado('dm', 'm', 'g.id')}
       JOIN cursos gr  ON gr.id = g.curso_id
       WHERE dm.docente_id = ? AND m.activa = TRUE AND gr.institucion_id = ?
       GROUP BY g.id, m.id, m.nombre
       ORDER BY m.nombre`,
      [usuarioId, institucionId]
    );
    const porGrado = new Map();
    for (const m of mats) {
      if (!porGrado.has(m.grado_id)) porGrado.set(m.grado_id, []);
      porGrado.get(m.grado_id).push({ materia_id: m.materia_id, materia_nombre: m.materia_nombre });
    }

    const grados = rows.map(r => ({
      ...r,
      codigo: `${r.curso_numero}${r.grado_numero}`,
      es_director: r.director_id === usuarioId,
      materias_mias: porGrado.get(r.grado_id) || [],
      total_mis_materias: (porGrado.get(r.grado_id) || []).length,
    }));
    return res.json({ ok: true, total: grados.length, grados });
  } catch (err) {
    console.error('misGradosDocente:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// GET /api/academico/docentes  (admin, superadmin, docente-director)
// Lista básica de docentes de la institución para que el director de
// grado pueda asignar colegas a las materias de su salón.
exports.listarDocentesInstitucion = async (req, res) => {
  try {
    if (req.usuario.rol === 'docente') {
      const [gr] = await pool.query(
        `SELECT id FROM grados WHERE director_id = ? AND activo = TRUE LIMIT 1`,
        [req.usuario.id]
      );
      if (!gr.length) {
        return res.status(403).json({ ok: false, mensaje: 'Solo los directores de grado pueden consultar los docentes de la institución.' });
      }
    }
    const [rows] = await pool.query(
      `SELECT id, CONCAT(nombres, ' ', apellidos) AS nombre
       FROM usuarios
       WHERE institucion_id = ? AND rol = 'docente' AND activo = TRUE
       ORDER BY nombres ASC, apellidos ASC`,
      [req.usuario.institucion_id]
    );
    return res.json({ ok: true, total: rows.length, docentes: rows });
  } catch (err) {
    console.error('listarDocentesInstitucion:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// DELETE /api/academico/grados/:id  → archivar (soft delete)
// Solo si el grado no conserva matrículas, incluso históricas.
exports.eliminarGrado = async (req, res) => {
  const institucionId = req.usuario.institucion_id;
  const gradoId = req.params.id;
  const conn = await pool.getConnection();
  let transaccionAbierta = false;
  try {
    await conn.beginTransaction();
    transaccionAbierta = true;
    const [rows] = await conn.query(
      `SELECT g.id FROM grados g
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE g.id = ? AND gr.institucion_id = ?
       FOR UPDATE`,
      [gradoId, institucionId]
    );
    if (!rows.length) {
      await conn.rollback();
      transaccionAbierta = false;
      return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado.' });
    }

    const [m] = await conn.query(
      `SELECT COUNT(*) AS n FROM matriculas WHERE grado_id = ?`,
      [gradoId]
    );
    if (m[0].n > 0) {
      await conn.rollback();
      transaccionAbierta = false;
      return res.status(409).json({
        ok: false,
        mensaje: `No se puede eliminar el grado: conserva ${m[0].n} matrícula(s). Usa la opción de desactivar para conservar el historial.`
      });
    }

    await conn.query(
      `UPDATE grados
       SET activo = FALSE, codigo_activo = FALSE, director_id = NULL
       WHERE id = ?`,
      [gradoId]
    );
    await conn.commit();
    transaccionAbierta = false;
    return res.json({ ok: true, mensaje: 'Grado archivado.' });
  } catch (err) {
    if (transaccionAbierta) await conn.rollback();
    console.error('eliminarGrado:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

exports.desactivarGrado = async (req, res) => {
  try {
    const [result] = await pool.query(
      `UPDATE grados g
       JOIN cursos c ON c.id = g.curso_id
       SET g.activo = FALSE, g.codigo_activo = FALSE, g.director_id = NULL
       WHERE g.id = ? AND c.institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (!result.affectedRows) {
      const [rows] = await pool.query(
        `SELECT g.id FROM grados g
         JOIN cursos c ON c.id = g.curso_id
         WHERE g.id = ? AND c.institucion_id = ?`,
        [req.params.id, req.usuario.institucion_id]
      );
      if (!rows.length) return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado.' });
    }
    return res.json({ ok: true, mensaje: 'Grado desactivado; sus matrículas históricas se conservan.' });
  } catch (err) {
    console.error('desactivarGrado:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  MATERIAS (catálogo institucional con vínculos independientes por grado).
//  Cada materia puede tener varios docentes — co-docencia — vía `docentes_materias`,
//  que ya guarda una fila por periodo académico para que el profesor
//  no pierda acceso a la materia al cambiar de trimestre.)
// ────────────────────────────────────────────────────────────

// Devuelve los periodos académicos del "año lectivo vigente" de la
// institución: el año del periodo marcado `activo`, o si ninguno está
// activo, el año lectivo más reciente que ya tenga periodos creados.
// Devuelve [] si la institución todavía no tiene ningún periodo.
async function _periodosVigentes(conn, institucionId) {
  const [activoRows] = await conn.query(
    `SELECT anio_lectivo FROM periodos_academicos WHERE institucion_id = ? AND activo = TRUE LIMIT 1`,
    [institucionId]
  );
  let anioLectivo = activoRows.length ? activoRows[0].anio_lectivo : null;

  if (!anioLectivo) {
    const [maxRows] = await conn.query(
      `SELECT MAX(anio_lectivo) AS anio FROM periodos_academicos WHERE institucion_id = ?`,
      [institucionId]
    );
    anioLectivo = maxRows.length ? maxRows[0].anio : null;
  }
  if (!anioLectivo) return [];

  const [periodos] = await conn.query(
    `SELECT id FROM periodos_academicos WHERE institucion_id = ? AND anio_lectivo = ?`,
    [institucionId, anioLectivo]
  );
  return periodos;
}

// Liga un docente a una materia/grado insertando una fila en
// `docentes_materias` por cada periodo del año lectivo vigente.
// INSERT IGNORE porque el UNIQUE KEY ya cubre exactamente esas 4
// columnas — si alguna fila ya existía (ej. reintentando), no falla.
async function _sincronizarDocenteMateria(conn, { docenteId, materiaId, gradoId, institucionId }) {
  const periodos = await _periodosVigentes(conn, institucionId);
  if (!periodos.length) {
    const error = new Error('SIN_PERIODOS');
    error.siaCode = 'SIN_PERIODOS';
    throw error;
  }
  for (const p of periodos) {
    await conn.query(
      `INSERT IGNORE INTO docentes_materias (id, docente_id, materia_id, institucion_id, grado_id, periodo_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [randomUUID(), docenteId, materiaId, institucionId, gradoId, p.id]
    );
  }
}

// GET /api/academico/materias?grado_id=...
exports.listarMaterias = async (req, res) => {
  const { grado_id } = req.query;

  try {
    // Un docente (director de grado) solo ve las materias de su salón:
    // fija el grado y valida que sea el director de ese grado.
    const esAdmin = ['admin', 'superadmin'].includes(req.usuario.rol);
    let gradoFiltro = grado_id || null;
    if (!esAdmin) {
      const grado = await _esMiGrado(pool, grado_id, req.usuario);
      if (!grado) {
        return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado o no eres el director de ese grado.' });
      }
      gradoFiltro = grado_id;
    }

    let sql = `
      SELECT m.id, m.nombre, m.descripcion, m.intensidad_hs, m.activa,
             mg.grado_id, c.numero AS curso_numero, g.numero AS grado_numero,
             m.area_id, a.nombre AS area_nombre, a.color_hex, a.icono,
             GROUP_CONCAT(DISTINCT CONCAT(u.nombres, ' ', u.apellidos) SEPARATOR ', ') AS docentes_nombres
      FROM materias m
      JOIN areas a ON a.id = m.area_id
      LEFT JOIN materias_grado mg ON mg.materia_id = m.id
      LEFT JOIN grados g ON g.id = mg.grado_id
      LEFT JOIN cursos c ON c.id = g.curso_id
      LEFT JOIN docentes_materias dm ON dm.materia_id = m.id AND dm.grado_id = mg.grado_id
      LEFT JOIN usuarios u ON u.id = dm.docente_id
      WHERE m.institucion_id = ? AND m.activa = TRUE
    `;
    const params = [req.usuario.institucion_id];

    if (gradoFiltro) {
      sql += ` AND mg.grado_id = ?`;
      params.push(gradoFiltro);
    }
    sql += ` GROUP BY m.id, m.nombre, m.descripcion, m.intensidad_hs, m.activa,
                       mg.grado_id, c.numero, g.numero, m.area_id, a.nombre, a.color_hex, a.icono
             ORDER BY COALESCE(c.numero, 999) ASC, g.numero ASC, a.nombre ASC, m.nombre ASC`;

    const [rows] = await pool.query(sql, params);

    // Intensidad semanal derivada del horario (decisión 2026-09-02):
    // en lugar de pedir `intensidad_hs` a mano, se calcula la suma de
    // horas de las franjas de cada materia (solo si hay horario para el
    // grado; si no, queda en 0 y se muestra como "sin horario").
    let horasPorMateria = {};
    if (grado_id) {
      const [franjas] = await pool.query(
        `SELECT materia_id, SEC_TO_TIME(SUM(TIME_TO_SEC(TIMEDIFF(hora_fin, hora_inicio)))) AS horas
         FROM horarios
         WHERE grado_id = ?
         GROUP BY materia_id`,
        [grado_id]
      );
      for (const f of franjas) {
        horasPorMateria[f.materia_id] = f.horas; // 'HH:MM:SS'
      }
    }

    const conHoras = rows.map(m => ({
      ...m,
      horas_semanales: horasPorMateria[m.id] || null,
      intensidad_hs: horasPorMateria[m.id] || m.intensidad_hs,
    }));

    return res.json({ ok: true, total: conHoras.length, materias: conHoras });
  } catch (err) {
    console.error('listarMaterias:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// POST /api/academico/materias
// Una materia se crea SIN profesor obligatorio y el grado es opcional:
// puede quedar "general" y luego vincularse a uno o varios grados con
// distintos profesores desde el modal de co-docencia ("Profesores").
exports.crearMateria = async (req, res) => {
  const { area_id, grado_id, nombre, descripcion, intensidad_hs } = req.body;
  const esAdmin = ['admin', 'superadmin'].includes(req.usuario.rol);

  if (!area_id || !nombre) {
    return res.status(400).json({ ok: false, mensaje: 'Área y nombre son obligatorios.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    let gradoId = grado_id || null;

    // Los docentes solo pueden crear una materia para el grado que dirigen.
    if (!esAdmin) {
      const [dirRows] = await conn.query(
        `SELECT g.id AS grado_id
         FROM grados g JOIN cursos gr ON gr.id = g.curso_id
         WHERE g.director_id = ? AND gr.institucion_id = ? AND g.activo = TRUE
         LIMIT 1`,
        [req.usuario.id, req.usuario.institucion_id]
      );
      if (!dirRows.length) {
        await conn.rollback();
        return res.status(403).json({ ok: false, mensaje: 'No diriges ningún grado, así que no puedes crear materias.' });
      }
      gradoId = dirRows[0].grado_id;
    }

    if (gradoId) {
      const [gradoRows] = await conn.query(
        `SELECT g.id FROM grados g
         JOIN cursos c ON c.id = g.curso_id
         WHERE g.id = ? AND c.institucion_id = ?`,
        [gradoId, req.usuario.institucion_id]
      );
      if (!gradoRows.length) {
        await conn.rollback();
        return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado en tu institución.' });
      }
    }

    const id = randomUUID();
    await conn.query(
      `INSERT INTO materias (id, institucion_id, area_id, nombre, descripcion, intensidad_hs)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, req.usuario.institucion_id, area_id, nombre.trim(), descripcion || null, intensidad_hs || null]
    );
    if (gradoId) {
      await conn.query(
        `INSERT INTO materias_grado (id, institucion_id, grado_id, materia_id)
         VALUES (?, ?, ?, ?)`,
        [randomUUID(), req.usuario.institucion_id, gradoId, id]
      );
    }

    await conn.commit();
    return res.status(201).json({ ok: true, mensaje: 'Materia creada. Asigna el profesor y el grado desde "Profesores".', id });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Ya existe esa materia en ese curso y grado.' });
    }
    console.error('crearMateria:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// PUT /api/academico/materias/:id
exports.actualizarMateria = async (req, res) => {
  const { nombre, descripcion, intensidad_hs, activa } = req.body;

  try {
    const materia = await _materiaAccesible(pool, req.params.id, req.usuario.institucion_id);
    if (!materia) {
      return res.status(404).json({ ok: false, mensaje: 'Materia no encontrada.' });
    }
    if (!(await _esDirectorDeMateria(pool, materia, req.usuario))) {
      return res.status(403).json({ ok: false, mensaje: 'Solo puedes editar las materias de tu propio grado o siendo administrador.' });
    }

    const [result] = await pool.query(
      `UPDATE materias m
       SET m.nombre = COALESCE(?, m.nombre),
           m.descripcion = COALESCE(?, m.descripcion),
           m.intensidad_hs = COALESCE(?, m.intensidad_hs),
           m.activa = COALESCE(?, m.activa)
       WHERE m.id = ? AND m.institucion_id = ?`,
      [nombre, descripcion, intensidad_hs, activa, req.params.id, req.usuario.institucion_id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, mensaje: 'Materia no encontrada.' });
    }
    return res.json({ ok: true, mensaje: 'Materia actualizada.' });
  } catch (err) {
    console.error('actualizarMateria:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// DELETE /api/academico/materias/:id  → soft delete
exports.eliminarMateria = async (req, res) => {
  try {
    const materia = await _materiaAccesible(pool, req.params.id, req.usuario.institucion_id);
    if (!materia) {
      return res.status(404).json({ ok: false, mensaje: 'Materia no encontrada.' });
    }
    if (!(await _esDirectorDeMateria(pool, materia, req.usuario))) {
      return res.status(403).json({ ok: false, mensaje: 'Solo puedes desactivar las materias de tu propio grado o siendo administrador.' });
    }

    const [result] = await pool.query(
      `UPDATE materias m
       SET m.activa = FALSE
       WHERE m.id = ? AND m.institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, mensaje: 'Materia no encontrada.' });
    }
    return res.json({ ok: true, mensaje: 'Materia desactivada.' });
  } catch (err) {
    console.error('eliminarMateria:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  CO-DOCENCIA — varios profesores por materia
// ────────────────────────────────────────────────────────────

// Trae la materia validando que pertenezca a la
// institución del usuario. null si no existe o no es de su institución.
async function _materiaAccesible(conn, materiaId, institucionId) {
  const [rows] = await conn.query(
    `SELECT m.id FROM materias m
     WHERE m.id = ? AND m.institucion_id = ?`,
    [materiaId, institucionId]
  );
  return rows.length ? rows[0] : null;
}

// ¿El usuario puede gestionar esa materia? Admin/superadmin siempre;
// un docente solo si dirige el grado donde está asignada.
async function _esDirectorDeMateria(conn, materia, usuario, gradoId = null) {
  if (['admin', 'superadmin'].includes(usuario.rol)) return true;
  if (usuario.rol !== 'docente') return false;
  const [rows] = await conn.query(
    `SELECT g.id FROM materias_grado mg
     JOIN grados g ON g.id = mg.grado_id
     WHERE mg.materia_id = ? AND g.director_id = ? AND g.activo = TRUE
       AND (? IS NULL OR g.id = ?)
     LIMIT 1`,
    [materia.id, usuario.id, gradoId, gradoId]
  );
  return rows.length > 0;
}

// GET /api/academico/materias/:id/docentes?grado_id=...
// El `grado_id` es opcional y sirve para el docente-director: las materias
// del catálogo son generales (materias.grado_id = NULL) y se vinculan a cada
// grado por `materias_grado`, así que la autorización debe mirar ese grado.
exports.listarDocentesMateria = async (req, res) => {
  const gradoId = req.query.grado_id || null;
  try {
    const materia = await _materiaAccesible(pool, req.params.id, req.usuario.institucion_id);
    if (!materia) {
      return res.status(404).json({ ok: false, mensaje: 'Materia no encontrada.' });
    }
    let autorizado = await _esDirectorDeMateria(pool, materia, req.usuario);
    if (!autorizado && gradoId && req.usuario.rol === 'docente') {
      const [dirRows] = await pool.query(
        `SELECT 1
           FROM grados g
           JOIN cursos gr ON gr.id = g.curso_id
          WHERE g.id = ? AND g.director_id = ? AND gr.institucion_id = ?
            AND EXISTS (SELECT 1 FROM materias m2
                        WHERE m2.id = ? AND m2.activa = TRUE
                          AND ${condicionMateriaEnGrado('m2', 'g.id')})
          LIMIT 1`,
        [gradoId, req.usuario.id, req.usuario.institucion_id, materia.id]
      );
      autorizado = dirRows.length > 0;
    }
    if (!autorizado) {
      return res.status(403).json({ ok: false, mensaje: 'Solo puedes consultar los docentes de una materia si eres el director de su grado o un administrador.' });
    }
    let sql = `
      SELECT DISTINCT u.id, u.nombres, u.apellidos, dm.grado_id,
              g.numero AS grado_numero, gr.numero AS curso_numero
       FROM docentes_materias dm
      JOIN materias m ON m.id = dm.materia_id
      JOIN usuarios u ON u.id = dm.docente_id
      LEFT JOIN grados g   ON g.id = dm.grado_id
      LEFT JOIN cursos gr ON gr.id = g.curso_id
      WHERE dm.materia_id = ?`;
    const params = [req.params.id];
    if (gradoId) {
      sql += ` AND m.activa = TRUE
              AND ${condicionDocenteEnGrado('dm', 'm')}
              AND ${condicionMateriaEnGrado('m')}`;
      params.push(gradoId, gradoId, gradoId, gradoId, gradoId);
    }
    sql += ` ORDER BY gr.numero ASC, g.numero ASC, u.nombres ASC, u.apellidos ASC`;

    const [rows] = await pool.query(sql, params);
    const docentes = rows.map(d => ({
      ...d,
      grado: d.curso_numero && d.grado_numero ? `${d.curso_numero}${d.grado_numero}` : null,
    }));
    return res.json({ ok: true, total: docentes.length, docentes });
  } catch (err) {
    console.error('listarDocentesMateria:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// POST /api/academico/materias/:id/docentes  { docente_id, grado_id? }
// Si la materia no tiene un grado asignado (es "general"), el grado se
// pide aquí para saber en cuál grado dicta el profesor esa materia.
exports.agregarDocenteMateria = async (req, res) => {
  const { docente_id, grado_id } = req.body;
  if (!docente_id || !grado_id) {
    return res.status(400).json({ ok: false, mensaje: 'docente_id y grado_id son obligatorios.' });
  }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const materia = await _materiaAccesible(conn, req.params.id, req.usuario.institucion_id);
    if (!materia) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Materia no encontrada.' });
    }
    const [gradoRows] = await conn.query(
      `SELECT g.id FROM grados g
       JOIN cursos c ON c.id = g.curso_id
       WHERE g.id = ? AND c.institucion_id = ? AND g.activo = TRUE`,
      [grado_id, req.usuario.institucion_id]
    );
    if (!gradoRows.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado en tu institución.' });
    }

    const [docenteRows] = await conn.query(
      `SELECT id FROM usuarios WHERE id = ? AND institucion_id = ? AND rol = 'docente' AND activo = TRUE`,
      [docente_id, req.usuario.institucion_id]
    );
    if (!docenteRows.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Ese docente no pertenece a tu institución.' });
    }

    await conn.query(
      `INSERT IGNORE INTO materias_grado (id, institucion_id, grado_id, materia_id)
       VALUES (?, ?, ?, ?)`,
      [randomUUID(), req.usuario.institucion_id, grado_id, materia.id]
    );
    await _sincronizarDocenteMateria(conn, {
      docenteId: docente_id, materiaId: req.params.id, gradoId: grado_id, institucionId: req.usuario.institucion_id,
    });

    await conn.commit();
    return res.status(201).json({ ok: true, mensaje: 'Profesor agregado a la materia.' });
  } catch (err) {
    await conn.rollback();
    if (err.siaCode === 'SIN_PERIODOS') {
      return res.status(409).json({ ok: false, mensaje: 'Tu institución todavía no tiene ningún periodo académico creado.' });
    }
    console.error('agregarDocenteMateria:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// DELETE /api/academico/materias/:id/docentes/:docenteId
// No se puede quitar al único profesor de una materia — hay que
// asignar otro primero, o eliminar la materia completa.
exports.quitarDocenteMateria = async (req, res) => {
  const gradoId = req.query.grado_id;
  if (!gradoId) {
    return res.status(400).json({ ok: false, mensaje: 'grado_id es obligatorio.' });
  }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const materia = await _materiaAccesible(conn, req.params.id, req.usuario.institucion_id);
    if (!materia) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Materia no encontrada.' });
    }
    if (!(await _esDirectorDeMateria(conn, materia, req.usuario, gradoId))) {
      await conn.rollback();
      return res.status(403).json({ ok: false, mensaje: 'Solo puedes quitar profesores de las materias de tu propio grado o siendo administrador.' });
    }

    const [countRows] = await conn.query(
      `SELECT COUNT(DISTINCT docente_id) AS total FROM docentes_materias
       WHERE materia_id = ? AND grado_id = ?`,
      [req.params.id, gradoId]
    );
    if (countRows[0].total <= 1) {
      await conn.rollback();
      return res.status(409).json({ ok: false, mensaje: 'No puedes quitar al único profesor de esta materia. Asigna otro primero, o elimina la materia.' });
    }

    await conn.query(
      `DELETE FROM docentes_materias
       WHERE materia_id = ? AND docente_id = ? AND grado_id = ?`,
      [req.params.id, req.params.docenteId, gradoId]
    );

    await conn.commit();
    return res.json({ ok: true, mensaje: 'Profesor quitado de la materia.' });
  } catch (err) {
    await conn.rollback();
    console.error('quitarDocenteMateria:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// ────────────────────────────────────────────────────────────
//  PERIODOS ACADÉMICOS
//  Cada institución define su propia cantidad de periodos, con
//  nombre libre (no se asume que siempre son 3/trimestral).
//  Las fechas se dejan traslapar (solo se avisa) y el "cierre"
//  al llegar fecha_fin es solo informativo/visual: no bloquea
//  el registro de notas nuevas en ese periodo.
// ────────────────────────────────────────────────────────────

function validarPeriodo({ nombre, anio_lectivo, numero_periodo, fecha_inicio, fecha_fin }) {
  if (!nombre || !String(nombre).trim()) return 'El nombre del periodo es obligatorio.';
  if (!anio_lectivo || !Number.isInteger(Number(anio_lectivo))) return 'El año lectivo es obligatorio.';
  if (!numero_periodo || !Number.isInteger(Number(numero_periodo)) || Number(numero_periodo) < 1) {
    return 'El número de periodo debe ser un entero mayor o igual a 1.';
  }
  if (!fecha_inicio || !fecha_fin) return 'Fecha de inicio y fecha de fin son obligatorias.';
  if (new Date(fecha_fin) <= new Date(fecha_inicio)) return 'La fecha de fin debe ser posterior a la fecha de inicio.';
  return null;
}

// Traslapes: se permiten, solo se devuelven como advertencia (no bloquean).
async function periodosTraslapados(conn, institucionId, fechaInicio, fechaFin, excluirId = null) {
  let sql = `
    SELECT id, nombre, anio_lectivo, numero_periodo, fecha_inicio, fecha_fin
    FROM periodos_academicos
    WHERE institucion_id = ? AND fecha_inicio <= ? AND fecha_fin >= ?`;
  const params = [institucionId, fechaFin, fechaInicio];
  if (excluirId) { sql += ` AND id != ?`; params.push(excluirId); }
  const [rows] = await conn.query(sql, params);
  return rows;
}

// GET /api/academico/periodos?anio_lectivo=2026
exports.listarPeriodos = async (req, res) => {
  const { anio_lectivo } = req.query;
  try {
    let sql = `
      SELECT id, nombre, anio_lectivo, numero_periodo, fecha_inicio, fecha_fin, activo, created_at
      FROM periodos_academicos
      WHERE institucion_id = ?`;
    const params = [req.usuario.institucion_id];
    if (anio_lectivo) { sql += ` AND anio_lectivo = ?`; params.push(anio_lectivo); }
    sql += ` ORDER BY anio_lectivo DESC, numero_periodo ASC`;

    const [rows] = await pool.query(sql, params);
    return res.json({ ok: true, total: rows.length, periodos: rows });
  } catch (err) {
    console.error('listarPeriodos:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// GET /api/academico/ciclo?anio_lectivo=2026
// Ciclo lectivo DERIVADO de los periodos (D6): rango total del año y
// semanas estimadas. Sin año, usa el del periodo activo (o el mayor).
exports.obtenerCicloLectivo = async (req, res) => {
  const { anio_lectivo } = req.query;
  try {
    const ciclo = await obtenerCiclo(req.usuario.institucion_id, anio_lectivo);
    return res.json({ ok: true, ciclo });
  } catch (err) {
    console.error('obtenerCicloLectivo:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// POST /api/academico/periodos
// Acepta un solo periodo en el body, o { periodos: [ {...}, {...} ] }
// para crear varios de una vez (ej. los 3 trimestres del año).
exports.crearPeriodos = async (req, res) => {
  const lista = Array.isArray(req.body.periodos) ? req.body.periodos : [req.body];

  if (!lista.length) {
    return res.status(400).json({ ok: false, mensaje: 'No se recibió ningún periodo para crear.' });
  }
  for (const p of lista) {
    const error = validarPeriodo(p);
    if (error) return res.status(400).json({ ok: false, mensaje: error });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const creados = [];

    for (const p of lista) {
      const traslapes = await periodosTraslapados(conn, req.usuario.institucion_id, p.fecha_inicio, p.fecha_fin);
      if (traslapes.length) {
        await conn.rollback();
        return res.status(400).json({
          ok: false,
          mensaje: `"${p.nombre}" se traslapa con: ` +
            traslapes.map(t => `"${t.nombre}" (${t.fecha_inicio instanceof Date ? t.fecha_inicio.toISOString().slice(0,10) : String(t.fecha_inicio)} a ${t.fecha_fin instanceof Date ? t.fecha_fin.toISOString().slice(0,10) : String(t.fecha_fin)})`).join(', ') +
            `. Los periodos no pueden traslaparse.`,
        });
      }

      const id = randomUUID();
      await conn.query(
        `INSERT INTO periodos_academicos (id, institucion_id, nombre, anio_lectivo, numero_periodo, fecha_inicio, fecha_fin)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, req.usuario.institucion_id, String(p.nombre).trim(), p.anio_lectivo, p.numero_periodo, p.fecha_inicio, p.fecha_fin]
      );
      creados.push({ id, nombre: p.nombre });
    }

    await conn.commit();
    return res.status(201).json({
      ok: true,
      mensaje: creados.length > 1 ? `${creados.length} periodos creados.` : 'Periodo creado.',
      periodos: creados,
    });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        ok: false,
        mensaje: 'Ya existe un periodo con ese año lectivo y número de periodo en tu institución.',
      });
    }
    console.error('crearPeriodos:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// PUT /api/academico/periodos/:id
exports.actualizarPeriodo = async (req, res) => {
  const { nombre, anio_lectivo, numero_periodo, fecha_inicio, fecha_fin } = req.body;
  const conn = await pool.getConnection();

  try {
    const [actualRows] = await conn.query(
      `SELECT * FROM periodos_academicos WHERE id = ? AND institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (!actualRows.length) {
      conn.release();
      return res.status(404).json({ ok: false, mensaje: 'Periodo no encontrado.' });
    }
    const actual = actualRows[0];

    const nuevaFechaInicio = fecha_inicio || actual.fecha_inicio;
    const nuevaFechaFin    = fecha_fin    || actual.fecha_fin;
    if (new Date(nuevaFechaFin) <= new Date(nuevaFechaInicio)) {
      conn.release();
      return res.status(400).json({ ok: false, mensaje: 'La fecha de fin debe ser posterior a la fecha de inicio.' });
    }

    if (fecha_inicio || fecha_fin) {
      const traslapes = await periodosTraslapados(conn, req.usuario.institucion_id, nuevaFechaInicio, nuevaFechaFin, req.params.id);
      if (traslapes.length) {
        conn.release();
        return res.status(400).json({
          ok: false,
          mensaje: `El periodo se traslapa con: ${traslapes.map(t => `"${t.nombre}"`).join(', ')}. Los periodos no pueden traslaparse.`,
        });
      }
    }

    const [result] = await conn.query(
      `UPDATE periodos_academicos
       SET nombre = COALESCE(?, nombre),
           anio_lectivo = COALESCE(?, anio_lectivo),
           numero_periodo = COALESCE(?, numero_periodo),
           fecha_inicio = COALESCE(?, fecha_inicio),
           fecha_fin = COALESCE(?, fecha_fin)
       WHERE id = ? AND institucion_id = ?`,
      [nombre, anio_lectivo, numero_periodo, fecha_inicio, fecha_fin, req.params.id, req.usuario.institucion_id]
    );
    conn.release();

    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, mensaje: 'Periodo no encontrado.' });
    }
    return res.json({ ok: true, mensaje: 'Periodo actualizado.' });
  } catch (err) {
    conn.release();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        ok: false,
        mensaje: 'Ya existe un periodo con ese año lectivo y número de periodo en tu institución.',
      });
    }
    console.error('actualizarPeriodo:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// PUT /api/academico/periodos/:id/activar
// Marca este periodo como "el periodo actual" y desactiva los demás
// de la institución (activo es informativo: no bloquea notas en los
// periodos que queden inactivos).
exports.activarPeriodo = async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [existe] = await conn.query(
      `SELECT id FROM periodos_academicos WHERE id = ? AND institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (!existe.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Periodo no encontrado.' });
    }

    await conn.query(
      `UPDATE periodos_academicos SET activo = FALSE WHERE institucion_id = ?`,
      [req.usuario.institucion_id]
    );
    await conn.query(
      `UPDATE periodos_academicos SET activo = TRUE WHERE id = ?`,
      [req.params.id]
    );

    await conn.commit();
    return res.json({ ok: true, mensaje: 'Periodo marcado como activo.' });
  } catch (err) {
    await conn.rollback();
    console.error('activarPeriodo:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// DELETE /api/academico/periodos/:id
// Borrado real (no soft-delete, tiene poco sentido ocultar un periodo
// del calendario). Si ya tiene notas/tareas/horarios asociados, la
// base de datos rechaza el borrado (FK sin CASCADE) y se avisa.
exports.eliminarPeriodo = async (req, res) => {
  try {
    const [result] = await pool.query(
      `DELETE FROM periodos_academicos WHERE id = ? AND institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, mensaje: 'Periodo no encontrado.' });
    }
    return res.json({ ok: true, mensaje: 'Periodo eliminado.' });
  } catch (err) {
    if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.code === 'ER_ROW_IS_REFERENCED') {
      return res.status(409).json({
        ok: false,
        mensaje: 'No se puede eliminar: este periodo ya tiene notas, tareas u horarios registrados. Puedes editar sus fechas en vez de borrarlo.',
      });
    }
    console.error('eliminarPeriodo:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  HORARIOS (parrilla semanal por grado)
//  Tabla `horarios`: una fila por franja (materia desde
//  hora_inicio a hora_fin, en un dia_semana, del grado).
//  La franja queda ligada al periodo activo de la institución.
// ────────────────────────────────────────────────────────────

// Valida que el grado pertenece a la institución del usuario y
// devuelve su fila, o null. También sirve para autorizar al
// director de grado (que no tiene rol admin pero sí dirige el grado).
async function _esMiGrado(poolRef, gradoId, usuario) {
  const [rows] = await poolRef.query(
    `SELECT g.*, gr.numero AS curso_numero,
            CONCAT(gr.numero, g.numero) AS codigo
     FROM grados g
     JOIN cursos gr ON gr.id = g.curso_id
     WHERE g.id = ? AND gr.institucion_id = ?`,
    [gradoId, usuario.institucion_id]
  );
  if (!rows.length) return null;
  const g = rows[0];
  const esAdmin = ['admin', 'superadmin'].includes(usuario.rol);
  const esDirector = usuario.rol === 'docente' && g.director_id === usuario.id;
  if (!esAdmin && !esDirector) return null;
  return g;
}

async function _gradoVisibleEnHorario(poolRef, gradoId, usuario) {
  const [rows] = await poolRef.query(
    `SELECT g.*, gr.numero AS curso_numero, gr.institucion_id,
            CONCAT(gr.numero, g.numero) AS codigo
     FROM grados g
     JOIN cursos gr ON gr.id = g.curso_id
     WHERE g.id = ?`,
    [gradoId]
  );
  if (!rows.length) return { ok: false, code: 404 };
  const grado = rows[0];
  if (['admin', 'superadmin'].includes(usuario.rol)) {
    if (grado.institucion_id !== usuario.institucion_id) return { ok: false, code: 404 };
    return { ok: true, grado };
  }
  if (grado.institucion_id !== usuario.institucion_id) return { ok: false, code: 403 };
  if (grado.director_id === usuario.id) return { ok: true, grado };
  if (usuario.rol === 'docente' && await docentePerteneceAlGrado(poolRef, usuario.id, gradoId)) {
    return { ok: true, grado };
  }
  return { ok: false, code: 403 };
}

// Autorización para ver/editar un horario: admin/superadmin o el
// director del grado. Devuelve el grado o null con el motivo.
function _autorizarHorario(grado, usuario) {
  const esAdmin = ['admin', 'superadmin'].includes(usuario.rol);
  const esDirector = usuario.rol === 'docente' && grado.director_id === usuario.id;
  if (!esAdmin && !esDirector) {
    return { ok: false, code: 403, mensaje: 'Solo el director del grado o un administrador puede gestionar el horario.' };
  }
  return { ok: true };
}

// Normaliza una hora a 'HH:MM' validando el formato de 24 h.
// Acepta 'HH:MM' o 'HH:MM:SS' y devuelve el valor listo para MySQL,
// o null si no es una hora válida. Evita que un valor como "9" o
// "0900" (que padStart convertía en "00009") rompa el INSERT con un
// 500 en vez de un error claro (Ronda F, punto F1).
function _normalizarHora(v) {
  const s = (v === undefined || v === null) ? '' : String(v).trim();
  const m = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(s);
  if (!m) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

// GET /api/academico/horario?grado_id=
// Devuelve todas las franjas del grado con nombres amigables.
exports.listarHorario = async (req, res) => {
  const { grado_id } = req.query;
  if (!grado_id) return res.status(400).json({ ok: false, mensaje: 'grado_id es obligatorio.' });

  try {
    const acceso = await _gradoVisibleEnHorario(pool, grado_id, req.usuario);
    if (!acceso.ok) {
      return res.status(acceso.code).json({
        ok: false,
        mensaje: acceso.code === 404 ? 'Grado no encontrado en tu institución.' : 'No tienes acceso a este horario.',
      });
    }
    const grado = acceso.grado;

    const [rows] = await pool.query(
      `SELECT h.id, h.grado_id, h.dia_semana, h.hora_inicio, h.hora_fin, h.aula,
              h.materia_id, m.nombre AS materia_nombre, a.color_hex,
              h.docente_id, CONCAT(u.nombres, ' ', u.apellidos) AS docente_nombre,
              h.periodo_id, p.nombre AS periodo_nombre, p.anio_lectivo
       FROM horarios h
       JOIN materias m ON m.id = h.materia_id
       JOIN areas a ON a.id = m.area_id
       JOIN usuarios u ON u.id = h.docente_id
       LEFT JOIN periodos_academicos p ON p.id = h.periodo_id
       WHERE h.grado_id = ?
       ORDER BY h.dia_semana ASC, h.hora_inicio ASC`,
      [grado_id]
    );
    return res.json({
      ok: true,
      grado: { id: grado.id, numero: grado.numero, curso_numero: grado.curso_numero, codigo: grado.codigo },
      franjas: rows,
    });
  } catch (err) {
    console.error('listarHorario:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// GET /api/academico/horario/materias?grado_id=
// Materias del grado (con sus docentes) para poblar el editor del
// horario. Solo incluye las materias asignadas explícitamente al grado.
exports.listarMateriasHorario = async (req, res) => {
  const { grado_id } = req.query;
  if (!grado_id) return res.status(400).json({ ok: false, mensaje: 'grado_id es obligatorio.' });

  try {
    const acceso = await _gradoVisibleEnHorario(pool, grado_id, req.usuario);
    if (!acceso.ok) {
      return res.status(acceso.code).json({
        ok: false,
        mensaje: acceso.code === 404 ? 'Grado no encontrado en tu institución.' : 'No tienes acceso a este horario.',
      });
    }
    const grado = acceso.grado;

    const [materias] = await pool.query(
      `SELECT m.id, m.nombre, a.color_hex, mg.grado_id
       FROM materias_grado mg
       JOIN materias m ON m.id = mg.materia_id
       JOIN areas a ON a.id = m.area_id
       WHERE mg.grado_id = ? AND m.institucion_id = ? AND m.activa = TRUE
       ORDER BY m.nombre ASC`,
      [grado_id, req.usuario.institucion_id]
    );

    // Un solo query para todos los docentes de todas las materias del
    // grado (IN), en vez de una consulta por materia (N+1).
    let conDocentes = materias;
    if (materias.length) {
      const [docs] = await pool.query(
        `SELECT dm.materia_id, dm.docente_id, CONCAT(u.nombres, ' ', u.apellidos) AS docente_nombre
         FROM docentes_materias dm
         JOIN usuarios u ON u.id = dm.docente_id
         WHERE dm.grado_id = ? AND dm.materia_id IN (${materias.map(() => '?').join(',')})
         GROUP BY dm.materia_id, dm.docente_id, u.nombres, u.apellidos`,
        [grado_id, ...materias.map(m => m.id)]
      );
      const porMateria = new Map();
      for (const d of docs) {
        if (!porMateria.has(d.materia_id)) porMateria.set(d.materia_id, []);
        porMateria.get(d.materia_id).push({ docente_id: d.docente_id, docente_nombre: d.docente_nombre });
      }
      conDocentes = materias.map(m => ({
        ...m,
        docente_id: porMateria.get(m.id)?.[0]?.docente_id ?? null,
        docentes: porMateria.get(m.id) || [],
      }));
    }
    return res.json({ ok: true, materias: conDocentes });
  } catch (err) {
    console.error('listarMateriasHorario:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// POST /api/academico/horario
// Crea una franja: { grado_id, materia_id, docente_id?, dia_semana,
//                    hora_inicio, hora_fin, aula? }
exports.crearHorario = async (req, res) => {
  const { grado_id, materia_id, docente_id, dia_semana, hora_inicio, hora_fin, aula } = req.body;

  if (!grado_id || !materia_id) {
    return res.status(400).json({ ok: false, mensaje: 'grado y materia son obligatorios.' });
  }
  const dia = Number(dia_semana);
  if (!Number.isInteger(dia) || dia < 1 || dia > 7) {
    return res.status(400).json({ ok: false, mensaje: 'Escoge un día válido (1=lunes ... 7=domingo).' });
  }
  if (!hora_inicio || !hora_fin) {
    return res.status(400).json({ ok: false, mensaje: 'hora de inicio y hora de fin son obligatorias.' });
  }
  const hi = _normalizarHora(hora_inicio);
  const hf = _normalizarHora(hora_fin);
  if (!hi || !hf) {
    return res.status(400).json({ ok: false, mensaje: 'Usa el formato de hora de 24 horas (HH:MM), por ejemplo 08:15 o 09:00.' });
  }
  if (hi >= hf) {
    return res.status(400).json({ ok: false, mensaje: 'La hora de fin debe ser mayor a la hora de inicio.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const grado = await _esMiGrado(conn, grado_id, req.usuario);
    if (!grado) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado en tu institución.' });
    }
    const autoriz = _autorizarHorario(grado, req.usuario);
    if (!autoriz.ok) {
      await conn.rollback();
      return res.status(autoriz.code).json({ ok: false, mensaje: autoriz.mensaje });
    }

    // La materia debe estar asignada explícitamente a este grado.
    const [mat] = await conn.query(
      `SELECT m.id FROM materias m
       JOIN materias_grado mg ON mg.materia_id = m.id AND mg.grado_id = ?
       WHERE m.id = ? AND m.institucion_id = ? AND m.activa = TRUE`,
      [grado_id, materia_id, req.usuario.institucion_id]
    );
    if (!mat.length) {
      await conn.rollback();
      return res.status(400).json({ ok: false, mensaje: 'Esa materia no está asignada a este grado.' });
    }

    // Periodo activo (obligatorio para poder guardar)
    const periodos = await _periodosVigentes(conn, req.usuario.institucion_id);
    if (!periodos.length) {
      await conn.rollback();
      return res.status(409).json({ ok: false, mensaje: 'Tu institución todavía no tiene ningún periodo académico. Crea uno primero en la pestaña "Periodos".' });
    }
    // Usa el primer periodo del año vigente (suele ser el activo)
    const periodoId = periodos[0].id;

    // Docente: si no viene, usa el primer docente asignado a la materia en este grado.
    let docId = docente_id || null;
    if (!docId) {
      const [dms] = await conn.query(
        `SELECT docente_id FROM docentes_materias
         WHERE materia_id = ? AND grado_id = ?
         LIMIT 1`,
        [materia_id, grado_id]
      );
      docId = dms.length ? dms[0].docente_id : null;
    }
    if (!docId) {
      await conn.rollback();
      return res.status(400).json({ ok: false, mensaje: 'La materia no tiene profesor asignado. Asígnalo desde la pestaña Materias.' });
    }
    if (docente_id) {
      const [asig] = await conn.query(
        `SELECT 1 FROM docentes_materias
         WHERE materia_id = ? AND docente_id = ? AND grado_id = ?
         LIMIT 1`,
        [materia_id, docente_id, grado_id]
      );
      if (!asig.length) {
        await conn.rollback();
        // Ronda F (F3): distinguir "el profesor es de otro grado" de "la
        // materia no tiene a nadie" — antes ambos decían "La materia no
        // tiene profesor asignado", confundiendo al usuario.
        const [otroGrado] = await conn.query(
          `SELECT 1 FROM docentes_materias WHERE materia_id = ? AND docente_id = ? LIMIT 1`,
          [materia_id, docente_id]
        );
        return res.status(400).json({
          ok: false,
          mensaje: otroGrado.length
            ? 'Ese profesor está asignado a la materia en otro grado. Elige un profesor asignado a este grado o asígnalo a este grado desde la pestaña Materias.'
            : 'La materia no tiene profesor asignado. Asígnalo desde la pestaña Materias.',
        });
      }
    }

    // Regla del Punto 1: el director NO inventa horas; debe usar una
    // hora ya definida en la plantilla de la institución (los admin
    // definen la plantilla y sí pueden ajustar manualmente).
    if (!['admin', 'superadmin'].includes(req.usuario.rol)) {
      const [plantilla] = await conn.query(
        `SELECT hora_inicio, hora_fin FROM horario_horas
         WHERE institucion_id = ? AND dia_semana = ? AND hora_inicio = ? AND hora_fin = ?`,
        [req.usuario.institucion_id, dia, hi, hf]
      );
      if (!plantilla.length) {
        await conn.rollback();
        return res.status(400).json({ ok: false, mensaje: 'Ese bloque horario no existe en las horas de trabajo de la institución. El administrador debe definirlo primero en "Horario > Horas de trabajo".' });
      }
    }

    // Ronda F (F2): ninguna franja puede traslaparse con otra del mismo
    // grado y día (una clase hasta las 8:30 y otra desde las 8:15 se
    // cruzaban sin error y "compartían casilla" en la parrilla). Se
    // valida dentro del periodo activo de la institución.
    const [cruces] = await conn.query(
      `SELECT h.hora_inicio, h.hora_fin, m.nombre AS materia_nombre
       FROM horarios h
       JOIN materias m ON m.id = h.materia_id
       WHERE h.grado_id = ? AND h.dia_semana = ? AND h.periodo_id = ?
         AND h.hora_inicio < ? AND h.hora_fin > ?
       LIMIT 1`,
      [grado_id, dia, periodoId, hf, hi]
    );
    if (cruces.length) {
      await conn.rollback();
      const c = cruces[0];
      const cIni = String(c.hora_inicio).slice(0, 5), cFin = String(c.hora_fin).slice(0, 5);
      return res.status(400).json({
        ok: false,
        mensaje: `Ese horario se cruza con ${c.materia_nombre} (${cIni}–${cFin}) el mismo día. Elige otra hora de inicio o de fin.`,
      });
    }

    const id = randomUUID();
    await conn.query(
      `INSERT INTO horarios (id, grado_id, materia_id, docente_id, dia_semana, hora_inicio, hora_fin, aula, periodo_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, grado_id, materia_id, docId, dia, hi, hf, aula || null, periodoId]
    );

    await conn.commit();
    return res.status(201).json({ ok: true, mensaje: 'Franja agregada al horario.', id });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Ya existe una franja que empieza a esa misma hora en ese día. Elige otro horario de inicio.' });
    }
    console.error('crearHorario:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// PUT /api/academico/horario/:id
exports.actualizarHorario = async (req, res) => {
  const { materia_id, docente_id, dia_semana, hora_inicio, hora_fin, aula } = req.body;

  try {
    // Buscar la franja y su grado (para validar permiso del director)
    const [filaRows] = await pool.query(
      `SELECT h.*, g.director_id, g.id AS grado_id
       FROM horarios h
       JOIN grados g ON g.id = h.grado_id
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE h.id = ? AND gr.institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (!filaRows.length) return res.status(404).json({ ok: false, mensaje: 'Franja no encontrada.' });

    const fila = filaRows[0];
    const grado = { id: fila.grado_id, director_id: fila.director_id, rol: req.usuario.rol };
    const autoriz = _autorizarHorario(grado, req.usuario);
    if (!autoriz.ok) return res.status(autoriz.code).json({ ok: false, mensaje: autoriz.mensaje });

    const dia = dia_semana !== undefined ? Number(dia_semana) : fila.dia_semana;
    if (!Number.isInteger(dia) || dia < 1 || dia > 7) {
      return res.status(400).json({ ok: false, mensaje: 'Día inválido.' });
    }
    const hi = hora_inicio !== undefined ? _normalizarHora(hora_inicio) : String(fila.hora_inicio).slice(0, 5);
    const hf = hora_fin !== undefined ? _normalizarHora(hora_fin) : String(fila.hora_fin).slice(0, 5);
    if (!hi || !hf) {
      return res.status(400).json({ ok: false, mensaje: 'Usa el formato de hora de 24 horas (HH:MM), por ejemplo 08:15 o 09:00.' });
    }
    if (hi >= hf) return res.status(400).json({ ok: false, mensaje: 'La hora de fin debe ser mayor a la hora de inicio.' });

    // Regla del Punto 1: el director solo puede usar horas de la plantilla.
    if (!['admin', 'superadmin'].includes(req.usuario.rol)) {
      const [plantilla] = await pool.query(
        `SELECT hora_inicio, hora_fin FROM horario_horas
         WHERE institucion_id = ? AND dia_semana = ? AND hora_inicio = ? AND hora_fin = ?`,
        [req.usuario.institucion_id, dia, hi, hf]
      );
      if (!plantilla.length) {
        return res.status(400).json({ ok: false, mensaje: 'Ese bloque horario no existe en las horas de trabajo de la institución. El administrador debe definirlo primero en "Horario > Horas de trabajo".' });
      }
    }

    // Si cambia la materia, validar que esté asignada a este grado.
    let newMateria = materia_id !== undefined ? materia_id : fila.materia_id;
    if (materia_id && materia_id !== fila.materia_id) {
      const [mat] = await pool.query(
        `SELECT m.id FROM materias m
         JOIN materias_grado mg ON mg.materia_id = m.id AND mg.grado_id = ?
         WHERE m.id = ? AND m.institucion_id = ? AND m.activa = TRUE`,
        [fila.grado_id, materia_id, req.usuario.institucion_id]
      );
      if (!mat.length) return res.status(400).json({ ok: false, mensaje: 'Esa materia no está asignada a este grado.' });
    }

    const nuevoDocente = docente_id !== undefined ? docente_id : fila.docente_id;

    // El docente de la franja debe estar asignado a la materia resultante.
    const [asig] = await pool.query(
      `SELECT 1 FROM docentes_materias
       WHERE materia_id = ? AND docente_id = ? AND grado_id = ?
       LIMIT 1`,
      [newMateria, nuevoDocente, fila.grado_id]
    );
    if (!asig.length) {
      const [otroGrado] = await pool.query(
        `SELECT 1 FROM docentes_materias WHERE materia_id = ? AND docente_id = ? LIMIT 1`,
        [newMateria, nuevoDocente]
      );
      return res.status(400).json({
        ok: false,
        mensaje: otroGrado.length
          ? 'Ese profesor está asignado a la materia en otro grado. Elige un profesor asignado a este grado o asígnalo a este grado desde la pestaña Materias.'
          : 'Ese profesor no está asignado a la materia. Asígnalo desde la pestaña Materias.',
      });
    }

    // Ronda F (F2): tampoco al editar puede quedar traslapada con otra
    // franja del mismo grado y día (excluyendo esta misma).
    const [cruces] = await pool.query(
      `SELECT h.hora_inicio, h.hora_fin, m.nombre AS materia_nombre
       FROM horarios h
       JOIN materias m ON m.id = h.materia_id
       WHERE h.grado_id = ? AND h.dia_semana = ? AND h.periodo_id = ? AND h.id <> ?
         AND h.hora_inicio < ? AND h.hora_fin > ?
       LIMIT 1`,
      [fila.grado_id, dia, fila.periodo_id, req.params.id, hf, hi]
    );
    if (cruces.length) {
      const c = cruces[0];
      const cIni = String(c.hora_inicio).slice(0, 5), cFin = String(c.hora_fin).slice(0, 5);
      return res.status(400).json({
        ok: false,
        mensaje: `Ese horario se cruza con ${c.materia_nombre} (${cIni}–${cFin}) el mismo día. Elige otra hora de inicio o de fin.`,
      });
    }

    const [result] = await pool.query(
      `UPDATE horarios
       SET materia_id = ?, docente_id = ?, dia_semana = ?, hora_inicio = ?, hora_fin = ?, aula = ?
       WHERE id = ?`,
      [newMateria, nuevoDocente, dia, hi, hf, aula !== undefined ? aula : fila.aula, req.params.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ ok: false, mensaje: 'Franja no encontrada.' });
    return res.json({ ok: true, mensaje: 'Franja actualizada.' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Ya existe una franja que empieza a esa misma hora en ese día. Elige otro horario de inicio.' });
    }
    console.error('actualizarHorario:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// DELETE /api/academico/horario/:id
exports.eliminarHorario = async (req, res) => {
  try {
    const [filaRows] = await pool.query(
      `SELECT h.*, g.director_id, g.id AS grado_id
       FROM horarios h
       JOIN grados g ON g.id = h.grado_id
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE h.id = ? AND gr.institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (!filaRows.length) return res.status(404).json({ ok: false, mensaje: 'Franja no encontrada.' });

    const fila = filaRows[0];
    const grado = { id: fila.grado_id, director_id: fila.director_id, rol: req.usuario.rol };
    const autoriz = _autorizarHorario(grado, req.usuario);
    if (!autoriz.ok) return res.status(autoriz.code).json({ ok: false, mensaje: autoriz.mensaje });

    await pool.query(`DELETE FROM horarios WHERE id = ?`, [req.params.id]);
    return res.json({ ok: true, mensaje: 'Franja eliminada del horario.' });
  } catch (err) {
    console.error('eliminarHorario:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ============================================================
//  Plantilla global de horas de trabajo de la institución
//  (Punto 1 del ROADMAP, 2026-09-02)
//    - El ADMIN define las horas en las que se trabaja.
//    - El DIRECTOR asigna materias por hora sin inventar horas.
// ============================================================

const DIAS_NOMBRE = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];

// GET /api/academico/horario/horas?dia_semana=
// Horas planteadas de la institución (admin y director la leen).
exports.listarHorasInstitucion = async (req, res) => {
  const { dia_semana } = req.query;
  try {
    let sql = `
      SELECT h.id, h.dia_semana, h.hora_inicio, h.hora_fin
      FROM horario_horas h
      WHERE h.institucion_id = ?`;
    const params = [req.usuario.institucion_id];
    if (dia_semana) { sql += ` AND h.dia_semana = ?`; params.push(Number(dia_semana)); }
    sql += ` ORDER BY h.dia_semana ASC, h.hora_inicio ASC`;

    const [rows] = await pool.query(sql, params);
    // Formatear como HH:MM (mysql2 devuelve TIME como "HH:MM:SS")
    const horas = rows.map(r => ({
      ...r,
      hora_inicio: r.hora_inicio ? String(r.hora_inicio).slice(0, 5) : r.hora_inicio,
      hora_fin:    r.hora_fin    ? String(r.hora_fin).slice(0, 5)    : r.hora_fin,
      dia_nombre: DIAS_NOMBRE[Number(r.dia_semana)] || '',
    }));
    return res.json({ ok: true, horas });
  } catch (err) {
    console.error('listarHorasInstitucion:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// POST /api/academico/horario/horas
// { dia_semana, hora_inicio, hora_fin }
exports.crearHoraInstitucion = async (req, res) => {
  const { dia_semana, hora_inicio, hora_fin } = req.body;
  return _guardarHoraInstitucion(req, res, null, dia_semana, hora_inicio, hora_fin);
};

// PUT /api/academico/horario/horas/:id
exports.actualizarHoraInstitucion = async (req, res) => {
  const { dia_semana, hora_inicio, hora_fin } = req.body;
  return _guardarHoraInstitucion(req, res, req.params.id, dia_semana, hora_inicio, hora_fin);
};

// Helper de crear/actualizar hora institucional
async function _guardarHoraInstitucion(req, res, id, dia_semana, hora_inicio, hora_fin) {
  const dia = Number(dia_semana);
  if (!Number.isInteger(dia) || dia < 1 || dia > 7) {
    return res.status(400).json({ ok: false, mensaje: 'Escoge un día válido (1=lunes ... 7=domingo).' });
  }
  if (!hora_inicio || !hora_fin) {
    return res.status(400).json({ ok: false, mensaje: 'hora de inicio y hora de fin son obligatorias.' });
  }
  const hi = _normalizarHora(hora_inicio);
  const hf = _normalizarHora(hora_fin);
  if (!hi || !hf) {
    return res.status(400).json({ ok: false, mensaje: 'Usa el formato de hora de 24 horas (HH:MM), por ejemplo 08:15 o 09:00.' });
  }
  if (hi >= hf) {
    return res.status(400).json({ ok: false, mensaje: 'La hora de fin debe ser mayor a la hora de inicio.' });
  }

  // Ronda F (F2): la plantilla de la institución tampoco admite bloques
  // de hora traslapados el mismo día (decidido por el usuario 2026-10-12).
  const [cruces] = await pool.query(
    `SELECT hora_inicio, hora_fin FROM horario_horas
     WHERE institucion_id = ? AND dia_semana = ? ${id ? 'AND id <> ?' : ''}
       AND hora_inicio < ? AND hora_fin > ?
     LIMIT 1`,
    id ? [req.usuario.institucion_id, dia, id, hf, hi] : [req.usuario.institucion_id, dia, hf, hi]
  );
  if (cruces.length) {
    const c = cruces[0];
    const cIni = String(c.hora_inicio).slice(0, 5), cFin = String(c.hora_fin).slice(0, 5);
    return res.status(400).json({ ok: false, mensaje: `Esa hora se cruza con el bloque ${cIni}–${cFin} de ese día. Elige otro inicio y fin.` });
  }

  try {
    if (id) {
      const [result] = await pool.query(
        `UPDATE horario_horas SET dia_semana = ?, hora_inicio = ?, hora_fin = ? WHERE id = ? AND institucion_id = ?`,
        [dia, hi, hf, id, req.usuario.institucion_id]
      );
      if (result.affectedRows === 0) return res.status(404).json({ ok: false, mensaje: 'Hora no encontrada.' });
      return res.json({ ok: true, mensaje: 'Hora actualizada.' });
    }

    const newId = randomUUID();
    await pool.query(
      `INSERT INTO horario_horas (id, institucion_id, dia_semana, hora_inicio, hora_fin)
       VALUES (?, ?, ?, ?, ?)`,
      [newId, req.usuario.institucion_id, dia, hi, hf]
    );
    return res.status(201).json({ ok: true, mensaje: 'Hora agregada a la plantilla.', id: newId });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Ya existe una hora que empieza a esa misma hora en ese día.' });
    }
    console.error('_guardarHoraInstitucion:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
}

// DELETE /api/academico/horario/horas/:id
exports.eliminarHoraInstitucion = async (req, res) => {
  try {
    const [result] = await pool.query(
      `DELETE FROM horario_horas WHERE id = ? AND institucion_id = ?`,
      [req.params.id, req.usuario.institucion_id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ ok: false, mensaje: 'Hora no encontrada.' });
    return res.json({ ok: true, mensaje: 'Hora eliminada de la plantilla.' });
  } catch (err) {
    console.error('eliminarHoraInstitucion:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  MATERIAS POR GRADO  (Ronda E1)
//  El grado tiene su propio conjunto de materias (tabla materias_grado).
//  El catálogo disponible es el de las materias generales de la institución.
// ────────────────────────────────────────────────────────────

// Verifica que el grado pertenezca a la institución y devuelve { id, codigo, curso_numero, grado_numero }.
async function _gradoDeInstitucion(gradoId, institucionId) {
  const [rows] = await pool.query(
    `SELECT g.id, g.numero AS grado_numero, gr.numero AS curso_numero
       FROM grados g
       JOIN cursos gr ON gr.id = g.curso_id
      WHERE g.id = ? AND gr.institucion_id = ?`,
    [gradoId, institucionId]
  );
  return rows[0] || null;
}

// GET /api/academico/grados/:id/materias
// Devuelve el catálogo de materias generales de la institución con un flag
// `asignada` que indica si la materia ya está vinculada a este grado.
exports.listarMateriasGrado = async (req, res) => {
  try {
    const institucionId = req.usuario.institucion_id;
    if (!institucionId) {
      return res.status(400).json({ ok: false, mensaje: 'Tu sesión no está ligada a una institución.' });
    }
    const grado = await _gradoDeInstitucion(req.params.id, institucionId);
    if (!grado) return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado.' });

    const [rows] = await pool.query(
      `SELECT m.id, m.nombre, m.descripcion, m.activa,
              a.id AS area_id, a.nombre AS area_nombre, a.color_hex,
              EXISTS(
                SELECT 1 FROM materias_grado mc
                 WHERE mc.materia_id = m.id AND mc.grado_id = ?
              ) AS asignada
         FROM materias m
         LEFT JOIN areas a ON a.id = m.area_id
        WHERE m.institucion_id = ?
        ORDER BY a.nombre ASC, m.nombre ASC`,
      [grado.id, institucionId]
    );

    return res.json({
      ok: true,
      grado: { id: grado.id, codigo: `${grado.curso_numero}${grado.grado_numero}` },
      total: rows.length,
      materias: rows.map(r => ({ ...r, asignada: !!r.asignada })),
    });
  } catch (err) {
    console.error('listarMateriasGrado:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// PUT /api/academico/grados/:id/materias  { materia_ids: [] }
// Reemplaza el conjunto de materias del grado por el enviado.
exports.guardarMateriasGrado = async (req, res) => {
  const institucionId = req.usuario.institucion_id;
  const gradoId = req.params.id;
  const idsRecibidos = Array.isArray(req.body.materia_ids) ? req.body.materia_ids : null;
  if (!institucionId) {
    return res.status(400).json({ ok: false, mensaje: 'Tu sesión no está ligada a una institución.' });
  }
  if (!idsRecibidos) {
    return res.status(400).json({ ok: false, mensaje: 'Formato inválido: se esperaba materia_ids (array).' });
  }

  const conexion = await pool.getConnection();
  try {
    await conexion.beginTransaction();

    const grado = await _gradoDeInstitucion(gradoId, institucionId);
    if (!grado) {
      await conexion.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado.' });
    }

    // Solo se aceptan materias que pertenezcan a la institución.
    let idsValidos = [];
    if (idsRecibidos.length) {
      const [validas] = await conexion.query(
        `SELECT id FROM materias WHERE institucion_id = ? AND id IN (?)`,
        [institucionId, idsRecibidos]
      );
      idsValidos = validas.map(v => v.id);
    }

    // Borra las que ya no van y agrega las nuevas.
    if (idsValidos.length) {
      await conexion.query(
        `DELETE FROM materias_grado WHERE grado_id = ? AND materia_id NOT IN (?)`,
        [gradoId, idsValidos]
      );
    } else {
      await conexion.query(`DELETE FROM materias_grado WHERE grado_id = ?`, [gradoId]);
    }

    for (const materiaId of idsValidos) {
      await conexion.query(
        `INSERT IGNORE INTO materias_grado (id, institucion_id, grado_id, materia_id)
         VALUES (?, ?, ?, ?)`,
        [randomUUID(), institucionId, gradoId, materiaId]
      );
    }

    await conexion.commit();
    return res.json({
      ok: true,
      mensaje: `Materias del grado actualizadas (${idsValidos.length}).`,
      total: idsValidos.length,
    });
  } catch (err) {
    await conexion.rollback();
    console.error('guardarMateriasGrado:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conexion.release();
  }
};

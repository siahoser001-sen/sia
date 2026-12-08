// ============================================================
//  matriculas.controller.js — MySQL
//  Matrícula de estudiantes en grados, retiros y traslados.
//  Todo limitado a la institución del usuario autenticado
//  (via el join grados -> cursos -> institucion_id).
// ============================================================

const pool   = require('../config/db');
const bcrypt = require('bcrypt');
const jwt    = require('jsonwebtoken');
const { randomUUID } = require('crypto');
const {
  condicionMateriaEnGrado,
  parametrosMateriaEnGrado,
} = require('../utils/materias-grado.util');

// Helper: ¿estos datos (documento + nombre completo) están bloqueados
// para este grado específico? Ocurre cuando el director/admin eliminó
// antes a alguien que se registró con esos mismos datos por error.
async function _estaBloqueado(conn, gradoId, tipo_documento, numero_documento, nombres, apellidos) {
  const [rows] = await conn.query(
    `SELECT id FROM matriculas_bloqueadas
     WHERE grado_id = ? AND tipo_documento = ? AND numero_documento = ?
       AND nombres = ? AND apellidos = ? LIMIT 1`,
    [gradoId, tipo_documento, numero_documento, nombres.trim(), apellidos.trim()]
  );
  return rows.length > 0;
}

// Snapshot D7: congela el promedio por materia/periodo de un estudiante
// que sale de un grado (traslado). Así su promedio anual combina los
// periodos cursados en el grado anterior con los del nuevo. Las notas se
// calculan (no se guardan), así que al salir del grado se pierden: esta
// tabla las congela con la identidad de materia por NOMBRE (mismo curso).
async function _generarSnapshotNotas(conn, estudianteId, gradoId, institucionId, anioLectivo) {
  const [periodos] = await conn.query(
    `SELECT id FROM periodos_academicos
     WHERE institucion_id = ? AND anio_lectivo = ?
     ORDER BY numero_periodo`,
    [institucionId, anioLectivo]
  );
  if (!periodos.length) return;
  const periodoIds = periodos.map(p => p.id);

  const [materias] = await conn.query(
    `SELECT m.id, m.nombre, a.nombre AS area_nombre
     FROM materias m LEFT JOIN areas a ON a.id = m.area_id
     WHERE ${condicionMateriaEnGrado()} AND m.activa = TRUE`,
    parametrosMateriaEnGrado(gradoId)
  );
  if (!materias.length) return;
  const matIds = materias.map(m => m.id);

  const [notas] = await conn.query(
    `SELECT materia_id, periodo_id, valor, valor_max, peso_pct FROM notas
     WHERE estudiante_id = ?
       AND grado_id = ?
       AND materia_id IN (${matIds.map(() => '?').join(',')})
       AND periodo_id IN (${periodoIds.map(() => '?').join(',')})`,
    [estudianteId, gradoId, ...matIds, ...periodoIds]
  );
  if (!notas.length) return;

  // Promedio por materia+periodo (mismo criterio que resumen.controller.js).
  const porKey = {};
  for (const n of notas) {
    const key = `${n.materia_id}|${n.periodo_id}`;
    if (!porKey[key]) porKey[key] = [];
    porKey[key].push(n);
  }
  const promedios = {};
  for (const key of Object.keys(porKey)) {
    let ponderada = 0, pesos = 0;
    for (const n of porKey[key]) {
      ponderada += (Number(n.valor) / Number(n.valor_max)) * Number(n.peso_pct);
      pesos += Number(n.peso_pct);
    }
    if (pesos > 0) promedios[key] = Number(((ponderada / pesos) * 10).toFixed(2));
  }

  for (const m of materias) {
    for (const p of periodos) {
      const prom = promedios[`${m.id}|${p.id}`];
      if (prom === undefined) continue;
      await conn.query(
        `INSERT INTO notas_periodo_cierre
           (id, estudiante_id, periodo_id, grado_id, materia_nombre, area_nombre, promedio_periodo, anio_lectivo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           promedio_periodo = VALUES(promedio_periodo),
           area_nombre      = VALUES(area_nombre)`,
        [randomUUID(), estudianteId, p.id, gradoId, m.nombre, m.area_nombre || null, prom, anioLectivo]
      );
    }
  }
}

function _emitirToken(usuario) {
  return jwt.sign(
    { id: usuario.id, email: usuario.email, rol: usuario.rol, institucion_id: usuario.institucion_id,
      jti: randomUUID(), ver: usuario.token_version || 0 },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '8h' }
  );
}

// ────────────────────────────────────────────────────────────
//  POST /api/matriculas  (admin, superadmin)
//  body: { estudiante_id, grado_id, anio_lectivo, observaciones? }
// ────────────────────────────────────────────────────────────
exports.matricular = async (req, res) => {
  const { estudiante_id, grado_id, anio_lectivo, observaciones } = req.body;

  if (!estudiante_id || !grado_id || !anio_lectivo) {
    return res.status(400).json({ ok: false, mensaje: 'estudiante_id, grado_id y anio_lectivo son obligatorios.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // El estudiante debe existir, tener rol 'estudiante' y ser de la misma institución
    const [estudiante] = await conn.query(
      `SELECT id FROM usuarios WHERE id = ? AND rol = 'estudiante' AND institucion_id = ?`,
      [estudiante_id, req.usuario.institucion_id]
    );
    if (!estudiante.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Estudiante no encontrado en tu institución.' });
    }

    // El grado debe pertenecer a la institución del usuario, y traemos su capacidad
    const [grado] = await conn.query(
      `SELECT g.id, g.capacidad_max
       FROM grados g
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE g.id = ? AND gr.institucion_id = ? AND g.activo = TRUE`,
      [grado_id, req.usuario.institucion_id]
    );
    if (!grado.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado o inactivo en tu institución.' });
    }

    // Verificar cupo disponible (solo cuenta matrículas activas)
    const [[{ ocupados }]] = await conn.query(
      `SELECT COUNT(*) AS ocupados FROM matriculas WHERE grado_id = ? AND estado = 'activa'`,
      [grado_id]
    );
    if (ocupados >= grado[0].capacidad_max) {
      await conn.rollback();
      return res.status(409).json({ ok: false, mensaje: 'El grado ya alcanzó su capacidad máxima.' });
    }

    // Un estudiante solo puede tener UNA matrícula activa a la vez
    // (regla consistente con el flujo de matrícula por código).
    const [activaExistente] = await conn.query(
      `SELECT mt.id, g.numero AS grado
       FROM matriculas mt
       JOIN grados g ON g.id = mt.grado_id
       WHERE mt.estudiante_id = ? AND mt.estado = 'activa'
       LIMIT 1`,
      [estudiante_id]
    );
    if (activaExistente.length) {
      await conn.rollback();
      return res.status(409).json({
        ok: false,
        mensaje: `Este estudiante ya está activo en el grado ${activaExistente[0].grado}. Usa Trasladar o Retirar para cambiar su matrícula.`,
      });
    }

    const id = randomUUID();
    await conn.query(
      `INSERT INTO matriculas (id, estudiante_id, grado_id, anio_lectivo, observaciones)
       VALUES (?, ?, ?, ?, ?)`,
      [id, estudiante_id, grado_id, anio_lectivo, observaciones || null]
    );

    await conn.commit();
    return res.status(201).json({ ok: true, mensaje: 'Matrícula registrada.', id });

  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Este estudiante ya está matriculado en ese grado para ese año lectivo.' });
    }
    console.error('matricular:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/matriculas/grado/:gradoId  (admin, superadmin, docente)
//  El docente solo puede consultar grados donde dicta alguna materia.
// ────────────────────────────────────────────────────────────
exports.listarPorGrado = async (req, res) => {
  const { gradoId } = req.params;

  try {
    if (req.usuario.rol === 'docente') {
      const [acceso] = await pool.query(
        `SELECT g.id FROM grados g
         WHERE g.id = ? AND g.director_id = ?
         UNION
         SELECT grado_id FROM docentes_materias WHERE grado_id = ? AND docente_id = ?`,
        [gradoId, req.usuario.id, gradoId, req.usuario.id]
      );
      if (!acceso.length) {
        return res.status(403).json({ ok: false, mensaje: 'No diriges ni dictas ninguna materia en ese grado.' });
      }
    }

    const [rows] = await pool.query(
      `SELECT mt.id AS matricula_id, mt.estado, mt.fecha_ingreso, mt.anio_lectivo,
              mt.codigo_confirmado,
              u.id AS estudiante_id, u.nombres, u.apellidos, u.tipo_documento, u.numero_documento, u.foto_url
       FROM matriculas mt
       JOIN usuarios u ON u.id = mt.estudiante_id
       JOIN grados g ON g.id = mt.grado_id
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE mt.grado_id = ? AND mt.estado = 'activa' AND gr.institucion_id = ?
       ORDER BY u.apellidos, u.nombres`,
      [gradoId, req.usuario.institucion_id]
    );
    return res.json({ ok: true, total: rows.length, estudiantes: rows });
  } catch (err) {
    console.error('listarPorGrado:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/matriculas/mis-hijos  (acudiente)
// ────────────────────────────────────────────────────────────
exports.misHijos = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT u.id AS estudiante_id, u.nombres, u.apellidos, ae.parentesco, ae.es_principal,
              mt.id AS matricula_id, mt.estado AS estado_matricula, mt.grado_id,
              g.numero AS grado, gr.numero AS curso
       FROM acudientes_estudiantes ae
       JOIN usuarios u ON u.id = ae.estudiante_id
       LEFT JOIN matriculas mt ON mt.estudiante_id = u.id AND mt.estado = 'activa'
       LEFT JOIN grados g ON g.id = mt.grado_id
       LEFT JOIN cursos gr ON gr.id = g.curso_id
       WHERE ae.acudiente_id = ?`,
      [req.usuario.id]
    );
    return res.json({ ok: true, hijos: rows });
  } catch (err) {
    console.error('misHijos:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/matriculas/mi-grado  (estudiante)
//  Devuelve la matrícula ACTIVA del estudiante logueado. Lo usa el
//  dashboard del estudiante para montar el chat de su grado (antes
//  el frontend pedía esta ruta y no existía → 404 y el chat nunca
//  cargaba, ni antes ni después de un traslado).
// ────────────────────────────────────────────────────────────
exports.miGrado = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT mt.id AS matricula_id, mt.estado, mt.anio_lectivo, mt.fecha_ingreso,
              mt.codigo_confirmado,
              g.id AS grado_id, g.numero AS grado, g.codigo_matricula, g.codigo_activo,
              gr.numero AS curso
       FROM matriculas mt
       JOIN grados g ON g.id = mt.grado_id
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE mt.estudiante_id = ? AND mt.estado = 'activa'
       ORDER BY mt.fecha_ingreso DESC
       LIMIT 1`,
      [req.usuario.id]
    );

    if (!rows.length) {
      return res.json({ ok: true, matricula: null });
    }

    // Misma bandera que en obtenerPorEstudiante para que el frontend
    // pueda decidir si debe pedir revalidación del código.
    rows[0].requiere_revalidacion =
      !!rows[0].codigo_confirmado &&
      rows[0].codigo_activo === 1 &&
      rows[0].codigo_confirmado !== rows[0].codigo_matricula;

    return res.json({ ok: true, matricula: rows[0] });
  } catch (err) {
    console.error('miGrado:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/matriculas/estudiantes-buscar?q=...  (admin, superadmin)
//  Busca estudiantes de la institución (documento, nombres o
//  apellidos) para matricularlos desde el panel. Incluye si el
//  estudiante tiene una matrícula activa en este momento.
// ────────────────────────────────────────────────────────────
exports.buscarEstudiantes = async (req, res) => {
  const q = (req.query.q || '').trim();

  try {
    const [rows] = await pool.query(
      `SELECT u.id AS estudiante_id, u.nombres, u.apellidos,
              u.tipo_documento, u.numero_documento,
              mt.id AS matricula_id, mt.estado AS estado_matricula,
              g.numero AS grado, gr.numero AS curso
       FROM usuarios u
       LEFT JOIN matriculas mt ON mt.estudiante_id = u.id AND mt.estado = 'activa'
       LEFT JOIN grados g ON g.id = mt.grado_id
       LEFT JOIN cursos gr ON gr.id = g.curso_id
       WHERE u.rol = 'estudiante' AND u.institucion_id = ?
         AND (u.numero_documento LIKE ? OR u.nombres LIKE ? OR u.apellidos LIKE ?)
       ORDER BY u.apellidos, u.nombres
       LIMIT 30`,
      [req.usuario.institucion_id, `%${q}%`, `%${q}%`, `%${q}%`]
    );
    return res.json({ ok: true, total: rows.length, estudiantes: rows });
  } catch (err) {
    console.error('buscarEstudiantes:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/matriculas/estudiante/:estudianteId
//  admin/superadmin: cualquiera de su institución.
//  docente: solo si dicta materia en el grado actual del estudiante.
//  acudiente: solo si es acudiente registrado de ese estudiante.
//  estudiante: solo su propio id.
// ────────────────────────────────────────────────────────────
exports.obtenerPorEstudiante = async (req, res) => {
  const { estudianteId } = req.params;
  const { rol, id: usuarioId } = req.usuario;

  try {
    if (rol === 'estudiante' && usuarioId !== estudianteId) {
      return res.status(403).json({ ok: false, mensaje: 'No puedes consultar la matrícula de otro estudiante.' });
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

    const [rows] = await pool.query(
      `SELECT mt.id AS matricula_id, mt.estado, mt.anio_lectivo, mt.fecha_ingreso, mt.fecha_retiro,
              mt.codigo_confirmado,
              g.id AS grado_id, g.numero AS grado, g.codigo_matricula, g.codigo_activo,
              gr.numero AS curso
       FROM matriculas mt
       JOIN grados g ON g.id = mt.grado_id
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE mt.estudiante_id = ? AND mt.estado = 'activa'
       LIMIT 1`,
      [estudianteId]
    );

    if (!rows.length) {
      return res.json({ ok: true, matricula: null, mensaje: 'Este estudiante no tiene una matrícula activa.' });
    }

    // Bandera de conveniencia para el frontend: ¿el código con el
    // que se confirmó por última vez sigue siendo el vigente?
    rows[0].requiere_revalidacion =
      !!rows[0].codigo_confirmado &&
      rows[0].codigo_activo === 1 &&
      rows[0].codigo_confirmado !== rows[0].codigo_matricula;

    if (rol === 'docente') {
      const [dicta] = await pool.query(
        `SELECT id FROM docentes_materias WHERE grado_id = ? AND docente_id = ?`,
        [rows[0].grado_id, usuarioId]
      );
      if (!dicta.length) {
        return res.status(403).json({ ok: false, mensaje: 'No dictas ninguna materia en el grado de este estudiante.' });
      }
    }

    return res.json({ ok: true, matricula: rows[0] });
  } catch (err) {
    console.error('obtenerPorEstudiante:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  PUT /api/matriculas/:id/retirar  (admin, superadmin)
//  body: { observaciones? }
// ────────────────────────────────────────────────────────────
exports.retirar = async (req, res) => {
  const { id } = req.params;
  const { observaciones } = req.body;

  try {
    const [result] = await pool.query(
      `UPDATE matriculas mt
       JOIN grados g ON g.id = mt.grado_id
       JOIN cursos gr ON gr.id = g.curso_id
       SET mt.estado = 'retirada',
           mt.fecha_retiro = CURRENT_DATE,
           mt.observaciones = COALESCE(?, mt.observaciones)
       WHERE mt.id = ? AND mt.estado = 'activa' AND gr.institucion_id = ?`,
      [observaciones, id, req.usuario.institucion_id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, mensaje: 'Matrícula activa no encontrada.' });
    }
    return res.json({ ok: true, mensaje: 'Estudiante retirado.' });
  } catch (err) {
    console.error('retirar:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  POST /api/matriculas/:id/trasladar  (admin, superadmin)
//  body: { nuevo_grado_id }
//  Cierra la matrícula actual como 'trasladada' y crea una nueva
//  matrícula activa en el grado destino, dentro de una transacción.
// ────────────────────────────────────────────────────────────
exports.trasladar = async (req, res) => {
  const { id } = req.params;
  const { nuevo_grado_id } = req.body;

  if (!nuevo_grado_id) {
    return res.status(400).json({ ok: false, mensaje: 'nuevo_grado_id es obligatorio.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [actual] = await conn.query(
      `SELECT mt.id, mt.estudiante_id, mt.anio_lectivo, mt.grado_id
       FROM matriculas mt
       JOIN grados g ON g.id = mt.grado_id
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE mt.id = ? AND mt.estado = 'activa' AND gr.institucion_id = ?
       FOR UPDATE`,
      [id, req.usuario.institucion_id]
    );
    if (!actual.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Matrícula activa no encontrada.' });
    }

    const [matriculasActivas] = await conn.query(
      `SELECT id FROM matriculas
       WHERE estudiante_id = ? AND estado = 'activa'
       FOR UPDATE`,
      [actual[0].estudiante_id]
    );
    if (matriculasActivas.length !== 1 || matriculasActivas[0].id !== id) {
      await conn.rollback();
      return res.status(409).json({
        ok: false,
        mensaje: 'El estudiante tiene más de una matrícula activa o su matrícula cambió. Corrige el estado antes de trasladarlo.',
      });
    }

    if (actual[0].grado_id === nuevo_grado_id) {
      await conn.rollback();
      return res.status(400).json({ ok: false, mensaje: 'El estudiante ya pertenece a ese grado.' });
    }

    const [gradoDestino] = await conn.query(
      `SELECT g.id, g.capacidad_max
       FROM grados g JOIN cursos gr ON gr.id = g.curso_id
       WHERE g.id = ? AND gr.institucion_id = ? AND g.activo = TRUE
       FOR UPDATE`,
      [nuevo_grado_id, req.usuario.institucion_id]
    );
    if (!gradoDestino.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Grado destino no encontrado o inactivo.' });
    }

    const [[{ ocupados }]] = await conn.query(
      `SELECT COUNT(*) AS ocupados FROM matriculas WHERE grado_id = ? AND estado = 'activa'`,
      [nuevo_grado_id]
    );
    if (ocupados >= gradoDestino[0].capacidad_max) {
      await conn.rollback();
      return res.status(409).json({ ok: false, mensaje: 'El grado destino ya alcanzó su capacidad máxima.' });
    }

    // D7: antes de marcar la matrícula como trasladada, congelar las notas
    // de los periodos cursados en el grado anterior (promedio anual luego).
    await _generarSnapshotNotas(
      conn,
      actual[0].estudiante_id,
      actual[0].grado_id,
      req.usuario.institucion_id,
      actual[0].anio_lectivo
    );

    const [actualizada] = await conn.query(
      `UPDATE matriculas
       SET estado = 'trasladada', fecha_retiro = CURRENT_DATE
       WHERE id = ? AND estado = 'activa'`,
      [id]
    );
    if (actualizada.affectedRows !== 1) {
      throw new Error('La matrícula dejó de estar activa durante el traslado.');
    }

    const nuevaId = randomUUID();
    await conn.query(
      `INSERT INTO matriculas
         (id, estudiante_id, grado_id, anio_lectivo, fecha_ingreso, estado)
       VALUES (?, ?, ?, ?, CURRENT_DATE, 'activa')`,
      [nuevaId, actual[0].estudiante_id, nuevo_grado_id, actual[0].anio_lectivo]
    );

    await conn.commit();
    return res.status(201).json({ ok: true, mensaje: 'Estudiante trasladado.', nueva_matricula_id: nuevaId });

  } catch (err) {
    await conn.rollback();
    console.error('trasladar:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// ────────────────────────────────────────────────────────────
//  POST /api/matriculas/unirse   (público, sin sesión)
//  Registro + matrícula instantánea con código de clase.
//  body: { tipo_documento, numero_documento, nombres, apellidos, codigo }
//
//  Un estudiante solo puede estar matriculado en UN grado a la
//  vez. Si el documento ya tiene cuenta CON contraseña, esta vía
//  queda cerrada: debe iniciar sesión y usar "Unirme a clase"
//  desde Mis clases (ver unirseAClase más abajo).
// ────────────────────────────────────────────────────────────
exports.unirseConCodigo = async (req, res) => {
  let { tipo_documento, numero_documento, nombres, apellidos, codigo, email } = req.body;

  if (!numero_documento || !nombres || !apellidos || !codigo) {
    return res.status(400).json({ ok: false, mensaje: 'Documento, nombres, apellidos y código son obligatorios.' });
  }
  tipo_documento   = (tipo_documento || 'CC').trim().toUpperCase();
  numero_documento = numero_documento.trim();
  nombres          = nombres.trim();
  apellidos        = apellidos.trim();
  codigo           = codigo.trim().toUpperCase();
  // H2 (Prefase 2): el correo es obligatorio desde el registro. Sin él el
  // estudiante no puede recuperar su contraseña ni recibir notificaciones.
  email            = String(email || '').trim().toLowerCase();
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
    return res.status(400).json({ ok: false, mensaje: 'El correo electrónico es obligatorio y debe ser válido (ej: nombre@correo.com).' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // 1) El código debe existir, estar activo, y el grado activo.
    const [gradoRows] = await conn.query(
      `SELECT g.id AS grado_id, g.capacidad_max, gr.institucion_id
       FROM grados g
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE g.codigo_matricula = ? AND g.codigo_activo = TRUE AND g.activo = TRUE
       FOR UPDATE`,
      [codigo]
    );
    if (!gradoRows.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Ese código no existe o ya no está activo. Pídele uno vigente a tu director de grado.' });
    }
    const grado = gradoRows[0];

    // 2) ¿Estos datos están bloqueados para este grado? (eliminado antes por error)
    if (await _estaBloqueado(conn, grado.grado_id, tipo_documento, numero_documento, nombres, apellidos)) {
      await conn.rollback();
      return res.status(403).json({ ok: false, mensaje: 'No puedes registrarte con estos datos en este grado. Contacta a tu director de grado.' });
    }

    // 3) ¿Ya existe una cuenta con este documento?
    const [existente] = await conn.query(
      `SELECT id, email, password_hash, nombres, apellidos, rol FROM usuarios
       WHERE tipo_documento = ? AND numero_documento = ? LIMIT 1`,
      [tipo_documento, numero_documento]
    );

    let estudianteId;
    let crearMatricula = true;
    let registroReanudado = false;
    const anioActual = new Date().getFullYear();

    if (existente.length) {
      const cuenta = existente[0];
      if (cuenta.rol !== 'estudiante') {
        await conn.rollback();
        return res.status(409).json({ ok: false, mensaje: 'Ya existe una cuenta con ese documento y no es de estudiante.' });
      }
      if (cuenta.password_hash) {
        await conn.rollback();
        return res.status(409).json({
          ok: false,
          mensaje: 'Ya tienes una cuenta creada. Inicia sesión con tu contraseña y usa "Unirme a clase" dentro de Mis clases para cambiar de grado.',
        });
      }
      // Cuenta a medias (se registró antes pero nunca definió
      // contraseña): se reutiliza y se le permite continuar (Ronda F, F4).
      estudianteId = cuenta.id;
      registroReanudado = true;

      // H2: si la cuenta ya tiene correo, el del registro debe coincidir;
      // si todavía no tiene, se completa aquí (queda único en el sistema).
      if (cuenta.email && String(cuenta.email).toLowerCase() !== email) {
        await conn.rollback();
        return res.status(409).json({
          ok: false,
          mensaje: `Este documento ya está registrado con el correo ${cuenta.email}. Usa ese correo o contacta a tu director de grado.`,
        });
      }
      if (!cuenta.email) {
        const [correoOcupado] = await conn.query(
          `SELECT id FROM usuarios WHERE email = ? AND id != ? LIMIT 1`,
          [email, cuenta.id]
        );
        if (correoOcupado.length) {
          await conn.rollback();
          return res.status(409).json({ ok: false, mensaje: 'Ese correo electrónico ya está registrado con otra cuenta. Usa otro correo.' });
        }
        await conn.query(`UPDATE usuarios SET email = ? WHERE id = ?`, [email, cuenta.id]);
      }

      const [matriculaPrevia] = await conn.query(
        `SELECT id, grado_id, anio_lectivo FROM matriculas WHERE estudiante_id = ? AND estado = 'activa' LIMIT 1`,
        [estudianteId]
      );
      // Si la matrícula activa es del MISMO grado y año, se REUTILIZA:
      // retirarla y crear otra violaba la UNIQUE (estudiante, grado, año)
      // y devolvía un 500 "Error interno." al reintentar el registro.
      const mismaMatricula = matriculaPrevia.length > 0
        && String(matriculaPrevia[0].grado_id) === String(grado.grado_id)
        && Number(matriculaPrevia[0].anio_lectivo) === anioActual;
      if (matriculaPrevia.length && !mismaMatricula) {
        await conn.query(
          `UPDATE matriculas SET estado = 'retirada', fecha_retiro = CURRENT_DATE WHERE id = ?`,
          [matriculaPrevia[0].id]
        );
        crearMatricula = true;
      } else if (mismaMatricula) {
        // Mismo grado y mismo año: se conserva la matrícula existente.
        crearMatricula = false;
      }
    } else {
      // 4) Cupo del grado (solo cuando se va a crear una matrícula nueva)
      const [[{ ocupados }]] = await conn.query(
        `SELECT COUNT(*) AS ocupados FROM matriculas WHERE grado_id = ? AND estado = 'activa'`,
        [grado.grado_id]
      );
      if (ocupados >= grado.capacidad_max) {
        await conn.rollback();
        return res.status(409).json({ ok: false, mensaje: 'Este grado ya alcanzó su capacidad máxima. Contacta a tu director de grado.' });
      }

      estudianteId = randomUUID();
      // H2: el correo debe ser único en todo el sistema.
      const [correoOcupado] = await conn.query(
        `SELECT id FROM usuarios WHERE email = ? LIMIT 1`,
        [email]
      );
      if (correoOcupado.length) {
        await conn.rollback();
        return res.status(409).json({ ok: false, mensaje: 'Ese correo electrónico ya está registrado con otra cuenta. Usa otro correo.' });
      }
      await conn.query(
        `INSERT INTO usuarios (id, institucion_id, rol, nombres, apellidos, tipo_documento, numero_documento, email, activo)
         VALUES (?, ?, 'estudiante', ?, ?, ?, ?, ?, TRUE)`,
        [estudianteId, grado.institucion_id, nombres, apellidos, tipo_documento, numero_documento, email]
      );
    }

    if (crearMatricula) {
      const matriculaId = randomUUID();
      await conn.query(
        `INSERT INTO matriculas (id, estudiante_id, grado_id, anio_lectivo, codigo_confirmado)
         VALUES (?, ?, ?, ?, ?)`,
        [matriculaId, estudianteId, grado.grado_id, anioActual, codigo]
      );
    }

    await conn.commit();

    const [rows] = await pool.query(
      `SELECT u.id, u.nombres, u.apellidos, u.email, u.rol, u.institucion_id, u.token_version, i.nombre AS institucion_nombre
       FROM usuarios u LEFT JOIN instituciones i ON i.id = u.institucion_id
       WHERE u.id = ?`,
      [estudianteId]
    );
    const usuario = rows[0];
    const token = _emitirToken(usuario);

    return res.status(201).json({
      ok: true,
      mensaje: registroReanudado
        ? 'Ya habías empezado tu registro con este documento. Solo te falta crear la contraseña.'
        : 'Quedaste inscrito. Ahora crea tu contraseña para poder entrar la próxima vez.',
      token,
      usuario: {
        id: usuario.id, nombres: usuario.nombres, apellidos: usuario.apellidos,
        email: usuario.email, rol: usuario.rol,
        institucion_id: usuario.institucion_id, institucion_nombre: usuario.institucion_nombre || null,
      },
    });
  } catch (err) {
    await conn.rollback();
    console.error('unirseConCodigo:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// ────────────────────────────────────────────────────────────
//  POST /api/matriculas/unirse-clase   (auth, rol estudiante)
//  Para un estudiante que YA tiene cuenta y contraseña, y que
//  actualmente NO tiene grado activo (lo retiraron para poder
//  cambiarlo). Se usa desde "Mis clases" con solo el código.
//  body: { codigo }
// ────────────────────────────────────────────────────────────
exports.unirseAClase = async (req, res) => {
  let { codigo } = req.body;
  if (!codigo) {
    return res.status(400).json({ ok: false, mensaje: 'El código es obligatorio.' });
  }
  codigo = codigo.trim().toUpperCase();

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [estRows] = await conn.query(
      `SELECT tipo_documento, numero_documento, nombres, apellidos, institucion_id
       FROM usuarios WHERE id = ? FOR UPDATE`,
      [req.usuario.id]
    );
    const estudiante = estRows[0];

    const [activaRows] = await conn.query(
      `SELECT id FROM matriculas WHERE estudiante_id = ? AND estado = 'activa' LIMIT 1`,
      [req.usuario.id]
    );
    if (activaRows.length) {
      await conn.rollback();
      return res.status(409).json({ ok: false, mensaje: 'Ya tienes un grado activo. Debes salir de tu grado actual antes de unirte a uno nuevo.' });
    }

    const [gradoRows] = await conn.query(
      `SELECT g.id AS grado_id, g.capacidad_max, gr.institucion_id
       FROM grados g
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE g.codigo_matricula = ? AND g.codigo_activo = TRUE AND g.activo = TRUE
       FOR UPDATE`,
      [codigo]
    );
    if (!gradoRows.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Ese código no existe o ya no está activo.' });
    }
    const grado = gradoRows[0];

    if (grado.institucion_id !== estudiante.institucion_id) {
      await conn.rollback();
      return res.status(403).json({ ok: false, mensaje: 'Ese código pertenece a otra institución.' });
    }

    if (await _estaBloqueado(conn, grado.grado_id, estudiante.tipo_documento, estudiante.numero_documento, estudiante.nombres, estudiante.apellidos)) {
      await conn.rollback();
      return res.status(403).json({ ok: false, mensaje: 'No puedes unirte a este grado con tus datos actuales. Contacta a tu director de grado.' });
    }

    const [[{ ocupados }]] = await conn.query(
      `SELECT COUNT(*) AS ocupados FROM matriculas WHERE grado_id = ? AND estado = 'activa'`,
      [grado.grado_id]
    );
    if (ocupados >= grado.capacidad_max) {
      await conn.rollback();
      return res.status(409).json({ ok: false, mensaje: 'Ese grado ya alcanzó su capacidad máxima.' });
    }

    const matriculaId = randomUUID();
    await conn.query(
      `INSERT INTO matriculas (id, estudiante_id, grado_id, anio_lectivo, codigo_confirmado)
       VALUES (?, ?, ?, ?, ?)`,
      [matriculaId, req.usuario.id, grado.grado_id, new Date().getFullYear(), codigo]
    );

    await conn.commit();
    return res.status(201).json({ ok: true, mensaje: 'Te uniste al grado correctamente.', matricula_id: matriculaId });
  } catch (err) {
    await conn.rollback();
    console.error('unirseAClase:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// ────────────────────────────────────────────────────────────
//  POST /api/matriculas/:id/revalidar   (auth, rol estudiante)
//  El director regeneró el código del grado: el estudiante debe
//  volver a digitarlo para confirmar que sigue siendo él. No
//  crea ni borra nada, solo actualiza codigo_confirmado.
//  body: { codigo }
// ────────────────────────────────────────────────────────────
exports.revalidarCodigo = async (req, res) => {
  const { id } = req.params;
  let { codigo } = req.body;
  if (!codigo) {
    return res.status(400).json({ ok: false, mensaje: 'El código es obligatorio.' });
  }
  codigo = codigo.trim().toUpperCase();

  try {
    const [rows] = await pool.query(
      `SELECT mt.id, g.codigo_matricula, g.codigo_activo
       FROM matriculas mt
       JOIN grados g ON g.id = mt.grado_id
       WHERE mt.id = ? AND mt.estudiante_id = ? AND mt.estado = 'activa' LIMIT 1`,
      [id, req.usuario.id]
    );
    if (!rows.length) {
      return res.status(404).json({ ok: false, mensaje: 'Matrícula no encontrada.' });
    }
    const mt = rows[0];
    if (!mt.codigo_activo) {
      return res.status(400).json({ ok: false, mensaje: 'Este grado no tiene un código activo en este momento.' });
    }
    if (codigo !== mt.codigo_matricula) {
      return res.status(400).json({ ok: false, mensaje: 'El código no coincide con el código actual del grado.' });
    }

    await pool.query(`UPDATE matriculas SET codigo_confirmado = ? WHERE id = ?`, [codigo, id]);
    return res.json({ ok: true, mensaje: 'Código confirmado.' });
  } catch (err) {
    console.error('revalidarCodigo:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  DELETE /api/matriculas/:id/eliminar-estudiante
//  (admin, superadmin, docente-director del grado)
//  Para cuando el estudiante se registró con datos que no
//  coinciden con la realidad. Borra la cuenta completa (no solo
//  la matrícula) y bloquea esos datos para ese grado específico,
//  para que no se puedan volver a usar en el formulario público.
//  body: { motivo? }
// ────────────────────────────────────────────────────────────
exports.eliminarEstudiante = async (req, res) => {
  const { id } = req.params; // id de la matrícula
  const { motivo } = req.body;
  const { rol, id: usuarioId, institucion_id: institucionId } = req.usuario;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT mt.id AS matricula_id, mt.grado_id,
              u.id AS estudiante_id, u.tipo_documento, u.numero_documento, u.nombres, u.apellidos,
              g.director_id, gr.institucion_id
       FROM matriculas mt
       JOIN usuarios u ON u.id = mt.estudiante_id
       JOIN grados g ON g.id = mt.grado_id
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE mt.id = ? AND mt.estado = 'activa'
       FOR UPDATE`,
      [id]
    );
    if (!rows.length) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Matrícula no encontrada.' });
    }
    const info = rows[0];

    if (info.institucion_id !== institucionId) {
      await conn.rollback();
      return res.status(404).json({ ok: false, mensaje: 'Matrícula no encontrada.' });
    }
    if (rol === 'docente' && info.director_id !== usuarioId) {
      await conn.rollback();
      return res.status(403).json({ ok: false, mensaje: 'No eres el director de este grado.' });
    }

    await conn.query(
      `INSERT INTO matriculas_bloqueadas (grado_id, tipo_documento, numero_documento, nombres, apellidos, motivo, bloqueado_por)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [info.grado_id, info.tipo_documento, info.numero_documento, info.nombres, info.apellidos, motivo || null, usuarioId]
    );

    // Elimina la cuenta completa (la matrícula se va en cascada).
    await conn.query(`DELETE FROM usuarios WHERE id = ?`, [info.estudiante_id]);

    await conn.commit();
    return res.json({ ok: true, mensaje: 'Estudiante eliminado. No podrá volver a registrarse con esos datos en este grado.' });
  } catch (err) {
    await conn.rollback();
    console.error('eliminarEstudiante:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/matriculas/grado/:gradoId/con-acudientes
//  (admin, superadmin, docente)
//  Igual que listarPorGrado pero adjunta los acudientes de cada
//  estudiante. El docente solo accede a grados donde dirige o dicta.
// ────────────────────────────────────────────────────────────
exports.listarPorGradoConAcudientes = async (req, res) => {
  const { gradoId } = req.params;

  try {
    if (req.usuario.rol === 'docente') {
      const [acceso] = await pool.query(
        `SELECT g.id FROM grados g
         WHERE g.id = ? AND g.director_id = ?
         UNION
         SELECT grado_id FROM docentes_materias WHERE grado_id = ? AND docente_id = ?`,
        [gradoId, req.usuario.id, gradoId, req.usuario.id]
      );
      if (!acceso.length) {
        return res.status(403).json({ ok: false, mensaje: 'No diriges ni dictas ninguna materia en ese grado.' });
      }
    }

    const [estudiantes] = await pool.query(
      `SELECT mt.id AS matricula_id, mt.estado, mt.anio_lectivo,
              u.id AS estudiante_id, u.nombres, u.apellidos,
              u.tipo_documento, u.numero_documento, u.foto_url
       FROM matriculas mt
       JOIN usuarios u ON u.id = mt.estudiante_id
       JOIN grados g ON g.id = mt.grado_id
       JOIN cursos gr ON gr.id = g.curso_id
       WHERE mt.grado_id = ? AND mt.estado = 'activa' AND gr.institucion_id = ?
       ORDER BY u.apellidos, u.nombres`,
      [gradoId, req.usuario.institucion_id]
    );

    let acudientes = [];
    if (estudiantes.length) {
      const ids = estudiantes.map(e => e.estudiante_id);
      const [ac] = await pool.query(
        `SELECT ae.estudiante_id, ae.parentesco, ae.es_principal,
                a.id AS acudiente_id, a.nombres, a.apellidos,
                a.tipo_documento, a.numero_documento, a.email, a.telefono
         FROM acudientes_estudiantes ae
         JOIN usuarios a ON a.id = ae.acudiente_id
         WHERE ae.estudiante_id IN (?)
         ORDER BY ae.es_principal DESC, a.apellidos, a.nombres`,
        [ids]
      );
      acudientes = ac;
    }

    const porEstudiante = {};
    for (const a of acudientes) {
      (porEstudiante[a.estudiante_id] ||= []).push(a);
    }

    return res.json({
      ok: true,
      total: estudiantes.length,
      estudiantes: estudiantes.map(e => ({ ...e, acudientes: porEstudiante[e.estudiante_id] || [] })),
    });
  } catch (err) {
    console.error('listarPorGradoConAcudientes:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

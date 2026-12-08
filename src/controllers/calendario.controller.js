// ============================================================
//  calendario.controller.js — MySQL
//  Eventos de calendario (sección 7 del ROADMAP): un evento
//  puede ser de todo el colegio (grado_id NULL) o de un grado
//  puntual (grado_id). El cierre de periodo es un evento manual
//  más (tipo='cierre_periodo'), el admin lo crea aparte — no se
//  deriva automáticamente de periodos_academicos.fecha_fin.
//
//  Permisos (confirmados por el usuario 2026-08-19):
//    - Crear/editar/eliminar: admin/superadmin (cualquier evento
//      de su institución, general o de cualquier grado) o el
//      docente director del grado puntual (solo eventos con
//      grado_id = el grado que dirige — mismo patrón de
//      "director de grado" que resumen.controller.js, verificado
//      contra grados.director_id).
//    - Ver: cualquier usuario autenticado ve los eventos generales
//      de su institución + los de su(s) propio(s) grado(s):
//      docente → grados donde dirige o dicta materia;
//      estudiante → su grado con matrícula activa;
//      acudiente → el/los grado(s) de sus estudiantes a cargo
//      (tabla acudientes_estudiantes, mismo patrón que en
//      notas.controller.js/asistencia.controller.js).
// ============================================================

const pool = require('../config/db');
const {
  condicionMateriaEnGrado,
  condicionDocenteEnGrado,
} = require('../utils/materias-grado.util');
const { randomUUID } = require('crypto');
const { publicarMensajeSistema } = require('../services/chat-grado.service'); // Ronda F (F5)

const TIPOS_VALIDOS = ['general', 'cierre_periodo', 'otro'];

const SELECT_BASE = `
  SELECT e.id, e.institucion_id, e.grado_id, e.periodo_id, e.titulo,
         e.descripcion, e.fecha, e.tipo, e.color_hex, e.creado_por,
         e.created_at,
         u.nombres AS creado_por_nombres, u.apellidos AS creado_por_apellidos,
         gr.numero AS grado_numero, gd.numero AS curso_numero,
         pa.nombre AS periodo_nombre
  FROM calendario_eventos e
  JOIN usuarios u ON u.id = e.creado_por
  LEFT JOIN grados gr ON gr.id = e.grado_id
  LEFT JOIN cursos gd ON gd.id = gr.curso_id
  LEFT JOIN periodos_academicos pa ON pa.id = e.periodo_id
`;

// Devuelve el grado (con institucion_id) o null si no existe.
async function datosGrado(gradoId) {
  if (!gradoId) return null;
  const [rows] = await pool.query(
    `SELECT g.id, g.director_id, gr.institucion_id
     FROM grados g JOIN cursos gr ON gr.id = g.curso_id
     WHERE g.id = ?`,
    [gradoId]
  );
  return rows.length ? rows[0] : null;
}

// admin/superadmin de la institución, o el docente director de ESE grado.
// grado === null solo lo puede admin/superadmin (evento de todo el colegio).
async function puedeGestionar(req, grado) {
  const { rol, institucion_id: institucionId, id: usuarioId } = req.usuario;
  if (rol === 'superadmin') return true;
  if (rol === 'admin') {
    if (!grado) return true; // evento de todo el colegio: solo hace falta ser admin
    return grado.institucion_id === institucionId;
  }
  if (rol === 'docente' && grado) {
    return grado.director_id === usuarioId;
  }
  return false;
}

// Grados donde el usuario es director o dicta alguna materia (docente).
async function gradosDelDocente(docenteId) {
  const [rows] = await pool.query(
    `SELECT DISTINCT g.id
     FROM grados g
     WHERE g.director_id = ? OR EXISTS (
       SELECT 1
       FROM docentes_materias dm
       JOIN materias m ON m.id = dm.materia_id AND m.activa = TRUE
       WHERE dm.docente_id = ?
         AND ${condicionDocenteEnGrado('dm', 'm', 'g.id')}
         AND ${condicionMateriaEnGrado('m', 'g.id')}
     )`,
    [docenteId, docenteId]
  );
  return rows.map(r => r.id);
}

// Grado(s) activo(s) del estudiante.
async function gradosDelEstudiante(estudianteId) {
  const [rows] = await pool.query(
    `SELECT grado_id FROM matriculas WHERE estudiante_id = ? AND estado = 'activa'`,
    [estudianteId]
  );
  return rows.map(r => r.grado_id);
}

// Grado(s) de los estudiantes a cargo del acudiente.
async function gradosDelAcudiente(acudienteId) {
  const [rows] = await pool.query(
    `SELECT DISTINCT mt.grado_id
     FROM acudientes_estudiantes ae
     JOIN matriculas mt ON mt.estudiante_id = ae.estudiante_id AND mt.estado = 'activa'
     WHERE ae.acudiente_id = ?`,
    [acudienteId]
  );
  return rows.map(r => r.grado_id);
}

// ────────────────────────────────────────────────────────────
//  GET /api/calendario/eventos?desde=YYYY-MM-DD&hasta=YYYY-MM-DD&grado_id=
//  Eventos generales de la institución + los del/los grado(s) que le
//  corresponden al usuario según su rol.
// ────────────────────────────────────────────────────────────
exports.listarEventos = async (req, res) => {
  const { rol, institucion_id: institucionId, id: usuarioId } = req.usuario;
  const { desde, hasta, grado_id: gradoIdFiltro } = req.query;

  if (!institucionId) {
    return res.status(400).json({ ok: false, mensaje: 'Tu cuenta no tiene una institución asociada.' });
  }

  try {
    let gradosVisibles = null; // null = todos los de la institución (admin/superadmin)
    if (rol === 'docente')    gradosVisibles = await gradosDelDocente(usuarioId);
    if (rol === 'estudiante') gradosVisibles = await gradosDelEstudiante(usuarioId);
    if (rol === 'acudiente')  gradosVisibles = await gradosDelAcudiente(usuarioId);

    const condiciones = [`e.institucion_id = ?`];
    const params = [institucionId];

    if (gradosVisibles === null) {
      // admin/superadmin: todo el colegio (generales + de cualquier grado)
    } else if (gradosVisibles.length === 0) {
      condiciones.push(`e.grado_id IS NULL`);
    } else {
      condiciones.push(`(e.grado_id IS NULL OR e.grado_id IN (${gradosVisibles.map(() => '?').join(',')}))`);
      params.push(...gradosVisibles);
    }

    if (gradoIdFiltro) {
      condiciones.push(`e.grado_id = ?`);
      params.push(gradoIdFiltro);
    }
    if (desde) { condiciones.push(`e.fecha >= ?`); params.push(desde); }
    if (hasta) { condiciones.push(`e.fecha <= ?`); params.push(hasta); }

    const [rows] = await pool.query(
      `${SELECT_BASE} WHERE ${condiciones.join(' AND ')} ORDER BY e.fecha, e.created_at`,
      params
    );

    return res.json({ ok: true, total: rows.length, eventos: rows });
  } catch (err) {
    console.error('listarEventos error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno del servidor.' });
  }
};

// ────────────────────────────────────────────────────────────
//  POST /api/calendario/eventos
//  { grado_id?, periodo_id?, titulo, descripcion?, fecha, tipo?, color_hex? }
//  grado_id ausente/null → evento de todo el colegio (solo admin/superadmin).
// ────────────────────────────────────────────────────────────
exports.crearEvento = async (req, res) => {
  const { grado_id, periodo_id, titulo, descripcion, fecha, tipo, color_hex } = req.body;
  const institucionId = req.usuario.institucion_id;

  if (!institucionId) {
    return res.status(400).json({ ok: false, mensaje: 'Tu cuenta no tiene una institución asociada.' });
  }
  if (!titulo || !titulo.trim()) {
    return res.status(400).json({ ok: false, mensaje: 'El título del evento es obligatorio.' });
  }
  if (!fecha) {
    return res.status(400).json({ ok: false, mensaje: 'La fecha del evento es obligatoria.' });
  }
  const tipoFinal = TIPOS_VALIDOS.includes(tipo) ? tipo : 'general';

  try {
    const grado = grado_id ? await datosGrado(grado_id) : null;
    if (grado_id && !grado) {
      return res.status(404).json({ ok: false, mensaje: 'El grado indicado no existe.' });
    }
    if (grado && grado.institucion_id !== institucionId) {
      return res.status(403).json({ ok: false, mensaje: 'Ese grado no pertenece a tu institución.' });
    }
    if (!(await puedeGestionar(req, grado))) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes permiso para crear eventos ahí. Solo el admin del colegio o el director de ese grado puntual pueden.' });
    }

    // periodo_id es solo informativo (referencia opcional al cierre de un
    // periodo puntual); si viene, se valida que exista y sea de la misma
    // institución, pero nunca genera el evento automáticamente.
    if (periodo_id) {
      const [periodo] = await pool.query(
        `SELECT 1 FROM periodos_academicos WHERE id = ? AND institucion_id = ?`,
        [periodo_id, institucionId]
      );
      if (!periodo.length) {
        return res.status(404).json({ ok: false, mensaje: 'El periodo indicado no existe en tu institución.' });
      }
    }

    const id = randomUUID();
    await pool.query(
      `INSERT INTO calendario_eventos
         (id, institucion_id, grado_id, periodo_id, creado_por, titulo, descripcion, fecha, tipo, color_hex)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, institucionId, grado_id || null, periodo_id || null, req.usuario.id,
       titulo.trim(), descripcion?.trim() || null, fecha, tipoFinal, color_hex || null]
    );

    // Chat del grado (Ronda F, F5): el cierre de periodo avisa en el chat
    // del grado (o de todos los grados si el evento es institucional) que
    // las actividades de ese periodo ya no aceptan entregas.
    if (tipoFinal === 'cierre_periodo') {
      const fechaTxt = new Date(fecha + 'T00:00:00').toLocaleDateString('es-CO');
      const texto = `🔒 Cierre de periodo: "${titulo.trim()}" (${fechaTxt}). Las actividades de ese periodo ya no aceptan entregas.`;
      if (grado_id) {
        await publicarMensajeSistema(grado_id, { evento: 'actividad_cerrada', texto });
      } else {
        const [todos] = await pool.query(
          `SELECT g.id FROM grados g JOIN cursos gr ON gr.id = g.curso_id
            WHERE gr.institucion_id = ? AND g.activo = TRUE`,
          [institucionId]
        );
        for (const g of todos) {
          await publicarMensajeSistema(g.id, { evento: 'actividad_cerrada', texto });
        }
      }
    }

    return res.status(201).json({ ok: true, mensaje: 'Evento creado.', id });
  } catch (err) {
    console.error('crearEvento error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno del servidor.' });
  }
};

// ────────────────────────────────────────────────────────────
//  PUT /api/calendario/eventos/:id
// ────────────────────────────────────────────────────────────
exports.actualizarEvento = async (req, res) => {
  const { id } = req.params;
  const { titulo, descripcion, fecha, tipo, color_hex, periodo_id } = req.body;
  const institucionId = req.usuario.institucion_id;

  try {
    const [rows] = await pool.query(
      `SELECT * FROM calendario_eventos WHERE id = ? AND institucion_id = ?`,
      [id, institucionId]
    );
    if (!rows.length) {
      return res.status(404).json({ ok: false, mensaje: 'El evento no existe.' });
    }
    const evento = rows[0];
    const grado = await datosGrado(evento.grado_id);
    if (!(await puedeGestionar(req, grado))) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes permiso para editar este evento.' });
    }

    const tipoFinal = TIPOS_VALIDOS.includes(tipo) ? tipo : evento.tipo;

    await pool.query(
      `UPDATE calendario_eventos
       SET titulo = ?, descripcion = ?, fecha = ?, tipo = ?, color_hex = ?, periodo_id = ?
       WHERE id = ?`,
      [
        titulo?.trim() || evento.titulo,
        descripcion !== undefined ? (descripcion?.trim() || null) : evento.descripcion,
        fecha || evento.fecha,
        tipoFinal,
        color_hex !== undefined ? (color_hex || null) : evento.color_hex,
        periodo_id !== undefined ? (periodo_id || null) : evento.periodo_id,
        id,
      ]
    );

    return res.json({ ok: true, mensaje: 'Evento actualizado.' });
  } catch (err) {
    console.error('actualizarEvento error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno del servidor.' });
  }
};

// ────────────────────────────────────────────────────────────
//  DELETE /api/calendario/eventos/:id
// ────────────────────────────────────────────────────────────
exports.eliminarEvento = async (req, res) => {
  const { id } = req.params;
  const institucionId = req.usuario.institucion_id;

  try {
    const [rows] = await pool.query(
      `SELECT * FROM calendario_eventos WHERE id = ? AND institucion_id = ?`,
      [id, institucionId]
    );
    if (!rows.length) {
      return res.status(404).json({ ok: false, mensaje: 'El evento no existe.' });
    }
    const evento = rows[0];
    const grado = await datosGrado(evento.grado_id);
    if (!(await puedeGestionar(req, grado))) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes permiso para eliminar este evento.' });
    }

    await pool.query(`DELETE FROM calendario_eventos WHERE id = ?`, [id]);
    return res.json({ ok: true, mensaje: 'Evento eliminado.' });
  } catch (err) {
    console.error('eliminarEvento error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno del servidor.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/calendario/mis-grados
//  Grados donde el usuario puede crear eventos (para el <select> del
//  formulario): admin/superadmin → todos los de su institución; docente
//  → solo los que dirige (no basta con dictar materia para crear).
// ────────────────────────────────────────────────────────────
exports.misGradosParaEventos = async (req, res) => {
  const { rol, institucion_id: institucionId, id: usuarioId } = req.usuario;

  try {
    if (rol === 'admin' || rol === 'superadmin') {
      const [rows] = await pool.query(
        `SELECT g.id, g.numero AS grado_numero, gd.numero AS curso_numero
         FROM grados g JOIN cursos gd ON gd.id = g.curso_id
         WHERE gd.institucion_id = ? AND g.activo = TRUE
         ORDER BY gd.numero, g.numero`,
        [institucionId]
      );
      return res.json({ ok: true, grados: rows });
    }
    if (rol === 'docente') {
      const [rows] = await pool.query(
        `SELECT g.id, g.numero AS grado_numero, gd.numero AS curso_numero
         FROM grados g JOIN cursos gd ON gd.id = g.curso_id
         WHERE g.director_id = ?
         ORDER BY gd.numero, g.numero`,
        [usuarioId]
      );
      return res.json({ ok: true, grados: rows });
    }
    return res.json({ ok: true, grados: [] });
  } catch (err) {
    console.error('misGradosParaEventos error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno del servidor.' });
  }
};

// ============================================================
//  chat-grado.controller.js — Chat del grado (ROADMAP Ronda F, F5).
//  Un chat POR GRADO donde solo escriben los docentes asignados
//  (y co-docentes) además del SISTEMA. Estudiantes y acudientes
//  solo leen. Rutas montadas en /api/chat/grado (chat.routes.js).
// ============================================================

const { randomUUID } = require('crypto');
const pool = require('../config/db');
const { chatDeGrado } = require('../services/chat-grado.service');
const { docentePerteneceAlGrado } = require('../utils/materias-grado.util');

// Resuelve el acceso de un usuario al chat de un grado.
// Devuelve { ok, puede_escribir, grado } o { ok:false, code, mensaje }.
async function _accesoGrado(gradoId, usuario) {
  const [grados] = await pool.query(
    `SELECT g.id, g.numero AS grado_numero, gr.numero AS curso_numero,
            gr.institucion_id, g.director_id
       FROM grados g
       JOIN cursos gr ON gr.id = g.curso_id
      WHERE g.id = ? LIMIT 1`,
    [gradoId]
  );
  if (!grados.length) return { ok: false, code: 404, mensaje: 'Grado no encontrado.' };
  const grado = grados[0];
  const { id: usuarioId, rol } = usuario;

  // Admin/superadmin de la institución: leen y pueden escribir (gestión).
  if (['admin', 'superadmin'].includes(rol)) {
    if (rol === 'admin' && grado.institucion_id !== usuario.institucion_id) {
      return { ok: false, code: 403, mensaje: 'No tienes acceso a este grado.' };
    }
    return { ok: true, puede_escribir: true, grado };
  }

  // Docente: escribe si dicta alguna materia en el grado o lo dirige.
  if (rol === 'docente') {
    if (await docentePerteneceAlGrado(pool, usuarioId, gradoId)) {
      return { ok: true, puede_escribir: true, grado };
    }
    return { ok: false, code: 403, mensaje: 'Solo los profesores del grado pueden usar este chat.' };
  }

  // Estudiante: lee si tiene matrícula activa en el grado.
  if (rol === 'estudiante') {
    const [mt] = await pool.query(
      `SELECT 1 FROM matriculas
        WHERE estudiante_id = ? AND grado_id = ? AND estado = 'activa' LIMIT 1`,
      [usuarioId, gradoId]
    );
    if (mt.length) return { ok: true, puede_escribir: false, grado };
    return { ok: false, code: 403, mensaje: 'No perteneces a este grado.' };
  }

  // Acudiente: lee si su acudido está matriculado en el grado.
  if (rol === 'acudiente') {
    const [ae] = await pool.query(
      `SELECT 1
         FROM acudientes_estudiantes ae
         JOIN matriculas mt ON mt.estudiante_id = ae.estudiante_id
        WHERE ae.acudiente_id = ? AND mt.grado_id = ? AND mt.estado = 'activa'
        LIMIT 1`,
      [usuarioId, gradoId]
    );
    if (ae.length) return { ok: true, puede_escribir: false, grado };
    return { ok: false, code: 403, mensaje: 'No tienes acudidos en este grado.' };
  }

  return { ok: false, code: 403, mensaje: 'Rol sin acceso al chat del grado.' };
}

// GET /api/chat/grado/:gradoId — abre el chat del grado con sus mensajes.
exports.abrir = async (req, res) => {
  try {
    const acceso = await _accesoGrado(req.params.gradoId, req.usuario);
    if (!acceso.ok) return res.status(acceso.code).json({ ok: false, mensaje: acceso.mensaje });

    const conn = await pool.getConnection();
    let chat;
    try {
      chat = await chatDeGrado(conn, req.params.gradoId);
    } finally {
      conn.release();
    }

    const [mensajes] = await pool.query(
      `SELECT m.id, m.origen, m.evento, m.texto, m.datos, m.created_at,
              m.remitente_id,
              CASE WHEN m.remitente_id IS NULL THEN 'Sistema'
                   ELSE CONCAT(COALESCE(u.nombres, ''), ' ', COALESCE(u.apellidos, '')) END AS remitente_nombre
         FROM chat_mensajes m
         LEFT JOIN usuarios u ON u.id = m.remitente_id
        WHERE m.chat_id = ?
        ORDER BY m.created_at ASC
        LIMIT 200`,
      [chat.id]
    );
    // `datos` viene como texto JSON desde MySQL
    for (const m of mensajes) {
      if (typeof m.datos === 'string') {
        try { m.datos = JSON.parse(m.datos); } catch { m.datos = null; }
      }
    }

    return res.json({
      ok: true,
      chat: {
        id: chat.id,
        grado_id: req.params.gradoId,
        grado_numero: `${acceso.grado.curso_numero}${acceso.grado.grado_numero}`,
        puede_escribir: acceso.puede_escribir,
      },
      mensajes,
    });
  } catch (err) {
    console.error('chat-grado abrir:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// POST /api/chat/grado/:gradoId/mensajes { texto }
// Solo docentes del grado (y admin de la institución). Estudiantes y
// acudientes reciben 403: en este chat solo leen.
exports.enviar = async (req, res) => {
  const texto = (req.body.texto || '').trim();
  if (!texto) return res.status(400).json({ ok: false, mensaje: 'Escribe un mensaje.' });
  if (texto.length > 2000) return res.status(400).json({ ok: false, mensaje: 'El mensaje es demasiado largo (máx. 2000 caracteres).' });

  try {
    const acceso = await _accesoGrado(req.params.gradoId, req.usuario);
    if (!acceso.ok) return res.status(acceso.code).json({ ok: false, mensaje: acceso.mensaje });
    if (!acceso.puede_escribir) {
      return res.status(403).json({ ok: false, mensaje: 'En este chat solo el profesor puede escribir. Los estudiantes y acudientes solo leen.' });
    }

    const conn = await pool.getConnection();
    let chat;
    try {
      chat = await chatDeGrado(conn, req.params.gradoId);
    } finally {
      conn.release();
    }

    const id = randomUUID();
    await pool.query(
      `INSERT INTO chat_mensajes (id, chat_id, remitente_id, origen, texto)
       VALUES (?, ?, ?, 'usuario', ?)`,
      [id, chat.id, req.usuario.id, texto]
    );

    const io = req.app.get('io');
    const mensaje = {
      id,
      origen: 'usuario',
      evento: null,
      texto,
      datos: null,
      remitente_id: req.usuario.id,
      remitente_nombre: `${req.usuario.nombres || ''} ${req.usuario.apellidos || ''}`.trim(),
      created_at: new Date().toISOString(),
    };
    if (io) io.to(`grado:${req.params.gradoId}`).emit('chat-grado:mensaje', { grado_id: req.params.gradoId, mensaje });

    return res.status(201).json({ ok: true, mensaje });
  } catch (err) {
    console.error('chat-grado enviar:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

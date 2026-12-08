// ============================================================
//  services/chat-grado.service.js
//  Chat del grado (ROADMAP Ronda F, punto F5).
//  Publica mensajes del SISTEMA en el chat del grado (crear/cerrar
//  actividades, notas publicadas, comunicados, videollamadas con
//  código de sala y enlace directo) y los emite en vivo por socket.io
//  a la sala `grado:{gradoId}`.
//  Uso desde otros controllers:
//     await publicarMensajeSistema(gradoId, {
//       evento: 'videollamada' | 'actividad_creada' | 'actividad_cerrada'
//             | 'nota_publicada' | 'comunicado',
//       texto: '...',
//       datos: { sala, url },   // opcional
//     });
// ============================================================

const pool = require('../config/db');
const { randomUUID } = require('crypto');

let io = null;
function setIO(instancia) { io = instancia; }

// Obtiene (o crea) el chat tipo 'grado' de un grado.
async function chatDeGrado(conn, gradoId) {
  const [rows] = await conn.query(
    `SELECT id, grado_id, institucion_id FROM chats
     WHERE tipo = 'grado' AND grado_id = ? LIMIT 1`,
    [gradoId]
  );
  if (rows.length) return rows[0];

  // El chat se asocia a la institución del grado vía su curso.
  const [[grado]] = await conn.query(
    `SELECT gr.institucion_id
       FROM grados g JOIN cursos gr ON gr.id = g.curso_id
      WHERE g.id = ? LIMIT 1`,
    [gradoId]
  );
  const id = randomUUID();
  await conn.query(
    `INSERT INTO chats (id, tipo, grado_id, institucion_id)
     VALUES (?, 'grado', ?, ?)`,
    [id, gradoId, grado ? grado.institucion_id : null]
  );
  return { id, grado_id: gradoId, institucion_id: grado ? grado.institucion_id : null };
}

// Inserta un mensaje del sistema en el chat del grado y lo emite en vivo.
async function publicarMensajeSistema(gradoId, { evento = null, texto, datos = null }) {
  if (!gradoId || !texto) return null;
  const conn = await pool.getConnection();
  try {
    const chat = await chatDeGrado(conn, gradoId);
    const id = randomUUID();
    await conn.query(
      `INSERT INTO chat_mensajes (id, chat_id, remitente_id, origen, evento, texto, datos)
       VALUES (?, ?, NULL, 'sistema', ?, ?, ?)`,
      [id, chat.id, evento, texto, datos ? JSON.stringify(datos) : null]
    );

    const mensaje = {
      id,
      origen: 'sistema',
      evento,
      texto,
      datos,
      remitente_id: null,
      remitente_nombre: 'Sistema',
      created_at: new Date().toISOString(),
    };

    if (io) io.to(`grado:${gradoId}`).emit('chat-grado:mensaje', { grado_id: gradoId, mensaje });
    return mensaje;
  } catch (err) {
    // El chat del grado NUNCA debe tumbar la operación principal
    // (crear tarea, iniciar llamada, etc.).
    console.error('publicarMensajeSistema (chat grado):', err.message);
    return null;
  } finally {
    conn.release();
  }
}

module.exports = { setIO, chatDeGrado, publicarMensajeSistema };

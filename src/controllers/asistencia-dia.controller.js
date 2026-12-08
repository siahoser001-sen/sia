const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const pool = require('../config/db');
const { notificarReporte } = require('../services/reporte-update.service');
const { obtenerTotalesAsistenciaDia } = require('../services/asistencia-dia.service');

const ESTADOS_VALIDOS = ['asistio', 'falta', 'tarde', 'justificada'];
const MAX_TAMANO_ARCHIVO = 5 * 1024 * 1024;
const TIPOS_ARCHIVO_ASISTENCIA = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

async function datosGrado(gradoId) {
  const [rows] = await pool.query(
    `SELECT g.id, g.director_id, gr.institucion_id
     FROM grados g JOIN cursos gr ON gr.id = g.curso_id
     WHERE g.id = ?`,
    [gradoId]
  );
  return rows.length ? rows[0] : null;
}

async function docentePerteneceAlGrado(usuario, grado) {
  const [asignaciones] = await pool.query(
    `SELECT 1
     FROM docentes_materias dm
     JOIN materias m ON m.id = dm.materia_id
     JOIN materias_grado mg ON mg.materia_id = m.id AND mg.grado_id = dm.grado_id
     WHERE dm.docente_id = ?
       AND dm.grado_id = ?
     LIMIT 1`,
    [usuario.id, grado.id]
  );
  return asignaciones.length > 0;
}

async function puedeVerGrado(usuario, grado) {
  if (!grado) return false;
  if (usuario.rol === 'superadmin') return true;
  if (['admin', 'coordinador'].includes(usuario.rol)) {
    return grado.institucion_id === usuario.institucion_id;
  }
  if (usuario.rol === 'docente') {
    return grado.director_id === usuario.id || docentePerteneceAlGrado(usuario, grado);
  }
  return false;
}

async function estaVinculadoComoAcudiente(acudienteId, estudianteId, gradoId) {
  const [rows] = await pool.query(
    `SELECT 1
     FROM acudientes_estudiantes ae
     JOIN matriculas mt ON mt.estudiante_id = ae.estudiante_id
       AND mt.grado_id = ? AND mt.estado = 'activa'
     WHERE ae.acudiente_id = ? AND ae.estudiante_id = ?
     LIMIT 1`,
    [gradoId, acudienteId, estudianteId]
  );
  return rows.length > 0;
}

async function estaMatriculado(estudianteId, gradoId) {
  const [rows] = await pool.query(
    `SELECT 1 FROM matriculas
     WHERE estudiante_id = ? AND grado_id = ? AND estado = 'activa'
     LIMIT 1`,
    [estudianteId, gradoId]
  );
  return rows.length > 0;
}

async function puedeVerAsistencia(usuario, grado, estudianteId = null) {
  if (await puedeVerGrado(usuario, grado)) return true;
  if (usuario.rol === 'estudiante') {
    return (!estudianteId || estudianteId === usuario.id)
      && await estaMatriculado(usuario.id, grado.id);
  }
  if (usuario.rol === 'acudiente') {
    if (estudianteId) {
      return estaVinculadoComoAcudiente(usuario.id, estudianteId, grado.id);
    }
    const [rows] = await pool.query(
      `SELECT 1
       FROM acudientes_estudiantes ae
       JOIN matriculas mt ON mt.estudiante_id = ae.estudiante_id
         AND mt.grado_id = ? AND mt.estado = 'activa'
       WHERE ae.acudiente_id = ?
       LIMIT 1`,
      [grado.id, usuario.id]
    );
    return rows.length > 0;
  }
  return false;
}

async function idsEstudiantesVisibles(usuario, grado) {
  if (usuario.rol === 'estudiante') {
    return await estaMatriculado(usuario.id, grado.id) ? [usuario.id] : [];
  }
  if (usuario.rol === 'acudiente') {
    const [rows] = await pool.query(
      `SELECT DISTINCT mt.estudiante_id
       FROM acudientes_estudiantes ae
       JOIN matriculas mt ON mt.estudiante_id = ae.estudiante_id
         AND mt.grado_id = ? AND mt.estado = 'activa'
       WHERE ae.acudiente_id = ?`,
      [grado.id, usuario.id]
    );
    return rows.map(row => row.estudiante_id);
  }
  return null;
}

async function obtenerClase(claseId, gradoId, fecha) {
  const [rows] = await pool.query(
    `SELECT h.id AS clase_id, h.grado_id, h.materia_id, h.docente_id,
            h.dia_semana, h.hora_inicio, h.hora_fin,
            m.nombre AS materia_nombre
     FROM horarios h
     JOIN materias m ON m.id = h.materia_id
     WHERE h.id = ? AND h.grado_id = ?
       AND h.dia_semana = WEEKDAY(?) + 1`,
    [claseId, gradoId, fecha]
  );
  return rows.length ? rows[0] : null;
}

function puedeEditarClase(usuario, clase) {
  return usuario.rol === 'docente'
    && String(clase.docente_id || '') === String(usuario.id);
}

function fechaValida(fecha) {
  if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const parsed = new Date(`${fecha}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === fecha;
}

async function eliminarArchivoTemporal(file) {
  if (!file?.path) return;
  try {
    await fs.promises.unlink(file.path);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('No se pudo limpiar el archivo temporal de asistencia:', err.message);
    }
  }
}

exports.listarMes = async (req, res) => {
  const { grado_id: gradoId, mes } = req.query;
  if (typeof gradoId !== 'string' || !gradoId
    || typeof mes !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) {
    return res.status(400).json({ ok: false, mensaje: 'grado_id y mes=YYYY-MM son obligatorios.' });
  }

  try {
    const grado = await datosGrado(gradoId);
    if (!grado) return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado.' });

    if (!(await puedeVerAsistencia(req.usuario, grado))) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes permiso para consultar la asistencia de este grado.' });
    }
    const estudianteIds = await idsEstudiantesVisibles(req.usuario, grado);
    if (estudianteIds && estudianteIds.length === 0) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes estudiantes activos en este grado.' });
    }

    const [anio, mesNumero] = mes.split('-').map(Number);
    const totalDias = new Date(Date.UTC(anio, mesNumero, 0)).getUTCDate();
    const dias = Array.from({ length: totalDias }, (_, indice) =>
      `${mes}-${String(indice + 1).padStart(2, '0')}`
    );
    const [bloques] = await pool.query(
      `SELECT h.id AS bloque_id, h.dia_semana, h.materia_id,
              TIME_FORMAT(h.hora_inicio, '%H:%i') AS hora_inicio,
              TIME_FORMAT(h.hora_fin, '%H:%i') AS hora_fin,
              m.nombre AS materia_nombre, h.docente_id
       FROM horarios h
       JOIN materias m ON m.id = h.materia_id
       WHERE h.grado_id = ?
       ORDER BY h.dia_semana, h.hora_inicio, m.nombre`,
      [gradoId]
    );
    const clasesPorDia = Object.fromEntries(dias.map(fecha => [fecha, []]));
    for (const fecha of dias) {
      const diaJS = new Date(`${fecha}T00:00:00.000Z`).getUTCDay();
      const diaSemana = diaJS === 0 ? 7 : diaJS;
      clasesPorDia[fecha] = bloques
        .filter(bloque => Number(bloque.dia_semana) === diaSemana)
        .map(bloque => ({
          bloque_id: bloque.bloque_id,
          materia_id: bloque.materia_id,
          materia_nombre: bloque.materia_nombre,
          hora_inicio: bloque.hora_inicio,
          hora_fin: bloque.hora_fin,
          editable: puedeEditarClase(req.usuario, bloque),
        }));
    }

    let filtroEstudiantes = '';
    const paramsEstudiantes = [gradoId];
    if (estudianteIds) {
      filtroEstudiantes = ` AND mt.estudiante_id IN (${estudianteIds.map(() => '?').join(',')})`;
      paramsEstudiantes.push(...estudianteIds);
    }
    const [estudiantes] = await pool.query(
      `SELECT DISTINCT u.id, CONCAT_WS(' ', u.nombres, u.apellidos) AS nombre
       FROM matriculas mt
       JOIN usuarios u ON u.id = mt.estudiante_id
       WHERE mt.grado_id = ? AND mt.estado = 'activa'${filtroEstudiantes}
       ORDER BY u.apellidos, u.nombres`,
      paramsEstudiantes
    );
    const idsGrado = estudiantes.map(estudiante => estudiante.id);
    const filasRegistros = idsGrado.length
      ? (await pool.query(
        `SELECT estudiante_id, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha,
                clase_id AS bloque_id, estado, motivo AS justificacion_texto,
                archivo_url AS justificacion_archivo
         FROM asistencia_dia
         WHERE grado_id = ?
           AND fecha >= ? AND fecha < DATE_ADD(?, INTERVAL 1 MONTH)
           AND estudiante_id IN (${idsGrado.map(() => '?').join(',')})
         ORDER BY fecha, estudiante_id, clase_id`,
        [gradoId, dias[0], `${mes}-01`, ...idsGrado]
      ))[0]
      : [];
    const registros = filasRegistros.map(registro => ({
      estudiante_id: registro.estudiante_id,
      fecha: registro.fecha,
      bloque_id: registro.bloque_id,
      estado: registro.estado,
      justificacion_texto: registro.justificacion_texto,
      justificacion_archivo: registro.justificacion_archivo,
    }));

    return res.json({ dias, estudiantes, clases_por_dia: clasesPorDia, registros });
  } catch (err) {
    console.error('listarMes asistencia-dia:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

exports.listarTotales = async (req, res) => {
  const { grado_id: gradoId, mes, anio } = req.query;
  const mesValido = typeof mes === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(mes);
  const anioValido = typeof anio === 'string' && /^\d{4}$/.test(anio);
  if (typeof gradoId !== 'string' || !gradoId || mesValido === anioValido) {
    return res.status(400).json({ ok: false, mensaje: 'Indica grado_id y solo mes=YYYY-MM o anio=YYYY.' });
  }

  try {
    const grado = await datosGrado(gradoId);
    if (!grado) return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado.' });
    if (!(await puedeVerAsistencia(req.usuario, grado))) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes permiso para consultar la asistencia de este grado.' });
    }

    const estudianteIds = await idsEstudiantesVisibles(req.usuario, grado);
    if (estudianteIds && estudianteIds.length === 0) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes estudiantes activos en este grado.' });
    }
    let desde;
    let hasta;
    if (mesValido) {
      const [anioMes, mesNumero] = mes.split('-').map(Number);
      desde = `${mes}-01`;
      hasta = `${mes}-${String(new Date(Date.UTC(anioMes, mesNumero, 0)).getUTCDate()).padStart(2, '0')}`;
    } else {
      desde = `${anio}-01-01`;
      hasta = `${anio}-12-31`;
    }

    const filtroEstudiantes = estudianteIds
      ? ` AND mt.estudiante_id IN (${estudianteIds.map(() => '?').join(',')})`
      : '';
    const parametrosEstudiantes = [gradoId, ...(estudianteIds || [])];
    const [estudiantes] = await pool.query(
      `SELECT DISTINCT u.id AS estudiante_id
       FROM matriculas mt
       JOIN usuarios u ON u.id = mt.estudiante_id
       WHERE mt.grado_id = ? AND mt.estado = 'activa'${filtroEstudiantes}`,
      parametrosEstudiantes
    );
    const totales = await obtenerTotalesAsistenciaDia(
      gradoId,
      desde,
      hasta,
      estudianteIds
    );
    const porEstudiante = new Map(totales.map(total => [total.estudiante_id, total]));
    return res.json(estudiantes.map(({ estudiante_id: estudianteId }) => ({
      estudiante_id: estudianteId,
      asistencias: porEstudiante.get(estudianteId)?.asistencias || 0,
      fallas: porEstudiante.get(estudianteId)?.fallas || 0,
      retrasos: porEstudiante.get(estudianteId)?.retrasos || 0,
      justificados: porEstudiante.get(estudianteId)?.justificados || 0,
    })));
  } catch (err) {
    console.error('listarTotales asistencia-dia:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

exports.guardarCelda = async (req, res) => {
  const {
    grado_id: gradoId,
    bloque_id: bloqueId,
    estudiante_id: estudianteId,
    fecha,
    estado,
    justificacion,
  } = req.body;
  if (typeof gradoId !== 'string' || !gradoId
    || typeof bloqueId !== 'string' || !bloqueId
    || typeof estudianteId !== 'string' || !estudianteId
    || !fechaValida(fecha) || !ESTADOS_VALIDOS.includes(estado)) {
    return res.status(400).json({ ok: false, mensaje: 'grado_id, fecha, bloque_id, estudiante_id y estado válido son obligatorios.' });
  }
  if (justificacion !== undefined && justificacion !== null
    && typeof justificacion !== 'string'
    && (typeof justificacion !== 'object' || typeof justificacion.texto !== 'string')) {
    return res.status(400).json({ ok: false, mensaje: 'La justificación debe ser texto o incluir un campo texto.' });
  }

  try {
    const grado = await datosGrado(gradoId);
    if (!grado) return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado.' });
    const clase = await obtenerClase(bloqueId, gradoId, fecha);
    if (!clase) {
      return res.status(403).json({ ok: false, mensaje: 'El bloque no pertenece a una materia asignada al docente logueado.' });
    }
    if (!(await puedeEditarClase(req.usuario, clase))) {
      return res.status(403).json({ ok: false, mensaje: 'El bloque no pertenece a una materia asignada al docente logueado.' });
    }
    if (!(await estaMatriculado(estudianteId, gradoId))) {
      return res.status(404).json({ ok: false, mensaje: 'El estudiante no está matriculado activo en este grado.' });
    }

    const textoJustificacion = typeof justificacion === 'string'
      ? justificacion
      : justificacion?.texto;
    const motivoFinal = estado === 'justificada' && typeof textoJustificacion === 'string'
      ? textoJustificacion.trim() || null
      : null;
    await pool.query(
      `INSERT INTO asistencia_dia
         (id, institucion_id, grado_id, estudiante_id, fecha, clase_id, estado, motivo, registrado_por)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         estado = VALUES(estado),
         motivo = VALUES(motivo),
         archivo_url = CASE WHEN VALUES(estado) = 'justificada' THEN archivo_url ELSE NULL END,
         archivo_nombre = CASE WHEN VALUES(estado) = 'justificada' THEN archivo_nombre ELSE NULL END,
         registrado_por = VALUES(registrado_por),
         updated_at = CURRENT_TIMESTAMP`,
      [randomUUID(), grado.institucion_id, gradoId, estudianteId, fecha, bloqueId, estado, motivoFinal, req.usuario.id]
    );

    await notificarReporte(req.app.get('io'), estudianteId, { motivo: 'asistencia', grado_id: gradoId, fecha });

    return res.json({
      ok: true,
      mensaje: 'Asistencia guardada.',
      registro: {
        grado_id: gradoId,
        bloque_id: bloqueId,
        estudiante_id: estudianteId,
        fecha,
        estado,
        justificacion_texto: motivoFinal,
      },
    });
  } catch (err) {
    console.error('guardarCelda asistencia-dia:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

exports.subirArchivo = async (req, res) => {
  const {
    grado_id: gradoId,
    bloque_id: bloqueIdBody,
    clase_id: claseIdLegacy,
    estudiante_id: estudianteId,
    fecha,
  } = req.body;
  const bloqueId = bloqueIdBody || claseIdLegacy;
  if (!req.file) {
    return res.status(400).json({ ok: false, mensaje: 'Debes adjuntar un archivo.' });
  }
  if (req.file.size > MAX_TAMANO_ARCHIVO || !TIPOS_ARCHIVO_ASISTENCIA.has(req.file.mimetype)) {
    await eliminarArchivoTemporal(req.file);
    return res.status(400).json({ ok: false, mensaje: 'El soporte debe ser PDF, JPG, PNG, WebP, DOC o DOCX y no superar 5 MB.' });
  }
  if (typeof gradoId !== 'string' || !gradoId
    || typeof bloqueId !== 'string' || !bloqueId
    || typeof estudianteId !== 'string' || !estudianteId
    || !fechaValida(fecha)) {
    await eliminarArchivoTemporal(req.file);
    return res.status(400).json({ ok: false, mensaje: 'La celda de asistencia es inválida.' });
  }

  let conn;
  try {
    const grado = await datosGrado(gradoId);
    if (!grado) {
      await eliminarArchivoTemporal(req.file);
      return res.status(404).json({ ok: false, mensaje: 'Grado no encontrado.' });
    }
    const clase = await obtenerClase(bloqueId, gradoId, fecha);
    if (!clase) {
      await eliminarArchivoTemporal(req.file);
      return res.status(404).json({ ok: false, mensaje: 'La clase no pertenece a ese grado o no corresponde a la fecha.' });
    }
    if (!(await puedeEditarClase(req.usuario, clase))) {
      await eliminarArchivoTemporal(req.file);
      return res.status(403).json({ ok: false, mensaje: 'Solo el docente asignado a esta clase puede adjuntar soportes.' });
    }

    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [celdas] = await conn.query(
      `SELECT id, estado FROM asistencia_dia
       WHERE grado_id = ? AND estudiante_id = ? AND fecha = ? AND clase_id = ?
       FOR UPDATE`,
      [gradoId, estudianteId, fecha, bloqueId]
    );
    if (!celdas.length || celdas[0].estado !== 'justificada') {
      await conn.rollback();
      await eliminarArchivoTemporal(req.file);
      return res.status(409).json({ ok: false, mensaje: 'Primero marca la celda como justificada.' });
    }
    if (!(await estaMatriculado(estudianteId, gradoId))) {
      await conn.rollback();
      await eliminarArchivoTemporal(req.file);
      return res.status(404).json({ ok: false, mensaje: 'El estudiante no está matriculado activo en este grado.' });
    }

    const archivoId = randomUUID();
    const rutaStorage = path.relative(
      path.join(__dirname, '../..'),
      path.join(__dirname, '../../storage_privado/asistencia-dia', path.basename(req.file.filename))
    );
    const archivoUrl = `/api/asistencia-dia/archivo/${archivoId}`;
    await conn.query(
      `INSERT INTO archivos
         (id, subido_por, tipo, nombre_original, nombre_storage, ruta_storage,
          mime_type, tamanio_bytes, es_publico, ref_grado_id, descripcion)
       VALUES (?, ?, 'otro', ?, ?, ?, ?, ?, FALSE, ?, ?)`,
      [
        archivoId,
        req.usuario.id,
        req.file.originalname,
        req.file.filename,
        rutaStorage,
        req.file.mimetype,
        req.file.size,
        gradoId,
        `Soporte de asistencia justificada (${fecha})`,
      ]
    );
    await conn.query(
      `UPDATE asistencia_dia
       SET archivo_url = ?, archivo_nombre = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [archivoUrl, req.file.originalname, celdas[0].id]
    );
    await conn.commit();

    await notificarReporte(req.app.get('io'), estudianteId, { motivo: 'asistencia', grado_id: gradoId, fecha });

    return res.status(201).json({
      ok: true,
      mensaje: 'Soporte adjuntado.',
      archivo_url: archivoUrl,
      archivo_nombre: req.file.originalname,
    });
  } catch (err) {
    if (conn) await conn.rollback();
    await eliminarArchivoTemporal(req.file);
    console.error('subirArchivo asistencia-dia:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'No se pudo guardar el soporte.' });
  } finally {
    if (conn) conn.release();
  }
};

exports.abrirArchivo = async (req, res) => {
  try {
    const archivoUrl = `/api/asistencia-dia/archivo/${req.params.archivoId}`;
    const [archivos] = await pool.query(
      `SELECT ar.id, ar.nombre_original, ar.ruta_storage,
              ad.grado_id, ad.estudiante_id, ad.clase_id
       FROM archivos ar
       JOIN asistencia_dia ad ON ad.archivo_url = ? AND ad.estado = 'justificada'
       WHERE ar.id = ?`,
      [archivoUrl, req.params.archivoId]
    );
    if (!archivos.length) {
      return res.status(404).json({ ok: false, mensaje: 'Archivo no encontrado.' });
    }

    const archivo = archivos[0];
    const grado = await datosGrado(archivo.grado_id);
    const autorizado = await puedeVerAsistencia(
      req.usuario,
      grado,
      archivo.estudiante_id
    );
    if (!autorizado) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes permiso para abrir este soporte.' });
    }

    const raiz = path.resolve(__dirname, '../../storage_privado/asistencia-dia');
    const ruta = path.resolve(__dirname, '../..', archivo.ruta_storage);
    if (!ruta.startsWith(`${raiz}${path.sep}`)) {
      console.error('Ruta privada de soporte de asistencia fuera de su carpeta.');
      return res.status(500).json({ ok: false, mensaje: 'No se pudo abrir el soporte.' });
    }
    return res.download(ruta, archivo.nombre_original, err => {
      if (err) {
        console.error('abrirArchivo asistencia-dia:', err.message);
        if (!res.headersSent) {
          res.status(err.code === 'ENOENT' ? 404 : 500).json({
            ok: false,
            mensaje: err.code === 'ENOENT' ? 'Archivo no encontrado.' : 'No se pudo abrir el soporte.',
          });
        }
      }
    });
  } catch (err) {
    console.error('abrirArchivo asistencia-dia:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

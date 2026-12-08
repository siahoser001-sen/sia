// ============================================================
//  resumen.controller.js — MySQL
//  Vista agregada "por grado" que necesita el director de grado
// (y el admin/superadmin): asistencia diaria + promedio general de
//  cada estudiante combinando TODAS las materias del grado, y el
// desglose legado materia por materia de un estudiante puntual.
//
//  Regla de negocio confirmada por el usuario (2026-08-17):
//  el promedio general de un estudiante es el promedio SIMPLE de
//  sus promedios por materia (todas las materias pesan igual, no
//  se pondera por horas semanales ni nada más).
// ============================================================

const pool = require('../config/db');
const { obtenerResumenAsistenciaDia } = require('../services/asistencia-dia.service');
const {
  condicionMateriaEnGrado,
  parametrosMateriaEnGrado,
  materiaPerteneceAlGrado,
  docenteAsignadoEnGrado,
} = require('../utils/materias-grado.util');

// Devuelve el curso_id/institucion_id de un grado, o null si no existe.
async function datosGrado(gradoId) {
  const [rows] = await pool.query(
    `SELECT g.id, gr.institucion_id
     FROM grados g JOIN cursos gr ON gr.id = g.curso_id
     WHERE g.id = ?`,
    [gradoId]
  );
  return rows.length ? rows[0] : null;
}

// admin/superadmin de la institución, o el docente director de ESE grado.
async function puedeVerResumenGrado(req, grado) {
  if (!grado) return false;
  if (req.usuario.rol === 'superadmin') return true;
  if (req.usuario.rol === 'admin') return grado.institucion_id === req.usuario.institucion_id;
  if (req.usuario.rol === 'docente') {
    const [rows] = await pool.query(
      `SELECT 1 FROM grados WHERE id = ? AND director_id = ?`,
      [grado.id, req.usuario.id]
    );
    return rows.length > 0;
  }
  return false;
}

// Devuelve la materia junto con su grado/institución, o null si no existe.
async function datosMateria(materiaId) {
  const [rows] = await pool.query(
    `SELECT m.id, m.institucion_id
     FROM materias m WHERE m.id = ?`,
    [materiaId]
  );
  return rows.length ? rows[0] : null;
}

// admin/superadmin de la institución, el docente asignado al grado,
// o el director del grado para consulta de solo lectura.
async function puedeVerResumenMateria(req, materia, gradoId) {
  if (!materia) return false;
  if (req.usuario.rol === 'superadmin') return true;
  if (req.usuario.rol === 'admin') return materia.institucion_id === req.usuario.institucion_id;
  if (req.usuario.rol === 'docente') {
    if (await docenteAsignadoEnGrado(pool, materia.id, req.usuario.id, gradoId)) return true;
    const [director] = await pool.query(
      `SELECT 1 FROM grados WHERE id = ? AND director_id = ?`,
      [gradoId, req.usuario.id]
    );
    return director.length > 0;
  }
  return false;
}

// Si no mandan periodo_id, se usa el periodo marcado como activo de la
// institución (mismo criterio que al asignar docentes a materias).
async function resolverPeriodoId(periodoIdQuery, institucionId) {
  if (periodoIdQuery) return periodoIdQuery;
  const [rows] = await pool.query(
    `SELECT id FROM periodos_academicos WHERE institucion_id = ? AND activo = TRUE LIMIT 1`,
    [institucionId]
  );
  return rows.length ? rows[0].id : null;
}

// Trae el rango de fechas del periodo (para filtrar asistencia, que no
// tiene periodo_id propio — se ubica por fecha dentro del rango).
async function rangoFechasPeriodo(periodoId) {
  if (!periodoId) return null;
  const [rows] = await pool.query(
    `SELECT fecha_inicio, fecha_fin FROM periodos_academicos WHERE id = ?`,
    [periodoId]
  );
  return rows.length ? rows[0] : null;
}

function promedioDesdeNotas(rows) {
  // rows: [{ valor, valor_max, peso_pct }]
  if (!rows.length) return { promedio: null, pesos: 0 };
  let ponderada = 0, pesos = 0;
  for (const n of rows) {
    ponderada += (Number(n.valor) / Number(n.valor_max)) * Number(n.peso_pct);
    pesos += Number(n.peso_pct);
  }
  return { promedio: pesos > 0 ? Number(((ponderada / pesos) * 10).toFixed(2)) : null, pesos };
}

// ────────────────────────────────────────────────────────────
//  GET /api/resumen/grado/:gradoId?periodo_id=
//  Fallas totales + promedio general por estudiante (todas las
//  materias del grado combinadas). Solo director del grado o admin.
// ────────────────────────────────────────────────────────────
exports.resumenGrado = async (req, res) => {
  const { gradoId } = req.params;

  try {
    const grado = await datosGrado(gradoId);
    if (!(await puedeVerResumenGrado(req, grado))) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes permiso para ver el resumen de este grado.' });
    }

    const periodoId = await resolverPeriodoId(req.query.periodo_id, grado.institucion_id);
    if (!periodoId) {
      return res.status(409).json({ ok: false, mensaje: 'No hay ningún periodo académico activo ni creado. Crea uno primero.' });
    }
    const rango = await rangoFechasPeriodo(periodoId);
    const [perInfo] = await pool.query(
      `SELECT nombre, anio_lectivo FROM periodos_academicos WHERE id = ?`,
      [periodoId]
    );
    const periodoNombre = perInfo.length ? perInfo[0].nombre : null;
    const anioLectivo   = perInfo.length ? perInfo[0].anio_lectivo : null;

    const [estudiantes] = await pool.query(
      `SELECT u.id, u.nombres, u.apellidos
       FROM matriculas mt JOIN usuarios u ON u.id = mt.estudiante_id
       WHERE mt.grado_id = ? AND mt.estado = 'activa'
       ORDER BY u.apellidos, u.nombres`,
      [gradoId]
    );
    if (!estudiantes.length) {
      return res.json({
        ok: true,
        periodo_id: periodoId,
        periodo_nombre: periodoNombre,
        anio_lectivo: anioLectivo,
        unidad_asistencia: 'dias_grado',
        total: 0,
        estudiantes: [],
        promedio_grado: null,
      });
    }

    // Notas de todas las materias del grado, en el periodo pedido.
    const [notas] = await pool.query(
      `SELECT n.estudiante_id, n.materia_id, n.valor, n.valor_max, n.peso_pct
       FROM notas n JOIN materias m ON m.id = n.materia_id
       WHERE ${condicionMateriaEnGrado()} AND m.activa = TRUE
         AND n.grado_id = ? AND n.periodo_id = ?`,
      [...parametrosMateriaEnGrado(gradoId), gradoId, periodoId]
    );

    const asistenciaPorEstudiante = await obtenerResumenAsistenciaDia(
      gradoId,
      rango?.fecha_inicio,
      rango?.fecha_fin
    );

    // Notas agrupadas por estudiante+materia → promedio por materia →
    // promedio simple entre materias (regla confirmada por el usuario).
    const porEstudianteMateria = {};
    for (const n of notas) {
      const key = `${n.estudiante_id}|${n.materia_id}`;
      if (!porEstudianteMateria[key]) porEstudianteMateria[key] = [];
      porEstudianteMateria[key].push(n);
    }
    const promediosPorMateria = {}; // estudiante_id -> [promedio_materia, ...]
    for (const key of Object.keys(porEstudianteMateria)) {
      const [estudianteId] = key.split('|');
      const { promedio } = promedioDesdeNotas(porEstudianteMateria[key]);
      if (promedio !== null) {
        (promediosPorMateria[estudianteId] ||= []).push(promedio);
      }
    }

    const resultado = estudiantes.map(e => {
      const lista = promediosPorMateria[e.id] || [];
      const promedioGeneral = lista.length
        ? Number((lista.reduce((a, b) => a + b, 0) / lista.length).toFixed(2))
        : null;
      const asis = asistenciaPorEstudiante[e.id] || {};
      return {
        estudiante_id: e.id,
        nombres: e.nombres,
        apellidos: e.apellidos,
        promedio_general: promedioGeneral,
        materias_con_notas: lista.length,
        fallas_totales: asis.falta || 0,
        asistencia: {
          presentes: asis.asistio || 0,
          retardos:  asis.tarde || 0,
          faltas:    asis.falta || 0,
          justificadas: asis.justificada || 0,
        },
      };
    });

    const conPromedio = resultado.filter(r => r.promedio_general !== null);
    const promedioGrado = conPromedio.length
      ? Number((conPromedio.reduce((a, r) => a + r.promedio_general, 0) / conPromedio.length).toFixed(2))
      : null;

    return res.json({
      ok: true,
      periodo_id: periodoId,
      periodo_nombre: periodoNombre,
      anio_lectivo: anioLectivo,
      unidad_asistencia: 'dias_grado',
      total: resultado.length,
      estudiantes: resultado,
      promedio_grado: promedioGrado,
    });
  } catch (err) {
    console.error('resumenGrado:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/resumen/grado/:gradoId/estudiante/:estudianteId?periodo_id=
//  Desglose materia por materia (fallas + promedio) de un estudiante.
// ────────────────────────────────────────────────────────────
exports.resumenGradoEstudiante = async (req, res) => {
  const { gradoId, estudianteId } = req.params;

  try {
    const grado = await datosGrado(gradoId);
    if (!(await puedeVerResumenGrado(req, grado))) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes permiso para ver el resumen de este grado.' });
    }

    const periodoId = await resolverPeriodoId(req.query.periodo_id, grado.institucion_id);
    if (!periodoId) {
      return res.status(409).json({ ok: false, mensaje: 'No hay ningún periodo académico activo ni creado. Crea uno primero.' });
    }
    const rango = await rangoFechasPeriodo(periodoId);

    const [matriculado] = await pool.query(
      `SELECT 1 FROM matriculas WHERE estudiante_id = ? AND grado_id = ? AND estado = 'activa'`,
      [estudianteId, gradoId]
    );
    if (!matriculado.length) {
      return res.status(404).json({ ok: false, mensaje: 'Ese estudiante no está matriculado activo en este grado.' });
    }

    const [materias] = await pool.query(
      `SELECT m.id, m.nombre, a.nombre AS area_nombre, a.color_hex
       FROM materias m JOIN areas a ON a.id = m.area_id
       WHERE ${condicionMateriaEnGrado()} AND m.activa = TRUE
       ORDER BY a.nombre, m.nombre`,
      parametrosMateriaEnGrado(gradoId)
    );

    const [notas] = await pool.query(
      `SELECT materia_id, valor, valor_max, peso_pct FROM notas
       WHERE estudiante_id = ? AND grado_id = ? AND periodo_id = ?
         AND materia_id IN (SELECT m.id FROM materias m WHERE ${condicionMateriaEnGrado()})`,
      [estudianteId, gradoId, periodoId, ...parametrosMateriaEnGrado(gradoId)]
    );
    const notasPorMateria = {};
    for (const n of notas) (notasPorMateria[n.materia_id] ||= []).push(n);

    let sqlFallas = `
      SELECT materia_id, COUNT(*) AS fallas FROM asistencia
      WHERE estudiante_id = ? AND grado_id = ? AND estado = 'ausente'
        AND materia_id IN (SELECT m.id FROM materias m WHERE ${condicionMateriaEnGrado()})`;
    const paramsFallas = [estudianteId, gradoId, ...parametrosMateriaEnGrado(gradoId)];
    if (rango) {
      sqlFallas += ` AND fecha BETWEEN ? AND ?`;
      paramsFallas.push(rango.fecha_inicio, rango.fecha_fin);
    }
    sqlFallas += ` GROUP BY materia_id`;
    const [fallasRows] = await pool.query(sqlFallas, paramsFallas);
    const fallasPorMateria = {};
    for (const f of fallasRows) fallasPorMateria[f.materia_id] = f.fallas;

    const desglose = materias.map(m => {
      const { promedio } = promedioDesdeNotas(notasPorMateria[m.id] || []);
      return {
        materia_id: m.id,
        materia_nombre: m.nombre,
        area_nombre: m.area_nombre,
        color_hex: m.color_hex,
        promedio,
        fallas: fallasPorMateria[m.id] || 0,
      };
    });

    return res.json({ ok: true, periodo_id: periodoId, materias: desglose });
  } catch (err) {
    console.error('resumenGradoEstudiante:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

// ────────────────────────────────────────────────────────────
//  GET /api/resumen/materia/:materiaId?periodo_id=
//  Fallas + promedio de cada estudiante matriculado en el grado de
//  esa materia puntual. Permiso: el docente que la dicta, el director
//  del grado (aunque no la dicte), o admin/superadmin.
// ────────────────────────────────────────────────────────────
exports.resumenMateria = async (req, res) => {
  const { materiaId } = req.params;

  try {
    const materia = await datosMateria(materiaId);
    if (!materia) return res.status(404).json({ ok: false, mensaje: 'Materia no encontrada.' });
    let gradoId = req.query.grado_id || null;
    if (!gradoId) {
      const [grados] = await pool.query(
        `SELECT grado_id FROM materias_grado WHERE materia_id = ? ORDER BY grado_id`,
        [materiaId]
      );
      if (grados.length === 1) gradoId = grados[0].grado_id;
    }
    if (!gradoId || !(await materiaPerteneceAlGrado(pool, materiaId, gradoId))) {
      return res.status(400).json({ ok: false, mensaje: 'grado_id es obligatorio para elegir el grado de esta materia.' });
    }
    if (!gradoId) {
      return res.status(400).json({ ok: false, mensaje: 'grado_id es obligatorio para esta materia.' });
    }
    if (!(await materiaPerteneceAlGrado(pool, materiaId, gradoId))) {
      return res.status(404).json({ ok: false, mensaje: 'La materia no pertenece a ese grado.' });
    }
    if (!(await puedeVerResumenMateria(req, materia, gradoId))) {
      return res.status(403).json({ ok: false, mensaje: 'No tienes permiso para ver el resumen de esta materia.' });
    }

    const periodoId = await resolverPeriodoId(req.query.periodo_id, materia.institucion_id);
    if (!periodoId) {
      return res.status(409).json({ ok: false, mensaje: 'No hay ningún periodo académico activo ni creado. Crea uno primero.' });
    }
    const rango = await rangoFechasPeriodo(periodoId);

    const [estudiantes] = await pool.query(
      `SELECT u.id, u.nombres, u.apellidos
       FROM matriculas mt JOIN usuarios u ON u.id = mt.estudiante_id
       WHERE mt.grado_id = ? AND mt.estado = 'activa'
       ORDER BY u.apellidos, u.nombres`,
      [gradoId]
    );
    if (!estudiantes.length) {
      return res.json({ ok: true, periodo_id: periodoId, total: 0, estudiantes: [] });
    }

    const [notas] = await pool.query(
      `SELECT estudiante_id, valor, valor_max, peso_pct FROM notas
       WHERE materia_id = ? AND grado_id = ? AND periodo_id = ?`,
      [materiaId, gradoId, periodoId]
    );
    const notasPorEstudiante = {};
    for (const n of notas) (notasPorEstudiante[n.estudiante_id] ||= []).push(n);

    let sqlFallas = `
      SELECT estudiante_id, COUNT(*) AS fallas FROM asistencia
      WHERE materia_id = ? AND grado_id = ? AND estado = 'ausente'`;
    const paramsFallas = [materiaId, gradoId];
    if (rango) {
      sqlFallas += ` AND fecha BETWEEN ? AND ?`;
      paramsFallas.push(rango.fecha_inicio, rango.fecha_fin);
    }
    sqlFallas += ` GROUP BY estudiante_id`;
    const [fallasRows] = await pool.query(sqlFallas, paramsFallas);
    const fallasPorEstudiante = {};
    for (const f of fallasRows) fallasPorEstudiante[f.estudiante_id] = f.fallas;

    const resultado = estudiantes.map(e => {
      const { promedio } = promedioDesdeNotas(notasPorEstudiante[e.id] || []);
      return {
        estudiante_id: e.id,
        nombres: e.nombres,
        apellidos: e.apellidos,
        promedio,
        fallas: fallasPorEstudiante[e.id] || 0,
      };
    });

    return res.json({ ok: true, periodo_id: periodoId, total: resultado.length, estudiantes: resultado });
  } catch (err) {
    console.error('resumenMateria:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

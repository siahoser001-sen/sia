function condicionMateriaEnGrado(aliasMateria = 'm', grado = '?') {
  return `EXISTS (
    SELECT 1 FROM materias_grado mg
    WHERE mg.materia_id = ${aliasMateria}.id
      AND (mg.grado_id = ${grado} OR mg.grado_id = ?)
  )`;
}

function condicionDocenteEnGrado(aliasDocente = 'dm', aliasMateria = 'm', grado = '?') {
  return `(${aliasDocente}.grado_id = ${grado} AND ${condicionMateriaEnGrado(aliasMateria, grado)})`;
}

function condicionDocenteDictaMateriaEnGrado(aliasDocente = 'dm', aliasMateria = 'm', grado = '?') {
  return condicionDocenteEnGrado(aliasDocente, aliasMateria, grado);
}

function condicionDocentePerteneceAlGrado(aliasGrado = 'g', docente = '?') {
  return `(${aliasGrado}.director_id = ${docente} OR EXISTS (
    SELECT 1
    FROM docentes_materias dm_acceso
    JOIN materias m_acceso ON m_acceso.id = dm_acceso.materia_id
    WHERE dm_acceso.docente_id = ?
      AND dm_acceso.docente_id = ?
      AND dm_acceso.grado_id = ${aliasGrado}.id
      AND m_acceso.activa = TRUE
      AND ${condicionMateriaEnGrado('m_acceso', `${aliasGrado}.id`)}
  ))`;
}

function parametrosDocentePerteneceAlGrado(docenteId) {
  return [docenteId, docenteId, docenteId];
}

async function docentePerteneceAlGrado(conn, docenteId, gradoId) {
  if (!docenteId || !gradoId) return false;
  const [rows] = await conn.query(
    `SELECT 1 FROM grados g
     WHERE g.id = ? AND ${condicionDocentePerteneceAlGrado('g')}`,
    [gradoId, ...parametrosDocentePerteneceAlGrado(docenteId)]
  );
  return rows.length > 0;
}

function parametrosMateriaEnGrado(gradoId) {
  return [gradoId, gradoId];
}

function parametrosDocenteEnGrado(gradoId) {
  return [gradoId, gradoId, gradoId];
}

async function materiaPerteneceAlGrado(conn, materiaId, gradoId) {
  if (!materiaId || !gradoId) return false;
  const [rows] = await conn.query(
    `SELECT 1 FROM materias m
     WHERE m.id = ? AND m.activa = TRUE
       AND ${condicionMateriaEnGrado()}`,
    [materiaId, ...parametrosMateriaEnGrado(gradoId)]
  );
  return rows.length > 0;
}

async function docenteAsignadoEnGrado(conn, materiaId, docenteId, gradoId, periodoId = null) {
  if (!materiaId || !docenteId || !gradoId) return false;
  let sql = `SELECT 1
             FROM docentes_materias dm
             JOIN materias m ON m.id = dm.materia_id
             WHERE dm.materia_id = ? AND dm.docente_id = ?
               AND m.activa = TRUE
               AND ${condicionDocenteEnGrado()}`;
  const params = [materiaId, docenteId, gradoId, gradoId];
  if (periodoId) {
    sql += ` AND dm.periodo_id = ?`;
    params.push(periodoId);
  }
  sql += ` LIMIT 1`;
  const [rows] = await conn.query(sql, params);
  return rows.length > 0;
}

async function gradosDocenteMateria(conn, materiaId, docenteId, periodoId = null) {
  let sql = `SELECT DISTINCT g.id AS grado_id
             FROM grados g
             JOIN cursos c ON c.id = g.curso_id
             JOIN materias m ON m.id = ?
             JOIN materias_grado mg ON mg.grado_id = g.id AND mg.materia_id = m.id
             JOIN docentes_materias dm
               ON dm.materia_id = m.id AND dm.docente_id = ? AND dm.grado_id = g.id
             WHERE m.activa = TRUE`;
  const params = [materiaId, docenteId];
  if (periodoId) {
    sql += ` AND dm.periodo_id = ?`;
    params.push(periodoId);
  }
  sql += ` ORDER BY c.numero, g.numero`;
  const [rows] = await conn.query(sql, params);
  return rows.map(row => row.grado_id);
}

async function gradosActivosEstudianteEnMateria(conn, estudianteId, materiaId) {
  const [rows] = await conn.query(
    `SELECT DISTINCT mt.grado_id
     FROM matriculas mt
     JOIN materias_grado mg ON mg.grado_id = mt.grado_id AND mg.materia_id = ?
     JOIN materias m ON m.id = mg.materia_id
     WHERE mt.estudiante_id = ? AND mt.estado = 'activa' AND m.activa = TRUE`,
    [materiaId, estudianteId]
  );
  return rows.map(row => row.grado_id);
}

async function materiasConDocentesDeGrado(conn, gradoId) {
  const [rows] = await conn.query(
    `SELECT m.id AS materia_id, m.nombre AS materia,
            dm.id AS docente_materia_id, dm.docente_id,
            CONCAT(u.nombres, ' ', u.apellidos) AS docente,
            g.id AS grado_id, g.numero AS grado, c.numero AS curso,
            CONCAT(c.numero, g.numero) AS codigo
     FROM grados g
     JOIN cursos c ON c.id = g.curso_id
     JOIN materias_grado mg ON mg.grado_id = g.id
     JOIN materias m ON m.id = mg.materia_id AND m.activa = TRUE
     LEFT JOIN docentes_materias dm
       ON dm.materia_id = m.id AND dm.grado_id = g.id
     LEFT JOIN usuarios u ON u.id = dm.docente_id
     WHERE g.id = ?
     ORDER BY m.nombre, docente`,
    [gradoId]
  );
  return rows;
}

module.exports = {
  condicionMateriaEnGrado,
  condicionDocenteEnGrado,
  condicionDocenteDictaMateriaEnGrado,
  condicionDocentePerteneceAlGrado,
  parametrosDocentePerteneceAlGrado,
  docentePerteneceAlGrado,
  parametrosMateriaEnGrado,
  parametrosDocenteEnGrado,
  materiaPerteneceAlGrado,
  docenteAsignadoEnGrado,
  gradosDocenteMateria,
  gradosActivosEstudianteEnMateria,
  materiasConDocentesDeGrado,
};

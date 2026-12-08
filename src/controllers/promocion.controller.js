const pool = require('../config/db');
const { randomUUID } = require('crypto');

async function _anioVigente(conn, institucionId) {
  const [[{ maxMat }]] = await conn.query(
    `SELECT MAX(mt.anio_lectivo) AS maxMat
     FROM matriculas mt
     JOIN grados g ON g.id = mt.grado_id
     JOIN cursos c ON c.id = g.curso_id
     WHERE c.institucion_id = ? AND mt.estado = 'activa'`,
    [institucionId]
  );
  return maxMat || new Date().getFullYear();
}

function _parsearCodigoGrado(codigo) {
  const valor = String(codigo || '').trim();
  if (!/^\d{3,4}$/.test(valor)) return null;
  return {
    cursoNumero: Number(valor.slice(0, -2)),
    gradoNumero: valor.slice(-2),
  };
}

async function _resolverGrado(conn, institucionId, cursoNumero, gradoNumero) {
  const [rows] = await conn.query(
    `SELECT g.id, g.curso_id, g.numero, g.capacidad_max, c.numero AS curso_numero
     FROM grados g
     JOIN cursos c ON c.id = g.curso_id
     WHERE c.institucion_id = ? AND c.numero = ? AND g.numero = ?
     LIMIT 1`,
    [institucionId, cursoNumero, gradoNumero]
  );
  return rows[0] || null;
}

async function _obtenerOCrearGrado(conn, institucionId, cursoNumero, gradoNumero, capacidadMax) {
  const existente = await _resolverGrado(conn, institucionId, cursoNumero, gradoNumero);
  if (existente) return { ...existente, creado: false };

  const [cursos] = await conn.query(
    `SELECT id FROM cursos WHERE institucion_id = ? AND numero = ? AND activo = TRUE LIMIT 1`,
    [institucionId, cursoNumero]
  );
  if (!cursos.length) {
    throw Object.assign(new Error(`No existe el curso ${cursoNumero} en tu institución. Créalo en Gestión académica.`), { status: 400 });
  }

  const id = randomUUID();
  await conn.query(
    `INSERT INTO grados (id, curso_id, numero, capacidad_max, activo)
     VALUES (?, ?, ?, ?, TRUE)`,
    [id, cursos[0].id, gradoNumero, capacidadMax || 35]
  );
  return {
    id,
    curso_id: cursos[0].id,
    numero: gradoNumero,
    curso_numero: cursoNumero,
    capacidad_max: capacidadMax || 35,
    creado: true,
  };
}

exports.previa = async (req, res) => {
  const institucionId = req.usuario.institucion_id;
  if (!institucionId) {
    return res.status(400).json({ ok: false, mensaje: 'Tu cuenta no tiene una institución asociada.' });
  }

  try {
    const anioActual = await _anioVigente(pool, institucionId);
    const anioDestino = req.query.anio_destino ? Number(req.query.anio_destino) : anioActual + 1;
    if (!Number.isInteger(anioDestino) || anioDestino <= anioActual) {
      return res.status(400).json({ ok: false, mensaje: 'anio_destino debe ser un año posterior al año lectivo vigente.' });
    }

    const [cursos] = await pool.query(
      `SELECT id, numero FROM cursos WHERE institucion_id = ? AND activo = TRUE ORDER BY numero`,
      [institucionId]
    );
    const [gradosDisponibles] = await pool.query(
      `SELECT g.id AS grado_id, g.curso_id, g.numero AS grado_numero,
              g.capacidad_max, g.activo, c.numero AS curso_numero
       FROM grados g
       JOIN cursos c ON c.id = g.curso_id
       WHERE c.institucion_id = ? AND g.activo = TRUE
       ORDER BY c.numero, g.numero`,
      [institucionId]
    );
    const [gradosOrigen] = await pool.query(
      `SELECT g.id AS grado_id, g.curso_id, g.numero AS grado_numero,
              g.capacidad_max, c.numero AS curso_numero,
              COUNT(mt.id) AS cantidad
       FROM grados g
       JOIN cursos c ON c.id = g.curso_id
       JOIN matriculas mt ON mt.grado_id = g.id AND mt.estado = 'activa'
       WHERE c.institucion_id = ? AND g.activo = TRUE AND mt.anio_lectivo = ?
       GROUP BY g.id, g.curso_id, g.numero, g.capacidad_max, c.numero
       HAVING cantidad > 0
       ORDER BY c.numero, g.numero`,
      [institucionId, anioActual]
    );

    const grados = gradosOrigen.map(grado => {
      const destinoCurso = Number(grado.curso_numero) + 1;
      const destinoExistente = gradosDisponibles.find(d =>
        Number(d.curso_numero) === destinoCurso && d.grado_numero === grado.grado_numero
      );
      const cursoExiste = cursos.some(c => Number(c.numero) === destinoCurso);
      return {
        ...grado,
        anio_lectivo: anioActual,
        destino: cursoExiste
          ? {
            grado_id: destinoExistente ? destinoExistente.grado_id : null,
            curso_numero: destinoCurso,
            grado_numero: grado.grado_numero,
            crear: !destinoExistente,
          }
          : null,
      };
    });

    const [existentes] = await pool.query(
      `SELECT mt.id FROM matriculas mt
       JOIN grados g ON g.id = mt.grado_id
       JOIN cursos c ON c.id = g.curso_id
       WHERE c.institucion_id = ? AND mt.anio_lectivo = ? AND mt.estado = 'activa'
       LIMIT 1`,
      [institucionId, anioDestino]
    );
    const resumen = {
      grados: grados.length,
      estudiantes: grados.reduce((total, grado) => total + Number(grado.cantidad), 0),
      destinos_a_crear: grados.filter(grado => grado.destino && grado.destino.crear).length,
    };
    return res.json({
      ok: true,
      anio_actual: anioActual,
      anio_destino: anioDestino,
      ya_promovido: existentes.length > 0,
      cursos,
      destinos_disponibles: gradosDisponibles,
      grados,
      resumen,
    });
  } catch (err) {
    console.error('promocion.previa error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  }
};

exports.ejecutar = async (req, res) => {
  const institucionId = req.usuario.institucion_id;
  if (!institucionId) {
    return res.status(400).json({ ok: false, mensaje: 'Tu cuenta no tiene una institución asociada.' });
  }
  const anioDestino = Number(req.body.anio_destino);
  const { destinos } = req.body;
  if (!Number.isInteger(anioDestino) || anioDestino <= 0) {
    return res.status(400).json({ ok: false, mensaje: 'anio_destino es obligatorio y debe ser un año válido.' });
  }
  if (!Array.isArray(destinos) || destinos.length === 0) {
    return res.status(400).json({ ok: false, mensaje: 'Envía los grados a promocionar.' });
  }

  const conn = await pool.getConnection();
  const resultados = [];
  try {
    await conn.beginTransaction();
    const anioActual = await _anioVigente(conn, institucionId);
    if (anioDestino <= anioActual) {
      await conn.rollback();
      return res.status(409).json({ ok: false, mensaje: `El año destino debe ser posterior a ${anioActual}.` });
    }

    for (const item of destinos) {
      const [origenes] = await conn.query(
        `SELECT g.id, g.curso_id, g.numero AS grado_numero, g.capacidad_max,
                c.numero AS curso_numero
         FROM grados g
         JOIN cursos c ON c.id = g.curso_id
         WHERE g.id = ? AND c.institucion_id = ? AND g.activo = TRUE`,
        [item.grado_origen_id, institucionId]
      );
      const origen = origenes[0];
      if (!origen) {
        await conn.rollback();
        return res.status(404).json({ ok: false, mensaje: 'Grado origen no encontrado en tu institución.' });
      }

      let destino;
      if (item.grado_destino_id) {
        const [filas] = await conn.query(
          `SELECT g.id, g.curso_id, g.numero AS grado_numero, g.capacidad_max,
                  c.numero AS curso_numero
           FROM grados g
           JOIN cursos c ON c.id = g.curso_id
           WHERE g.id = ? AND c.institucion_id = ? AND g.activo = TRUE`,
          [item.grado_destino_id, institucionId]
        );
        destino = filas[0];
        if (!destino) {
          await conn.rollback();
          return res.status(404).json({ ok: false, mensaje: 'Grado destino no encontrado en tu institución.' });
        }
      } else {
        const codigo = item.codigo_destino
          ? _parsearCodigoGrado(item.codigo_destino)
          : { cursoNumero: Number(origen.curso_numero) + 1, gradoNumero: origen.grado_numero };
        if (!codigo || codigo.cursoNumero < 1) {
          await conn.rollback();
          return res.status(400).json({ ok: false, mensaje: `El código destino "${item.codigo_destino}" no es válido (ej. 101).` });
        }
        destino = await _obtenerOCrearGrado(
          conn, institucionId, codigo.cursoNumero, codigo.gradoNumero, origen.capacidad_max
        );
      }

      let configuracionCopiada = false;
      if (item.copiar_configuracion) {
        const [materias] = await conn.query(
          `SELECT materia_id FROM materias_grado WHERE grado_id = ?`,
          [origen.id]
        );
        for (const materia of materias) {
          await conn.query(
            `INSERT IGNORE INTO materias_grado (id, institucion_id, grado_id, materia_id)
             VALUES (?, ?, ?, ?)`,
            [randomUUID(), institucionId, destino.id, materia.materia_id]
          );
        }
        const [asignaciones] = await conn.query(
          `SELECT materia_id, docente_id, periodo_id FROM docentes_materias WHERE grado_id = ?`,
          [origen.id]
        );
        for (const asignacion of asignaciones) {
          const [duplicadas] = await conn.query(
            `SELECT id FROM docentes_materias
             WHERE docente_id = ? AND materia_id = ? AND grado_id = ? AND periodo_id = ? LIMIT 1`,
            [asignacion.docente_id, asignacion.materia_id, destino.id, asignacion.periodo_id]
          );
          if (!duplicadas.length) {
            await conn.query(
              `INSERT INTO docentes_materias (id, docente_id, materia_id, grado_id, periodo_id)
               VALUES (?, ?, ?, ?, ?)`,
              [randomUUID(), asignacion.docente_id, asignacion.materia_id, destino.id, asignacion.periodo_id]
            );
          }
        }
        configuracionCopiada = true;
      }

      const [estudiantes] = await conn.query(
        `SELECT estudiante_id FROM matriculas
         WHERE grado_id = ? AND anio_lectivo = ? AND estado = 'activa'`,
        [origen.id, anioActual]
      );
      let promovidos = 0;
      let yaExistentes = 0;
      for (const estudiante of estudiantes) {
        const [duplicadas] = await conn.query(
          `SELECT id FROM matriculas
           WHERE estudiante_id = ? AND anio_lectivo = ? AND estado = 'activa'`,
          [estudiante.estudiante_id, anioDestino]
        );
        if (duplicadas.length) {
          yaExistentes++;
          continue;
        }
        await conn.query(
          `INSERT INTO matriculas
             (id, estudiante_id, grado_id, anio_lectivo, fecha_ingreso, estado, observaciones)
           VALUES (?, ?, ?, ?, ?, 'activa', ?)`,
          [randomUUID(), estudiante.estudiante_id, destino.id, anioDestino, `${anioDestino}-01-01`,
            `Promovido de ${origen.curso_numero}${origen.grado_numero} (${anioActual})`]
        );
        promovidos++;
      }
      await conn.query(
        `UPDATE matriculas
         SET estado = 'promovido', fecha_retiro = ?,
             observaciones = CASE WHEN observaciones IS NULL OR observaciones = '' THEN ?
               ELSE CONCAT(observaciones, '\\n', ?) END
         WHERE grado_id = ? AND anio_lectivo = ? AND estado = 'activa'`,
        [`${anioActual}-12-31`,
          `Promovido a ${destino.curso_numero}${destino.grado_numero} (${anioDestino})`,
          `Promovido a ${destino.curso_numero}${destino.grado_numero} (${anioDestino})`,
          origen.id, anioActual]
      );
      resultados.push({
        origen: { grado_id: origen.id, curso_numero: origen.curso_numero, grado_numero: origen.grado_numero },
        destino: { grado_id: destino.id, curso_numero: destino.curso_numero, grado_numero: destino.grado_numero },
        grado_creado: Boolean(destino.creado),
        promovidos,
        ya_existentes: yaExistentes,
        configuracion_copiada: configuracionCopiada,
      });
    }

    await conn.commit();
    return res.json({
      ok: true,
      mensaje: `Promoción del año ${anioActual} → ${anioDestino} ejecutada.`,
      anio_actual: anioActual,
      anio_destino: anioDestino,
      total_promovidos: resultados.reduce((total, item) => total + item.promovidos, 0),
      total_ya_existentes: resultados.reduce((total, item) => total + item.ya_existentes, 0),
      grados: resultados,
    });
  } catch (err) {
    await conn.rollback();
    if (err.status) return res.status(err.status).json({ ok: false, mensaje: err.message });
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, mensaje: 'Ya existe una matrícula con esos datos.' });
    }
    console.error('promocion.ejecutar error:', err.message);
    return res.status(500).json({ ok: false, mensaje: 'Error interno.' });
  } finally {
    conn.release();
  }
};

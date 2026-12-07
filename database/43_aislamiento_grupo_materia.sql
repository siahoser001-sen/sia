-- 43_aislamiento_grupo_materia.sql
-- Aísla datos académicos por (grupo_id, materia_id/contexto de curso).
-- Agrega grupo_id donde falta, rellena desde datos existentes y reporta
-- filas que no pudieron asociarse de forma segura. No borra datos.

USE sia_db;
SET SESSION sql_mode = REPLACE(@@sql_mode, 'ANSI_QUOTES', '');

-- plan_evaluacion_items.grupo_id
SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'plan_evaluacion_items' AND COLUMN_NAME = 'grupo_id');
SET @ddl := IF(@has = 0,
  "ALTER TABLE plan_evaluacion_items
     ADD COLUMN grupo_id CHAR(36) NULL AFTER materia_id,
     ADD KEY idx_plan_grupo (grupo_id),
     ADD CONSTRAINT fk_plan_items_grupo FOREIGN KEY (grupo_id) REFERENCES grupos(id) ON DELETE CASCADE",
  "SELECT 'plan_evaluacion_items.grupo_id ya existe'");
PREPARE s FROM @ddl; EXECUTE s; DEALLOCATE PREPARE s;

-- 1) desde tareas vinculadas al ítem
UPDATE plan_evaluacion_items pi
JOIN tareas t ON t.plan_item_id = pi.id AND t.grupo_id IS NOT NULL
SET pi.grupo_id = t.grupo_id
WHERE pi.grupo_id IS NULL;

-- 2) materia específica de un grupo
UPDATE plan_evaluacion_items pi
JOIN materias m ON m.id = pi.materia_id AND m.grupo_id IS NOT NULL
SET pi.grupo_id = m.grupo_id
WHERE pi.grupo_id IS NULL;

-- 3) materia en un único curso vinculado
UPDATE plan_evaluacion_items pi
JOIN (
  SELECT mc.materia_id, MIN(mc.grupo_id) AS grupo_id
  FROM materias_curso mc
  GROUP BY mc.materia_id
  HAVING COUNT(DISTINCT mc.grupo_id) = 1
) mc ON mc.materia_id = pi.materia_id
SET pi.grupo_id = mc.grupo_id
WHERE pi.grupo_id IS NULL;

SELECT 'plan_evaluacion_items_sin_grupo' AS diagnostico, COUNT(*) AS filas
FROM plan_evaluacion_items WHERE grupo_id IS NULL;

-- notas.grupo_id
SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notas' AND COLUMN_NAME = 'grupo_id');
SET @ddl := IF(@has = 0,
  "ALTER TABLE notas
     ADD COLUMN grupo_id CHAR(36) NULL AFTER materia_id,
     ADD KEY idx_notas_grupo (grupo_id),
     ADD KEY idx_notas_est_mat_per_grupo (estudiante_id, materia_id, periodo_id, grupo_id),
     ADD CONSTRAINT fk_notas_grupo FOREIGN KEY (grupo_id) REFERENCES grupos(id) ON DELETE CASCADE",
  "SELECT 'notas.grupo_id ya existe'");
PREPARE s FROM @ddl; EXECUTE s; DEALLOCATE PREPARE s;

-- desde ítem del plan/tarea
UPDATE notas n
JOIN plan_evaluacion_items pi ON pi.id = n.plan_item_id
SET n.grupo_id = COALESCE(pi.grupo_id, n.grupo_id)
WHERE n.grupo_id IS NULL;

UPDATE notas n
JOIN tareas t ON t.plan_item_id = n.plan_item_id AND t.grupo_id IS NOT NULL
SET n.grupo_id = t.grupo_id
WHERE n.grupo_id IS NULL;

-- matrícula activa del estudiante en curso que contiene la materia
UPDATE notas n
JOIN matriculas mt ON mt.estudiante_id = n.estudiante_id AND mt.estado = 'activa'
JOIN materias m ON m.id = n.materia_id
LEFT JOIN materias_curso mc ON mc.materia_id = m.id AND mc.grupo_id = mt.grupo_id
SET n.grupo_id = mt.grupo_id
WHERE n.grupo_id IS NULL
  AND (m.grupo_id = mt.grupo_id OR mc.materia_id IS NOT NULL);

-- por docente de la nota asignado en un único grupo para esa materia/periodo
UPDATE notas n
JOIN (
  SELECT dm.docente_id, dm.materia_id, dm.periodo_id, MIN(COALESCE(dm.grupo_id, m.grupo_id, mc.grupo_id)) AS grupo_id
  FROM docentes_materias dm
  JOIN materias m ON m.id = dm.materia_id
  LEFT JOIN materias_curso mc ON mc.materia_id = m.id
  GROUP BY dm.docente_id, dm.materia_id, dm.periodo_id
  HAVING COUNT(DISTINCT COALESCE(dm.grupo_id, m.grupo_id, mc.grupo_id)) = 1
) dm ON dm.docente_id = n.docente_id AND dm.materia_id = n.materia_id AND dm.periodo_id = n.periodo_id
SET n.grupo_id = dm.grupo_id
WHERE n.grupo_id IS NULL AND dm.grupo_id IS NOT NULL;

SELECT 'notas_sin_grupo' AS diagnostico, COUNT(*) AS filas
FROM notas WHERE grupo_id IS NULL;

-- entregas_tareas.grupo_id y materia_id (heredadas de tarea)
SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'entregas_tareas' AND COLUMN_NAME = 'grupo_id');
SET @ddl := IF(@has = 0,
  "ALTER TABLE entregas_tareas
     ADD COLUMN grupo_id CHAR(36) NULL AFTER tarea_id,
     ADD COLUMN materia_id CHAR(36) NULL AFTER grupo_id,
     ADD KEY idx_entregas_grupo_materia (grupo_id, materia_id),
     ADD KEY idx_entregas_tarea_estudiante_grupo (tarea_id, estudiante_id, grupo_id),
     ADD CONSTRAINT fk_entregas_grupo FOREIGN KEY (grupo_id) REFERENCES grupos(id) ON DELETE CASCADE,
     ADD CONSTRAINT fk_entregas_materia FOREIGN KEY (materia_id) REFERENCES materias(id) ON DELETE CASCADE",
  "SELECT 'entregas_tareas.grupo_id/materia_id ya existen'");
PREPARE s FROM @ddl; EXECUTE s; DEALLOCATE PREPARE s;

UPDATE entregas_tareas e
JOIN tareas t ON t.id = e.tarea_id
SET e.grupo_id = t.grupo_id,
    e.materia_id = t.materia_id
WHERE e.grupo_id IS NULL OR e.materia_id IS NULL;

SELECT 'entregas_tareas_sin_grupo_o_materia' AS diagnostico, COUNT(*) AS filas
FROM entregas_tareas WHERE grupo_id IS NULL OR materia_id IS NULL;

-- entregas_archivos.grupo_id y materia_id (heredadas de entrega/tarea)
SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'entregas_archivos' AND COLUMN_NAME = 'grupo_id');
SET @ddl := IF(@has = 0,
  "ALTER TABLE entregas_archivos
     ADD COLUMN grupo_id CHAR(36) NULL AFTER entrega_id,
     ADD COLUMN materia_id CHAR(36) NULL AFTER grupo_id,
     ADD KEY idx_entregas_archivos_grupo_materia (grupo_id, materia_id),
     ADD CONSTRAINT fk_entregas_archivos_grupo FOREIGN KEY (grupo_id) REFERENCES grupos(id) ON DELETE CASCADE,
     ADD CONSTRAINT fk_entregas_archivos_materia FOREIGN KEY (materia_id) REFERENCES materias(id) ON DELETE CASCADE",
  "SELECT 'entregas_archivos.grupo_id/materia_id ya existen'");
PREPARE s FROM @ddl; EXECUTE s; DEALLOCATE PREPARE s;

UPDATE entregas_archivos ea
JOIN entregas_tareas e ON e.id = ea.entrega_id
JOIN tareas t ON t.id = e.tarea_id
SET ea.grupo_id = COALESCE(e.grupo_id, t.grupo_id),
    ea.materia_id = COALESCE(e.materia_id, t.materia_id)
WHERE ea.grupo_id IS NULL OR ea.materia_id IS NULL;

SELECT 'entregas_archivos_sin_grupo_o_materia' AS diagnostico, COUNT(*) AS filas
FROM entregas_archivos WHERE grupo_id IS NULL OR materia_id IS NULL;

-- asistencia legacy (por materia/fecha) sin grupo
SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'asistencia' AND COLUMN_NAME = 'grupo_id');
SET @ddl := IF(@has = 0,
  "ALTER TABLE asistencia
     ADD COLUMN grupo_id CHAR(36) NULL AFTER materia_id,
     ADD KEY idx_asistencia_grupo_materia (grupo_id, materia_id),
     ADD CONSTRAINT fk_asistencia_grupo FOREIGN KEY (grupo_id) REFERENCES grupos(id) ON DELETE CASCADE",
  "SELECT 'asistencia.grupo_id ya existe'");
PREPARE s FROM @ddl; EXECUTE s; DEALLOCATE PREPARE s;

-- matrícula activa del estudiante en curso que contiene la materia
UPDATE asistencia a
JOIN matriculas mt ON mt.estudiante_id = a.estudiante_id AND mt.estado = 'activa'
JOIN materias m ON m.id = a.materia_id
LEFT JOIN materias_curso mc ON mc.materia_id = m.id AND mc.grupo_id = mt.grupo_id
SET a.grupo_id = mt.grupo_id
WHERE a.grupo_id IS NULL
  AND (m.grupo_id = mt.grupo_id OR mc.materia_id IS NOT NULL);

-- docente asignado a materia en único grupo
UPDATE asistencia a
JOIN (
  SELECT dm.docente_id, dm.materia_id, MIN(COALESCE(dm.grupo_id, m.grupo_id, mc.grupo_id)) AS grupo_id
  FROM docentes_materias dm
  JOIN materias m ON m.id = dm.materia_id
  LEFT JOIN materias_curso mc ON mc.materia_id = m.id
  GROUP BY dm.docente_id, dm.materia_id
  HAVING COUNT(DISTINCT COALESCE(dm.grupo_id, m.grupo_id, mc.grupo_id)) = 1
) dm ON dm.docente_id = a.docente_id AND dm.materia_id = a.materia_id
SET a.grupo_id = dm.grupo_id
WHERE a.grupo_id IS NULL AND dm.grupo_id IS NOT NULL;

SELECT 'asistencia_sin_grupo' AS diagnostico, COUNT(*) AS filas
FROM asistencia WHERE grupo_id IS NULL;

-- sesiones_clase.grupo_id (derivado de docentes_materias/materia)
SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sesiones_clase' AND COLUMN_NAME = 'grupo_id');
SET @ddl := IF(@has = 0,
  "ALTER TABLE sesiones_clase
     ADD COLUMN grupo_id CHAR(36) NULL AFTER docente_materia_id,
     ADD KEY idx_sesion_grupo (grupo_id),
     ADD CONSTRAINT fk_sesion_grupo FOREIGN KEY (grupo_id) REFERENCES grupos(id) ON DELETE CASCADE",
  "SELECT 'sesiones_clase.grupo_id ya existe'");
PREPARE s FROM @ddl; EXECUTE s; DEALLOCATE PREPARE s;

UPDATE sesiones_clase sc
JOIN docentes_materias dm ON dm.id = sc.docente_materia_id
LEFT JOIN materias m ON m.id = dm.materia_id
SET sc.grupo_id = COALESCE(dm.grupo_id, m.grupo_id, sc.grupo_id)
WHERE sc.grupo_id IS NULL;

SELECT 'sesiones_clase_sin_grupo' AS diagnostico, COUNT(*) AS filas
FROM sesiones_clase WHERE grupo_id IS NULL;

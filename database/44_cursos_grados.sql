-- Reinicia los datos académicos de prueba y adopta el modelo Curso/Grado.
-- Conserva el catálogo global, el superadmin de arranque y el historial de
-- migraciones. Las migraciones anteriores se mantienen como historial.

-- Todo el contenido de negocio es de prueba. Se conservan las áreas
-- globales, el superadmin y el registro de migraciones.
SET FOREIGN_KEY_CHECKS = 0;

DELETE FROM chat_mensajes_ocultos;
DELETE FROM chat_mensajes;
DELETE FROM chat_config;
DELETE FROM chats;
DELETE FROM entregas_archivos;
DELETE FROM entregas_tareas;
DELETE FROM tareas;
DELETE FROM plan_evaluacion_items;
DELETE FROM boletines;
DELETE FROM certificados;
DELETE FROM notas_periodo_cierre;
DELETE FROM notas;
DELETE FROM asistencia_dia;
DELETE FROM asistencia;
DELETE FROM pizarron_trazos;
DELETE FROM sesiones_clase;
DELETE FROM matriculas_bloqueadas;
DELETE FROM reporte_paginas_personalizadas;
DELETE FROM reporte_observaciones;
DELETE FROM reporte_compromisos;
DELETE FROM calendario_eventos;
DELETE FROM notificaciones;
DELETE FROM solicitudes_docentes;
DELETE FROM solicitudes_instituciones;
DELETE FROM logs_errores;
DELETE FROM comunicados;
DELETE FROM horarios;
DELETE FROM docentes_materias;
DELETE FROM materias_curso;
DELETE FROM materias;
DELETE FROM matriculas;
DELETE FROM acudientes_estudiantes;
DELETE FROM horario_horas;
DELETE FROM archivos;
DELETE FROM periodos_academicos;
DELETE FROM configuracion;
DELETE FROM configuracion_sistema;
DELETE FROM usuarios WHERE rol <> 'superadmin';
UPDATE usuarios SET institucion_id = NULL WHERE rol = 'superadmin';
DELETE FROM grupos;
DELETE FROM grados;
DELETE FROM instituciones;
SET FOREIGN_KEY_CHECKS = 1;

-- El nombre "grados" está ocupado por la tabla actual de cursos; el temporal
-- evita la colisión al intercambiar los nombres de ambas entidades.
RENAME TABLE
  grupos TO _sia_tmp_grados,
  grados TO cursos,
  _sia_tmp_grados TO grados;

RENAME TABLE materias_curso TO materias_grado;
ALTER TABLE chats
  MODIFY COLUMN tipo ENUM('institucion', 'personal', 'grado') NOT NULL;

-- Las antiguas columnas de identidad cambian en las tablas académicas.
ALTER TABLE cursos
  RENAME COLUMN nombre TO numero,
  DROP COLUMN nivel,
  DROP COLUMN orden,
  DROP INDEX uq_grado,
  ADD UNIQUE KEY uq_curso_institucion_numero (institucion_id, numero),
  MODIFY COLUMN numero SMALLINT UNSIGNED NOT NULL;

ALTER TABLE grados
  DROP INDEX uq_grupo,
  DROP INDEX IF EXISTS uq_grupo_anio,
  RENAME COLUMN grado_id TO curso_id,
  RENAME COLUMN nombre TO numero,
  DROP COLUMN anio_lectivo,
  ADD UNIQUE KEY uq_grado_curso_numero (curso_id, numero),
  MODIFY COLUMN numero CHAR(2) NOT NULL;

ALTER TABLE materias
  ADD INDEX idx_materias_area (area_id),
  DROP FOREIGN KEY fk_materias_grupo,
  DROP FOREIGN KEY materias_ibfk_2,
  DROP INDEX uq_materia_grupo,
  DROP COLUMN grado_id,
  DROP COLUMN grupo_id,
  ADD UNIQUE KEY uq_materia_institucion_area_nombre
    (institucion_id, area_id, nombre);

ALTER TABLE materias_grado
  DROP FOREIGN KEY fk_mc_grupo,
  DROP INDEX uq_materia_curso,
  RENAME COLUMN grupo_id TO grado_id,
  DROP INDEX idx_mc_grupo,
  ADD UNIQUE KEY uq_materia_grado (grado_id, materia_id),
  ADD KEY idx_mg_grado (grado_id),
  ADD CONSTRAINT fk_mg_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;

ALTER TABLE grados
  DROP FOREIGN KEY grupos_ibfk_1,
  DROP FOREIGN KEY fk_grupo_director,
  DROP INDEX idx_grupo_director,
  ADD CONSTRAINT fk_grado_curso FOREIGN KEY (curso_id)
    REFERENCES cursos (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_grado_director FOREIGN KEY (director_id)
    REFERENCES usuarios (id) ON DELETE SET NULL;
ALTER TABLE grados
  ADD UNIQUE KEY uq_grado_director (director_id);

ALTER TABLE cursos
  DROP FOREIGN KEY grados_ibfk_1,
  ADD CONSTRAINT fk_curso_institucion FOREIGN KEY (institucion_id)
    REFERENCES instituciones (id) ON DELETE CASCADE;

ALTER TABLE docentes_materias
  DROP FOREIGN KEY docentes_materias_ibfk_3,
  RENAME COLUMN grupo_id TO grado_id,
  MODIFY COLUMN grado_id CHAR(36) NOT NULL,
  ADD CONSTRAINT fk_docentes_materias_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;
ALTER TABLE matriculas RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE tareas RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE horarios RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE matriculas_bloqueadas RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE boletines RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE calendario_eventos RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE notas_periodo_cierre RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE chats RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE plan_evaluacion_items RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE notas RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE entregas_tareas RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE entregas_archivos RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE asistencia RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE sesiones_clase RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE asistencia_dia RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE pizarron_trazos RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE notificaciones RENAME COLUMN grupo_id TO grado_id;
ALTER TABLE archivos RENAME COLUMN ref_grupo_id TO ref_grado_id;

ALTER TABLE comunicados
  RENAME COLUMN para_grado_id TO _sia_tmp_para_curso_id,
  RENAME COLUMN para_grupo_id TO para_grado_id,
  RENAME COLUMN _sia_tmp_para_curso_id TO para_curso_id;

ALTER TABLE plan_evaluacion_items
  DROP FOREIGN KEY fk_plan_items_grupo,
  ADD CONSTRAINT fk_plan_items_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;
ALTER TABLE notas
  DROP FOREIGN KEY fk_notas_grupo,
  ADD CONSTRAINT fk_notas_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;
ALTER TABLE entregas_tareas
  DROP FOREIGN KEY fk_entregas_grupo,
  ADD CONSTRAINT fk_entregas_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;
ALTER TABLE entregas_archivos
  DROP FOREIGN KEY fk_entregas_archivos_grupo,
  ADD CONSTRAINT fk_entregas_archivos_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;
ALTER TABLE asistencia
  DROP FOREIGN KEY fk_asistencia_grupo,
  ADD CONSTRAINT fk_asistencia_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;
ALTER TABLE sesiones_clase
  DROP FOREIGN KEY fk_sesion_grupo,
  ADD CONSTRAINT fk_sesion_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;
ALTER TABLE pizarron_trazos
  DROP FOREIGN KEY fk_pizarron_trazo_grupo,
  ADD CONSTRAINT fk_pizarron_trazo_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;
ALTER TABLE notas_periodo_cierre
  DROP FOREIGN KEY fk_cierre_grupo,
  ADD CONSTRAINT fk_cierre_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;
ALTER TABLE boletines
  DROP FOREIGN KEY fk_boletines_grupo,
  ADD CONSTRAINT fk_boletines_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;
ALTER TABLE asistencia_dia
  DROP FOREIGN KEY fk_asistencia_dia_grupo,
  ADD CONSTRAINT fk_asistencia_dia_grado FOREIGN KEY (grado_id)
    REFERENCES grados (id) ON DELETE CASCADE;

-- Las relaciones añadidas nullable en la migración 43 son obligatorias en
-- el modelo final; la purga anterior permite endurecerlas sin migrar datos.
ALTER TABLE plan_evaluacion_items
  MODIFY COLUMN grado_id CHAR(36) NOT NULL;
ALTER TABLE notas
  MODIFY COLUMN grado_id CHAR(36) NOT NULL;
ALTER TABLE entregas_tareas
  MODIFY COLUMN grado_id CHAR(36) NOT NULL;
ALTER TABLE entregas_archivos
  MODIFY COLUMN grado_id CHAR(36) NOT NULL;
ALTER TABLE sesiones_clase
  MODIFY COLUMN grado_id CHAR(36) NOT NULL;
ALTER TABLE pizarron_trazos
  MODIFY COLUMN grado_id CHAR(36) NOT NULL;
ALTER TABLE asistencia
  DROP INDEX uq_asistencia,
  MODIFY COLUMN grado_id CHAR(36) NOT NULL,
  ADD UNIQUE KEY uq_asistencia (estudiante_id, materia_id, grado_id, fecha);

-- Renombra índices heredados para que el esquema vigente use el mismo
-- vocabulario que sus columnas.
ALTER TABLE matriculas
  DROP INDEX idx_grupo,
  DROP INDEX idx_matricula_grupo_estado,
  ADD KEY idx_matricula_grado_estado (grado_id, estado);
ALTER TABLE chats
  DROP INDEX uq_chat_curso,
  ADD UNIQUE KEY uq_chat_grado (grado_id);
ALTER TABLE boletines
  DROP INDEX idx_boletin_grupo,
  DROP INDEX idx_boletin_periodo_grupo,
  ADD KEY idx_boletin_grado (grado_id),
  ADD KEY idx_boletin_periodo_grado (periodo_id, grado_id);
ALTER TABLE calendario_eventos
  DROP INDEX idx_calendario_grupo,
  ADD KEY idx_calendario_grado (grado_id);
ALTER TABLE plan_evaluacion_items
  DROP INDEX idx_plan_grupo,
  ADD KEY idx_plan_grado (grado_id);
ALTER TABLE notas
  DROP INDEX idx_notas_grupo,
  DROP INDEX idx_notas_est_mat_per_grupo,
  ADD KEY idx_notas_grado (grado_id),
  ADD KEY idx_notas_est_mat_per_grado (estudiante_id, materia_id, periodo_id, grado_id);
ALTER TABLE entregas_tareas
  DROP INDEX idx_entregas_grupo_materia,
  DROP INDEX idx_entregas_tarea_estudiante_grupo,
  ADD KEY idx_entregas_grado_materia (grado_id, materia_id),
  ADD KEY idx_entregas_tarea_estudiante_grado (tarea_id, estudiante_id, grado_id);
ALTER TABLE entregas_archivos
  DROP INDEX idx_entregas_archivos_grupo_materia,
  ADD KEY idx_entregas_archivos_grado_materia (grado_id, materia_id);
ALTER TABLE asistencia
  DROP INDEX idx_asistencia_grupo_materia,
  ADD KEY idx_asistencia_grado_materia (grado_id, materia_id);
ALTER TABLE sesiones_clase
  DROP INDEX idx_sesion_grupo,
  ADD KEY idx_sesion_grado (grado_id);
ALTER TABLE pizarron_trazos
  DROP INDEX idx_pizarron_grupo_orden,
  ADD KEY idx_pizarron_grado_orden (grado_id, orden);
ALTER TABLE asistencia_dia
  DROP INDEX uq_asistencia_dia_grupo_estudiante_fecha_clase,
  DROP INDEX idx_asistencia_dia_grupo_fecha,
  ADD UNIQUE KEY uq_asistencia_dia_grado_estudiante_fecha_clase
    (grado_id, estudiante_id, fecha, clase_id),
  ADD KEY idx_asistencia_dia_grado_fecha (grado_id, fecha);

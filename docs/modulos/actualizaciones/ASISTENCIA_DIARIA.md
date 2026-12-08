# MÓDULO: Asistencia diaria por grado

## Objetivo
Mantener una lista compartida de asistencia por grado, una marca por estudiante y día, independiente de la materia.

## Alcance
- Grilla mensual para el director del grado y docentes asignados a alguna materia del grado.
- El estudiante matriculado puede consultar únicamente su propia fila; esta entrega deja lista la API de lectura.
- Estados: `asistio`, `falta`, `tarde`, `justificada`. Una justificación admite motivo y/o un archivo.
- Los fines de semana no se pueden editar.
- Cada celda justificada acepta un soporte PDF, JPG/JPEG, PNG, WEBP, DOC o DOCX de hasta 5 MB. Los soportes se registran en `archivos` y se sirven mediante una ruta autenticada.
- La grilla editable vive en `mis-clases.html` para directores/docentes. El estudiante
  consulta su fila en modo de solo lectura desde `materia-estudiante.html` mediante
  `GET /api/asistencia-dia?grado_id=&mes=`; el historial y resumen legados por materia
  siguen disponibles a través de `asistencia.controller`.

## Integración y datos
`asistencia` permanece intacta como registro histórico por materia. No se convierte ni se fusiona automáticamente porque las materias pueden tener estados distintos para el mismo estudiante y fecha.

`asistencia_dia` es la fuente de los conteos del grado por día. `resumen/grado` suma esta tabla. Boletines e informe didáctico agregan un resumen explícito de grado/día, sin atribuir esas faltas a una materia; sus fallas por materia siguen representando los registros legados.

## Permisos
- Director del grado y docentes asociados al grado mediante `docentes_materias` pueden leer y editar.
- La asignación docente se resuelve por `grado_id` y el vínculo de la materia con `materias_grado`.
- Un estudiante activo en el grado solo puede leer su propia fila.

## Criterio de hecho y prueba manual
Aplicar migraciones con `npm run migrate`; verificar que el editor guarda y vuelve a cargar cada estado, que solo muestra estudiantes matriculados, que rechaza fines de semana y usuarios sin acceso, que soporta documentos permitidos hasta 5 MB y que el estudiante solo obtiene su fila. Comprobar que resumen, boletín e informe diferencian los conteos diarios de los históricos por materia. Pasos detallados en `docs/verificacion/PRUEBAS_MANUALES.md`.

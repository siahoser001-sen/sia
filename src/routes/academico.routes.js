// ============================================================
//  academico.routes.js
//  Todas las rutas requieren login y rol admin (o superadmin).
//  Montado en /api/academico
// ============================================================

const express = require('express');
const router  = express.Router();
const ctrl    = require('../controllers/academico.controller');
const { authMiddleware, soloRoles } = require('../middleware/auth.middleware');

// Todas las rutas de este archivo requieren estar logueado
router.use(authMiddleware);

// Áreas — lectura para admin y docente (útil al crear materias o ver catálogo)
router.get('/areas', soloRoles('admin', 'superadmin', 'docente'), ctrl.listarAreas);
router.post('/areas', soloRoles('admin', 'superadmin'), ctrl.crearArea);

// Cursos
router.get('/cursos',         soloRoles('admin'), ctrl.listarCursos);
router.post('/cursos',        soloRoles('admin'), ctrl.crearCurso);
router.put('/cursos/:id',     soloRoles('admin'), ctrl.actualizarCurso);
router.delete('/cursos/:id',  soloRoles('admin'), ctrl.eliminarCurso);

// Grados (divisiones dentro de un curso)
router.get('/grados',         soloRoles('admin'), ctrl.listarGrados);
router.post('/cursos/:curso_id/grados', soloRoles('admin'), ctrl.crearGrado);
router.post('/grados',        soloRoles('admin'), ctrl.crearGrado);
router.put('/grados/:id',     soloRoles('admin'), ctrl.actualizarGrado);
router.put('/grados/:id/director', soloRoles('admin'), ctrl.asignarDirector);
router.patch('/grados/:id/desactivar', soloRoles('admin'), ctrl.desactivarGrado);
router.delete('/grados/:id',  soloRoles('admin'), ctrl.eliminarGrado);

// Materias asignadas a un grado (catálogo de la institución + vínculo por grado)
router.get('/grados/:id/materias', soloRoles('admin'), ctrl.listarMateriasGrado);
router.put('/grados/:id/materias', soloRoles('admin'), ctrl.guardarMateriasGrado);

// Director de grado (rol 'docente' + grados.director_id — se valida dentro del controller)
router.get('/mi-grado',                    soloRoles('docente'), ctrl.miGradoDirector);
router.get('/mis-grados',                  soloRoles('docente'), ctrl.misGradosDocente);
router.get('/docentes',                    soloRoles('admin', 'superadmin', 'docente'), ctrl.listarDocentesInstitucion);
router.post('/grados/:id/generar-codigo',  soloRoles('admin'), ctrl.generarCodigoGrado);
router.put('/grados/:id/codigo-estado',    soloRoles('admin'), ctrl.cambiarEstadoCodigo);

// Materias (admin/superadmin siempre; el docente-director solo gestiona
// las de su propio grado — se valida dentro del controller)
router.get('/materias',         soloRoles('admin', 'superadmin', 'docente'), ctrl.listarMaterias);
router.post('/materias',        soloRoles('admin', 'superadmin', 'docente'), ctrl.crearMateria);
router.put('/materias/:id',     soloRoles('admin', 'superadmin', 'docente'), ctrl.actualizarMateria);
router.delete('/materias/:id',  soloRoles('admin', 'superadmin', 'docente'), ctrl.eliminarMateria);

// Co-docencia (varios profesores por materia y grado).
// Ronda C1: solo admin/superadmin asignan o retiran docentes de una materia;
// el docente-director ya no gestiona a otros docentes.
router.get('/materias/:id/docentes',              soloRoles('admin', 'superadmin', 'docente'), ctrl.listarDocentesMateria);
router.post('/materias/:id/docentes',              soloRoles('admin', 'superadmin'), ctrl.agregarDocenteMateria);
router.delete('/materias/:id/docentes/:docenteId', soloRoles('admin', 'superadmin'), ctrl.quitarDocenteMateria);

// Periodos académicos (bloquea materias/notas hasta que existan)
router.get('/periodos',            soloRoles('admin', 'superadmin'), ctrl.listarPeriodos);
router.get('/ciclo',               soloRoles('admin', 'superadmin', 'docente'), ctrl.obtenerCicloLectivo);
router.post('/periodos',           soloRoles('admin', 'superadmin'), ctrl.crearPeriodos);
router.put('/periodos/:id',        soloRoles('admin', 'superadmin'), ctrl.actualizarPeriodo);
router.put('/periodos/:id/activar',soloRoles('admin', 'superadmin'), ctrl.activarPeriodo);
router.delete('/periodos/:id',     soloRoles('admin', 'superadmin'), ctrl.eliminarPeriodo);

// Horarios (parrilla semanal por grado)
// Lectura: admin/superadmin, director o docente asignado; escritura: admin/superadmin o director.
router.get('/horario',             soloRoles('admin', 'superadmin', 'docente'), ctrl.listarHorario);
router.get('/horario/materias',    soloRoles('admin', 'superadmin', 'docente'), ctrl.listarMateriasHorario);
router.post('/horario',            soloRoles('admin', 'superadmin', 'docente'), ctrl.crearHorario);
router.put('/horario/:id',         soloRoles('admin', 'superadmin', 'docente'), ctrl.actualizarHorario);
router.delete('/horario/:id',      soloRoles('admin', 'superadmin', 'docente'), ctrl.eliminarHorario);

// Plantilla global de horas de trabajo de la institución (Punto 1):
// el ADMIN la define; el DIRECTOR solo la lee para asignar materias.
router.get('/horario/horas',              soloRoles('admin', 'superadmin', 'docente'), ctrl.listarHorasInstitucion);
router.post('/horario/horas',             soloRoles('admin', 'superadmin'),            ctrl.crearHoraInstitucion);
router.put('/horario/horas/:id',          soloRoles('admin', 'superadmin'),            ctrl.actualizarHoraInstitucion);
router.delete('/horario/horas/:id',       soloRoles('admin', 'superadmin'),            ctrl.eliminarHoraInstitucion);

module.exports = router;
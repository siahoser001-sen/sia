// ============================================================
//  resumen.routes.js
//  Montado en /api/resumen
//  El permiso fino (director del grado puntual, o admin de la
//  institución) se valida dentro del controller porque depende
//  de datos (¿quién dirige este grado?), no solo del rol.
// ============================================================

const express = require('express');
const router  = express.Router();
const ctrl    = require('../controllers/resumen.controller');
const { authMiddleware, soloRoles } = require('../middleware/auth.middleware');

router.use(authMiddleware);

router.get('/grado/:gradoId', soloRoles('admin', 'superadmin', 'docente'), ctrl.resumenGrado);
router.get('/grado/:gradoId/estudiante/:estudianteId', soloRoles('admin', 'superadmin', 'docente'), ctrl.resumenGradoEstudiante);
router.get('/materia/:materiaId', soloRoles('admin', 'superadmin', 'docente'), ctrl.resumenMateria);

module.exports = router;

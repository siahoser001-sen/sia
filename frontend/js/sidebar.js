/* ============================================================
   SIA — Barra lateral compartida y desplegable
   ------------------------------------------------------------
   - Toma el rol desde sessionStorage ("sia_usuario").
   - Se usa en todos los roles: estudiante, docente, acudiente,
     admin y superadmin.
   - Íconos Lucide por CDN con versión fija. El mapa ítem → ícono
     está en un solo objeto (ICONOS) para cambiarlo fácilmente.
   ============================================================ */
(function () {
  'use strict';

  var LUCIDE_SRC = 'https://unpkg.com/lucide@0.468.0/dist/umd/lucide.min.js';
  var CLAVE_ESTADO = 'sia_sidebar_cerrada';

  /* Mapa único ítem → ícono Lucide */
  var ICONOS = {
    dashboard: 'layout-dashboard',
    'mis-materias': 'book-open',
    actividades: 'clipboard-list',
    tareas: 'clipboard-list',
    notas: 'chart-column',
    tablero: 'presentation',
    asistencia: 'calendar-check',
    comunicados: 'megaphone',
    calendario: 'calendar-days',
    'panel-admin': 'users',
    docentes: 'users',
    academico: 'school',
    estudiantes: 'graduation-cap',
    acudientes: 'users',
    promocion: 'trending-up',
    configuracion: 'settings',
    publicaciones: 'newspaper',
    instituciones: 'building-2',
    'mis-clases': 'notebook-pen',
    'reporte-estudiante': 'user-round',
    'panel-superadmin': 'building-2',
    videollamada: 'video',
    'info-grado': 'book-open',
    companeros: 'users',
    chat: 'message-circle',
    menu: 'menu'
  };

  /* Menús por rol. Se usan en las páginas compartidas
     (dashboard, calendario, comunicados) y como respaldo. */
  var MENUS = {
    estudiante: [
      { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' },
      { key: 'mis-materias', label: 'Mis materias', href: 'mis-materias.html', group: 'Principal' },
      { key: 'actividades', label: 'Actividades', tab: 'actividades', group: 'Académico' },
      { key: 'notas', label: 'Notas', tab: 'notas', group: 'Académico' },
      { key: 'tablero', label: 'Tablero', tab: 'tablero', group: 'Académico' },
      { key: 'asistencia', label: 'Asistencia', tab: 'asistencia', group: 'Académico' },
      { key: 'comunicados', label: 'Comunicados', href: 'comunicados.html', group: 'General' },
      { key: 'calendario', label: 'Calendario', href: 'calendario.html', group: 'General' }
    ],
    admin: [
      { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' },
      { key: 'panel-admin', label: 'Docentes', href: 'panel-admin.html', group: 'Principal' },
      { key: 'academico', label: 'Gestión académica', href: 'academico.html', group: 'Principal' },
      { key: 'comunicados', label: 'Comunicados', href: 'comunicados.html', group: 'General' },
      { key: 'calendario', label: 'Calendario', href: 'calendario.html', group: 'General' }
    ],
    docente: [
      { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' },
      { key: 'mis-clases', label: 'Mis clases', href: 'mis-clases.html', group: 'Principal' },
      { key: 'comunicados', label: 'Comunicados', href: 'comunicados.html', group: 'General' },
      { key: 'calendario', label: 'Calendario', href: 'calendario.html', group: 'General' }
    ],
    acudiente: [
      { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' },
      { key: 'reporte-estudiante', label: 'Mi acudido', href: 'reporte-estudiante.html', group: 'Principal' },
      { key: 'comunicados', label: 'Comunicados', href: 'comunicados.html', group: 'General' },
      { key: 'calendario', label: 'Calendario', href: 'calendario.html', group: 'General' }
    ],
    superadmin: [
      { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' },
      { key: 'panel-superadmin', label: 'Instituciones', href: 'panel-superadmin.html', group: 'Principal' }
    ]
  };

  /* Menú que comparten las páginas propias de administración. */
  var MENU_ADMIN_PAGINAS = [
    { key: 'panel-admin', label: 'Docentes', href: 'panel-admin.html', group: 'Principal' },
    { key: 'academico', label: 'Gestión académica', href: 'academico.html', group: 'Principal' },
    { key: 'estudiantes', label: 'Estudiantes', href: 'estudiantes.html', group: 'Principal' },
    { key: 'acudientes', label: 'Acudientes', href: 'acudientes.html', group: 'Principal' },
    { key: 'calendario', label: 'Calendario', href: 'calendario.html', group: 'Principal' },
    { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' }
  ];

  /* Comunicados muestra los ítems de administración solo al admin. */
  var MENU_ADMIN_COMUNICADOS = [
    { key: 'panel-admin', label: 'Docentes', href: 'panel-admin.html', group: 'Principal' },
    { key: 'academico', label: 'Gestión académica', href: 'academico.html', group: 'Principal' },
    { key: 'estudiantes', label: 'Estudiantes', href: 'estudiantes.html', group: 'Principal' },
    { key: 'acudientes', label: 'Acudientes', href: 'acudientes.html', group: 'Principal' },
    { key: 'comunicados', label: 'Comunicados', href: 'comunicados.html', group: 'Principal' },
    { key: 'calendario', label: 'Calendario', href: 'calendario.html', group: 'Principal' },
    { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' }
  ];

  /* Panel del administrador: navegación por secciones sin recargar. */
  var MENU_PANEL_ADMIN = [
    { key: 'docentes', label: 'Docentes', href: '#docentes', sec: 'docentes', id: 'navDocentes', group: 'Principal', defecto: true },
    { key: 'academico', label: 'Gestión académica', href: '#academico', sec: 'academico', id: 'navAcademico', group: 'Principal' },
    { key: 'calendario', label: 'Calendario', href: '#calendario', sec: 'calendario', id: 'navCalendario', group: 'Principal' },
    { key: 'dashboard', label: 'Dashboard', href: '#dashboard', sec: 'dashboard', id: 'navDashboard', group: 'Principal' },
    { key: 'promocion', label: 'Promoción y cierre de año', href: '#promocion', sec: 'promocion', id: 'navPromocion', group: 'Principal' },
    { key: 'configuracion', label: 'Configuración institucional', href: '#configuracion', sec: 'configuracion', id: 'navConfiguracion', group: 'Principal' }
  ];

  /* Panel del superadministrador: navegación por secciones sin recargar. */
  var MENU_PANEL_SUPERADMIN = [
    { key: 'instituciones', label: 'Instituciones', href: '#instituciones', sec: 'instituciones', id: 'navInstituciones', group: 'Principal' },
    { key: 'dashboard', label: 'Dashboard', href: '#dashboard', sec: 'dashboard', id: 'navDashboard', group: 'Principal', defecto: true },
    { key: 'publicaciones', label: 'Publicaciones globales', href: '#publicaciones', sec: 'publicaciones', id: 'navPublicaciones', group: 'Contenido' },
    { key: 'configuracion', label: 'Configuración', href: '#configuracion', sec: 'configuracion', id: 'navConfiguracion', group: 'Sistema' }
  ];

  /* Páginas independientes del superadministrador. */
  var MENU_SUPERADMIN_PAGINAS = [
    { key: 'instituciones', label: 'Instituciones', href: 'instituciones.html', id: 'navInstituciones', group: 'Principal' },
    { key: 'dashboard', label: 'Dashboard', href: 'panel-superadmin.html', id: 'navDashboard', group: 'Principal' },
    { key: 'publicaciones', label: 'Publicaciones globales', href: 'panel-superadmin.html#seccionPublicaciones', id: 'navPublicaciones', group: 'Contenido' },
    { key: 'configuracion', label: 'Configuración', href: 'configuracion.html', id: 'navConfiguracion', group: 'Sistema' }
  ];

  var MENU_DOCENTE_CLASES = [
    { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' },
    { key: 'mis-clases', label: 'Mis clases', href: 'mis-clases.html', group: 'Principal' },
    { key: 'tareas', label: 'Tareas', href: '#', group: 'Principal' },
    { key: 'notas', label: 'Notas', href: '#', group: 'Académico' },
    { key: 'asistencia', label: 'Asistencia', href: '#', group: 'Académico' },
    { key: 'comunicados', label: 'Comunicados', href: 'comunicados.html', group: 'Académico' },
    { key: 'calendario', label: 'Calendario', href: 'calendario.html', group: 'Académico' }
  ];

  var MENU_DOCENTE_LLAMADAS = [
    { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' },
    { key: 'mis-clases', label: 'Mis clases', href: 'mis-clases.html', group: 'Principal' },
    { key: 'tareas', label: 'Tareas', href: '#', group: 'Principal' },
    { key: 'notas', label: 'Notas', href: '#', group: 'Académico' },
    { key: 'asistencia', label: 'Asistencia', href: '#', group: 'Académico' }
  ];

  var MENU_ESTUDIANTE_LLAMADAS = [
    { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' },
    { key: 'mis-materias', label: 'Mis materias', href: 'mis-materias.html', group: 'Principal' },
    { key: 'tareas', label: 'Tareas', href: '#', group: 'Principal' },
    { key: 'notas', label: 'Notas', href: 'reporte-estudiante.html', group: 'Académico' },
    { key: 'asistencia', label: 'Asistencia', href: '#', group: 'Académico' }
  ];

  /* Calendario conserva su menú propio con los accesos por rol. */
  var MENU_CALENDARIO = function (rol) {
    if (rol === 'admin') {
      return [
        { key: 'panel-admin', label: 'Docentes', href: 'panel-admin.html', group: 'Principal' },
        { key: 'academico', label: 'Gestión académica', href: 'academico.html', group: 'Principal' },
        { key: 'estudiantes', label: 'Estudiantes', href: 'estudiantes.html', group: 'Principal' },
        { key: 'acudientes', label: 'Acudientes', href: 'acudientes.html', group: 'Principal' },
        { key: 'comunicados', label: 'Comunicados', href: 'comunicados.html', group: 'Principal' },
        { key: 'calendario', label: 'Calendario', href: 'calendario.html', group: 'Principal' },
        { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' }
      ];
    }
    if (rol === 'docente') {
      return [
        { key: 'mis-clases', label: 'Mis clases', href: 'mis-clases.html', group: 'Principal' },
        { key: 'comunicados', label: 'Comunicados', href: 'comunicados.html', group: 'Principal' },
        { key: 'calendario', label: 'Calendario', href: 'calendario.html', group: 'Principal' },
        { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' }
      ];
    }
    return [
      { key: 'comunicados', label: 'Comunicados', href: 'comunicados.html', group: 'Principal' },
      { key: 'calendario', label: 'Calendario', href: 'calendario.html', group: 'Principal' },
      { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', group: 'Principal' }
    ];
  };

  /* Menús propios de cada página. Lo que no esté aquí usa MENUS[rol]. */
  var MENUS_PAGINA = {
    'panel-admin.html': MENU_PANEL_ADMIN,
    'panel-superadmin.html': MENU_PANEL_SUPERADMIN,
    'academico.html': MENU_ADMIN_PAGINAS,
    'estudiantes.html': MENU_ADMIN_PAGINAS,
    'acudientes.html': MENU_ADMIN_PAGINAS,
    'comunicados.html': function (rol) {
      return rol === 'admin' ? MENU_ADMIN_COMUNICADOS : (MENUS[rol] || []);
    },
    'calendario.html': MENU_CALENDARIO,
    'mis-clases.html': MENU_DOCENTE_CLASES,
    'llamadas-docente.html': MENU_DOCENTE_LLAMADAS,
    'llamadas-estudiante.html': MENU_ESTUDIANTE_LLAMADAS,
    'configuracion.html': MENU_SUPERADMIN_PAGINAS,
    'instituciones.html': MENU_SUPERADMIN_PAGINAS
  };

  /* Secciones que no están en el menú, para el cuadrito de la sección actual. */
  var SECCIONES_RUTA = {
    'llamadas-estudiante.html': { label: 'Llamadas', icon: ICONOS.videollamada },
    'llamadas-docente.html': { label: 'Llamadas', icon: ICONOS.videollamada },
    'reporte-estudiante.html': { label: 'Mi acudido', icon: ICONOS['reporte-estudiante'] },
    'pizarron.html': { label: 'Tablero', icon: ICONOS.tablero },
    'mis-clases.html': { label: 'Mis clases', icon: ICONOS['mis-clases'] },
    'materia-estudiante.html': { label: 'Mi materia', icon: ICONOS['mis-materias'] }
  };

  var TABS_SECCION = {
    actividades: { label: 'Actividades', icon: ICONOS.actividades },
    notas: { label: 'Notas', icon: ICONOS.notas },
    tablero: { label: 'Tablero', icon: ICONOS.tablero },
    asistencia: { label: 'Asistencia', icon: ICONOS.asistencia },
    videollamada: { label: 'Videollamada', icon: ICONOS.videollamada },
    'info-grado': { label: 'Información del grado', icon: ICONOS['info-grado'] },
    companeros: { label: 'Compañeros', icon: ICONOS.companeros },
    chat: { label: 'Chat del grado', icon: ICONOS.chat }
  };

  var PLANTILLA =
    '<aside class="sia-sb" id="siaSidebar" aria-label="Barra lateral principal">' +
      '<div class="sia-sb-top">' +
        '<div class="sia-sb-logo">' +
          '<img src="static/logo/SIA_LOGO.svg?v=2" id="logoInstImg" alt="SIA" onerror="this.style.display=\'none\';document.getElementById(\'logoFb\').style.display=\'flex\'">' +
          '<div class="logo-fallback" id="logoFb" style="display:none">S</div>' +
          '<input type="file" id="inputLogoInst" accept="image/jpeg,image/png,image/webp" style="display:none">' +
          '<div class="logo-txt"><div class="sigla">SIA</div><div class="rol" id="sidebarRol"><span id="sidebarRolTxt">—</span></div></div>' +
        '</div>' +
        '<button type="button" class="sia-sb-btn" id="siaSbCerrar" title="Cerrar menú" aria-label="Cerrar menú" aria-expanded="true">' +
          '<i data-lucide="chevron-left"></i>' +
        '</button>' +
      '</div>' +
      '<div class="sidebar-inst" id="sidebarInst">Mi institución</div>' +
      '<nav class="sidebar-nav" id="sidebarNav" aria-label="Secciones"></nav>' +
      '<div class="sidebar-profile" id="btnPerfil" role="button" tabindex="0">' +
        '<div class="avatar-sm" id="sidebarAvatar">E</div>' +
        '<div class="profile-info">' +
          '<div class="profile-name" id="perfilNombre">—</div>' +
          '<div class="profile-role">Ver perfil</div>' +
        '</div>' +
      '</div>' +
    '</aside>' +
    '<div class="sia-sb-flotantes" id="siaSbFlotantes" aria-hidden="true">' +
      '<button type="button" class="sia-sb-btn" id="siaSbAbrir" title="Abrir menú" aria-label="Abrir menú" aria-expanded="false">' +
        '<i data-lucide="chevron-right"></i>' +
      '</button>' +
      '<button type="button" class="sia-sb-btn" id="siaSbSeccion" title="Menú" aria-label="Abrir menú" aria-expanded="false">' +
        '<i data-lucide="menu"></i>' +
      '</button>' +
    '</div>';

  function leerUsuario() {
    try {
      return JSON.parse(sessionStorage.getItem('sia_usuario') || '{}') || {};
    } catch (e) {
      return {};
    }
  }

  function leerEstado() {
    var guardado = null;
    try { guardado = localStorage.getItem(CLAVE_ESTADO); } catch (e) {}
    if (guardado === '1' || guardado === 'true' || guardado === 'cerrada') return 'cerrada';
    if (guardado === '0' || guardado === 'false' || guardado === 'abierta') return 'abierta';
    try {
      if (window.matchMedia && window.matchMedia('(max-width: 767.98px)').matches) return 'cerrada';
    } catch (e) {}
    return 'abierta';
  }

  function guardarEstado(cerrada) {
    try { localStorage.setItem(CLAVE_ESTADO, cerrada ? '1' : '0'); } catch (e) {}
  }

  var usuario = leerUsuario();
  var rol = usuario.rol || '';

  /* Solo se pinta en los roles que tienen menú definido. */
  if (!MENUS[rol]) return;

  var params = new URLSearchParams(window.location.search);
  var esShell = params.get('shell') === '1';

  /* Le avisa a sia-ui.js (versiones anteriores) que no inyecte la barra vieja. */
  window.SIA_SIDEBAR_COMPARTIDA = true;
  window.SIA_SIDEBAR_ESTUDIANTE = true;

  var html = document.documentElement;

  /* Estado antes de pintar: se aplica lo antes posible para evitar parpadeo. */
  html.classList.add('sia-sb-compartida');
  if (leerEstado() === 'cerrada') html.classList.add('sia-sb-cerrada');

  var nombrePagina = window.location.pathname.split('/').pop() || 'dashboard.html';
  var contexto = {
    materiaId: params.get('materia') || '',
    gradoId: params.get('grado') || '',
    actividadId: params.get('actividad') || ''
  };
  var tabForzado = '';
  var secForzado = '';

  function crearIconos() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (e) {}
    }
  }

  function cargarLucide(alCargar) {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      alCargar();
      return;
    }
    var previo = document.querySelector('script[data-sia-lucide]');
    if (previo) {
      previo.addEventListener('load', alCargar, { once: true });
      return;
    }
    var script = document.createElement('script');
    script.src = LUCIDE_SRC;
    script.async = true;
    script.setAttribute('data-sia-lucide', '1');
    script.onload = alCargar;
    script.onerror = function () {};
    document.head.appendChild(script);
  }

  function estaCerrada() {
    return html.classList.contains('sia-sb-cerrada');
  }

  function rolLegible() {
    return {
      estudiante: 'Estudiante',
      docente: 'Docente',
      admin: 'Administrador',
      acudiente: 'Acudiente',
      superadmin: 'Superadmin'
    }[rol] || rol;
  }

  function pintarUsuario() {
    var nombre = usuario.nombres || usuario.nombre || 'Usuario';
    var inicial = String(nombre).charAt(0).toUpperCase() || 'U';

    var avatar = document.getElementById('sidebarAvatar');
    if (avatar && !avatar.querySelector('img')) avatar.textContent = inicial;

    var nombreEl = document.getElementById('perfilNombre');
    if (nombreEl) nombreEl.textContent = nombre;

    var rolTxt = document.getElementById('sidebarRolTxt');
    var rolEl = document.getElementById('sidebarRol');
    if (rolTxt) rolTxt.textContent = rolLegible();
    else if (rolEl) rolEl.textContent = rolLegible();

    var inst = document.getElementById('sidebarInst');
    if (inst) inst.textContent = usuario.institucion_nombre || 'Mi institución';

    try {
      var avatarGuardado = JSON.parse(localStorage.getItem('sia_avatar') || 'null');
      if (avatarGuardado && avatarGuardado.src && avatar) {
        avatar.innerHTML = '<img src="' + avatarGuardado.src + '" alt="" onerror="this.parentElement.textContent=\'E\'">';
      }
    } catch (e) {}
  }

  function menuActual() {
    var definido = MENUS_PAGINA[nombrePagina];
    if (typeof definido === 'function') return definido(rol) || [];
    if (definido) return definido;
    return MENUS[rol] || [];
  }

  function urlMateria(tab) {
    var query = new URLSearchParams();
    if (contexto.materiaId) query.set('materia', contexto.materiaId);
    if (contexto.gradoId) query.set('grado', contexto.gradoId);
    query.set('tab', tab);
    return 'materia-estudiante.html?' + query.toString();
  }

  function urlItem(item) {
    if (item.sec) return item.href || '#';
    if (item.key === 'tablero') {
      if (contexto.materiaId) return urlMateria('tablero');
      if (contexto.gradoId) {
        return 'pizarron.html?grado=' + encodeURIComponent(contexto.gradoId) + '&materia=0&modo=ver';
      }
      return 'mis-materias.html';
    }
    if (item.tab) return urlMateria(item.tab);
    return item.href || '#';
  }

  function tabActual() {
    if (tabForzado) return tabForzado;
    var tab = params.get('tab');
    if (tab) return tab;
    if (nombrePagina === 'materia-estudiante.html') {
      return (contexto.materiaId || contexto.gradoId || contexto.actividadId)
        ? 'actividades'
        : 'asistencia';
    }
    return '';
  }

  function archivoDeHref(href) {
    if (!href || href === '#') return '';
    return href.split('#')[0].split('?')[0].split('/').pop();
  }

  function esActivo(item) {
    if (item.sec) {
      if (secForzado) return secForzado === item.sec;
      var hash = (window.location.hash || '').replace('#', '');
      if (hash) return hash === item.sec;
      return !!item.defecto;
    }
    if (nombrePagina === 'materia-estudiante.html' && item.tab) {
      return tabActual() === item.tab;
    }
    if (item.key === 'tablero' && nombrePagina === 'pizarron.html') return true;
    if (item.tab && !item.href) return false;
    return archivoDeHref(item.href || '') === nombrePagina;
  }

  function seccionActual() {
    var items = menuActual();
    for (var i = 0; i < items.length; i++) {
      if (esActivo(items[i])) {
        return {
          label: items[i].label,
          icon: ICONOS[items[i].key] || ICONOS.menu
        };
      }
    }
    if (nombrePagina === 'materia-estudiante.html') {
      var tab = TABS_SECCION[tabActual()];
      if (tab) return tab;
    }
    if (SECCIONES_RUTA[nombrePagina]) return SECCIONES_RUTA[nombrePagina];
    return { label: 'Menú', icon: ICONOS.menu };
  }

  function actualizarBotonSeccion() {
    var boton = document.getElementById('siaSbSeccion');
    if (!boton) return;
    var seccion = seccionActual();
    boton.title = seccion.label;
    boton.setAttribute('aria-label', 'Abrir menú — ' + seccion.label);
    boton.innerHTML = '<i data-lucide="' + (seccion.icon || ICONOS.menu) + '"></i>';
    crearIconos();
  }

  function renderizarNav() {
    var nav = document.getElementById('sidebarNav');
    if (!nav) return;

    nav.textContent = '';
    var grado = '';

    menuActual().forEach(function (item) {
      if (item.group !== grado) {
        grado = item.group;
        var titulo = document.createElement('div');
        titulo.className = 'nav-section';
        titulo.textContent = grado;
        nav.appendChild(titulo);
      }

      var activo = esActivo(item);
      var enlace = document.createElement('a');
      enlace.className = 'nav-item' + (activo ? ' activo' : '');
      enlace.href = urlItem(item);
      enlace.dataset.navKey = item.key;
      if (item.sec) enlace.dataset.sec = item.sec;
      if (item.id) enlace.id = item.id;
      if (activo) enlace.setAttribute('aria-current', 'page');

      var icono = document.createElement('span');
      icono.className = 'nav-icon';
      icono.innerHTML = '<i data-lucide="' + (ICONOS[item.key] || ICONOS.menu) + '"></i>';

      var texto = document.createElement('span');
      texto.textContent = item.label;

      enlace.appendChild(icono);
      enlace.appendChild(texto);
      nav.appendChild(enlace);
    });

    actualizarBotonSeccion();
    crearIconos();
  }

  function actualizarAria() {
    var cerrada = estaCerrada();
    var abrir = document.getElementById('siaSbAbrir');
    var seccion = document.getElementById('siaSbSeccion');
    var cerrar = document.getElementById('siaSbCerrar');
    var aside = document.getElementById('siaSidebar');
    var flotantes = document.getElementById('siaSbFlotantes');

    if (abrir) abrir.setAttribute('aria-expanded', String(!cerrada));
    if (seccion) seccion.setAttribute('aria-expanded', String(!cerrada));
    if (cerrar) cerrar.setAttribute('aria-expanded', String(!cerrada));

    if (aside) {
      aside.setAttribute('aria-hidden', String(cerrada));
      if (cerrada) aside.setAttribute('inert', '');
      else aside.removeAttribute('inert');
    }

    if (flotantes) flotantes.setAttribute('aria-hidden', String(!cerrada));
  }

  function enfocar(id) {
    var el = document.getElementById(id);
    if (!el) return;
    try { el.focus({ preventScroll: true }); }
    catch (e) { el.focus(); }
  }

  function abrirBarra() {
    if (!estaCerrada()) return;
    html.classList.remove('sia-sb-cerrada');
    guardarEstado(false);
    actualizarAria();
    enfocar('siaSbCerrar');
  }

  function cerrarBarra() {
    if (estaCerrada()) return;
    html.classList.add('sia-sb-cerrada');
    guardarEstado(true);
    actualizarAria();
    enfocar('siaSbAbrir');
  }

  function quitarBarrasAntiguas() {
    var viejas = document.querySelectorAll('aside.sidebar:not(.sia-sb)');
    for (var i = 0; i < viejas.length; i++) {
      if (viejas[i] && viejas[i].parentNode) viejas[i].parentNode.removeChild(viejas[i]);
    }
  }

  function marcarSeccion(sec) {
    secForzado = sec;
    var items = document.querySelectorAll('#sidebarNav .nav-item[data-sec]');
    for (var i = 0; i < items.length; i++) {
      items[i].classList.toggle('activo', items[i].getAttribute('data-sec') === sec);
    }
    actualizarBotonSeccion();
  }

  function conectarEventos() {
    var abrir = document.getElementById('siaSbAbrir');
    var seccion = document.getElementById('siaSbSeccion');
    var cerrar = document.getElementById('siaSbCerrar');
    var perfil = document.getElementById('btnPerfil');
    var nav = document.getElementById('sidebarNav');

    if (abrir) abrir.addEventListener('click', abrirBarra);
    if (seccion) seccion.addEventListener('click', abrirBarra);
    if (cerrar) cerrar.addEventListener('click', cerrarBarra);

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !estaCerrada()) cerrarBarra();
    });

    if (perfil) {
      perfil.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          perfil.click();
        }
      });
    }

    if (nav) {
      nav.addEventListener('click', function (event) {
        var enlace = event.target.closest('a[data-nav-key]');
        if (!enlace) return;

        /* En los paneles que navegan por secciones (data-sec) la página
           ya tiene su propio listener: aquí solo se refleja el estado. */
        var sec = enlace.getAttribute('data-sec');
        if (sec) {
          marcarSeccion(sec);
          return;
        }

        if (window.top !== window.self) {
          event.preventDefault();
          window.top.location.href = enlace.href;
        }
      });
    }

    /* En materia-estudiante las pestañas no cambian la URL: se refleja
       el cambio en la barra para que el cuadrito muestre la sección actual. */
    document.addEventListener('click', function (event) {
      if (nombrePagina !== 'materia-estudiante.html') return;
      var tab = event.target.closest('.tabs [data-tab]');
      if (!tab) return;
      var valor = tab.getAttribute('data-tab');
      if (!valor) return;
      setTimeout(function () {
        tabForzado = valor;
        renderizarNav();
      }, 0);
    });
  }

  function prepararContextoDashboard() {
    if (rol !== 'estudiante' || esShell) return;
    if (nombrePagina !== 'dashboard.html' || contexto.materiaId || contexto.gradoId) return;
    var token = '';
    try { token = sessionStorage.getItem('sia_token') || ''; } catch (e) {}
    if (!token) return;

    var headers = { Authorization: 'Bearer ' + token };

    fetch(window.location.origin + '/api/clases/mis-materias-estudiante', { headers: headers })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      })
      .then(function (data) {
        if (!data.ok) throw new Error(data.mensaje || 'No se pudieron cargar las materias.');
        var materia = Array.isArray(data.materias) && data.materias.find(function (item) {
          return item.materia_id;
        });
        if (materia) {
          contexto.materiaId = String(materia.materia_id);
          renderizarNav();
          return;
        }
        return fetch(window.location.origin + '/api/matriculas/mi-grado', { headers: headers })
          .then(function (response) {
            if (!response.ok) throw new Error('HTTP ' + response.status);
            return response.json();
          })
          .then(function (grado) {
            if (!grado.ok) throw new Error(grado.mensaje || 'No se pudo cargar el grado.');
            if (grado.matricula && grado.matricula.grado_id) {
              contexto.gradoId = String(grado.matricula.grado_id);
              renderizarNav();
            }
          });
      })
      .catch(function (error) {
        console.error('Error preparando las rutas académicas de la barra lateral:', error);
      });
  }

  function iniciar() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', iniciar, { once: true });
      return;
    }

    document.body.insertAdjacentHTML('afterbegin', PLANTILLA);
    pintarUsuario();
    renderizarNav();
    conectarEventos();
    actualizarAria();
    prepararContextoDashboard();
    cargarLucide(crearIconos);

    /* Activa la transición solo después de que el estado inicial ya se pintó. */
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(function () {
        html.classList.add('sia-sb-listo');
      });
    });

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', quitarBarrasAntiguas, { once: true });
    } else {
      quitarBarrasAntiguas();
    }
  }

  /* API para las páginas que ya usaban sia-ui.js. */
  window.SIA_UI = {
    setContext: function (nuevo) {
      if (!nuevo) return;
      if (nuevo.materiaId) contexto.materiaId = String(nuevo.materiaId);
      if (nuevo.gradoId) contexto.gradoId = String(nuevo.gradoId);
      renderizarNav();
    }
  };

  iniciar();
})();

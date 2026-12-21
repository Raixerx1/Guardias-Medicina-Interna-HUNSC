# GuardiaMI

Para la versión compartida, consulta [Despliegue](DESPLIEGUE.md).
Aplicación local para digitalizar un cuadrante existente y gestionar cambios de Medicina Interna. La demostración usa exclusivamente perfiles ficticios.

## Abrir la demostración
En una terminal de esta carpeta, con Node.js 24 o posterior:

```powershell
pnpm install --frozen-lockfile
node prepare-ocr.mjs
node server.mjs --demo
```

Abre http://127.0.0.1:4317/. La demo guarda sus datos en data/demo.sqlite. Para detener el servidor, pulsa Ctrl+C.

1. Entra como **Coordinación**. Abre **Importar** y pulsa **Cargar ejemplo ficticio**.
2. Revisa las 12 casillas, confirma la revisión y publica. El ejemplo tiene dos días de noviembre de 2026.
3. Sal y entra como **Facultativo 01**. Selecciona el 23 de noviembre y pide un intercambio con HUNSC 1ª del 24 de noviembre.
4. Entra como **Facultativo 02**, abre **Solicitudes** y acepta.
5. Vuelve a **Coordinación** y aprueba. Comprueba los titulares y los salientes en **Mi calendario** tras volver a la cuenta correspondiente.

Las pantallas se sincronizan consultando el servidor cada cinco segundos. Para usar dos sesiones al mismo tiempo, abre una en una ventana privada o en otro perfil del navegador. Los cambios de la demo quedan en la base local.

## Importación
En **Importar → Foto o PDF del cuadrante**, selecciona una imagen o un PDF de hasta 20 MB. En móvil entra por **Más**. Para varias páginas elige una cada vez. Incluye la tabla completa, preferiblemente de frente, con el mes y año, los encabezados, los días consecutivos a la izquierda y seis columnas de puestos. La lectura local comienza al seleccionar el archivo. Comprueba los días detectados, el mes y el orden propuesto. Si falta el mes, indícalo. Si el lector no distingue el formato, puedes ajustar el recorte manualmente sin volver a cargar la foto.

Pulsa **Crear borrador para revisar**. Solo se envían las casillas transcritas. Compara los nombres y fechas con el original, disponible en la pantalla durante la sesión de importación. Corrige las incidencias, confirma la revisión y publica. La lectura automática funciona mejor con tablas impresas, rectas y bien iluminadas. Una perspectiva pronunciada, manuscritos, filas partidas o iniciales pueden requerir corrección. No se asignan turnos nuevos.

El formato sigue el ejemplo en la carpeta de traspaso. Usa la zona Atlantic/Canary, versión 1.0 y serviceId servicio-demo para esta instancia local. Coordinación puede consultar los identificadores de los perfiles en **Invitaciones**. Las casillas omitidas o sin identificar deben corregirse antes de publicar. Los cambios ya acordados quedan protegidos si se reimporta un cuadrante anterior.

En **Invitaciones** coordinación puede generar un enlace de alta compartido que caduca una hora después de crearlo. Cada persona indica su nombre visible y crea una cuenta de facultativo. Comparte el enlace solo con tu servicio. Coordinación puede desactivarlo o sustituirlo. Una vez caducado hay que generar otro manualmente. La invitación individual permite vincular una cuenta a un perfil que ya figura en el cuadrante.

## Pruebas
```powershell
node --test
```

El conjunto comprueba salientes y límites de fechas, invitaciones de un solo uso, permisos, revisión obligatoria, intercambio y cobertura con consentimiento, conflicto concurrente sobre el mismo turno, protección frente a reimportación y avisos. Requiere conexión al servidor temporal por loopback. En el navegador se verificó el recorrido de coordinación desde la carga ficticia hasta el calendario publicado.

## Alcance de esta versión
- Una instancia para un servicio, con SQLite local y cuentas separadas. La vista compartida y los salientes se recalculan a partir de los mismos turnos.
- Se admite JSON y la lectura de fotografías y PDF de tablas. Ambas entradas requieren revisión humana antes de publicar.
- Los avisos están dentro de la aplicación. Correo, push y verificación automática del correo de invitación quedan pendientes. La coordinación comparte manualmente el enlace de un solo uso.
- La interfaz incluye manifiesto y caché de recursos estáticos. Queda por verificar la instalación y el comportamiento en dispositivos iPhone y Android.
- La aprobación por coordinación es la política provisional. Quedan pendientes festivos, descansos adicionales y habilitaciones específicas por puesto.
- El servidor escucha en loopback. Para un piloto compartido quedan pendientes alojamiento HTTPS, gestión de cuentas y sesiones, copias y restauración, y revisión de seguridad antes de cargar datos del servicio.
- El código se creó a partir del traspaso de requisitos. El ZIP v0.5 sigue sin estar disponible.


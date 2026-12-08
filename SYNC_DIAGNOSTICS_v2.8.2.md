# v2.8.2 — Diagnóstico de conflictos de sincronización

Patch incremental sobre v2.8.1 (archivo de recuperación anterior). Extraer sobre el proyecto que ya contiene v2.8.1. No reemplazar Firebase, no desplegar reglas, no restaurar respaldos y no borrar IndexedDB. Se conserva el nombre y la versión de la base de IndexedDB, su cola y el esquema financiero de Firebase.

## Uso
1. Conservar los respaldos existentes. Ejecutar `npm ci`, `npm test` y `npm run build` antes de publicar.
2. Publicar por el flujo habitual. Cerrar y volver a abrir la PWA hasta ver 2.8.2 en Configuración (caché de service worker v31).
3. En el teléfono con el cambio bloqueado: Configuración > Diagnóstico de sincronización > Cambios financieros pendientes. Abrir Ver detalles. No pulsar reintentar ni restablecer antes de leer o exportar el diagnóstico.
4. Revisar el resumen y expandir los registros (nombre, importe, fecha, cuenta/tarjeta cuando están disponibles). Comparar la solicitud local con la última copia recibida de Firebase. Los registros técnicos y datos completos están en secciones desplegables.
5. Exportar diagnóstico descarga un JSON privado con la operación y los registros comparados; no es un respaldo restaurable. No modifica la base ni la cola. Los datos pueden incluir información financiera privada.
6. Si se decide abandonar una operación, Descartar cambio solo elimina la última operación pendiente y reconstruye la copia local sobre Firebase. Los cambios anteriores pueden tener dependencias posteriores; para descartarlos primero hay que resolver los posteriores o descartar toda la cola. Reintentar este cambio valida únicamente la primera operación de la cola. No se fuerza una escritura, no se modifica automáticamente ninguna versión. El reintento general existente conserva su comportamiento.
7. Para corregir: conservar el diagnóstico, descartar cuando sea seguro y registrar el movimiento correcto desde su pantalla habitual. No se proporciona un editor genérico de parches financieros (podría romper vínculos o auditorías).

## Diseño
- Se preservan las condiciones originales de integridad y orden de validación. Se añade el primer motivo rechazado con código, mensaje, rutas y valores cuando son relevantes.
- Se distingue conflicto de versión global (reviewControl), conflicto de registro, historial cerrado, duplicados y reglas de integridad. Una versión global obsoleta no demuestra que el gasto concreto se haya editado en otro dispositivo.
- El resultado de la validación durante una transacción rechazada se conserva en la operación local. Los cambios bloqueados de versiones anteriores se diagnostican en modo lectura contra la última copia confirmada. Solo se evalúa de forma aislada la primera operación; las posteriores pueden depender de ella. No se reenvían automáticamente los cambios bloqueados.
- El diagnóstico señala si la misma primera incidencia ya se encontraba en la copia compartida; no es un informe exhaustivo de todos los posibles fallos. La vista separa el resultado del último intento de la evaluación de la copia actual.
- Descarte individual: requiere conexión, copia válida, almacenamiento local sano y ausencia de escrituras en curso; no llama a una escritura de Firebase. Cache y cola se persisten con el adaptador IndexedDB existente.

## Verificación
- Compilación TypeScript estricta de los módulos de dominio modificados: correcta (TypeScript 5.8.3 disponible en el entorno).
- Seis escenarios ejecutados mediante Node/assert sobre los módulos compilados: versión global, versión individual, duplicado/preexistencia, eliminación offline, operación válida y ciclo cerrado. Los seis pasaron.
- Validación de integridad del export de Firebase del 6 de diciembre: sin errores; diagnóstico de operación vacía: sin errores. Este export no incluye la cola privada del teléfono.
- Se incluyen seis pruebas Vitest equivalentes y se actualiza una expectativa del test de conciliación para aceptar el nuevo diagnóstico. No se ejecutó la suite Vitest completa: dependencias no disponibles en caché y npm ci por red no terminó. No se verificó la compilación completa de React/Vite ni el flujo de IndexedDB/Firebase en un navegador real.

## Pruebas manuales obligatorias antes de dar por finalizado
- En dos sesiones de prueba, bloquear una operación por cambio de versión global; confirmar que el registro local y remoto se muestran, y que abrir/exportar el diagnóstico no escribe nada.
- Abrir una cola bloqueada de v2.8.1 tras actualizar; comprobar que el cambio sigue presente y que no se reintenta automáticamente.
- Reintentar una operación que sigue en conflicto: permanece bloqueada, motivo actualizado. Reintentar una válida: solo se confirma esa operación una vez.
- Con varias operaciones, comprobar que el descarte individual de una anterior está deshabilitado, y que descartar la última conserva las demás. Con una única operación, comprobar que desaparece localmente y que no cambia Firebase ni el otro dispositivo.
- Probar desconexión, recarga, datos de comparación no disponibles, error de almacenamiento, y visualización en pantalla móvil. Verificar que la exportación contiene el cambio esperado y no la base completa (excepto si la propia operación era un reemplazo completo).
- Verificar que historial, balances, cierres y respaldos siguen funcionando.

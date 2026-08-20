# Modelo de seguridad v4

## Cambios principales
- Los datos de negocio ya no se guardan en `localStorage`.
- Las sesiones usan cookie `HttpOnly` + `SameSite=Strict`.
- Las mutaciones usan CSRF token en memoria.
- El rol se decide en el servidor y no se acepta desde el cliente.
- El PIN se almacena con `scrypt` y salt aleatorio.
- La clave de IA solo se lee desde `OPENAI_API_KEY` en el servidor.
- Ventas, devoluciones, reposiciones y apartados se ejecutan mediante endpoints de dominio.
- Los precios y costos se recalculan en servidor a partir del inventario autoritativo.
- Los respaldos e importaciones pasan por validación de esquema básica.
- Se añaden cabeceras de seguridad y CSP.

## Producción
1. Define `PACAS_ADMIN_PIN` con un PIN fuerte.
2. Define `NODE_ENV=production`.
3. Sirve la aplicación únicamente por HTTPS.
4. Coloca PostgreSQL (o equivalente) detrás del mismo contrato API para multiusuario/alta concurrencia. La v4 incluida usa un archivo JSON server-side para cero dependencias externas; es adecuada para una instancia/entorno pequeño, no para concurrencia fuerte.
5. Configura `OPENAI_API_KEY` solamente como secret del entorno/Replit.
6. Haz copias del directorio `data/` y prueba restauración.

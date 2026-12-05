# Portal de vacaciones: API y dashboard

Aplicación web y API REST en Node.js/Express. PostgreSQL sigue siendo la base de datos, pero ya no se consulta desde nodos n8n: el servidor atiende las solicitudes y persiste empleados, saldos y aprobaciones directamente. El dashboard se sirve desde la misma aplicación.

## Funciones

- Consulta individual de saldo de vacaciones y enfermedad.
- Solicitud de vacaciones, validación de fechas, anticipación mínima de 7 días y saldo disponible.
- Panel de Recursos Humanos protegido con `ADMIN_API_KEY` para registrar empleados, ajustar saldos y aprobar/rechazar solicitudes.
- El saldo solo se descuenta al aprobar, dentro de una transacción PostgreSQL.
- Esquema creado automáticamente al iniciar el servidor.

## Ejecución local

Requiere Node.js 20+ y una instancia PostgreSQL. Copia `.env.example` como `.env`, configura `DATABASE_URL` y `ADMIN_API_KEY`, luego ejecuta:

```sh
npm install
npm start
```

Abre `http://localhost:3000`. El primer paso es ingresar al panel de Recursos Humanos y crear los registros iniciales de empleados y días disponibles. No se incluyen saldos del flujo n8n porque el JSON describe una tabla externa, pero no contiene sus datos.

## API

| Método | Ruta | Acceso | Uso |
|---|---|---|---|
| GET | `/api/health` | Público | Salud del servicio y conexión a DB |
| GET | `/api/balances/:email` | Público | Consulta el saldo asociado al correo |
| POST | `/api/requests` | Público | Crea una solicitud pendiente |
| GET | `/api/admin/summary` | Admin | Indicadores del dashboard |
| GET | `/api/admin/employees` | Admin | Lista empleados y saldos |
| POST | `/api/admin/employees` | Admin | Crea/actualiza un empleado y sus días |
| PATCH | `/api/admin/employees/:id/balances` | Admin | Ajusta ambos saldos |
| GET | `/api/admin/requests?status=pending` | Admin | Lista solicitudes |
| POST | `/api/admin/requests/:id/decision` | Admin | Aprueba o rechaza (`decision`, `note`) |

Las rutas Admin requieren `Authorization: Bearer <ADMIN_API_KEY>`. La clave se guarda solo en `sessionStorage` durante la sesión del navegador.

## Publicación en Render

El archivo `render.yaml` define el servicio web, PostgreSQL y las variables conectadas. Sube este proyecto a un repositorio Git, en Render elige **New + → Blueprint** y conecta el repositorio. Render solicitará confirmar la creación de recursos. Al completar el deploy, abre la URL del servicio y usa **Acceso RH**. Obtén el valor generado de `ADMIN_API_KEY` desde el entorno del servicio en Render.

Comprueba `https://TU-SERVICIO.onrender.com/api/health`; debe responder `{"ok":true,"database":"connected"}`. Configura una clave administrativa fuerte y resguárdala. No publiques `.env` ni compartas dicha clave con empleados.

## Notas de alcance

- La decisión se gestiona en el panel, en lugar del formulario de espera de n8n. La aplicación no envía correo, mensajes de Discord ni crea eventos de Google Calendar; esas acciones requieren integrar y configurar esos proveedores por separado.
- El saldo inicial requiere carga manual desde Recursos Humanos, porque el archivo n8n incluye los nombres de tabla/columnas, no los registros.
- La consulta pública de saldos permite consultar con un correo. Para datos sensibles en producción, conviene añadir inicio de sesión corporativo y asociar la identidad autenticada al saldo.

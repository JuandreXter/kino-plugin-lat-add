# Actividad automática

Mantiene viva la cuenta: el addon suspende el enlace si pasa tres días distintos sin escribir en
la última semana, o si lleva menos de treinta mensajes en el mes. Solo cuentan mensajes de cinco
caracteres o más.

## Local

```powershell
node activity/keepalive.mjs --status     # cuánto falta
node activity/keepalive.mjs --dry-run    # qué publicaría, sin publicar
node activity/keepalive.mjs              # publica si las reglas aún lo piden
```

Rellena `activity/config.json`:

- **`token`** — tu token de usuario de Discord. F12 ▸ Network ▸ cualquier petición ▸ Headers ▸
  `authorization`, sin el prefijo `Bearer`.
- **`channelId`** — activa el modo de desarrollador, clic derecho en #general ▸ *Copiar ID de
  canal*.

`.kino-secrets.json` y `activity/config.json` están en `.gitignore`: el token no sube al repo.

## En GitHub Actions

El workflow `.github/workflows/keepalive.yml` corre tres veces al día y publica como mucho un
mensaje por invocación. Las credenciales van en **secrets del repositorio**, nunca en el archivo:

**Settings ▸ Secrets and variables ▸ Actions ▸ New repository secret**

| Secret | Valor |
|---|---|
| `LAT_DISCORD_TOKEN` | tu token de usuario de Discord |
| `LAT_DISCORD_CHANNEL` | el ID de #general |

Después: **Actions ▸ LAT-ADD keepalive ▸ Run workflow** para probarlo, y mira el log — debe
decir `posted (...)` o `skip: ...`.

### Zona horaria

Cron usa UTC. El workflow fija `LAT_WINDOW: "18-5"` y `LAT_QUIET: "7-14"`, que en UTC-6 son la
ventana 12:00–23:59 y el bloqueo 01:00–08:00 de `config.json`. Si la cuenta vive en otra zona,
cambia **los dos** juntos, más las horas del `cron`.

### Cómo salen los mensajes

Plantillas con títulos reales de los catálogos del addon (cacheados una semana), pasados por una
ronda de errores tipográficos: letra duplicada o borrada, dos intercambiadas, acentos caídos, `¿`
olvidado, `que`→`q`, mayúsculas perdidas, risa final. Nunca repite un texto ya enviado y todo
mantiene cinco caracteres o más, que es lo que el contador acepta.

Ritmo por defecto: `strategy: "days"`, dos mensajes al día, cincuenta minutos de separación. Con
esas reglas publica en tres días distintos por semana y para solo cuando ya los tiene.

### Nota

Un token de usuario automatizado va contra las condiciones de Discord y puede ser detectado. Es
tu cuenta y tu riesgo; un webhook del servidor lo evita, pero pide permisos de administrador en
#general.

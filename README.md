# LAT-ADD para Kino

Catálogo latino con reproducción directa: películas, series, anime y K-Dramas. Trae la sección
**Kinora** y su tema completo — fondo en degradado, héroe enmarcado, riel flotante y logotipo en
píldora.

**Requiere código beta.** Sin él el plugin no muestra nada: solo el aviso y el campo para
introducirlo.

## Instalar

En Kino: **Ajustes ▸ Plugins ▸ Agregar plugin** y pega la dirección del repositorio:

```
https://github.com/JuandreXter/kino-plugin-lat-add
```

Acepta el consentimiento cuando lo pida.

La instalación tiene que ser **por la dirección del repositorio, sin `@main` ni `@v1`**. El token
va sellado dentro del manifiesto y el sello solo abre en una instalación desde la rama por
defaut; por una URL cruda Kino rechaza el plugin entero.

Requisito: **Kino 0.9.87** o superior.

## Activar

1. Pide el código al bot de Telegram: `/start` → Acceso beta → elige el plugin y espera la
   aprobación. Llega por mensaje directo.
2. En Kino, **Ajustes ▸ LAT-ADD**, pega el código en *Código de beta*.
3. Pulsa **Continuar**. Si el código es bueno, el plugin se desbloquea.

El campo acepta el código **con o sin guiones y en cualquier caja**.

**El código se consume en cuanto se valida**, una sola vez, y esa activación queda guardada en el
equipo. No hace falta volver a introducirlo: al abrir el plugin de nuevo comprueba la marca local
y entra directo. Un código sirve para un solo plugin y para un solo equipo.

Si dice *«Este código ya fue usado»* es que ese código ya se gastó en otro sitio — pide otro al
bot. *«Código inválido»* es que no existe. *«Sin conexión»* es red: pulsa Continuar otra vez.

## Validar

Solo si tocas el código:

```powershell
node sdk/validate.mjs .
```

Debe terminar en `✓ Kino would accept this plugin`. Para ver cada parte sin instalar nada:

```powershell
node sdk/run.mjs . theme                     # colores y contraste del tema
node sdk/run.mjs . section                   # la sección Kinora: pestañas, héroe, filas
node sdk/run.mjs . home                      # debe responder "Beta bloqueada"
node sdk/run.mjs . settingsStatus            # el texto del muro
node sdk/run.mjs . resolve tt0903624
node palette.mjs                             # las reglas de contraste del tema
```

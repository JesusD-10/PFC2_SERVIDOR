# Guía de integración del gateway con el Dashboard en Render

## Objetivo

Esta guía explica cómo conectar el gateway eléctrico real con el backend del Dashboard desplegado en Render.

Actualmente el servidor utiliza una simulación interna para generar datos de telemetría. El objetivo de la integración es reemplazar progresivamente esa simulación por lecturas reales provenientes del gateway.

El gateway puede enviar al servidor:

- Corriente de falla.
- Batería del nodo.
- Estado del nodo.
- Alarmas o fallas.
- Fecha y hora de la lectura.

## URLs del sistema desplegado

Dashboard visual:

```text
https://dashboard-operativo-integral.onrender.com/
```

Modo técnico web:

```text
https://dashboard-operativo-integral.onrender.com/mobile
```

API de salud:

```text
GET https://dashboard-operativo-integral.onrender.com/api/v1/health
```

Configuración de red y nodos:

```text
GET https://dashboard-operativo-integral.onrender.com/api/v1/network
```

Envío de ubicación del técnico:

```text
POST https://dashboard-operativo-integral.onrender.com/api/v1/location
```

Última ubicación del técnico:

```text
GET https://dashboard-operativo-integral.onrender.com/api/v1/location/latest
```

## Arquitectura recomendada

La opción recomendada es que el gateway envíe sus lecturas al servidor mediante HTTPS:

```text
Sensores eléctricos
        |
        v
Gateway local
        |
        | HTTPS POST
        v
API Node.js en Render
        |
        | normalización de datos
        v
Socket.IO
        |
        v
Dashboard web
```

El gateway no debe enviar datos a la página visual:

```text
https://dashboard-operativo-integral.onrender.com/
```

Debe enviar datos a un endpoint de API específico, por ejemplo:

```text
POST https://dashboard-operativo-integral.onrender.com/api/v1/gateway/telemetry
```

Esta ruta ya está implementada en el servidor. El endpoint de ubicación móvil existente (`/api/v1/location`) es para el teléfono del técnico y no debe utilizarse para las lecturas eléctricas del gateway.

En el Dashboard se puede cambiar la fuente de datos desde el selector `Fuente`:

```text
Simulación
Gateway real
```

También se puede consultar el modo actual mediante:

```text
GET /api/v1/telemetry-mode
```

Y cambiarlo mediante:

```text
POST /api/v1/telemetry-mode
Content-Type: application/json

{
  "source": "gateway"
}
```

Los valores válidos son `simulator` y `gateway`.

## Configuración exacta para la primera prueba

Para esta primera prueba se utilizará únicamente el nodo:

```text
NODE-002
```

Antes de enviar datos, la red debe estar configurada en el Dashboard y debe existir `NODE-002`. Si el nodo todavía no existe, entrar a **Ubicaciones**, configurar la red y guardar al menos dos nodos: la subestación `NODE-001` y el nodo de prueba `NODE-002`.

El gateway debe configurar estos valores:

```text
Protocolo: HTTPS
Servidor: dashboard-operativo-integral.onrender.com
Puerto: 443
Método: POST
Ruta: /api/v1/gateway/telemetry
Content-Type: application/json
gateway_id: GATEWAY-001
node_id: NODE-002
```

La URL completa de envío es:

```text
https://dashboard-operativo-integral.onrender.com/api/v1/gateway/telemetry
```

No es necesario escribir `:443`, porque HTTPS utiliza ese puerto automáticamente. Esta URL es para enviar datos del gateway, no para abrir la página visual.

## Integración TEKTELIC LoRaWAN

El Network Server de TEKTELIC envuelve los datos del decoder dentro de `payload` y la información de radio dentro de `payloadMetaData`. Por eso, para TEKTELIC se debe utilizar esta ruta específica:

```text
POST https://dashboard-operativo-integral.onrender.com/api/v1/lorawan/telemetry
```

Configuración del webhook o integración HTTP:

```text
Protocolo: HTTPS
Servidor: dashboard-operativo-integral.onrender.com
Puerto: 443
Método: POST
Ruta: /api/v1/lorawan/telemetry
Content-Type: application/json
```

La ruta `/api/v1/gateway/telemetry` espera los datos directamente en la raíz. La ruta `/api/v1/lorawan/telemetry` es la que traduce automáticamente el formato fijo de TEKTELIC al formato interno del Dashboard.

### Formato TEKTELIC esperado

Para la primera prueba, el gateway y el nodo deben estar dentro de `payload`:

```json
{
  "payload": {
    "gateway_id": "GATEWAY-001",
    "node_id": "NODE-002",
    "current_connected_ma": 4,
    "current_disconnected_ma": 3,
    "battery_percentage": 87
  },
  "payloadMetaData": {
    "fcount": 1024,
    "gatewayMetaDataList": [
      {
        "rxInfo": {
          "rssi": -70,
          "loRaSNR": 7.5,
          "frequency": 917800000,
          "dataRate": {
            "spreadFactor": 9
          }
        }
      }
    ]
  }
}
```

Campos indispensables para esta prueba:

```text
payload.gateway_id = GATEWAY-001
payload.node_id = NODE-002
```

El servidor también extrae desde `payloadMetaData` los datos de calidad LoRaWAN: RSSI, SNR, frecuencia, spreading factor y `fcount`.

### Prueba TEKTELIC con PowerShell

```powershell
$body = @{
  payload = @{
    gateway_id = "GATEWAY-001"
    node_id = "NODE-002"
    current_connected_ma = 4
    current_disconnected_ma = 3
    battery_percentage = 87
  }
  payloadMetaData = @{
    fcount = 1024
    gatewayMetaDataList = @(
      @{
        rxInfo = @{
          rssi = -70
          loRaSNR = 7.5
          frequency = 917800000
          dataRate = @{ spreadFactor = 9 }
        }
      }
    )
  }
} | ConvertTo-Json -Depth 8

Invoke-RestMethod `
  -Uri "https://dashboard-operativo-integral.onrender.com/api/v1/lorawan/telemetry" `
  -Method Post `
  -ContentType "application/json" `
  -Body $body
```

La respuesta correcta es HTTP `202` con `source: "lorawan"`. Si responde `400` con `payload invalido`, verificar que `gateway_id` y `node_id` estén dentro de `payload`, no en la raíz.

No utilizar estas rutas para las lecturas eléctricas:

```text
https://dashboard-operativo-integral.onrender.com/
https://dashboard-operativo-integral.onrender.com/mobile
https://dashboard-operativo-integral.onrender.com/api/v1/location
```

La primera es el Dashboard, la segunda es el modo técnico web y la tercera es para la ubicación GPS del teléfono del técnico.

## Trama del RAK y convertidor TEKTELIC

### Nodo central (NODE-001)

El ESP32 del nodo central envía al RAK3272, por UART2 y una vez por segundo, esta línea de texto:

```text
$VL1,VL2,I0,FALLA
$12.05,11.98,0.4,0
```

| Campo | Unidad | Descripción |
|---|---|---|
| VL1 | V rms | Tensión L1–tierra. Sin falla, unos 12 V |
| VL2 | V rms | Tensión L2–tierra. Sin falla, unos 12 V |
| I0 | mA rms | Corriente por el camino de K1 (TC0) |
| FALLA | 0/1 | 1 = el firmware detectó desbalance (falla activa) |

El nodo central se alimenta de la red, así que **no envía batería**. Si llega una, el servidor la descarta. Los valores salen en V y mA solo si los canales están calibrados (`cal v1 12`, `cal v2 12`, `cal i0 <mA>`); sin calibrar, el ESP32 envía mV del ADC.

Cómo lo interpreta el servidor:

- **Estado:** lo decide el campo FALLA. Con `0` el nodo queda en OK. Con `1` queda en WARNING, y pasa a CRITICAL si I0 llega a `FAULT_CRITICAL_MA` (50 mA) mientras dura la falla.
- **Línea fallada:** es la de menor tensión, pero solo se toma con K1 abierto.
- **K1 cerrado:** si una línea baja de 3 V (`K1_CLOSED_BELOW_V`), el servidor entiende que K1 está aterrando esa línea durante el pulso. En ese caso conserva la línea fallada anterior.
- **Nodos sensores:** usan la tensión y la línea que reporta el nodo central.

El convertidor puede entregar los campos por separado o la trama tal cual:

```json
{ "payload": { "gateway_id": "GATEWAY-001", "node_id": "NODE-001",
  "voltage_l1_v": 12.05, "voltage_l2_v": 11.98, "current_i0_ma": 0.4, "fault_detected": 0 } }

{ "payload": { "gateway_id": "GATEWAY-001", "node_id": "NODE-001", "frame": "$12.05,11.98,0.4,0" } }
```

`fault_detected` también se acepta con el nombre `falla`. En la ruta `/api/v1/gateway/telemetry`, estos campos van dentro de `measurements`.

### Nodos sensores (NODE-002, NODE-003)

Los nodos sensores envían una trama binaria de 8 bytes por el FPort 2, con el byte alto primero. Solo se usan la corriente y la batería; los voltajes que envíen se descartan.

| Byte | Campo | Factor |
|---|---|---|
| 0 | Nodo (`2` = `NODE-002`) | - |
| 1-2 | Voltaje L1-tierra (solo nodo central) | x100 |
| 3-4 | Voltaje L2-tierra (solo nodo central) | x100 |
| 5-6 | Corriente, mA (sensor: alta menos baja; central: I0) | x10 |
| 7 | Sensor: batería, %. Central: FALLA (0/1) | - |

### Convertidor Custom v2

Se pega sin envolverlo en una función, igual que los convertidores oficiales de TEKTELIC. Reconoce tres casos:

- la trama de texto `$VL1,VL2,I0,FALLA`, que se asigna a NODE-001;
- la trama binaria de 8 bytes;
- la trama antigua de 5 bytes.

```javascript
var b = input.bytes;
var error = function (texto) { return { data: {}, warnings: [], errors: [texto] }; };
var u8 = function (i) { return b[i] & 0xff; };
var u16 = function (i) { return (u8(i) << 8) | u8(i + 1); };
if (b.length > 0 && u8(0) === 0x24) {
  var texto = '';
  for (var i = 0; i < b.length; i++) texto += String.fromCharCode(u8(i));
  return { data: { gateway_id: 'GATEWAY-001', node_id: 'NODE-001', frame: texto.replace(/\s+$/, '') }, warnings: [], errors: [] };
}
if (input.fPort !== 2 || (b.length !== 8 && b.length !== 5)) return error('Trama invalida');
var nodo = u8(0);
var ultimo = u8(b.length - 1);
var datos = { gateway_id: 'GATEWAY-001', node_id: 'NODE-' + ('000' + nodo).slice(-3) };
if (b.length === 8) {
  datos.voltage_l1_v = u16(1) / 100;
  datos.voltage_l2_v = u16(3) / 100;
  if (nodo === 1) {
    datos.current_i0_ma = u16(5) / 10;
    if (ultimo <= 1) datos.fault_detected = ultimo;
  } else {
    datos.fault_current_ma = u16(5) / 10;
    if (ultimo > 100) return error('Bateria fuera de rango');
    datos.battery_percentage = ultimo;
  }
} else {
  datos.fault_current_ma = u16(2);
  if (ultimo > 100) return error('Bateria fuera de rango');
  datos.battery_percentage = ultimo;
}
return { data: datos, warnings: [], errors: [] };
```

El servidor acepta los campos directamente en `payload` o dentro de `payload.data`.

## Dos formas de integración

### Opción A: el gateway envía datos al servidor

Es la opción recomendada cuando el gateway puede realizar peticiones HTTP o HTTPS.

```text
Gateway -> POST /api/v1/gateway/telemetry -> Render
```

Ventajas:

- El gateway no necesita aceptar conexiones externas.
- No se requiere abrir puertos en el router local.
- Render recibe cada lectura cuando está disponible.
- Funciona mejor con redes privadas y conexiones móviles.

### Opción B: Render consulta al gateway

Solo es posible si el gateway tiene una dirección accesible desde Internet o una VPN:

```text
Render -> GET /api del gateway
```

No se debe utilizar `localhost` ni una IP privada como `192.168.x.x` desde Render. Esas direcciones solo funcionan dentro de la red local.

Por seguridad y facilidad de despliegue, se recomienda implementar la opción A.

## Identificación de los nodos

Cada lectura debe indicar a qué nodo pertenece. El gateway debe utilizar los IDs definidos en la configuración del Dashboard:

```text
NODE-001
NODE-002
NODE-003
```

Para consultar los IDs actuales:

```text
GET https://dashboard-operativo-integral.onrender.com/api/v1/network
```

La aplicación debe combinar:

```text
networkConfig.substation
networkConfig.nodes
```

La subestación también utiliza el formato `NODE-001`.

No se deben enviar nombres ambiguos como `nodo1`, `central`, `poste-5` o `barranco-norte` si el Dashboard tiene registrado otro ID.

## Formato exacto del primer envío

El gateway debería enviar un JSON como este:

```json
{
  "gateway_id": "GATEWAY-001",
  "node_id": "NODE-002",
  "timestamp": "2026-09-09T18:00:00.000Z",
  "measurements": {
    "current_connected_ma": 4,
    "current_disconnected_ma": 3,
    "battery_percentage": 87
  }
}
```

Cuando exista una falla:

```json
{
  "gateway_id": "GATEWAY-001",
  "node_id": "NODE-002",
  "timestamp": "2026-09-09T18:03:00.000Z",
  "measurements": {
    "current_connected_ma": 84,
    "current_disconnected_ma": 4,
    "battery_percentage": 87
  }
}
```

## Campos mínimos

| Campo | Tipo | Obligatorio | Descripción |
|---|---|---:|---|
| `gateway_id` | String | Sí | Identificador físico o lógico del gateway. |
| `node_id` | String | Sí | Nodo al que pertenece la lectura. |
| `timestamp` | String | Sí | Fecha y hora ISO 8601. |
| `measurements` | Object | Sí | Valores eléctricos medidos. |

El gateway debe utilizar siempre la misma unidad:

- `current_connected_ma`: corriente alta, con la línea a tierra, en mA (opcional).
- `current_disconnected_ma`: corriente baja, sin aterrar, en mA (opcional).
- `battery_percentage`: batería del nodo, de 0 a 100 (`%`).

Las dos corrientes se envían siempre juntas. Todos son números JSON; un texto, un negativo o una batería mayor que 100 se rechazan con HTTP `400`.

### Algoritmo de falla

El servidor calcula el estado; si el gateway envía `status`, se ignora.

```text
diferencia = corriente conectado - corriente desconectado
diferencia <= 5 mA      -> OK (no se distingue de una red sin falla)
5 mA < diferencia < 50  -> WARNING
diferencia >= 50 mA     -> CRITICAL
diferencia < -5 mA      -> INDETERMINATE (medición incoherente)
índice = 5 x ln(diferencia / 5) / ln(100 / 5), limitado entre 0 y 5
```

Los límites se cambian en Render con `FAULT_MIN_MA` (5), `FAULT_CRITICAL_MA` (50) y `FAULT_CURRENT_MAX_MA` (100).

Formato principal: el nodo resta la corriente baja a la alta y envía el resultado en `fault_current_ma` (o `fault_current_a`, en amperios), junto con `voltage_l1_v` y `voltage_l2_v`. El servidor usa ese valor sin volver a restar:

```json
{
  "payload": {
    "gateway_id": "GATEWAY-001",
    "node_id": "NODE-002",
    "voltage_l1_v": 10.2,
    "voltage_l2_v": 13.8,
    "fault_current_ma": 24.2,
    "battery_percentage": 70
  }
}
```

Los voltajes son opcionales y no intervienen en el estado. Los umbrales son de prueba y están pendientes de calibrar. `GET /api/v1/telemetry-mode` muestra en `last_attempt` el último envío aceptado o rechazado.

## Endpoint de telemetría del gateway

La ruta recomendada es:

```text
POST /api/v1/gateway/telemetry
```

El endpoint ya está implementado en `server.js`. Recibe la lectura, la guarda como última lectura del nodo, actualiza el Dashboard cuando el modo es `gateway` y emite `telemetry_update` por Socket.IO.

La respuesta exitosa es HTTP `202`:

```json
{
  "ok": true,
  "source": "gateway",
  "reading": {
    "gateway_id": "GATEWAY-001",
    "node_id": "NODE-002",
    "status": "OK"
  }
}
```

Una respuesta HTTP `400` normalmente significa que `NODE-002` no existe todavía en la configuración, que falta `gateway_id` o que el estado no es válido.

## Normalización de datos

El Dashboard actual consume un objeto general de telemetría con esta estructura:

```json
{
  "timestamp": "2026-09-09T18:00:00.000Z",
  "system_status": "NORMAL",
  "metrics": {
    "active_alerts_count": 0,
    "risk_level": "BAJO"
  },
  "geo_nodes": [],
  "telemetry_stream": {},
  "predictive_model": {},
  "fault_context": {}
}
```

El endpoint del gateway debería convertir cada lectura real a un nodo dentro de `geo_nodes`:

```json
{
  "id": "NODE-002",
  "name": "Nodo Surquillo",
  "district": "Surquillo",
  "lat": -12.105,
  "lng": -77.025,
  "status": "CRITICAL",
  "fault_current_ma": 80,
  "connected_ma": 84,
  "disconnected_ma": 4,
  "fault_index": 4.63,
  "battery_percentage": 87,
  "fault_history": [],
  "life_status": "Crítico",
  "exact_location": "Av. Angamos"
}
```

La configuración de red aporta los datos fijos:

```text
id
name
 district
lat
lng
exact_location
```

El gateway aporta los datos variables:

```text
status
fault_current_ma
battery_percentage
```

No se deben reemplazar las coordenadas configuradas por datos del gateway si el gateway no mide GPS del nodo. Las coordenadas del nodo son fijas y las coordenadas del técnico son variables.

## Cambiar el Dashboard a Gateway real

Actualmente el servidor utiliza funciones como:

```javascript
simulateNodeState()
generateTelemetryData()
```

El plan recomendado es hacerlo por etapas.

### Seleccionar la fuente

El Dashboard ya tiene un selector `Fuente` con estas opciones:

```text
Simulación
Gateway real
```

Para esta prueba seleccionar **Gateway real**. También puede cambiarse mediante API:

```http
POST https://dashboard-operativo-integral.onrender.com/api/v1/telemetry-mode
Content-Type: application/json

{"source":"gateway"}
```

Para volver a simulación:

```json
{"source":"simulator"}
```

Consultar el modo actual:

```text
GET https://dashboard-operativo-integral.onrender.com/api/v1/telemetry-mode
```

En modo `gateway`, el servidor no genera fallas simuladas. El Dashboard espera las lecturas enviadas por el gateway.

## Frecuencia de envío

El nodo central alterna la línea a tierra y envía la diferencia ya calculada. Se sugiere un mensaje cada 5 a 10 segundos. El dashboard se actualiza por Socket.IO en cuanto llega cada mensaje. Los nodos envían cada 3 s; si pasan 30 segundos sin lecturas, el nodo se muestra "Desconectado".

## Autenticación para esta primera prueba

Para esta primera prueba no se debe enviar `X-Gateway-Key`, porque la validación de API key todavía no está activa en el servidor. La seguridad actual se basa en validar el `gateway_id`, el `node_id`, el estado y la estructura de la lectura.

La API key puede agregarse posteriormente como una mejora de seguridad. No debe configurarse en el gateway hasta que también se implemente su validación en `server.js`.

Aunque no se usa todavía para autorizar, se recomienda mantener un `gateway_id` único por equipo y no compartirlo entre gateways.

## Prueba manual exclusiva para NODE-002

Con la red configurada y el Dashboard en modo **Gateway real**, probar desde PowerShell:

```powershell
$body = @{
  gateway_id = "GATEWAY-001"
  node_id = "NODE-002"
  timestamp = "2026-09-10T18:00:00.000Z"
  measurements = @{
    current_connected_ma = 4
    current_disconnected_ma = 3
    battery_percentage = 87
  }
} | ConvertTo-Json -Depth 5

Invoke-RestMethod `
  -Uri "https://dashboard-operativo-integral.onrender.com/api/v1/gateway/telemetry" `
  -Method Post `
  -ContentType "application/json" `
  -Body $body
```

Respuesta esperada:

```json
{
  "ok": true,
  "source": "gateway",
  "reading": {
    "gateway_id": "GATEWAY-001",
    "node_id": "NODE-002",
    "measurements": {
      "current_connected_ma": 4,
      "current_disconnected_ma": 3,
      "battery_percentage": 87
    }
  }
}
```

La URL responde cuando existe una red configurada con los nodos enviados en `node_id`.

## Prueba de falla en NODE-002

Después de comprobar una lectura `OK`, enviar una lectura crítica para verificar la alarma del Dashboard:

```json
{
  "gateway_id": "GATEWAY-001",
  "node_id": "NODE-002",
  "timestamp": "2026-09-10T18:03:00.000Z",
  "measurements": {
    "current_connected_ma": 84,
    "current_disconnected_ma": 4,
    "battery_percentage": 87
  }
}
```

Resultado esperado:

1. `NODE-002` cambia a estado `CRITICAL`.
2. El Dashboard recibe `telemetry_update`.
3. Se registra una alerta en **Alertas**.
4. Aparece la alarma parpadeante en la esquina inferior izquierda.
5. El gráfico y el mapa muestran el nodo afectado.

Para simular la recuperación, enviar nuevamente el mismo JSON cambiando:

```json
"current_connected_ma": 4,
"current_disconnected_ma": 3
```

La alarma del Dashboard desaparecerá cuando todos los nodos reporten estado `OK`.

## Prueba desde el gateway con curl: NODE-002

```bash
curl -X POST \
  "https://dashboard-operativo-integral.onrender.com/api/v1/gateway/telemetry" \
  -H "Content-Type: application/json" \
  -d '{
    "gateway_id": "GATEWAY-001",
    "node_id": "NODE-002",
    "timestamp": "2026-09-10T18:00:00.000Z",
    "measurements": {
      "current_connected_ma": 4,
      "current_disconnected_ma": 3,
      "battery_percentage": 87
    }
  }'
```

## Consideraciones de Render

El servicio está configurado en `render.yaml` con:

```text
Build: npm ci
Start: npm start
Health check: /api/v1/health
Auto deploy: commit
```

Para desplegar cambios posteriores:

1. Modificar `server.js` o la interfaz.
2. Ejecutar `node --check server.js`.
3. Probar el POST con PowerShell o `curl`.
4. Crear un commit.
5. Hacer push a `main`.
6. Esperar el despliegue automático de Render.
7. Probar nuevamente la URL pública.

URL del repositorio:

```text
https://github.com/JesusD-10/PFC2_SERVIDOR
```

URL del Dashboard:

```text
https://dashboard-operativo-integral.onrender.com/
```

Render puede suspender temporalmente servicios gratuitos cuando no reciben tráfico. El primer request después de un periodo sin uso puede tardar más de lo normal.

## Limitaciones actuales

Antes de conectar el gateway real, se deben tener presentes estas limitaciones del proyecto actual:

- La telemetría simulada todavía se genera en `server.js`.
- Existe `POST /api/v1/gateway/telemetry` y acepta lecturas `OK`, `WARNING` y `CRITICAL`.
- El Dashboard permite cambiar entre `simulator` y `gateway` desde el selector `Fuente`.
- La red configurada se guarda en memoria.
- Las lecturas del gateway se perderían si el proceso se reinicia, salvo que se agregue una base de datos.
- Las ubicaciones del técnico también se guardan temporalmente en memoria.
- Socket.IO ya existe para el Dashboard, pero el formato final de telemetría real debe normalizarse antes de emitir `telemetry_update`.

## Checklist de implementación

### Gateway

- [ ] Tiene un `gateway_id` único.
- [ ] Conoce el `node_id` configurado.
- [ ] Lee los sensores correctamente.
- [ ] Usa unidades consistentes.
- [ ] Genera timestamp ISO 8601.
- [ ] Puede conectarse a Internet.
- [ ] Puede realizar HTTPS POST.
- [ ] Utiliza `NODE-002` para esta primera prueba.
- [ ] Reintenta si Render no responde.

### Servidor

- [x] Crear `POST /api/v1/gateway/telemetry`.
- [ ] Agregar API key en una etapa posterior.
- [x] Validar `gateway_id`.
- [x] Validar `node_id`.
- [x] Calcular el estado con la diferencia de corriente.
- [x] Guardar la última lectura por nodo.
- [x] Convertir la lectura al formato `geo_nodes`.
- [x] Emitir `telemetry_update`.
- [x] Registrar alertas cuando el estado calculado sea `WARNING` o `CRITICAL`.
- [ ] Implementar timeout de comunicación.

### Dashboard

- [ ] Mostrar la lectura real recibida.
- [ ] Mostrar timestamp real.
- [ ] Mostrar el estado del nodo.
- [ ] Activar la alarma cuando exista una falla.
- [ ] Mantener separadas las coordenadas del nodo y del técnico.
- [ ] Mostrar la posición enviada desde Android.

## Resumen final

La página desplegada no debe recibir directamente conexiones desde los sensores. La conexión debe realizarse así:

```text
Gateway
  |
  | HTTPS POST con JSON
  v
https://dashboard-operativo-integral.onrender.com/api/v1/lorawan/telemetry
  |
  | Normalización en Node.js
  v
Socket.IO: telemetry_update
  |
  v
Dashboard web
```

La URL visual del Dashboard es para los usuarios:

```text
https://dashboard-operativo-integral.onrender.com/
```

La URL `/mobile` es para el técnico:

```text
https://dashboard-operativo-integral.onrender.com/mobile
```

Para un gateway HTTP que ya envía el formato interno, la URL es:

```text
https://dashboard-operativo-integral.onrender.com/api/v1/gateway/telemetry
```

Para TEKTELIC mediante Network Server LoRaWAN, la URL correcta es:

```text
https://dashboard-operativo-integral.onrender.com/api/v1/lorawan/telemetry
```

Esta ruta ya está implementada en `server.js` y traduce `payload` y `payloadMetaData`. Para la primera prueba se debe configurar `NODE-002`, enviar el JSON TEKTELIC indicado y comprobar la respuesta HTTP `202` con `source: "lorawan"`.

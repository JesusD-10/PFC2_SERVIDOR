const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { randomUUID } = require('crypto');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*'
  }
});

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const NODE_ENV = process.env.NODE_ENV || 'development';
const TELEMETRY_INTERVAL_MS = 180000;
let telemetrySource = process.env.TELEMETRY_SOURCE === 'gateway' ? 'gateway' : 'simulator';
const LIMA_DISTRICTS = [
  'Ancón', 'Ate', 'Barranco', 'Breña', 'Carabayllo', 'Chaclacayo', 'Chorrillos',
  'Cieneguilla', 'Comas', 'El Agustino', 'Independencia', 'Jesús María', 'La Molina',
  'La Victoria', 'Lince', 'Los Olivos', 'Lurigancho', 'Lurín', 'Magdalena del Mar',
  'Pueblo Libre', 'Miraflores', 'Pachacámac', 'Pucusana', 'Puente Piedra',
  'Punta Hermosa', 'Punta Negra', 'Rímac', 'San Bartolo', 'San Borja', 'San Isidro',
  'San Juan de Lurigancho', 'San Juan de Miraflores', 'San Luis', 'San Martín de Porres',
  'San Miguel', 'Santa Anita', 'Santa María del Mar', 'Santa Rosa', 'Santiago de Surco',
  'Surquillo', 'Villa El Salvador', 'Villa María del Triunfo', 'Callao'
];

const NODE_CATALOG = [
  {
    id: 'NODE-001',
    name: 'Barranco Norte',
    district: 'Barranco',
    lat: -12.1469,
    lng: -77.0205,
    status: 'OK',
    fault_zone: 'Av. Brasil - Barranco'
  },
  {
    id: 'NODE-002',
    name: 'Barranco Sur',
    district: 'Barranco',
    lat: -12.1497,
    lng: -77.0249,
    status: 'OK',
    fault_zone: 'Calle Pichincha - Barranco'
  },
  {
    id: 'NODE-003',
    name: 'Barranco Este',
    district: 'Barranco',
    lat: -12.1472,
    lng: -77.0182,
    status: 'OK',
    fault_zone: 'Malecón de Barranco'
  }
];

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

let latestTelemetry = null;
const alertHistory = [];
let latestTechnicianLocation = null;
const technicianLocations = [];
const NETWORK_STORE_PATH = process.env.NETWORK_STORE_PATH || path.join(__dirname, 'data', 'network-configurations.json');
let networkStore = { activeConfigurationId: null, networkConfig: null, configurations: [] };
if (fs.existsSync(NETWORK_STORE_PATH)) {
  networkStore = JSON.parse(fs.readFileSync(NETWORK_STORE_PATH, 'utf8'));
  if (!Array.isArray(networkStore.configurations)) throw new Error('El archivo de configuraciones no es válido.');
}
let networkConfig = networkStore.networkConfig;
const latestGatewayReadings = new Map();
const gatewayHistory = new Map();

function persistNetworkStore(nextStore) {
  fs.mkdirSync(path.dirname(NETWORK_STORE_PATH), { recursive: true });
  const temporaryPath = `${NETWORK_STORE_PATH}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(nextStore, null, 2), 'utf8');
  fs.renameSync(temporaryPath, NETWORK_STORE_PATH);
  networkStore = nextStore;
}

// Proyecta 3 m desde la central sobre una esfera, repartiendo los nodos por azimut.
function testNodePosition(center, index, count) {
  const radians = Math.PI / 180;
  const latitude = Number(center.latitude) * radians;
  const longitude = Number(center.longitude) * radians;
  const bearing = 2 * Math.PI * index / count;
  const arc = 3 / 6371000;
  const north = Math.sin(arc) * Math.cos(bearing);
  const east = Math.sin(arc) * Math.sin(bearing);
  const horizontal = Math.cos(arc) * Math.cos(latitude) - north * Math.sin(latitude);
  const vertical = Math.cos(arc) * Math.sin(latitude) + north * Math.cos(latitude);
  return {
    latitude: Math.atan2(vertical, Math.hypot(horizontal, east)) / radians,
    longitude: ((longitude + Math.atan2(east, horizontal)) / radians + 540) % 360 - 180
  };
}

function normalizeNetwork(candidate) {
  const nodes = candidate?.nodes;
  const testScale = candidate?.scale === 'test-3m';
  const validNode = (node) => node && typeof node.district === 'string' && node.district.trim()
    && node.latitude !== '' && node.latitude != null && node.longitude !== '' && node.longitude != null
    && Number.isFinite(Number(node.latitude)) && Math.abs(Number(node.latitude)) <= 90
    && Number.isFinite(Number(node.longitude)) && Math.abs(Number(node.longitude)) <= 180;
  if (!validNode(candidate?.substation) || !Array.isArray(nodes) || nodes.length < 1 || nodes.length > 99
      || !nodes.every(node => testScale ? node && typeof node === 'object' && !Array.isArray(node) : validNode(node))) {
    throw new Error('Configure entre 2 y 100 nodos con distrito y coordenadas válidas.');
  }
  const normalizeNode = (node, index) => ({
    name: String(node.name || (index === 0 ? 'Subestación principal' : `Nodo ${index + 1}`)),
    district: node.district.trim(), address: String(node.address || ''),
    latitude: Number(node.latitude), longitude: Number(node.longitude),
    id: index + 1, nodeId: `NODE-${String(index + 1).padStart(3, '0')}`
  });
  const substation = normalizeNode(candidate.substation, 0);
  return {
    scale: testScale ? 'test-3m' : 'standard',
    substation,
    nodes: nodes.map((node, index) => normalizeNode(testScale ? {
      name: node.name,
      district: substation.district,
      address: 'A 3 m de la central (prueba)',
      ...testNodePosition(substation, index, nodes.length)
    } : node, index + 1))
  };
}

function activateNetwork(config) {
  networkConfig = config;
  nodeStates = null;
  activeFault = null;
  latestTelemetry = null;
  latestGatewayReadings.clear();
  gatewayHistory.clear();
  alertHistory.length = 0;
  latestTechnicianLocation = null;
  technicianLocations.length = 0;
  io.emit('network_configured', { configured: true, networkConfig, activeConfigurationId: networkStore.activeConfigurationId });
  latestTelemetry = telemetrySource === 'gateway' ? buildGatewayTelemetry() : generateTelemetryData();
  io.emit('telemetry_update', latestTelemetry);
}

// Estado persistente entre ciclos: evita que todos los valores se regeneren desde cero cada 10s.
let nodeStates = null;
let activeFault = null;

const FAULT_DURATION_TICKS = 4;
// Corriente de falla (mA) que equivale al índice máximo (5).
const configuredMaxCurrent = Number(process.env.FAULT_CURRENT_MAX_MA);
const FAULT_CURRENT_MAX_MA = configuredMaxCurrent > 0 ? configuredMaxCurrent : 1000;
const HISTORY_LIMIT = 30;

function randomBetween(min, max) {
  return Math.random() * (max - min) + min;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function formatTimestamp(date = new Date()) {
  return new Date(date).toISOString();
}

// Índice de falla 0-5, proporcional a la corriente de falla. null = sin dato.
function faultIndex(currentMa) {
  if (currentMa == null) return null;
  return Number(clamp((currentMa / FAULT_CURRENT_MAX_MA) * 5, 0, 5).toFixed(2));
}

function statusFromIndex(index) {
  if (index == null) return 'NO_DATA';
  if (index >= 4.5) return 'CRITICAL';
  if (index >= 3) return 'WARNING';
  return 'OK';
}

function addHistory(history, timestamp, currentMa) {
  return [...(history || []), { timestamp, fault_current_ma: currentMa, fault_index: faultIndex(currentMa) }].slice(-HISTORY_LIMIT);
}

function initNodeStates() {
  const configuredNodes = networkConfig ? [networkConfig.substation, ...networkConfig.nodes] : [];

  return configuredNodes.map((node, index) => ({
    ...node,
    id: node.nodeId || node.id || `NODE-${String(index + 1).padStart(3, '0')}`,
    name: node.name || (index === 0 ? 'Subestación principal' : `Nodo ${String(index + 1).padStart(3, '0')}`),
    district: node.district || 'Sin distrito',
    lat: Number(node.latitude ?? node.lat),
    lng: Number(node.longitude ?? node.lng),
    fault_zone: node.address || node.fault_zone || 'Ubicación configurada',
    status: 'OK',
    fault_current_ma: 0,
    fault_index: 0,
    battery_percentage: Math.round(randomBetween(85, 100)),
    fault_history: [],
    life_status: 'Operativo',
    exact_location: `${node.address || node.fault_zone || 'Ubicación configurada'} · sin anomalía detectada`
  }));
}

function getConfiguredNodes() {
  return networkConfig ? [networkConfig.substation, ...networkConfig.nodes] : [];
}

function getConfiguredNodeIds() {
  return getConfiguredNodes().map((node, index) => node.nodeId || `NODE-${String(index + 1).padStart(3, '0')}`);
}

function buildGatewayTelemetry() {
  const configuredNodes = getConfiguredNodes();
  const nodeList = configuredNodes.map((node, index) => {
    const id = node.nodeId || `NODE-${String(index + 1).padStart(3, '0')}`;
    const reading = latestGatewayReadings.get(id);
    const measurements = reading?.measurements || {};
    const status = reading?.status || 'NO_DATA';
    return {
      id,
      name: node.name || `Nodo ${String(index + 1).padStart(3, '0')}`,
      district: node.district || 'Sin distrito',
      lat: Number(node.latitude ?? node.lat),
      lng: Number(node.longitude ?? node.lng),
      status,
      fault_current_ma: measurements.fault_current_ma ?? null,
      fault_index: faultIndex(measurements.fault_current_ma),
      battery_percentage: measurements.battery_percentage ?? null,
      fault_history: gatewayHistory.get(id) || [],
      life_status: status === 'CRITICAL' ? 'Crítico' : status === 'WARNING' ? 'Degradado' : status === 'OK' ? 'Operativo' : 'Sin datos',
      exact_location: node.address || node.fault_zone || 'Ubicación configurada',
      gateway_id: reading?.gateway_id || null,
      reading_timestamp: reading?.timestamp || null
    };
  });
  const activeNodes = nodeList.filter((node) => ['WARNING', 'CRITICAL'].includes(node.status));
  const faultNode = activeNodes[0] || nodeList[0];
  const hasReadings = nodeList.some((node) => node.gateway_id);
  const riskLevel = activeNodes.some((node) => node.status === 'CRITICAL') ? 'ALTO' : activeNodes.length ? 'MEDIO' : 'BAJO';

  return {
    timestamp: faultNode?.reading_timestamp || formatTimestamp(),
    environment: NODE_ENV,
    telemetry_source: 'gateway',
    system_status: !hasReadings ? 'WAITING_GATEWAY' : activeNodes.some((node) => node.status === 'CRITICAL') ? 'CRITICAL' : activeNodes.length ? 'WARNING' : 'NORMAL',
    metrics: {
      active_alerts_count: activeNodes.length,
      risk_level: riskLevel
    },
    fault_current_max_ma: FAULT_CURRENT_MAX_MA,
    geo_nodes: nodeList,
    telemetry_stream: { cpu_usage: 0, network_traffic_mbps: 0, error_rate: 0 },
    predictive_model: { status: hasReadings ? 'gateway-data' : 'waiting', horizon_minutes: 0, anomaly_probability: 0, recommended_action: hasReadings ? 'Análisis basado en lecturas del gateway' : 'Esperando lecturas del gateway' },
    fault_context: faultNode ? { node_id: faultNode.id, node_name: faultNode.name, district: faultNode.district, fault_current_ma: faultNode.fault_current_ma, exact_location: faultNode.exact_location } : {}
  };
}

function pickNextFaultNode(previousNodeId) {
  const candidates = (nodeStates || []).filter((node) => node.id !== previousNodeId);
  const pool = candidates.length ? candidates : (nodeStates || []);
  return pool[Math.floor(Math.random() * pool.length)];
}

function simulateNodeState() {
  if (!networkConfig || !networkConfig.nodes.length) return [];

  if (!nodeStates) {
    nodeStates = initNodeStates();
  }

  if (!activeFault || activeFault.ticksRemaining <= 0) {
    const faultNodeCatalog = pickNextFaultNode(activeFault?.nodeId || null);
    activeFault = {
      nodeId: faultNodeCatalog.id,
      severity: Math.random() < 0.45 ? 'CRITICAL' : 'WARNING',
      ticksRemaining: FAULT_DURATION_TICKS,
      isNew: true
    };
  } else {
    activeFault = { ...activeFault, isNew: false, ticksRemaining: activeFault.ticksRemaining - 1 };
  }

  const timestamp = formatTimestamp();
  nodeStates = nodeStates.map((node) => {
    const inFault = node.id === activeFault.nodeId;
    const critical = activeFault.severity === 'CRITICAL';
    const ratio = inFault ? (critical ? randomBetween(0.92, 1) : randomBetween(0.62, 0.86)) : 0;
    const current = Number((FAULT_CURRENT_MAX_MA * ratio).toFixed(1));

    return {
      ...node,
      status: inFault ? activeFault.severity : 'OK',
      fault_current_ma: current,
      fault_index: faultIndex(current),
      battery_percentage: Math.max(5, Math.round(node.battery_percentage - randomBetween(0, 0.7))),
      fault_history: addHistory(node.fault_history, timestamp, current),
      life_status: !inFault ? 'Operativo' : critical ? 'Crítico' : 'Degradado',
      exact_location: `${node.fault_zone} · ${inFault ? 'falla detectada' : 'sin anomalía detectada'}`
    };
  });

  return nodeStates;
}

function generateTelemetryData() {
  const nodeList = simulateNodeState();
  if (!nodeList.length) {
    const emptyTelemetry = {
      timestamp: formatTimestamp(),
      environment: NODE_ENV,
      system_status: 'NOT_CONFIGURED',
      metrics: { active_alerts_count: 0, risk_level: 'BAJO' },
      geo_nodes: [],
      telemetry_stream: { cpu_usage: 0, network_traffic_mbps: 0, error_rate: 0 },
      predictive_model: { status: 'disabled', horizon_minutes: 0, anomaly_probability: 0, recommended_action: 'Configure la red eléctrica para iniciar el monitoreo' },
      fault_context: {}
    };
    latestTelemetry = emptyTelemetry;
    return emptyTelemetry;
  }

  const activeNode = [...nodeList].sort((a, b) => b.fault_current_ma - a.fault_current_ma)[0];
  const criticalNodes = nodeList.filter((node) => node.status !== 'OK');
  const riskLevel = criticalNodes.length > 0 ? (activeNode.status === 'CRITICAL' ? 'ALTO' : 'MEDIO') : 'BAJO';
  const activeAlertsCount = criticalNodes.length > 0 ? criticalNodes.length : 0;

  const faultNode = criticalNodes[0] || activeNode;

  const telemetry = {
    timestamp: formatTimestamp(),
    environment: NODE_ENV,
    system_status: criticalNodes.length > 0 ? (activeNode.status === 'CRITICAL' ? 'CRITICAL' : 'WARNING') : 'NORMAL',
    metrics: {
      active_alerts_count: activeAlertsCount,
      risk_level: riskLevel
    },
    fault_current_max_ma: FAULT_CURRENT_MAX_MA,
    geo_nodes: nodeList,
    telemetry_stream: {
      cpu_usage: Number((45 + randomBetween(10, 48)).toFixed(1)),
      network_traffic_mbps: Math.floor(randomBetween(140, 780)),
      error_rate: Number((0.01 + randomBetween(0.01, 0.08)).toFixed(4))
    },
    predictive_model: {
      status: 'training-ready',
      horizon_minutes: 15,
      anomaly_probability: Number((0.08 + randomBetween(0.05, 0.42)).toFixed(2)),
      recommended_action: riskLevel === 'ALTO' ? 'Revisar los nodos con corriente de falla' : 'Mantener observación del patrón actual'
    },
    fault_context: {
      node_id: faultNode.id,
      node_name: faultNode.name,
      district: faultNode.district,
      fault_current_ma: faultNode.fault_current_ma,
      exact_location: faultNode.exact_location
    }
  };

  latestTelemetry = telemetry;

  // Solo se registra una alerta nueva cuando comienza una falla, no en cada ciclo mientras persiste.
  if (criticalNodes.length > 0 && activeFault?.isNew) {
    const alert = {
      id: `ALERT-${Date.now()}`,
      timestamp: telemetry.timestamp,
      level: faultNode.status,
      message: `Falla detectada en ${faultNode.name} (${faultNode.district}) · Corriente de falla: ${faultNode.fault_current_ma} mA`,
      nodeName: faultNode.name,
      nodeId: faultNode.id,
      fault_current_ma: faultNode.fault_current_ma,
      battery_percentage: faultNode.battery_percentage,
      exact_location: faultNode.exact_location,
      risk_level: riskLevel
    };

    alertHistory.push(alert);
    if (alertHistory.length > 50) alertHistory.shift();
  }

  return telemetry;
}

app.get('/api/v1/health', (_req, res) => {
  res.json({
    status: 'ok',
    environment: NODE_ENV,
    timestamp: formatTimestamp(),
    uptime_seconds: Math.floor(process.uptime()),
    service: 'dashboard-operativo-integral'
  });
});

app.get('/api/v1/network', (_req, res) => {
  res.json({ configured: Boolean(networkConfig), networkConfig, activeConfigurationId: networkStore.activeConfigurationId });
});

app.get('/api/v1/network/configurations', (_req, res) => {
  res.json({ activeConfigurationId: networkStore.activeConfigurationId, configurations: networkStore.configurations.map(({ id, name, createdAt, networkConfig: config }) => ({ id, name, createdAt, nodeCount: config.nodes.length + 1 })) });
});

app.post('/api/v1/network/configurations', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 80) return res.status(400).json({ error: 'Ingrese un nombre de configuración de hasta 80 caracteres.' });
  if (networkStore.configurations.some((item) => item.name.toLocaleLowerCase('es') === name.toLocaleLowerCase('es'))) {
    return res.status(409).json({ error: 'Ya existe una configuración con ese nombre. Elija otro nombre para guardar una nueva.' });
  }
  let config;
  try { config = normalizeNetwork(req.body.networkConfig); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  const saved = { id: randomUUID(), name, createdAt: formatTimestamp(), networkConfig: config };
  try {
    persistNetworkStore({ ...networkStore, activeConfigurationId: saved.id, networkConfig: config, configurations: [...networkStore.configurations, saved] });
  } catch (error) {
    console.error('No se pudo guardar la configuración:', error.message);
    return res.status(500).json({ error: 'No se pudo guardar la configuración en el servidor. Intente nuevamente.' });
  }
  activateNetwork(config);
  return res.status(201).json({ configured: true, networkConfig, activeConfigurationId: saved.id, configuration: saved });
});

app.post('/api/v1/network/configurations/:id/load', (req, res) => {
  const saved = networkStore.configurations.find((item) => item.id === req.params.id);
  if (!saved) return res.status(404).json({ error: 'La configuración seleccionada ya no está disponible.' });
  try { persistNetworkStore({ ...networkStore, activeConfigurationId: saved.id, networkConfig: saved.networkConfig }); }
  catch (error) { return res.status(500).json({ error: 'No se pudo activar la configuración en el servidor.' }); }
  activateNetwork(saved.networkConfig);
  return res.json({ configured: true, networkConfig, activeConfigurationId: saved.id, name: saved.name });
});

app.get('/api/v1/telemetry-mode', (_req, res) => {
  res.json({ source: telemetrySource, gateway_readings: latestGatewayReadings.size });
});

app.post('/api/v1/telemetry-mode', (req, res) => {
  const source = String(req.body?.source || '').toLowerCase();
  if (!['simulator', 'gateway'].includes(source)) {
    return res.status(400).json({ error: 'La fuente debe ser simulator o gateway.' });
  }

  telemetrySource = source;
  latestTelemetry = source === 'gateway' ? buildGatewayTelemetry() : null;
  if (source === 'simulator') {
    nodeStates = null;
    activeFault = null;
  }
  io.emit('telemetry_mode', { source: telemetrySource, gateway_readings: latestGatewayReadings.size });
  if (latestTelemetry) io.emit('telemetry_update', latestTelemetry);
  return res.json({ source: telemetrySource, gateway_readings: latestGatewayReadings.size });
});

// Ausente o null = sin dato; cualquier otro valor debe ser un número dentro del rango.
function readMeasurement(value, field, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
    const error = new Error(`${field} debe ser un número ${max === Infinity ? 'mayor o igual a 0' : `entre 0 y ${max}`}.`);
    error.statusCode = 400;
    throw error;
  }
  return value;
}

// Compatibilidad con convertidores que aún envían fault_current_a en amperios.
function ampsToMa(value) {
  return typeof value === 'number' ? Number((value * 1000).toFixed(3)) : value;
}

function processGatewayReading(payload) {
  const nodeId = String(payload.node_id || '');
  const gatewayId = String(payload.gateway_id || '');
  const measurements = {
    fault_current_ma: readMeasurement(payload.measurements?.fault_current_ma ?? ampsToMa(payload.measurements?.fault_current_a), 'fault_current_ma', Infinity),
    battery_percentage: readMeasurement(payload.measurements?.battery_percentage, 'battery_percentage', 100)
  };
  const status = String(payload.status || statusFromIndex(faultIndex(measurements.fault_current_ma))).toUpperCase();

  if (!gatewayId || !getConfiguredNodeIds().includes(nodeId)) {
    const error = new Error('El gateway y el nodo deben estar registrados en la red.');
    error.statusCode = 400;
    throw error;
  }
  // Sin estado ni corriente la lectura se guarda, pero el nodo queda sin dato.
  if (payload.status && !['OK', 'WARNING', 'CRITICAL'].includes(status)) {
    const error = new Error('El estado debe ser OK, WARNING o CRITICAL.');
    error.statusCode = 400;
    throw error;
  }

  const reading = {
    gateway_id: gatewayId,
    node_id: nodeId,
    timestamp: payload.timestamp ? new Date(payload.timestamp).toISOString() : formatTimestamp(),
    status,
    measurements,
    fault_index: faultIndex(measurements.fault_current_ma),
    alarm: payload.alarm || null
  };

  const previousReading = latestGatewayReadings.get(nodeId);
  latestGatewayReadings.set(nodeId, reading);
  gatewayHistory.set(nodeId, addHistory(gatewayHistory.get(nodeId), reading.timestamp, measurements.fault_current_ma));
  if (['WARNING', 'CRITICAL'].includes(status) && previousReading?.status !== status) {
    const node = getConfiguredNodes().find((item, index) => (item.nodeId || `NODE-${String(index + 1).padStart(3, '0')}`) === nodeId);
    alertHistory.push({
      id: `ALERT-${Date.now()}`,
      timestamp: reading.timestamp,
      level: status,
      message: reading.alarm?.message || `Falla reportada por ${gatewayId} en ${node?.name || nodeId}`,
      nodeName: node?.name || nodeId,
      nodeId,
      fault_current_ma: measurements.fault_current_ma,
      battery_percentage: measurements.battery_percentage,
      exact_location: node?.address || 'Ubicación configurada',
      risk_level: status === 'CRITICAL' ? 'ALTO' : 'MEDIO'
    });
    if (alertHistory.length > 50) alertHistory.shift();
  }
  if (telemetrySource === 'gateway') {
    latestTelemetry = buildGatewayTelemetry();
    io.emit('telemetry_update', latestTelemetry);
  }

  return reading;
}

app.post('/api/v1/gateway/telemetry', (req, res) => {
  try {
    const reading = processGatewayReading(req.body || {});
    return res.status(202).json({ ok: true, source: telemetrySource, reading });
  } catch (error) {
    return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
  }
});

app.post('/api/v1/lorawan/telemetry', (req, res) => {
  try {
    // Los convertidores Custom v2 de TEKTELIC devuelven los campos dentro de "data".
    const rawPayload = req.body?.payload;
    const payload = rawPayload?.data && !rawPayload.node_id ? rawPayload.data : rawPayload;
    const metadata = req.body?.payloadMetaData;
    if (!payload || !payload.gateway_id || !payload.node_id) {
      return res.status(400).json({ ok: false, error: 'payload invalido: gateway_id y node_id son obligatorios.' });
    }

    const rx = metadata?.gatewayMetaDataList?.[0]?.rxInfo || {};
    const reading = processGatewayReading({
      gateway_id: payload.gateway_id,
      node_id: payload.node_id,
      timestamp: payload.timestamp,
      status: payload.status,
      measurements: {
        fault_current_ma: payload.fault_current_ma,
        fault_current_a: payload.fault_current_a,
        battery_percentage: payload.battery_percentage
      },
      alarm: payload.alarm || null,
      lora: {
        rssi: rx.rssi,
        snr: rx.loRaSNR,
        spreading_factor: rx.dataRate?.spreadFactor,
        frequency_hz: rx.frequency,
        fcount: metadata?.fcount
      }
    });

    reading.lora = {
      rssi: rx.rssi,
      snr: rx.loRaSNR,
      spreading_factor: rx.dataRate?.spreadFactor,
      frequency_hz: rx.frequency,
      fcount: metadata?.fcount
    };

    return res.status(202).json({ ok: true, source: 'lorawan', reading });
  } catch (error) {
    return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
  }
});

app.post('/api/v1/network', (req, res) => {
  let config;
  try { config = normalizeNetwork(req.body?.networkConfig || req.body); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  try { persistNetworkStore({ ...networkStore, activeConfigurationId: null, networkConfig: config }); }
  catch (error) { return res.status(500).json({ error: 'No se pudo guardar la red en el servidor.' }); }
  activateNetwork(config);
  return res.status(201).json({ configured: true, networkConfig });
});

app.get('/api/v1/metrics', (_req, res) => {
  const payload = latestTelemetry || (telemetrySource === 'gateway' ? buildGatewayTelemetry() : generateTelemetryData());
  res.json(payload);
});

app.get('/api/v1/alerts/history', (_req, res) => {
  res.json(alertHistory);
});

app.get('/api/v1/location/latest', (_req, res) => {
  res.json(latestTechnicianLocation || { location: null });
});

app.post('/api/v1/location', (req, res) => {
  const payload = req.body || {};
  const latitude = Number(payload.latitude);
  const longitude = Number(payload.longitude);
  const accuracy = Number(payload.accuracy);
  const configuredNodeIds = networkConfig ? [networkConfig.substation, ...networkConfig.nodes].map((node, index) => node.nodeId || `NODE-${String(index + 1).padStart(3, '0')}`) : [];

  if (!payload.device_id || !payload.node_id || !payload.inspection_id || (configuredNodeIds.length > 0 && !configuredNodeIds.includes(String(payload.node_id))) || !Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracy) || accuracy < 0 || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return res.status(400).json({ error: 'La ubicación requiere dispositivo, nodo, inspección, coordenadas y precisión válidas.' });
  }

  const location = {
    id: `LOC-${Date.now()}`,
    device_id: String(payload.device_id),
    node_id: String(payload.node_id),
    inspection_id: String(payload.inspection_id),
    latitude,
    longitude,
    accuracy,
    source: payload.source === 'manual' ? 'manual' : 'gps',
    timestamp: payload.timestamp ? new Date(payload.timestamp).toISOString() : formatTimestamp()
  };

  latestTechnicianLocation = location;
  technicianLocations.push(location);
  if (technicianLocations.length > 100) technicianLocations.shift();
  io.emit('technician_location', location);

  return res.status(201).json({ ok: true, location });
});

app.post('/api/v1/ai/analyze', (req, res) => {
  const eventData = req.body?.eventData || req.body || {};
  const nodeName = eventData.nodeName || eventData.name || 'Nodo operativo';
  const faultCurrent = eventData.fault_current_ma;
  const exactLocation = eventData.exactLocation || eventData.exact_location || 'zona de servicio principal';

  const aiResponse = {
    summary: `Falla detectada en ${nodeName}. Corriente de falla: ${faultCurrent == null ? 'sin dato' : `${faultCurrent} mA`}. Ubicación: ${exactLocation}.`,
    probableCause: 'Se registró corriente de falla en el nodo afectado.',
    recommendation: 'Valide la integridad física de la línea, revise registros de infraestructura y prepare una respuesta inmediata antes de que la falla escale.',
    generatedAt: formatTimestamp()
  };

  res.json(aiResponse);
});

app.get('/mobile', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'mobile.html'));
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

io.on('connection', (socket) => {
  console.log('Cliente conectado al dashboard');

  if (latestTelemetry) {
    socket.emit('telemetry_update', latestTelemetry);
  } else {
    const initialData = telemetrySource === 'gateway' ? buildGatewayTelemetry() : generateTelemetryData();
    socket.emit('telemetry_update', initialData);
  }

  if (latestTechnicianLocation) {
    socket.emit('technician_location', latestTechnicianLocation);
  }

  const interval = setInterval(() => {
    if (telemetrySource === 'simulator') {
      const data = generateTelemetryData();
      socket.emit('telemetry_update', data);
    }
  }, TELEMETRY_INTERVAL_MS);

  socket.on('disconnect', () => {
    clearInterval(interval);
    console.log('Cliente desconectado del dashboard');
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Servidor ejecutándose en http://${HOST}:${PORT} [${NODE_ENV}]`);
});

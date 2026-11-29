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
const TELEMETRY_INTERVAL_MS = 5000;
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
const switchStates = new Map();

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
  switchStates.clear();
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

const FAULT_DURATION_TICKS = 12;
const HISTORY_LIMIT = 60;
// Sin lecturas durante este tiempo, el dashboard marca el nodo "sin señal".
const STALE_AFTER_MS = 60000;

function positiveEnv(name, fallback) {
  const value = Number(process.env[name]);
  return value > 0 ? value : fallback;
}

// Umbrales de la diferencia de corriente (mA) entre neutro conectado y desconectado.
const FAULT_MIN_MA = positiveEnv('FAULT_MIN_MA', 5);
// Tiempo máximo que se conserva una comparación sin nuevos cambios del neutro.
const SWITCH_MAX_MS = positiveEnv('SWITCH_MAX_MS', 180000);
const FAULT_CRITICAL_MA = positiveEnv('FAULT_CRITICAL_MA', 50);
const FAULT_CURRENT_MAX_MA = positiveEnv('FAULT_CURRENT_MAX_MA', 100);
if (!(FAULT_MIN_MA < FAULT_CRITICAL_MA && FAULT_CRITICAL_MA <= FAULT_CURRENT_MAX_MA)) {
  throw new Error('Los umbrales deben cumplir FAULT_MIN_MA < FAULT_CRITICAL_MA <= FAULT_CURRENT_MAX_MA.');
}

function randomBetween(min, max) {
  return Math.random() * (max - min) + min;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function formatTimestamp(date = new Date()) {
  return new Date(date).toISOString();
}

// Índice 0-5 en escala logarítmica: 0 hasta FAULT_MIN_MA y 5 en FAULT_CURRENT_MAX_MA.
function faultIndex(deltaMa) {
  if (deltaMa == null) return null;
  if (deltaMa <= FAULT_MIN_MA) return 0;
  const ratio = Math.log(deltaMa / FAULT_MIN_MA) / Math.log(FAULT_CURRENT_MAX_MA / FAULT_MIN_MA);
  return Number(clamp(5 * ratio, 0, 5).toFixed(2));
}

function statusFromDelta(deltaMa) {
  if (deltaMa >= FAULT_CRITICAL_MA) return 'CRITICAL';
  if (deltaMa > FAULT_MIN_MA) return 'WARNING';
  return 'OK';
}

const round1 = (value) => Number(value.toFixed(1));

// Par conectado/desconectado medido por el nodo. Si la corriente con el neutro
// desconectado es claramente mayor, la medición no es coherente y no se concluye.
function evaluatePair(connectedMa, disconnectedMa) {
  const delta = round1(connectedMa - disconnectedMa);
  const base = { method: 'pair', connected_ma: connectedMa, disconnected_ma: disconnectedMa };
  if (delta < -FAULT_MIN_MA) return { ...base, delta_ma: null, status: 'INDETERMINATE' };
  const bounded = Math.max(0, delta);
  return { ...base, delta_ma: bounded, status: statusFromDelta(bounded) };
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// Lecturas sueltas: cada cambio claro de nivel se interpreta como conexión o desconexión del
// neutro. Diferencia = nivel alto - nivel bajo, con la mediana de las últimas 5 lecturas de cada uno.
function evaluateSwitching(previous, ma, now) {
  const result = (state, connected, disconnected, provisional = false) => {
    const delta = round1(connected - disconnected);
    return {
      state,
      evaluation: { method: 'switching', connected_ma: connected, disconnected_ma: disconnected, delta_ma: delta, status: statusFromDelta(delta), provisional }
    };
  };
  let state = previous;
  if (!state || now - state.last > SWITCH_MAX_MS) {
    state = { reference: null, values: [ma], since: now, last: now };
  } else {
    const level = median(state.values);
    const changed = Math.abs(ma - level) > Math.max(FAULT_MIN_MA, level * 0.5);
    state = changed
      ? { reference: level, values: [ma], since: now, last: now }
      : { ...state, values: [...state.values, ma].slice(-5), last: now };
  }

  const level = median(state.values);
  const longPhase = now - state.since >= SWITCH_MAX_MS;
  // Sin un cambio del neutro con el cual comparar, se toma 0 mA como nivel desconectado
  // (diferencia provisional), para no ocultar lecturas ni una falla ya presente.
  if (state.reference === null || (longPhase && level < state.reference)) {
    return result({ ...state, reference: null }, round1(level), 0, true);
  }
  return result(state, Math.max(level, state.reference), Math.min(level, state.reference));
}

// Si el mensaje indica si el neutro está conectado, no hace falta deducirlo.
function evaluateTagged(previous, connected, ma, now) {
  const state = { ...(previous?.tagged ? previous : {}), tagged: true };
  const key = connected ? 'on' : 'off';
  const recent = state[key] && now - state[key].t <= SWITCH_MAX_MS ? state[key].values : [];
  state[key] = { t: now, values: [...recent, ma].slice(-5) };
  const usable = (phase) => phase && now - phase.t <= SWITCH_MAX_MS;
  const evaluation = usable(state.on) && usable(state.off)
    ? evaluatePair(median(state.on.values), median(state.off.values))
    : { method: 'tagged', connected_ma: null, disconnected_ma: null, delta_ma: null, status: 'INDETERMINATE' };
  return { state, evaluation: { ...evaluation, method: 'tagged' } };
}

function addHistory(history, timestamp, evaluation) {
  return [...(history || []), {
    timestamp,
    fault_current_ma: evaluation.delta_ma,
    fault_index: faultIndex(evaluation.delta_ma),
    connected_ma: evaluation.connected_ma,
    disconnected_ma: evaluation.disconnected_ma,
    sample_ma: evaluation.sample_ma ?? null,
    provisional: Boolean(evaluation.provisional),
    status: evaluation.status
  }].slice(-HISTORY_LIMIT);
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
    connected_ma: 0,
    disconnected_ma: 0,
    method: 'pair',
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
      fault_current_ma: reading?.evaluation.delta_ma ?? null,
      fault_index: faultIndex(reading?.evaluation.delta_ma),
      connected_ma: reading?.evaluation.connected_ma ?? null,
      disconnected_ma: reading?.evaluation.disconnected_ma ?? null,
      method: reading?.evaluation.method ?? null,
      sample_ma: reading?.evaluation.sample_ma ?? null,
      provisional: Boolean(reading?.evaluation.provisional),
      battery_percentage: measurements.battery_percentage ?? null,
      fault_history: gatewayHistory.get(id) || [],
      life_status: status === 'CRITICAL' ? 'Crítico' : status === 'WARNING' ? 'Degradado' : status === 'OK' ? 'Operativo' : status === 'INDETERMINATE' ? 'Indeterminado' : 'Sin datos',
      exact_location: node.address || node.fault_zone || 'Ubicación configurada',
      gateway_id: reading?.gateway_id || null,
      reading_timestamp: reading?.timestamp || null,
      received_at: reading?.received_at || null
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
    system_status: !hasReadings ? 'WAITING_GATEWAY' : activeNodes.some((node) => node.status === 'CRITICAL') ? 'CRITICAL' : activeNodes.length ? 'WARNING' : nodeList.some((node) => node.status === 'OK') ? 'NORMAL' : 'INDETERMINATE',
    metrics: {
      active_alerts_count: activeNodes.length,
      risk_level: riskLevel
    },
    fault_thresholds: { min_ma: FAULT_MIN_MA, critical_ma: FAULT_CRITICAL_MA, max_ma: FAULT_CURRENT_MAX_MA },
    stale_after_ms: STALE_AFTER_MS,
    server_time: formatTimestamp(),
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
    const delta = inFault ? (critical ? randomBetween(FAULT_CRITICAL_MA, FAULT_CRITICAL_MA * 2.5) : randomBetween(FAULT_MIN_MA * 3, FAULT_CRITICAL_MA * 0.9)) : randomBetween(0, FAULT_MIN_MA * 0.8);
    const disconnected = round1(randomBetween(0.5, 2));
    const evaluation = evaluatePair(round1(disconnected + delta), disconnected);

    return {
      ...node,
      status: evaluation.status,
      fault_current_ma: evaluation.delta_ma,
      fault_index: faultIndex(evaluation.delta_ma),
      connected_ma: evaluation.connected_ma,
      disconnected_ma: evaluation.disconnected_ma,
      received_at: timestamp,
      battery_percentage: Math.max(5, node.battery_percentage - (Math.random() < 0.01 ? 1 : 0)),
      fault_history: addHistory(node.fault_history, timestamp, evaluation),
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
    fault_thresholds: { min_ma: FAULT_MIN_MA, critical_ma: FAULT_CRITICAL_MA, max_ma: FAULT_CURRENT_MAX_MA },
    stale_after_ms: STALE_AFTER_MS,
    server_time: formatTimestamp(),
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
      simulated: true,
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
  res.json({ source: telemetrySource, gateway_readings: latestGatewayReadings.size, last_attempt: lastGatewayAttempt });
});

app.post('/api/v1/telemetry-mode', (req, res) => {
  const source = String(req.body?.source || '').toLowerCase();
  if (!['simulator', 'gateway'].includes(source)) {
    return res.status(400).json({ error: 'La fuente debe ser simulator o gateway.' });
  }

  telemetrySource = source;
  // Las alertas simuladas no deben mezclarse con las mediciones reales.
  const realAlerts = alertHistory.filter((alert) => !alert.simulated);
  alertHistory.splice(0, alertHistory.length, ...realAlerts);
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
  const raw = payload.measurements || {};
  const measurements = {
    current_connected_ma: readMeasurement(raw.current_connected_ma, 'current_connected_ma', Infinity),
    current_disconnected_ma: readMeasurement(raw.current_disconnected_ma, 'current_disconnected_ma', Infinity),
    fault_current_ma: readMeasurement(raw.fault_current_ma ?? ampsToMa(raw.fault_current_a), 'fault_current_ma', Infinity),
    battery_percentage: readMeasurement(raw.battery_percentage, 'battery_percentage', 100)
  };
  const hasConnected = measurements.current_connected_ma !== null;
  const hasDisconnected = measurements.current_disconnected_ma !== null;

  if (!gatewayId || !getConfiguredNodeIds().includes(nodeId)) {
    const error = new Error('El gateway y el nodo deben estar registrados en la red.');
    error.statusCode = 400;
    throw error;
  }
  if (hasConnected !== hasDisconnected) {
    const error = new Error('current_connected_ma y current_disconnected_ma deben enviarse juntos.');
    error.statusCode = 400;
    throw error;
  }

  const now = Date.now();
  const timestamp = payload.timestamp ? new Date(payload.timestamp).toISOString() : formatTimestamp(now);
  let evaluation = { method: null, connected_ma: null, disconnected_ma: null, delta_ma: null, status: 'NO_DATA' };
  if (hasConnected) {
    evaluation = evaluatePair(measurements.current_connected_ma, measurements.current_disconnected_ma);
  } else if (measurements.fault_current_ma !== null) {
    const previous = switchStates.get(nodeId);
    const outcome = typeof raw.neutral_connected === 'boolean'
      ? evaluateTagged(previous, raw.neutral_connected, measurements.fault_current_ma, now)
      : evaluateSwitching(previous?.tagged ? null : previous, measurements.fault_current_ma, now);
    switchStates.set(nodeId, outcome.state);
    evaluation = { ...outcome.evaluation, sample_ma: measurements.fault_current_ma };
  }
  // El estado lo decide siempre el servidor; se ignora el que envíe el gateway.
  const status = evaluation.status;
  const reading = {
    gateway_id: gatewayId,
    node_id: nodeId,
    timestamp,
    received_at: formatTimestamp(now),
    status,
    measurements,
    evaluation,
    fault_index: faultIndex(evaluation.delta_ma)
  };

  const previousReading = latestGatewayReadings.get(nodeId);
  latestGatewayReadings.set(nodeId, reading);
  gatewayHistory.set(nodeId, addHistory(gatewayHistory.get(nodeId), reading.timestamp, evaluation));
  const severity = { WARNING: 1, CRITICAL: 2 };
  if ((severity[status] || 0) > (severity[previousReading?.status] || 0)) {
    const node = getConfiguredNodes().find((item, index) => (item.nodeId || `NODE-${String(index + 1).padStart(3, '0')}`) === nodeId);
    alertHistory.push({
      id: `ALERT-${Date.now()}`,
      timestamp: reading.timestamp,
      level: status,
      message: `Falla detectada en ${node?.name || nodeId} · Corriente de falla: ${evaluation.delta_ma} mA`,
      nodeName: node?.name || nodeId,
      nodeId,
      fault_current_ma: evaluation.delta_ma,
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

// Último intento recibido, aceptado o rechazado, para diagnosticar el enlace.
let lastGatewayAttempt = null;
app.use(['/api/v1/gateway/telemetry', '/api/v1/lorawan/telemetry'], (req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    lastGatewayAttempt = { at: formatTimestamp(), route: req.originalUrl, http_status: res.statusCode, error: body?.error || null };
    return json(body);
  };
  next();
});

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
      measurements: {
        current_connected_ma: payload.current_connected_ma,
        current_disconnected_ma: payload.current_disconnected_ma,
        neutral_connected: payload.neutral_connected,
        fault_current_ma: payload.fault_current_ma,
        fault_current_a: payload.fault_current_a,
        battery_percentage: payload.battery_percentage
      },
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
  socket.emit('app_version', process.env.RENDER_GIT_COMMIT || 'local');

  if (latestTelemetry) {
    socket.emit('telemetry_update', latestTelemetry);
  } else {
    const initialData = telemetrySource === 'gateway' ? buildGatewayTelemetry() : generateTelemetryData();
    socket.emit('telemetry_update', initialData);
  }

  if (latestTechnicianLocation) {
    socket.emit('technician_location', latestTechnicianLocation);
  }

  socket.on('disconnect', () => {
    console.log('Cliente desconectado del dashboard');
  });
});

// Un solo reloj de simulación para todos los clientes.
setInterval(() => {
  if (telemetrySource === 'simulator' && io.engine.clientsCount > 0) {
    io.emit('telemetry_update', generateTelemetryData());
  }
}, TELEMETRY_INTERVAL_MS);

server.listen(PORT, HOST, () => {
  console.log(`Servidor ejecutándose en http://${HOST}:${PORT} [${NODE_ENV}]`);
});

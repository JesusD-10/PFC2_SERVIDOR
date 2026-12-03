const socket = io();

const districtSelect = document.getElementById('districtSelect');
const nodeSelect = document.getElementById('nodeSelect');
const statusEl = document.getElementById('connection-status');
const lastUpdateEl = document.getElementById('last-update');
const limaDay = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', day: 'numeric', month: 'long', year: 'numeric' });
const limaTimestamp = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function formatTimestamp(value) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? limaTimestamp.format(date) : 'Sin datos';
}

function refreshToday() {
  document.getElementById('lima-today').textContent = limaDay.format(new Date());
}
refreshToday();
setInterval(refreshToday, 30000);
document.addEventListener('visibilitychange', refreshToday);
const predictionStatusEl = document.getElementById('prediction-status');
const selectedNodeInfoEl = document.getElementById('selected-node-info');
const navItems = document.querySelectorAll('.nav-item');
const nodeListEl = document.getElementById('nodeList');
const nodePanelDistrictSelect = document.getElementById('nodePanelDistrictSelect');
const nodePanelNodeSelect = document.getElementById('nodePanelNodeSelect');
const nodeLifeStatusEl = document.getElementById('nodeLifeStatus');
const locationNodeSelect = document.getElementById('locationNodeSelect');
const alertListEl = document.getElementById('alertList');
const districtSummaryEl = document.getElementById('districtSummary');
const panels = document.querySelectorAll('.content-panel');
const networkForm = document.getElementById('network-form');
const networkScale = document.getElementById('network-scale');
const isTestNetwork = () => networkConfig?.scale === 'test-3m';
const nodeCountInput = document.getElementById('node-count');
const generateNodesButton = document.getElementById('generate-nodes');
const nodeConfigurationList = document.getElementById('node-configuration-list');
const nodeCountLabel = document.getElementById('node-count-label');
const networkFormMessage = document.getElementById('network-form-message');
const substationDistrictSelect = document.getElementById('substation-district');
const networkStateMessages = document.querySelectorAll('[data-network-state]');
const mobileNodeSelect = document.getElementById('mobile-node-select');
const mobileConnectionState = document.getElementById('mobile-connection-state');
const mobileLatitude = document.getElementById('mobile-latitude');
const mobileLongitude = document.getElementById('mobile-longitude');
const mobileAccuracy = document.getElementById('mobile-accuracy');
const mobileDistance = document.getElementById('mobile-distance');
const simulateGpsButton = document.getElementById('simulate-gps');
const failureAlarm = document.getElementById('failure-alarm');
const failureAlarmLabel = document.getElementById('failure-alarm-label');
const telemetrySourceSelect = document.getElementById('telemetry-source');
let networkConfig = null;
const savedConfigurationSelect = document.getElementById('saved-configuration-select');
const loadConfigurationButton = document.getElementById('load-configuration');
const savedConfigurationMessage = document.getElementById('saved-configuration-message');
const configurationNameInput = document.getElementById('configuration-name');
const activeConfigurationLabel = document.getElementById('active-configuration');
let savedConfigurations = [];
let activeConfigurationId = null;
const scaleNode = document.getElementById('scale-node');

function renderScalePanel() {
  const active = savedConfigurations.find(item => item.id === activeConfigurationId);
  const nodes = networkConfig?.nodes || [];
  const status = document.getElementById('scale-network-status');
  document.getElementById('scale-preview').hidden = !nodes.length;
  status.textContent = nodes.length
    ? `${active?.name || 'Red activa'} · Central: ${networkConfig.substation.name} · ${nodes.length} nodo(s) a su alrededor`
    : 'Primero configure o cargue una red en Ubicaciones.';
  if (!nodes.length) return;

  const previous = scaleNode.value;
  scaleNode.replaceChildren(...nodes.map(node => new Option(`${node.nodeId} · ${node.name}`, node.nodeId)));
  if (nodes.some(node => node.nodeId === previous)) scaleNode.value = previous;
  const points = nodes.map((node, index) => {
    const angle = 2 * Math.PI * index / nodes.length;
    const point = document.createElement('span');
    point.className = node.nodeId === scaleNode.value ? 'scale-point selected' : 'scale-point';
    point.style.left = `${50 + 40 * Math.sin(angle)}%`;
    point.style.top = `${50 - 40 * Math.cos(angle)}%`;
    return point;
  });
  document.getElementById('scale-points').replaceChildren(...points);
  const reading = window.currentTelemetryData?.geo_nodes?.find(node => node.id === scaleNode.value);
  const state = { OK: 'Operativo', CRITICAL: 'Crítico', WARNING: 'Advertencia', NO_DATA: 'Sin lectura', INDETERMINATE: 'Indeterminado', OFFLINE: 'Desconectado' };
  document.getElementById('scale-reading').textContent = `${scaleNode.value} · Radio de prueba: 3 m · Estado: ${state[reading?.status] || 'Sin lectura'} · Corriente de falla: ${formatFault(reading)}`;
}

scaleNode.addEventListener('change', renderScalePanel);
document.getElementById('scale-configure').addEventListener('click', () => {
  showPanel('ubicaciones');
  if (networkConfig) fillNetworkForm(networkConfig);
  networkScale.value = 'test-3m';
  updateScaleFields();
  configurationNameInput.value = '';
  configurationNameInput.focus();
  networkFormMessage.textContent = 'Asigne un nombre a la prueba para guardarla y activarla.';
});

function updateActiveConfigurationLabel() {
  const active = savedConfigurations.find((item) => item.id === activeConfigurationId);
  activeConfigurationLabel.textContent = active ? `Activa: ${active.name}` : networkConfig ? 'Red personalizada activa' : 'Sin configuración activa';
  if (isTestNetwork()) activeConfigurationLabel.textContent += ' · Prueba a 3 m';
}

async function refreshSavedConfigurations() {
  const response = await fetch('/api/v1/network/configurations');
  if (!response.ok) throw new Error('No se pudieron consultar las configuraciones guardadas.');
  const result = await response.json();
  savedConfigurations = result.configurations;
  activeConfigurationId = result.activeConfigurationId;
  savedConfigurationSelect.replaceChildren(new Option(savedConfigurations.length ? 'Seleccione una configuración' : 'No hay configuraciones guardadas', ''));
  savedConfigurations.forEach((item) => savedConfigurationSelect.add(new Option(`${item.name} · ${item.nodeCount} nodos`, item.id)));
  savedConfigurationSelect.value = activeConfigurationId || '';
  loadConfigurationButton.disabled = !savedConfigurationSelect.value;
  updateActiveConfigurationLabel();
  if (document.getElementById('escala-menor').classList.contains('active')) renderScalePanel();
}

function fillNetworkForm(config) {
  const set = (name, value) => { networkForm.elements.namedItem(name).value = value ?? ''; };
  set('substationName', config.substation.name);
  networkScale.value = config.scale || 'standard';
  set('substationDistrict', config.substation.district);
  set('substationLatitude', config.substation.latitude);
  set('substationLongitude', config.substation.longitude);
  nodeCountInput.value = config.nodes.length + 1;
  renderNodeConfigurationFields();
  config.nodes.forEach((node, index) => {
    ['name', 'district', 'address', 'latitude', 'longitude'].forEach((key) => set(`node-${index}-${key}`, node[key]));
  });
  configurationNameInput.value = savedConfigurations.find((item) => item.id === activeConfigurationId)?.name || '';
}

function applyNetworkResult(result) {
  networkConfig = result.networkConfig;
  activeConfigurationId = result.activeConfigurationId || null;
  fillNetworkForm(networkConfig);
  updateActiveConfigurationLabel();
  latestTechnicianLocation = null;
  resetMobileLocation();
  window.currentTelemetryData = { geo_nodes: [] };
  unlockDashboard();
}

savedConfigurationSelect.addEventListener('change', () => {
  loadConfigurationButton.disabled = !savedConfigurationSelect.value;
});

loadConfigurationButton.addEventListener('click', async () => {
  const id = savedConfigurationSelect.value;
  if (!id) return;
  loadConfigurationButton.disabled = true;
  savedConfigurationMessage.textContent = 'Cargando configuración...';
  try {
    const response = await fetch(`/api/v1/network/configurations/${encodeURIComponent(id)}/load`, { method: 'POST' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo cargar la configuración.');
    applyNetworkResult(result);
    await refreshSavedConfigurations();
    fillNetworkForm(networkConfig);
    const telemetryResponse = await fetch('/api/v1/metrics');
    if (telemetryResponse.ok) updateDashboard(await telemetryResponse.json());
    networkFormMessage.textContent = '';
    savedConfigurationMessage.textContent = `Configuración «${result.name}» cargada.`;
  } catch (error) {
    savedConfigurationMessage.textContent = error.message;
  } finally {
    loadConfigurationButton.disabled = !savedConfigurationSelect.value;
  }
});

const limaDistricts = [
  'Lima Metropolitana', 'Ancón', 'Ate', 'Barranco', 'Breña', 'Carabayllo', 'Chaclacayo',
  'Chorrillos', 'Cieneguilla', 'Comas', 'El Agustino', 'Independencia', 'Jesús María',
  'La Molina', 'La Victoria', 'Lince', 'Los Olivos', 'Lurigancho', 'Lurín',
  'Magdalena del Mar', 'Pueblo Libre', 'Miraflores', 'Pachacámac', 'Pucusana',
  'Puente Piedra', 'Punta Hermosa', 'Punta Negra', 'Rímac', 'San Bartolo', 'San Borja',
  'San Isidro', 'San Juan de Lurigancho', 'San Juan de Miraflores', 'San Luis',
  'San Martín de Porres', 'San Miguel', 'Santa Anita', 'Santa María del Mar', 'Santa Rosa',
  'Santiago de Surco', 'Surquillo', 'Villa El Salvador', 'Villa María del Triunfo', 'Callao'
];

const districtCenters = {
  'Lima Metropolitana': [-12.046374, -77.042793],
  Barranco: [-12.1479, -77.0218],
  'San Isidro': [-12.0986, -77.0356],
  'Miraflores': [-12.1194, -77.0281],
  'San Miguel': [-12.077, -77.0918],
  Surco: [-12.1355, -76.9727],
  Lince: [-12.0862, -77.0289],
  'La Molina': [-12.0868, -76.9572],
  Callao: [-12.0565, -77.1185],
  'Lima Centro': [-12.046374, -77.042793]
};

function renderNodeConfigurationFields() {
  const total = Math.max(2, Math.min(100, Number(nodeCountInput?.value || 2)));
  const additionalNodes = total - 1;
  if (!nodeConfigurationList) return;

  nodeCountLabel.textContent = `${total} nodos en total`;
  nodeConfigurationList.innerHTML = Array.from({ length: additionalNodes }, (_, index) => {
    const number = index + 2;
    return `
      <article class="node-config-card">
        <h3>NODE-${String(number).padStart(3, '0')} · Pendiente de configuración</h3>
        <div class="node-config-fields">
          <label>Nombre<input name="node-${index}-name" type="text" placeholder="Nodo ${String(number).padStart(3, '0')}" required /></label>
          <label>Distrito<select name="node-${index}-district" class="node-district-select" required>${limaDistricts.map((district) => `<option value="${district}">${district}</option>`).join('')}</select></label>
          <label>Dirección<input name="node-${index}-address" type="text" placeholder="Ubicación exacta" required /></label>
          <label>Latitud<input name="node-${index}-latitude" type="number" step="any" placeholder="-12.1480" required /></label>
          <label>Longitud<input name="node-${index}-longitude" type="number" step="any" placeholder="-77.0220" required /></label>
        </div>
      </article>
    `;
  }).join('');
  updateScaleFields();
}

function updateScaleFields() {
  const testScale = networkScale.value === 'test-3m';
  document.getElementById('test-scale-help').hidden = !testScale;
  for (const field of nodeConfigurationList.querySelectorAll('input, select')) {
    if (field.name.endsWith('-name')) {
      field.required = !testScale;
    } else {
      field.disabled = testScale;
      field.closest('label').style.display = testScale ? 'none' : '';
    }
  }
}

networkScale.addEventListener('change', updateScaleFields);

function unlockDashboard() {
  networkStateMessages.forEach((message) => message.classList.add('hidden'));
  [districtSelect, nodeSelect, nodePanelDistrictSelect, nodePanelNodeSelect, locationNodeSelect, mobileNodeSelect]
    .filter(Boolean)
    .forEach((control) => { control.disabled = false; });
}

function setNetworkUnavailable() {
  networkStateMessages.forEach((message) => message.classList.remove('hidden'));
  [districtSelect, nodeSelect, nodePanelDistrictSelect, nodePanelNodeSelect, locationNodeSelect, mobileNodeSelect]
    .filter(Boolean)
    .forEach((control) => { control.disabled = true; });
}

function populateSubstationDistricts(selectedDistrict = 'Barranco') {
  if (!substationDistrictSelect) return;
  substationDistrictSelect.innerHTML = limaDistricts
    .map((district) => `<option value="${district}" ${district === selectedDistrict ? 'selected' : ''}>${district}</option>`)
    .join('');
}

function syncNodeDistrictDefaults() {
  const selectedDistrict = substationDistrictSelect?.value || 'Barranco';
  document.querySelectorAll('.node-district-select').forEach((select) => {
    select.value = selectedDistrict;
  });
}

function updateMobileNodes(nodes) {
  if (!mobileNodeSelect) return;
  setOptions(mobileNodeSelect, nodes.map((node) => `<option value="${node.id}">${node.name}</option>`).join(''));
}

function updateFailureAlarm(nodes) {
  if (!failureAlarm) return;

  const activeFailures = nodes.filter((node) => ['WARNING', 'CRITICAL'].includes(String(node.status).toUpperCase()));
  if (!activeFailures.length) {
    failureAlarm.classList.add('hidden');
    return;
  }

  const criticalFailure = activeFailures.find((node) => String(node.status).toUpperCase() === 'CRITICAL');
  const affectedNode = criticalFailure || activeFailures[0];
  failureAlarmLabel.textContent = `${affectedNode.name} · falla activa`;
  failureAlarm.classList.remove('hidden');
}

function populateDistrictSelectors(nodes = []) {
  const configuredDistricts = new Set(nodes.map((node) => node.district).filter(Boolean));
  const currentDistrict = districtSelect?.value;
  const panelDistrict = nodePanelDistrictSelect?.value;
  const options = ['Lima Metropolitana', ...limaDistricts.filter((district) => district !== 'Lima Metropolitana')]
    .map((district) => `<option value="${district}">${district}${configuredDistricts.has(district) ? '' : ' · sin nodos'}</option>`)
    .join('');

  [districtSelect, nodePanelDistrictSelect].filter(Boolean).forEach((select) => {
    setOptions(select, options);
  });

  if (districtSelect && [...districtSelect.options].some((option) => option.value === currentDistrict)) {
    districtSelect.value = currentDistrict;
  } else if (districtSelect && nodes[0]) {
    districtSelect.value = nodes[0].district;
  }

  if (nodePanelDistrictSelect && [...nodePanelDistrictSelect.options].some((option) => option.value === panelDistrict)) {
    nodePanelDistrictSelect.value = panelDistrict;
  } else if (nodePanelDistrictSelect && districtSelect) {
    nodePanelDistrictSelect.value = districtSelect.value;
  }
}

function updatePanelNodeSelector(nodes) {
  if (!nodePanelNodeSelect) return;
  const districtName = nodePanelDistrictSelect?.value || 'Lima Metropolitana';
  const filtered = districtName === 'Lima Metropolitana' ? nodes : nodes.filter((node) => node.district === districtName);
  const currentNode = nodePanelNodeSelect.value;
  setOptions(nodePanelNodeSelect, filtered.length
    ? filtered.map((node) => `<option value="${node.id}">${node.name} (${node.status})</option>`).join('')
    : '<option value="">Sin nodos en este distrito</option>');
  nodePanelNodeSelect.disabled = !filtered.length;
  if (filtered.some((node) => node.id === currentNode)) {
    nodePanelNodeSelect.value = currentNode;
  } else if (filtered[0]) {
    nodePanelNodeSelect.value = filtered[0].id;
  }
}

function updateLocationNodeSelector(nodes) {
  if (!locationNodeSelect) return;
  const currentNode = locationNodeSelect.value;
  setOptions(locationNodeSelect, nodes.length
    ? nodes.map((node) => `<option value="${node.id}">${node.id} · ${node.name}</option>`).join('')
    : '<option value="">Sin nodos configurados</option>');
  locationNodeSelect.disabled = !nodes.length;
  if (nodes.some((node) => node.id === currentNode)) {
    locationNodeSelect.value = currentNode;
  } else if (nodes[0]) {
    locationNodeSelect.value = nodes[0].id;
    selectedLocationNodeId = nodes[0].id;
  }
}

async function initializeNetworkSetup() {
  populateSubstationDistricts();
  populateDistrictSelectors();
  renderNodeConfigurationFields();
  syncNodeDistrictDefaults();
  setNetworkUnavailable();

  try {
    await refreshSavedConfigurations();
    const response = await fetch('/api/v1/network');
    if (!response.ok) throw new Error('No se pudo consultar la red activa.');
    const result = await response.json();
    if (result.configured) {
      applyNetworkResult(result);
      const telemetryResponse = await fetch('/api/v1/metrics');
      if (telemetryResponse.ok) updateDashboard(await telemetryResponse.json());
    }
  } catch (error) {
    networkFormMessage.textContent = 'No se pudo consultar la configuración guardada.';
  }
}

async function loadTelemetryMode() {
  if (!telemetrySourceSelect) return;
  try {
    const response = await fetch('/api/v1/telemetry-mode');
    const result = await response.json();
    telemetrySourceSelect.value = result.source;
  } catch (error) {
    console.error('No se pudo consultar la fuente de telemetría:', error);
  }
}

if (telemetrySourceSelect) {
  telemetrySourceSelect.addEventListener('change', async () => {
    telemetrySourceSelect.disabled = true;
    try {
      const response = await fetch('/api/v1/telemetry-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: telemetrySourceSelect.value })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo cambiar la fuente.');
      telemetrySourceSelect.value = result.source;
    } catch (error) {
      console.error(error);
      await loadTelemetryMode();
    } finally {
      telemetrySourceSelect.disabled = false;
    }
  });
}

if (generateNodesButton) generateNodesButton.addEventListener('click', () => {
  renderNodeConfigurationFields();
  syncNodeDistrictDefaults();
});
if (nodeCountInput) nodeCountInput.addEventListener('change', () => {
  renderNodeConfigurationFields();
  syncNodeDistrictDefaults();
});
if (substationDistrictSelect) substationDistrictSelect.addEventListener('change', syncNodeDistrictDefaults);

if (networkForm) {
  networkForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!configurationNameInput.value.trim()) {
      networkFormMessage.textContent = 'Ingrese un nombre para la configuración.';
      configurationNameInput.focus();
      return;
    }
    const submitButton = networkForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    networkFormMessage.textContent = 'Guardando configuración...';
    const formData = new FormData(networkForm);
    const total = Number(formData.get('nodeCount'));
    const payload = {
      scale: networkScale.value,
      substation: {
        name: formData.get('substationName'),
        district: formData.get('substationDistrict'),
        latitude: formData.get('substationLatitude'),
        longitude: formData.get('substationLongitude')
      },
      nodes: Array.from({ length: total - 1 }, (_, index) => ({
        name: formData.get(`node-${index}-name`),
        district: formData.get(`node-${index}-district`),
        address: formData.get(`node-${index}-address`),
        latitude: formData.get(`node-${index}-latitude`),
        longitude: formData.get(`node-${index}-longitude`)
      }))
    };

    try {
      const response = await fetch('/api/v1/network/configurations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: configurationNameInput.value.trim(), networkConfig: payload })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo guardar la red.');
      applyNetworkResult(result);
      await refreshSavedConfigurations();
      fillNetworkForm(networkConfig);
      networkFormMessage.textContent = `Configuración «${result.configuration.name}» guardada y activa.`;
      const telemetryResponse = await fetch('/api/v1/metrics');
      if (telemetryResponse.ok) updateDashboard(await telemetryResponse.json());
    } catch (error) {
      networkFormMessage.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });
}

const LimaBounds = L.latLngBounds([
  [-11.8, -77.35],
  [-12.5, -76.7]
]);

const statusColors = { OK: '#22c55e', WARNING: '#f59e0b', CRITICAL: '#ef4444' };

function readingAge(node) {
  const data = window.currentTelemetryData;
  if (!node?.received_at || !data?.server_time) return null;
  return Math.max(0, Date.parse(data.server_time) - Date.parse(node.received_at) + Date.now() - (data.arrived_at || Date.now()));
}

// Los nodos transmiten cada 3 s; sin lecturas durante 30 s se consideran desconectados.
function isStale(node) {
  if (node?.status === 'OFFLINE') return true;
  const age = readingAge(node);
  return age != null && age > (window.currentTelemetryData.stale_after_ms || 30000);
}

function formatAge(node) {
  const age = readingAge(node);
  if (age == null) return 'Sin lecturas';
  const seconds = Math.round(age / 1000);
  const text = seconds < 60 ? `hace ${seconds} s` : `hace ${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${text}${isStale(node) ? ' · desconectado' : ''}`;
}

// Solo el nodo central mide la tensión de L1 y L2 respecto de tierra.
function isCentral(node) {
  return Boolean(node?.is_central) || node?.id === networkConfig?.substation?.nodeId;
}

function centralNode() {
  return window.currentTelemetryData?.geo_nodes?.find(isCentral) || null;
}

function voltageSpans(node) {
  if (!isCentral(node)) return '';
  const fault = node.fault_detected == null ? '' : `<span>Falla (nodo central): ${node.fault_detected ? `Sí${node.faulted_line ? ` · ${node.faulted_line}` : ''}` : 'No'}</span>`;
  const k1 = node.k1_closed ? '<span>K1 cerrado (pulso)</span>' : '';
  return `<span>V L1–tierra: ${formatVoltage(node.voltage_l1_v)}</span>
        <span>V L2–tierra: ${formatVoltage(node.voltage_l2_v)}</span>${fault}${k1}`;
}

// El nodo central se alimenta de la red: no tiene batería.
function batterySpan(node) {
  return isCentral(node) ? '' : `<span>Batería: ${formatBattery(node.battery_percentage)}</span>`;
}

// En el nodo central la corriente es I0 (camino de K1); no se usa para estimar Rf.
function resistanceSpan(node) {
  return !isCentral(node) && ['WARNING', 'CRITICAL'].includes(node.status)
    ? `<span>Resistencia estimada: ${analyzeNode.estimateResistance(node.fault_current_ma).text}</span>` : '';
}

// Reescribe un selector solo si cambió, para no cerrarlo mientras se usa.
function setOptions(select, html) {
  if (select.dataset.html === html) return;
  select.innerHTML = html;
  select.dataset.html = html;
}

function formatCurrent(value) {
  return value == null ? '—' : `${Number(value.toFixed(2))} mA`;
}

// La diferencia (línea a tierra menos línea sin aterrar) es corriente de falla solo si supera el mínimo (5 mA).
function formatFault(node) {
  const value = node?.fault_current_ma;
  if (isCentral(node) && node?.fault_detected != null) return formatCurrent(value);
  if (value == null) return node?.status === 'INDETERMINATE' ? 'Medición incoherente' : '—';
  return value > faultLimits.min_ma ? formatCurrent(value) : `Sin falla (${formatCurrent(value)})`;
}

function faultDisplay(node) {
  const level = ['WARNING', 'CRITICAL'].includes(node.status) ? node.status.toLowerCase() : node.status === 'OK' ? 'ok' : 'no-data';
  const width = node.fault_current_ma == null ? 0 : 100 * toAxis(node.fault_current_ma) / toAxis(faultLimits.max_ma);
  return `
      <div class="fault-reading ${level}">
        <span>${isCentral(node) && node.fault_detected != null ? 'Corriente I0 (K1)' : 'Corriente de falla'}</span>
        <strong>${formatFault(node)}</strong>
        <div class="fault-bar"><i style="width:${width.toFixed(1)}%"></i></div>
        <small>0 mA<b>${faultLimits.max_ma} mA</b></small>
      </div>`;
}

function formatVoltage(value) {
  return value == null ? '—' : `${Number(value.toFixed(2))} V`;
}

function formatBattery(value) {
  return value == null ? '—' : `${value}%`;
}

// Eje uniforme de 0 a 100 mA.
let faultLimits = { min_ma: 5, critical_ma: 50, max_ma: 100 };
const toAxis = (ma) => ma == null ? null : Math.max(0, Math.min(ma, faultLimits.max_ma));

const faultBands = {
  id: 'faultBands',
  beforeDatasetsDraw(chart) {
    const { left, right } = chart.chartArea;
    const y = chart.scales.y;
    [
      [0, faultLimits.min_ma, 'rgba(34, 197, 94, 0.12)'],
      [faultLimits.min_ma, faultLimits.critical_ma, 'rgba(245, 158, 11, 0.12)'],
      [faultLimits.critical_ma, faultLimits.max_ma, 'rgba(239, 68, 68, 0.12)']
    ].forEach(([from, to, color]) => {
      const top = y.getPixelForValue(toAxis(to));
      chart.ctx.fillStyle = color;
      chart.ctx.fillRect(left, top, right - left, y.getPixelForValue(toAxis(from)) - top);
    });
  }
};

const ctx = document.getElementById('opsChart').getContext('2d');
const opsChart = new Chart(ctx, {
  type: 'line',
  plugins: [faultBands],
  data: {
    labels: [],
    datasets: [
      {
        label: 'Corriente de falla',
        key: 'fault_current_ma',
        data: [],
        borderColor: '#1e3a5f',
        backgroundColor: '#1e3a5f',
        pointBackgroundColor: [],
        pointBorderColor: '#f8fafc',
        pointRadius: 6,
        pointHoverRadius: 8,
        borderWidth: 3,
        fill: false,
        tension: 0,
        spanGaps: false
      }
    ]
  },
  options: {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    plugins: {
      tooltip: {
        callbacks: {
          label: (item) => {
            const point = item.dataset.points?.[item.dataIndex] || {};
            const lines = [`${item.dataset.label}: ${formatCurrent(point.fault_current_ma)}`];
            if (point.voltage_l1_v != null || point.voltage_l2_v != null) {
              lines.push(`V L1–tierra: ${formatVoltage(point.voltage_l1_v)} · V L2–tierra: ${formatVoltage(point.voltage_l2_v)}`);
            }
            return lines;
          }
        }
      },
      legend: {
        labels: {
          color: '#0f172a'
        }
      }
    },
    scales: {
      x: {
        title: {
          display: true,
          text: 'Hora de la lectura (Lima)',
          color: '#475569'
        },
        ticks: { color: '#475569' },
        grid: { color: 'rgba(148, 163, 184, 0.12)' }
      },
      y: {
        min: 0,
        max: toAxis(100),
        afterBuildTicks: (axis) => {
          const step = faultLimits.max_ma / 10;
          axis.ticks = Array.from({ length: 11 }, (_item, index) => ({ value: index * step, ma: index * step }));
        },
        ticks: {
          autoSkip: false,
          color: '#475569',
          callback: (_value, index, ticks) => String(ticks[index].ma)
        },
        title: {
          display: true,
          text: 'Corriente de falla (mA)',
          color: '#475569'
        },
        grid: { color: 'rgba(148, 163, 184, 0.25)' }
      }
    }
  }
});

const map = L.map('map', {
  zoomControl: true,
  attributionControl: true
}).fitBounds(LimaBounds);

function showPanel(panelId) {
  if (panelId === 'escala-menor') renderScalePanel();
  panels.forEach((panel) => {
    panel.classList.toggle('active', panel.id === panelId);
  });

  navItems.forEach((item) => {
    item.classList.toggle('active', item.dataset.section === panelId);
  });

  if (panelId === 'ubicaciones') {
    setTimeout(() => locationMap.invalidateSize(), 0);
  }
  if (document.getElementById(panelId)?.contains(map.getContainer())) {
    setTimeout(() => {
      map.invalidateSize();
      map.lastView = null;
      if (window.currentTelemetryData) renderMap(window.currentTelemetryData);
    }, 0);
  }

  if (panelId === 'movil') {
    setTimeout(() => mobileMap.invalidateSize(), 0);
  }
}

navItems.forEach((item) => {
  item.addEventListener('click', () => showPanel(item.dataset.section));
});

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxNativeZoom: 19, maxZoom: 24,
  attribution: '&copy; OpenStreetMap contributors'
}).addTo(map);

const markersGroup = L.layerGroup().addTo(map);
const mapNotice = document.createElement('div');
mapNotice.className = 'map-message';
mapNotice.id = 'mapMessage';
document.getElementById('map').appendChild(mapNotice);

const locationMap = L.map('locationMap', {
  zoomControl: true,
  attributionControl: true
}).fitBounds(LimaBounds);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxNativeZoom: 19, maxZoom: 24,
  attribution: '&copy; OpenStreetMap contributors'
}).addTo(locationMap);

const locationMarkersGroup = L.layerGroup().addTo(locationMap);
let selectedLocationNodeId = 'NODE-001';
const mobileMap = L.map('mobile-map', { zoomControl: true, attributionControl: true }).fitBounds(LimaBounds);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxNativeZoom: 19, maxZoom: 24,
  attribution: '&copy; OpenStreetMap contributors'
}).addTo(mobileMap);
const mobileMarkersGroup = L.layerGroup().addTo(mobileMap);
let latestTechnicianLocation = null;

function calculateDistanceMeters(firstLatitude, firstLongitude, secondLatitude, secondLongitude) {
  const earthRadius = 6371000;
  const latitudeDelta = (secondLatitude - firstLatitude) * Math.PI / 180;
  const longitudeDelta = (secondLongitude - firstLongitude) * Math.PI / 180;
  const latitudeOne = firstLatitude * Math.PI / 180;
  const latitudeTwo = secondLatitude * Math.PI / 180;
  const value = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(latitudeOne) * Math.cos(latitudeTwo) * Math.sin(longitudeDelta / 2) ** 2;
  return Math.round(earthRadius * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value)));
}

function renderTechnicianLocation(location) {
  latestTechnicianLocation = location;
  if (!location || !mobileMarkersGroup) return;

  const nodes = window.currentTelemetryData?.geo_nodes || [];
  const node = nodes.find((item) => item.id === location.node_id);
  mobileMarkersGroup.clearLayers();

  const technicianMarker = L.circleMarker([location.latitude, location.longitude], {
    radius: 11,
    color: '#0f766e',
    fillColor: '#14b8a6',
    fillOpacity: 0.95,
    weight: 3
  }).addTo(mobileMarkersGroup);
  const accuracyLabel = location.source === 'simulator' ? 'Simulada'
    : location.source === 'manual' ? 'Manual' : `${Math.round(location.accuracy)} m`;
  technicianMarker.bindPopup(`<b>${location.device_id}</b><br>Inspección activa<br>Precisión: ${accuracyLabel}`).openPopup();

  if (node) {
    const distanceMeters = calculateDistanceMeters(node.lat, node.lng, location.latitude, location.longitude);
    L.circleMarker([node.lat, node.lng], {
      radius: 10,
      color: '#dc2626',
      fillColor: '#ef4444',
      fillOpacity: 0.9,
      weight: 3
    }).bindPopup(`<b>${node.id}</b><br>${node.name}<br>Técnico a ${distanceMeters} m`).addTo(mobileMarkersGroup);

    mobileMap.fitBounds(L.latLngBounds([[node.lat, node.lng], [location.latitude, location.longitude]]).pad(0.35), { maxZoom: isTestNetwork() ? 24 : 19 });
    if (mobileDistance) mobileDistance.textContent = `${distanceMeters} m`;
  } else {
    mobileMap.setView([location.latitude, location.longitude], 16);
  }

  if (mobileNodeSelect) mobileNodeSelect.value = location.node_id;
  if (mobileConnectionState) {
    mobileConnectionState.textContent = `Conectado · ${location.device_id}`;
    mobileConnectionState.className = 'mobile-state connected';
  }
  if (mobileLatitude) mobileLatitude.textContent = Number(location.latitude).toFixed(6);
  if (mobileLongitude) mobileLongitude.textContent = Number(location.longitude).toFixed(6);
  if (mobileAccuracy) mobileAccuracy.textContent = accuracyLabel;
}

function resetMobileLocation() {
  if (!mobileConnectionState) return;
  mobileConnectionState.textContent = 'Esperando ubicación GPS...';
  mobileConnectionState.className = 'mobile-state waiting';
  mobileLatitude.textContent = '--';
  mobileLongitude.textContent = '--';
  mobileAccuracy.textContent = '--';
  if (mobileDistance) mobileDistance.textContent = '--';
  mobileMarkersGroup.clearLayers();
  if (latestTechnicianLocation && mobileNodeSelect?.value === latestTechnicianLocation.node_id) {
    renderTechnicianLocation(latestTechnicianLocation);
  }
}

function simulateMobileGps() {
  const node = (window.currentTelemetryData?.geo_nodes || []).find((item) => item.id === mobileNodeSelect?.value);
  if (!node) return;
  if (isTestNetwork()) {
    const center = networkConfig.substation;
    const target = node.id === center.nodeId ? networkConfig.nodes[0] : center;
    renderTechnicianLocation({ node_id: node.id, device_id: 'GPS simulado', latitude: target.latitude, longitude: target.longitude, accuracy: 0, source: 'simulator' });
    return;
  }

  const latitude = Number(node.lat) + 0.0012;
  const longitude = Number(node.lng) - 0.0008;
  const accuracy = 4;
  mobileConnectionState.textContent = 'Conectado';
  mobileConnectionState.className = 'mobile-state connected';
  mobileLatitude.textContent = latitude.toFixed(6);
  mobileLongitude.textContent = longitude.toFixed(6);
  mobileAccuracy.textContent = `${accuracy} metros`;
  mobileMarkersGroup.clearLayers();
  L.circleMarker([latitude, longitude], { radius: 10, color: '#0f766e', fillColor: '#14b8a6', fillOpacity: 0.9, weight: 3 })
    .bindPopup('<b>MOVIL_001</b><br>Posición GPS del técnico')
    .addTo(mobileMarkersGroup)
    .openPopup();
  mobileMap.setView([latitude, longitude], 16);
}

if (mobileNodeSelect) mobileNodeSelect.addEventListener('change', resetMobileLocation);
if (simulateGpsButton) simulateGpsButton.addEventListener('click', simulateMobileGps);

function renderLocationMap(data) {
  if (!locationNodeSelect) return;

  const nodes = Array.isArray(data?.geo_nodes) ? data.geo_nodes : [];
  if (!nodes.length) return;

  const node = nodes.find((item) => item.id === selectedLocationNodeId) || nodes[0];
  selectedLocationNodeId = node.id;
  locationNodeSelect.value = node.id;

  locationMarkersGroup.clearLayers();

  const colorMap = { OK: '#22c55e', WARNING: '#f59e0b', CRITICAL: '#ef4444' };
  const baseColor = colorMap[node.status] || '#38bdf8';

  const marker = L.circleMarker([node.lat, node.lng], {
    radius: 14,
    color: baseColor,
    fillColor: baseColor,
    fillOpacity: 0.9,
    weight: 3
  }).addTo(locationMarkersGroup);

  marker.bindPopup(`
    <b>${node.name}</b><br>
    Distrito: ${node.district}<br>
    Estado: ${node.status}
  `).openPopup();

  const view = `${node.id}|${node.lat}|${node.lng}`;
  if (locationMap.lastView !== view) {
    locationMap.lastView = view;
    locationMap.setView([node.lat, node.lng], isTestNetwork() ? 23 : 15);
  }
}

if (locationNodeSelect) {
  locationNodeSelect.addEventListener('change', () => {
    selectedLocationNodeId = locationNodeSelect.value;
    renderLocationMap(window.currentTelemetryData || { geo_nodes: [] });
  });
}

let selectedNodeId = 'NODE-001';
let nodePickedByUser = false;

function getDistrictNodes(data, districtName) {
  if (!data || !Array.isArray(data.geo_nodes)) return [];
  if (districtName === 'Lima Metropolitana') return data.geo_nodes;
  return data.geo_nodes.filter((node) => node.district === districtName);
}

function updateNodeSelector(nodes) {
  const districtName = districtSelect.value;
  const filtered = districtName === 'Lima Metropolitana' ? nodes : nodes.filter((node) => node.district === districtName);

  if (!filtered.length) {
    delete nodeSelect.dataset.html;
    nodeSelect.innerHTML = '';
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Sin nodos disponibles';
    nodeSelect.appendChild(option);
    nodeSelect.disabled = true;
    selectedNodeId = '';
    selectedNodeInfoEl.textContent = 'No hay nodos eléctricos disponibles en este distrito.';
    return;
  }

  setOptions(nodeSelect, filtered.map((node) => `<option value="${node.id}">${node.name} (${node.status})</option>`).join(''));
  // Al abrir la página se muestra un nodo que tenga lecturas, salvo que el usuario elija otro.
  if (!nodePickedByUser && !filtered.find((node) => node.id === selectedNodeId)?.received_at) {
    const active = filtered.find((node) => node.received_at);
    if (active) selectedNodeId = active.id;
  }
  if (!filtered.some((node) => node.id === selectedNodeId)) selectedNodeId = filtered[0].id;
  nodeSelect.value = selectedNodeId;

  nodeSelect.disabled = false;
}

function updateSelectedNodeInfo(nodeData) {
  if (!nodeData) {
    selectedNodeInfoEl.textContent = 'No hay nodos eléctricos disponibles en este distrito.';
    return;
  }

  renderAnalysis();
  selectedNodeInfoEl.textContent = `${nodeData.name} · Corriente de falla: ${formatFault(nodeData)}`;
}

function updateRiskVisual(level) {
  const normalized = String(level || 'BAJO').toUpperCase();
  kpiRisk.textContent = normalized;
  kpiRisk.classList.remove('risk-low', 'risk-medium', 'risk-high');

  if (normalized === 'ALTO' || normalized === 'CRITICAL') {
    kpiRisk.classList.add('risk-high');
  } else if (normalized === 'MEDIO' || normalized === 'WARNING') {
    kpiRisk.classList.add('risk-medium');
  } else {
    kpiRisk.classList.add('risk-low');
  }
}

function updateChart(data) {
  const nodes = getDistrictNodes(data, districtSelect.value);
  const selectedNode = nodes.find((node) => node.id === selectedNodeId) || nodes[0];
  const history = selectedNode?.fault_history || [];
  const dataset = opsChart.data.datasets[0];
  opsChart.options.scales.y.max = toAxis(faultLimits.max_ma);

  opsChart.data.labels = history.map((point) => new Date(point.timestamp).toLocaleTimeString('es-PE', { timeZone: 'America/Lima', hour12: false }));
  dataset.points = history;
  dataset.data = history.map((point) => toAxis(point.fault_current_ma));
  dataset.pointBackgroundColor = history.map((point) => statusColors[point.status] || '#94a3b8');
  dataset.pointRadius = history.length > 20 ? 3 : 6;
  dataset.label = selectedNode ? `Corriente de falla · ${selectedNode.name}` : 'Corriente de falla';
  opsChart.update('none');
}

function showMapMessage(message) {
  mapNotice.textContent = message;
  mapNotice.classList.add('visible');
}

function hideMapMessage() {
  mapNotice.classList.remove('visible');
}

function renderMap(data) {
  markersGroup.clearLayers();
  const districtName = districtSelect.value;
  const visibleNodes = getDistrictNodes(data, districtName);

  if (!visibleNodes.length) {
    map.setView(districtCenters[districtName] || districtCenters['Lima Metropolitana'], 12);
    showMapMessage('No hay nodos eléctricos disponibles en este distrito.');
    return;
  }

  hideMapMessage();

  const selectedNode = visibleNodes.find((node) => node.id === selectedNodeId) || visibleNodes[0];
  if (selectedNode) {
    selectedNodeId = selectedNode.id;
    nodeSelect.value = selectedNode.id;
    updateSelectedNodeInfo(selectedNode);
  }

  const existingNodes = visibleNodes.map((node) => {
    const colorMap = {
      OK: '#22c55e',
      WARNING: '#f59e0b',
      CRITICAL: '#ef4444',
      OFFLINE: '#94a3b8'
    };

    const baseColor = colorMap[node.status] || '#38bdf8';

    const safeZone = L.circle([node.lat, node.lng], {
      radius: isTestNetwork() ? 0.3 : 2000,
      color: baseColor,
      fillColor: baseColor,
      fillOpacity: 0.08,
      weight: 1.2
    }).addTo(markersGroup);

    const marker = L.circleMarker([node.lat, node.lng], {
      radius: node.id === selectedNodeId ? 14 : 11,
      color: baseColor,
      fillColor: baseColor,
      fillOpacity: 0.9,
      weight: node.id === selectedNodeId ? 3 : 2
    }).addTo(markersGroup);

    marker.bindPopup(`
      <b>${node.name}</b><br>
      Distrito: ${node.district}<br>
      Estado: ${node.status}<br>
      Corriente de falla: ${formatFault(node)}<br>
      ${isCentral(node) ? `V L1–tierra: ${formatVoltage(node.voltage_l1_v)} · V L2–tierra: ${formatVoltage(node.voltage_l2_v)}<br>` : ''}
      ${isCentral(node) ? (node.fault_detected == null ? '' : `Falla: ${node.fault_detected ? `Sí${node.faulted_line ? ` · ${node.faulted_line}` : ''}` : 'No'}<br>`) : `Batería: ${formatBattery(node.battery_percentage)}<br>`}
      ${isTestNetwork() ? (node.id === networkConfig.substation.nodeId ? 'Central de prueba' : 'A 3 m de la central') : 'Rango: 2.0 km aprox.'}
    `);

    return safeZone;
  });

  const view = visibleNodes.map((node) => `${node.id},${node.lat},${node.lng}`).join('|');
  if (existingNodes.length > 0 && map.lastView !== view) {
    map.lastView = view;
    const groupBounds = L.featureGroup(existingNodes).getBounds();
    map.fitBounds(groupBounds.pad(0.4), { maxZoom: isTestNetwork() ? 24 : 19 });
  }
}

function setConnectionStatus(connected) {
  if (connected) {
    statusEl.classList.remove('status-offline');
    statusEl.classList.add('status-online');
    statusEl.innerHTML = '<i class="fa-solid fa-signal"></i> En línea';
  } else {
    statusEl.classList.remove('status-online');
    statusEl.classList.add('status-offline');
    statusEl.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> Desconectado';
  }
}

function getFilteredNodes(data, districtName) {
  if (!data || !Array.isArray(data.geo_nodes)) return [];
  if (districtName === 'Lima Metropolitana') return data.geo_nodes;
  return data.geo_nodes.filter((node) => node.district === districtName);
}

function getNodeHealthMeta(node) {
  const status = String(node?.status || 'OK').toUpperCase();
  if (status !== 'NO_DATA' && isStale(node)) {
    return { label: 'Desconectado', className: 'no-data', detail: 'Sin paquetes en los últimos 30 s' };
  }
  if (status === 'NO_DATA') {
    return { label: 'Sin lectura', className: 'no-data', detail: 'Aún no se reciben lecturas de este nodo' };
  }
  if (status === 'INDETERMINATE') {
    return { label: 'Indeterminado', className: 'no-data', detail: 'La corriente con línea a tierra es menor que la otra; revise la medición' };
  }
  if (status === 'CRITICAL') {
    return { label: 'Crítico', className: 'critical', detail: 'Riesgo máximo de interrupción' };
  }
  if (status === 'WARNING') {
    return { label: 'Degradado', className: 'warning', detail: 'Vulnerabilidad a fallas operativas' };
  }
  return { label: 'Operativo', className: 'ok', detail: 'Estado de vida estable' };
}

function renderNodeHealthSummary(data) {
  if (!nodeLifeStatusEl) return;

  const districtName = nodePanelDistrictSelect ? nodePanelDistrictSelect.value : 'Barranco';
  const nodes = getFilteredNodes(data, districtName);
  const selectedId = nodePanelNodeSelect && nodePanelNodeSelect.value ? nodePanelNodeSelect.value : (nodes[0]?.id || '');
  const node = nodes.find((item) => item.id === selectedId) || nodes[0];

  if (!node) {
    nodeLifeStatusEl.innerHTML = '<div class="empty-state">No hay nodos eléctricos disponibles en este distrito.</div>';
    return;
  }

  const health = getNodeHealthMeta(node);

  nodeLifeStatusEl.innerHTML = `
    <div class="health-summary ${health.className}">
      <div class="health-header">
        <strong>${node.name}</strong>
        <span class="chip ${health.className}">${health.label}</span>
      </div>
      <p>${health.detail}</p>
      ${faultDisplay(node)}
      <div class="health-metrics">
        ${resistanceSpan(node)}
        ${voltageSpans(node)}
        ${batterySpan(node)}
        <span data-age="${node.id}">${formatAge(node)}</span>
      </div>
    </div>
  `;
}

function renderNodeList(data) {
  if (!nodeListEl) return;

  const districtName = nodePanelDistrictSelect ? nodePanelDistrictSelect.value : 'Barranco';
  const nodes = getFilteredNodes(data, districtName);
  nodeListEl.innerHTML = nodes.length
    ? nodes.map((node) => {
        const health = getNodeHealthMeta(node);
        return `
          <article class="node-card ${node.status.toLowerCase()}">
            <div class="node-card-header">
              <strong>${node.name}</strong>
              <span class="chip ${health.className}">${health.label}</span>
            </div>
            ${faultDisplay(node)}
            <div class="node-meta">
        ${resistanceSpan(node)}
        ${voltageSpans(node)}
        ${batterySpan(node)}
        <span data-age="${node.id}">${formatAge(node)}</span>
            </div>
          </article>
        `;
      }).join('')
    : '<div class="empty-state">No hay nodos eléctricos disponibles en este distrito.</div>';
}

function renderAlertList(items) {
  if (!alertListEl) return;

  const alerts = Array.isArray(items) ? items : [];
  if (!alerts.length) {
    alertListEl.innerHTML = '<div class="empty-state">No hay alertas registradas en este momento.</div>';
    return;
  }

  alertListEl.innerHTML = alerts.slice().reverse().map((alert) => `
    <article class="alert-item ${String(alert.level || 'warning').toLowerCase()}">
      <div class="alert-topline">
        <strong>${alert.nodeName || 'Nodo operativo'}</strong>
        <span class="chip ${String(alert.level || 'warning').toLowerCase()}">${alert.level || 'WARNING'}</span>
      </div>
      <p>${alert.message || 'Se detectó una anomalía en la infraestructura.'}</p>
      <small>${formatTimestamp(alert.timestamp)}</small>
    </article>
  `).join('');
}

function renderDistrictSummary(data) {
  if (!districtSummaryEl) return;

  const districtName = districtSelect.value;
  const nodes = getDistrictNodes(data, districtName);

  districtSummaryEl.innerHTML = nodes.length
    ? `
      <div class="district-box">
        <h3>${districtName}</h3>
        <ul>
          ${nodes.map((node) => `<li><span>${node.name}</span><strong>${node.status}</strong></li>`).join('')}
        </ul>
      </div>
    `
    : '<div class="empty-state">No hay nodos eléctricos disponibles en este distrito.</div>';
}

let lastAnalysisKey = null;

// Explica el estado del nodo seleccionado y qué se recomienda hacer.
function renderAnalysis() {
  const node = window.currentTelemetryData?.geo_nodes?.find((item) => item.id === selectedNodeId);
  if (!node) return;
  const analysis = analyzeNode(node, { limits: faultLimits, stale: isStale(node), lineVoltages: centralNode() });
  const key = JSON.stringify([node.id, analysis]);
  if (key === lastAnalysisKey) return;
  lastAnalysisKey = key;

  const make = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const title = make('strong', analysis.title);
  title.className = `analysis-title ${analysis.level}`;
  const list = document.createElement('ul');
  analysis.actions.forEach((action) => list.append(make('li', action)));
  const estimate = analysis.estimate ? [make('b', 'Estimación'), make('span', analysis.estimate)] : [];
  predictionStatusEl.replaceChildren(title, ...estimate, make('b', 'Por qué'), make('span', analysis.cause), make('b', 'Qué hacer'), list);
}
setInterval(renderAnalysis, 1000);

async function loadAlertHistory() {
  try {
    const response = await fetch('/api/v1/alerts/history');
    if (!response.ok) return;
    const alerts = await response.json();
    renderAlertList(alerts);
  } catch (error) {
    console.error('No se pudo cargar el historial de alertas:', error);
  }
}

setInterval(() => {
  document.querySelectorAll('[data-age]').forEach((element) => {
    const node = window.currentTelemetryData?.geo_nodes?.find((item) => item.id === element.dataset.age);
    element.textContent = formatAge(node);
  });
}, 1000);

function updateDashboard(data) {
  data.arrived_at = data.arrived_at || Date.now();
  if (data.fault_thresholds) faultLimits = data.fault_thresholds;
  if (!networkConfig || !Array.isArray(data?.geo_nodes) || !data.geo_nodes.length) return;
  window.currentTelemetryData = data;
  if (document.getElementById('escala-menor').classList.contains('active')) renderScalePanel();
  const metrics = data.metrics || {};

  const latestReading = data.telemetry_source === 'gateway'
    ? Math.max(...data.geo_nodes.map(node => Date.parse(node.reading_timestamp) || 0))
    : data.timestamp;
  lastUpdateEl.textContent = formatTimestamp(latestReading);

  const nodes = data.geo_nodes || [];
  updateFailureAlarm(nodes);
  populateDistrictSelectors(nodes);
  renderNodeList(data);
  renderDistrictSummary(data);
  updateNodeSelector(nodes);
  updatePanelNodeSelector(nodes);
  updateLocationNodeSelector(nodes);
  const currentNodes = getDistrictNodes(data, districtSelect.value);
  const selectedNode = currentNodes.find((node) => node.id === selectedNodeId) || currentNodes[0];
  if (selectedNode) {
    updateSelectedNodeInfo(selectedNode);
  }

  updateChart(data);
  renderAnalysis();
  renderMap(data);
  renderLocationMap(data);
  updateMobileNodes(nodes);
  if (latestTechnicianLocation) renderTechnicianLocation(latestTechnicianLocation);

}

if (failureAlarm) {
  failureAlarm.addEventListener('click', () => showPanel('alertas'));
}

districtSelect.addEventListener('change', () => {
  if (nodePanelDistrictSelect) nodePanelDistrictSelect.value = districtSelect.value;

  const currentNodes = getDistrictNodes(window.currentTelemetryData, districtSelect.value);
  if (!currentNodes.length) {
    showMapMessage('No hay nodos eléctricos disponibles en este distrito.');
    selectedNodeId = '';
    selectedNodeInfoEl.textContent = 'No hay nodos eléctricos disponibles en este distrito.';
    return;
  }

  const firstNode = currentNodes[0];
  selectedNodeId = firstNode.id;
  nodeSelect.value = firstNode.id;
  if (nodePanelNodeSelect) nodePanelNodeSelect.value = firstNode.id;
  updateSelectedNodeInfo(firstNode);
  if (window.currentTelemetryData) {
    renderMap(window.currentTelemetryData);
    updateChart(window.currentTelemetryData);
  }
});

nodeSelect.addEventListener('change', () => {
  nodePickedByUser = true;
  selectedNodeId = nodeSelect.value;
  const currentNodes = getDistrictNodes(window.currentTelemetryData, districtSelect.value);
  const node = currentNodes.find((item) => item.id === selectedNodeId);
  updateSelectedNodeInfo(node || null);
  if (nodePanelNodeSelect) nodePanelNodeSelect.value = selectedNodeId;
  if (window.currentTelemetryData) {
    renderMap(window.currentTelemetryData);
    updateChart(window.currentTelemetryData);
  }
});

if (nodePanelDistrictSelect) {
  nodePanelDistrictSelect.addEventListener('change', () => {
    districtSelect.value = nodePanelDistrictSelect.value;
    const currentNodes = getFilteredNodes(window.currentTelemetryData, nodePanelDistrictSelect.value);
    if (!currentNodes.length) {
      delete nodePanelNodeSelect.dataset.html;
      nodePanelNodeSelect.innerHTML = '<option value="">Sin nodos disponibles</option>';
      nodePanelNodeSelect.disabled = true;
      renderNodeHealthSummary(window.currentTelemetryData || { geo_nodes: [] });
      renderNodeList(window.currentTelemetryData || { geo_nodes: [] });
      return;
    }

    nodePanelNodeSelect.disabled = false;
    delete nodePanelNodeSelect.dataset.html;
    nodePanelNodeSelect.innerHTML = currentNodes.map((node) => `<option value="${node.id}">${node.name}</option>`).join('');
    nodePanelNodeSelect.value = currentNodes[0].id;
    selectedNodeId = currentNodes[0].id;
    nodeSelect.value = currentNodes[0].id;
    updateSelectedNodeInfo(currentNodes[0]);
    renderNodeHealthSummary(window.currentTelemetryData || { geo_nodes: [] });
    renderNodeList(window.currentTelemetryData || { geo_nodes: [] });
    renderMap(window.currentTelemetryData || { geo_nodes: [] });
    updateChart(window.currentTelemetryData || { geo_nodes: [] });
  });
}

if (nodePanelNodeSelect) {
  nodePanelNodeSelect.addEventListener('change', () => {
    const districtName = nodePanelDistrictSelect ? nodePanelDistrictSelect.value : districtSelect.value;
    const nodes = getFilteredNodes(window.currentTelemetryData, districtName);
    const node = nodes.find((item) => item.id === nodePanelNodeSelect.value) || nodes[0];
    if (!node) return;
    selectedNodeId = node.id;
    nodeSelect.value = node.id;
    updateSelectedNodeInfo(node);
    renderNodeHealthSummary(window.currentTelemetryData || { geo_nodes: [] });
    renderMap(window.currentTelemetryData || { geo_nodes: [] });
    updateChart(window.currentTelemetryData || { geo_nodes: [] });
  });
}

socket.on('connect', () => {
  setConnectionStatus(true);
  fetch('/api/v1/metrics').then((response) => response.json()).then(updateDashboard).catch(() => {});
});

// Si el servidor publicó otra versión, recarga la página abierta.
let appVersion = null;
socket.on('app_version', (version) => {
  if (appVersion && appVersion !== version) location.reload();
  appVersion = version;
});

socket.on('disconnect', () => {
  setConnectionStatus(false);
});

socket.on('telemetry_update', (data) => {
  data.arrived_at = Date.now();
  window.currentTelemetryData = data;
  updateDashboard(data);
  renderDistrictSummary(data);
  renderNodeList(data);
  loadAlertHistory();
});

socket.on('telemetry_mode', (mode) => {
  lastUpdateEl.textContent = 'Sin datos';
  if (telemetrySourceSelect) telemetrySourceSelect.value = mode.source;
});

socket.on('network_configured', (result) => {
  applyNetworkResult(result);
  refreshSavedConfigurations().then(() => {
    configurationNameInput.value = savedConfigurations.find((item) => item.id === activeConfigurationId)?.name || '';
  }).catch((error) => { savedConfigurationMessage.textContent = error.message; });
});

socket.on('technician_location', (location) => {
  renderTechnicianLocation(location);
});

window.currentTelemetryData = { geo_nodes: [] };
loadAlertHistory();
initializeNetworkSetup();
loadTelemetryMode();

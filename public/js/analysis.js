// Análisis por reglas: explica por qué un nodo está en su estado y qué hacer.
// Se usa en el navegador y en el servidor. No es un modelo entrenado: cada frase
// sale de un dato recibido y de los umbrales configurados.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.analyzeNode = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const LOW_BATTERY = 20;
  // Diferencia mínima entre V L1 y V L2 para señalar una línea (valor de prueba).
  const VOLTAGE_UNBALANCE = 0.1;

  const ma = (value) => `${Number(value.toFixed(1))} mA`;
  const volts = (value) => `${Number(value.toFixed(1))} V`;
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

  // Compara la mediana de las 3 últimas lecturas con la de las 3 anteriores.
  function trendOf(history) {
    const values = (history || []).map((point) => point.fault_current_ma).filter((value) => value != null).slice(-6);
    if (values.length < 6) return null;
    const before = median(values.slice(0, 3));
    const now = median(values.slice(3));
    const margin = Math.max(10, before * 0.3);
    if (now - before > margin) return 'up';
    if (before - now > margin) return 'down';
    return 'stable';
  }

  // La línea fallada baja su tensión respecto de tierra y la otra sube.
  // Las tensiones las mide solo el nodo central.
  function suspectedLine(voltages) {
    const { voltage_l1_v: l1, voltage_l2_v: l2 } = voltages || {};
    if (l1 == null || l2 == null || l1 + l2 <= 0) return null;
    if (Math.abs(l1 - l2) / (l1 + l2) < VOLTAGE_UNBALANCE) return 'none';
    return l1 < l2 ? 'L1' : 'L2';
  }

  // Modelo eléctrico del banco IT de 24 V para estimar la resistencia de falla (Rf):
  //   corriente alta, línea a tierra: U / (Rf + Rs)
  //   corriente baja, sin aterrar:    (U / 2) / |Rf - jXc|
  // Rs = Rsh2 (10 ohm) + 27 ohm; Xc = reactancia capacitiva del cable del banco.
  const BENCH = { U: 24, RS: 37, XC: 221, RF_MIN: 220, RF_MAX: 10000 };
  const deltaFor = (rf) => 1000 * (BENCH.U / (rf + BENCH.RS) - BENCH.U / 2 / Math.hypot(rf, BENCH.XC));

  // Busca la Rf cuya diferencia de corriente coincide con la medida. La diferencia
  // decrece con Rf en el rango ensayado (220 ohm a 10 kohm), por lo que hay una sola solución.
  function estimateResistance(deltaMa) {
    if (deltaMa > deltaFor(BENCH.RF_MIN)) return { rf: null, text: 'menor que 220 Ω' };
    if (deltaMa < deltaFor(BENCH.RF_MAX)) return { rf: null, text: 'mayor que 10 kΩ' };
    let low = BENCH.RF_MIN;
    let high = BENCH.RF_MAX;
    for (let i = 0; i < 60; i += 1) {
      const middle = (low + high) / 2;
      if (deltaFor(middle) > deltaMa) low = middle; else high = middle;
    }
    const rf = Number(((low + high) / 2).toPrecision(2));
    return { rf, text: rf >= 1000 ? `≈ ${rf / 1000} kΩ` : `≈ ${rf} Ω` };
  }

  function analyzeNode(node, options = {}) {
    const limits = options.limits || { min_ma: 5, critical_ma: 50 };
    const value = node?.fault_current_ma;
    const result = (level, title, cause, actions) => ({ level, title, cause, actions });

    if (!node || node.status === 'NO_DATA' || (value == null && node.status !== 'INDETERMINATE')) {
      return result('no-data', 'Sin lecturas', 'No se ha recibido corriente de falla de este nodo, por lo que no se puede concluir si está sano.', [
        'Verificar que el nodo tenga energía y transmita.',
        'Revisar en TEKTELIC que lleguen sus mensajes.'
      ]);
    }
    if (options.stale || node.status === 'OFFLINE') {
      const lastStatus = node.last_status || node.status;
      const last = value == null ? 'sin corriente válida' : `${ma(value)} (${lastStatus === 'OK' ? 'sin falla' : 'con falla'})`;
      return result('no-data', 'Desconectado', `El nodo dejó de transmitir. Su último dato fue ${last}, y el estado actual de la línea se desconoce.`, [
        'Revisar alimentación, antena y enlace LoRaWAN del nodo.',
        lastStatus === 'OK' ? 'No asumir que la línea está sana hasta recibir una lectura.' : 'Tratar la falla como vigente hasta confirmar lo contrario.'
      ]);
    }
    if (node.status === 'INDETERMINATE') {
      return result('no-data', 'Medición incoherente', 'La corriente con la línea a tierra es menor que la corriente sin aterrar, lo que no corresponde a una falla.', [
        'Revisar el orden de las mediciones y el sentido del sensor.',
        'Verificar que el relé conmute y repetir la lectura.'
      ]);
    }

    // Nodo central: el estado lo decide su firmware (FALLA) por el desbalance de tensiones.
    if (node.is_central && node.fault_detected != null) {
      const both = node.voltage_l1_v != null && node.voltage_l2_v != null;
      const tensions = both ? `V L1: ${volts(node.voltage_l1_v)}, V L2: ${volts(node.voltage_l2_v)}` : 'sin tensiones';
      const i0 = value == null ? '' : ` Corriente I0 por el camino de K1: ${ma(value)}.`;
      if (!node.fault_detected) {
        return result('ok', 'Sin falla detectada', `El nodo central no detecta desbalance entre las líneas (${tensions}; sin falla cada una ronda los 12 V).${i0}`,
          ['Mantener la supervisión; no requiere intervención.']);
      }
      const critical = node.status === 'CRITICAL';
      const cause = [`El nodo central detectó una falla a tierra por desbalance de tensiones (${tensions}).`];
      if (node.faulted_line) cause.push(`${node.faulted_line} tiene menor tensión a tierra con K1 abierto, por lo que es la línea fallada.`);
      else cause.push('Aún no se identifica la línea: falta una lectura con K1 abierto.');
      if (node.k1_closed) cause.push('En esta lectura K1 está cerrado (pulso de localización): una línea cae casi a 0 V a propósito.');
      if (i0) cause.push(i0.trim());
      const target = node.faulted_line ? `la línea ${node.faulted_line}` : 'las líneas';
      return result(critical ? 'critical' : 'warning', critical ? 'Falla a tierra crítica' : 'Falla a tierra detectada', cause.join(' '), [
        'Avisar al responsable y enviar una cuadrilla autorizada.',
        `El nodo central pulsa K1: recorrer ${target} con el equipo portátil hasta el punto donde desaparece el pulso.`,
        'Evitar el contacto y atender pronto: una segunda falla en la otra línea causaría un cortocircuito.'
      ]);
    }

    const lineVoltages = node.is_central ? node : options.lineVoltages;
    const reported = lineVoltages?.faulted_line;
    const line = reported || suspectedLine(lineVoltages);
    const voltages = line
      ? `V L1: ${volts(lineVoltages.voltage_l1_v)}, V L2: ${volts(lineVoltages.voltage_l2_v)}${node.is_central ? '' : ', medidas en el nodo central'}`
      : '';
    const battery = node.battery_percentage != null && node.battery_percentage < LOW_BATTERY
      ? [`Batería en ${node.battery_percentage} %: recargarla o cambiarla para no perder la supervisión.`] : [];

    if (node.status === 'OK') {
      const unbalanced = line === 'L1' || line === 'L2';
      return result(unbalanced ? 'warning' : 'ok', unbalanced ? 'Sin corriente de falla, con desbalance' : 'Sin falla detectada',
        `La diferencia de corriente es ${ma(value)} y no supera el mínimo de ${ma(limits.min_ma)}.`
          + (unbalanced ? ` Sin embargo, las tensiones están desbalanceadas (${voltages}); una falla de alta resistencia puede quedar bajo ese mínimo.` : ''),
        [unbalanced ? `Vigilar ${line} y repetir la medición antes de descartar una falla.` : 'Mantener la supervisión; no requiere intervención.', ...battery]);
    }

    const critical = node.status === 'CRITICAL';
    const trend = trendOf(node.fault_history);
    const cause = [`Al aterrar la línea, la corriente sube ${ma(value)}: ${critical
      ? `alcanza el nivel crítico de ${ma(limits.critical_ma)}`
      : `supera el mínimo de ${ma(limits.min_ma)}, sin llegar al crítico de ${ma(limits.critical_ma)}`}. Esto es compatible con una falla a tierra.`];
    if (line === 'L1' || line === 'L2') cause.push(`${line} tiene menor tensión a tierra (${voltages}), por lo que es la línea sospechosa.`);
    else if (line === 'none') cause.push(`Las tensiones están casi iguales (${voltages}) y no permiten señalar una línea.`);
    if (trend === 'up') cause.push('La corriente viene en aumento.');
    if (trend === 'down') cause.push('La corriente viene bajando, pero la falla continúa.');

    const target = line === 'L1' || line === 'L2' ? `la línea ${line} asociada a ${node.name}` : `el tramo asociado a ${node.name}`;
    const actions = critical ? [
      'Avisar al responsable y enviar una cuadrilla autorizada con prioridad.',
      `Recorrer ${target} con el equipo portátil y verificar con picas el punto indicado.`,
      'Evitar el contacto y atender pronto: una segunda falla en otra línea puede causar un cortocircuito.'
    ] : [
      trend === 'up' ? 'Adelantar la inspección: la corriente va en aumento.' : 'Confirmar con varias lecturas y programar la inspección.',
      `Recorrer ${target} con el equipo portátil y verificar con picas el punto indicado.`
    ];
    const estimate = estimateResistance(value);
    return { ...result(critical ? 'critical' : 'warning', critical ? 'Falla a tierra crítica' : 'Posible falla a tierra', cause.join(' '), [...actions, ...battery]),
      estimate: `Corriente de falla: ${ma(value)} · Resistencia de falla: ${estimate.text} (modelo del banco de 24 V).`,
      resistance: estimate.text };
  }

  analyzeNode.estimateResistance = estimateResistance;
  return analyzeNode;
}));

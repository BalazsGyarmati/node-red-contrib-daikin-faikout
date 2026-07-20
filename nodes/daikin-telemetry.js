const rt = require('../dist/runtime.cjs')

/**
 * gyb-daikin-telemetry — headless telemetry core. Emits the canonical, capability-filtered
 * telemetry of one unit whenever it changes. Useful with no dashboard at all: the primary
 * target is a time-series database (InfluxDB), from which charts read the history.
 *
 * Design rule: we only ever emit INSTANTANEOUS snapshots. We never buffer history — that is
 * the database's job.
 */
module.exports = function (RED) {
  // Serve the metric catalogue to the editor so the checkbox list never drifts from the model.
  RED.httpAdmin.get('/gyb-daikin/telemetry-metrics', RED.auth.needsPermission('gyb-daikin-telemetry.read'), (req, res) => {
    res.json(rt.TELEMETRY_METRICS.map(m => ({
      key: m.key, unit: m.unit, cumulative: !!m.cumulative, label: rt.t(m.i18n, 'en')
    })))
  })

  function DaikinTelemetryNode (config) {
    RED.nodes.createNode(this, config)
    const node = this
    const unit = RED.nodes.getNode(config.unit)

    if (!unit) {
      node.status({ fill: 'red', shape: 'ring', text: 'no unit configured' })
      node.error('No Daikin unit configured')
      return
    }

    // Selected metrics: default = every instantaneous metric (counters are opt-in).
    const selected = Array.isArray(config.metrics) && config.metrics.length
      ? config.metrics
      : rt.defaultMetricKeys()

    const measurement = (config.measurement || 'daikin').trim() || 'daikin'

    let last = null

    const build = (state) => {
      const caps = state.caps || {}
      const tel = {}
      for (const key of selected) {
        // skip what this backend cannot report at all
        if (caps.telemetry && caps.telemetry[key] === false) continue
        const v = state[key]
        if (v === undefined || v === null) continue
        tel[key] = v
      }
      return tel
    }

    const emit = (state) => {
      const tel = build(state)
      if (!Object.keys(tel).length) return

      // don't spam identical snapshots
      const sig = JSON.stringify(tel)
      if (sig === last) return
      last = sig

      const count = Object.keys(tel).length
      node.status({
        fill: state.online === false ? 'red' : 'green',
        shape: 'dot',
        text: state.online === false ? 'offline' : `${count} metric${count === 1 ? '' : 's'}`
      })

      // BOTH shapes, always, on their own output — wire whichever you need (or neither).
      // A single output with a format switch just invited wiring the wrong shape into a
      // consumer that silently ignores it.
      node.send([
        // 1: canonical — the metrics plus the meta a consumer needs to interpret them,
        //    notably `caps`, so a dashboard knows which metrics this unit cannot report at
        //    all (and hides those tiles instead of showing an empty one).
        {
          payload: {
            ...tel,
            name: state.name,
            backend: state.backend,
            online: state.online,
            caps: state.caps
          }
        },
        // 2: ready for `influxdb out` — [fields, tags]. Fields only: no meta, no caps.
        {
          measurement,
          payload: [tel, { unit: state.name || 'daikin', backend: state.backend || '' }]
        }
      ])
    }

    const unsubscribe = unit.subscribe(emit)

    // an input message forces an immediate emit (e.g. from an inject on a schedule)
    node.on('input', (msg, send, done) => {
      last = null
      emit(unit.getState())
      done()
    })

    node.on('close', (done) => {
      if (unsubscribe) unsubscribe()
      done()
    })
  }

  RED.nodes.registerType('gyb-daikin-telemetry', DaikinTelemetryNode)
}

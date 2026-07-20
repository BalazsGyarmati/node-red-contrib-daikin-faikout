const rt = require('../dist/runtime.cjs')

/**
 * gyb-daikin-unit — CONFIG node. One per air-conditioner. The hub of the package:
 *   - owns the single canonical state of the unit (in plain memory; never the context store)
 *   - resolves capabilities (backend default -> config override -> auto-detected from device)
 *   - owns the transport (mock / stock HTTP poll / Faikout WebSocket), except for Faikout MQTT
 *     where the user wires their own mqtt in/out nodes and we only encode/decode.
 *
 * Sibling nodes (gyb-daikin-ac, gyb-daikin-telemetry) subscribe to it, so the device is read once and
 * shared — no duplicate connections, no double wiring.
 */
module.exports = function (RED) {
  function DaikinUnitNode (config) {
    RED.nodes.createNode(this, config)
    const node = this

    node.unitName = config.name || 'Daikin'
    node.backend = config.backend === 'stock' ? 'stock' : 'faikout'
    node.transport = config.transport || (node.backend === 'stock' ? 'http' : 'mqtt')
    node.host = (config.host || '').trim()
    node.mqttHost = (config.mqttHost || '').trim()
    node.pollInterval = Math.max(5, Number(config.pollInterval) || 15) * 1000

    const capsConfig = {
      fanSteps: config.fanSteps,
      fanQuiet: config.fanQuiet !== false,
      targetHum: config.targetHum === true,
      swingModes: config.swingModes || '',
      modelIndoor: config.modelIndoor || '',
      modelOutdoor: config.modelOutdoor || ''
    }

    // ---- canonical state (plain memory) -------------------------------------
    let detectedCaps = null
    let state = {
      name: node.unitName,
      backend: node.backend,
      online: false,
      caps: rt.resolveCaps(node.backend, capsConfig, null)
    }

    const subscribers = new Set()
    node.subscribe = (fn) => { subscribers.add(fn); if (state.online || state.power !== undefined) fn(state); return () => subscribers.delete(fn) }
    node.getState = () => state

    const publish = () => { for (const fn of subscribers) { try { fn(state) } catch (e) { node.error(e) } } }

    /** Merge a decoded {control, telemetry, meta, caps} into the canonical state. */
    const ingestDecoded = (d) => {
      if (d.caps) {
        detectedCaps = rt.deepMerge(detectedCaps || {}, d.caps)
        if (d.caps.fanSteps != null) detectedCaps.fanSteps = d.caps.fanSteps
      }
      state = rt.deepMerge(state, {
        ...(d.control || {}),
        ...(d.telemetry || {}),
        ...(d.meta || {}),
        name: node.unitName,
        backend: node.backend,
        caps: rt.resolveCaps(node.backend, capsConfig, detectedCaps)
      })
      if (state.online === undefined) state.online = true
      publish()
    }
    node.ingestDecoded = ingestDecoded

    /** Feed a RAW device payload in (used by gyb-daikin-ac in Faikout MQTT mode). */
    node.ingestRaw = (raw) => {
      if (node.backend !== 'faikout' || !raw || typeof raw !== 'object') return
      ingestDecoded(rt.faikout.decodeStatus(raw))
    }

    /** Feed a fault in (Faikout `error/<host>/control` topic). `null` clears it. */
    node.ingestError = (err) => {
      const e = rt.faikout.decodeError(err)
      if (state.error === e) return
      state = { ...state, error: e }
      publish()
    }

    const setOffline = (err) => {
      if (state.online !== false) { state = { ...state, online: false }; publish() }
      if (err) node.debug(`${node.unitName}: ${err.message}`)
    }

    // ---- transports ---------------------------------------------------------
    let transportHandle = null
    let pollTimer = null

    function startMock () {
      const dev = rt.createMockDevice({
        backend: node.backend,
        name: node.unitName,
        intervalMs: node.pollInterval,
        onStatus: (d) => ingestDecoded(d)
      })
      dev.start()
      transportHandle = {
        apply: (delta) => { dev.applyCommand(delta); return { sent: true, out: null } },
        close: () => dev.stop()
      }
      node.log(`${node.unitName}: mock transport (${node.backend})`)
    }

    function startStockHttp () {
      if (!node.host) { node.error('No host configured'); return }
      const client = rt.stock.createStockClient({ host: node.host })
      let energyTick = 0

      const poll = async (opts = {}) => {
        try {
          // energy endpoints are slow & cumulative: only read them every 20th poll (~5 min).
          // Demand rides the same slow tick (it only changes when someone sets it), except
          // right after WE set it, when we read it straight back to confirm.
          const withEnergy = (energyTick++ % 20) === 0
          const r = await client.readAll({ withEnergy, withDemand: withEnergy || !!opts.withDemand })
          ingestDecoded({ control: r.control, telemetry: r.telemetry, caps: r.caps, meta: { online: true } })
        } catch (err) { setOffline(err) }
      }

      // capability auto-detection once, then an IMMEDIATE first poll (never wait a full cycle)
      client.readModel().then((m) => {
        if (m) ingestDecoded({ caps: { controls: m.controls }, meta: m.model ? { model: m.model } : {} })
      }).catch(() => {})
      poll()
      pollTimer = setInterval(poll, node.pollInterval)

      transportHandle = {
        apply: async (delta) => {
          await client.applyCommand(delta)
          // read back immediately so the UI confirms from the device, not optimistically
          poll({ withDemand: delta.demand !== undefined })
          return { sent: true, out: null }
        },
        close: () => clearInterval(pollTimer)
      }
      node.log(`${node.unitName}: stock HTTP ${node.host} every ${node.pollInterval / 1000}s`)
    }

    function startFaikoutWs () {
      if (!node.host) { node.error('No host configured'); return }
      const ws = rt.faikout.createWsClient({
        host: node.host,
        onStatus: (s) => ingestDecoded(rt.faikout.decodeStatus(s)),
        onError: (e) => setOffline(e)
      })
      transportHandle = {
        apply: (delta) => { ws.send(rt.faikout.encodeCommand(delta)); return { sent: true, out: null } },
        close: () => ws.close()
      }
      node.log(`${node.unitName}: Faikout WebSocket ws://${node.host}/status`)
    }

    function startFaikoutMqtt () {
      // The user wires their own mqtt in/out. We only encode/decode.
      const tp = rt.faikout.topics(node.mqttHost)
      node.topics = tp
      transportHandle = {
        apply: (delta) => ({
          sent: false,
          out: { topic: tp.command, payload: rt.faikout.encodeCommand(delta) }
        }),
        close: () => {}
      }
      node.log(`${node.unitName}: Faikout MQTT — wire "${tp.status}" in, "${tp.command}" out`)
    }

    switch (node.transport) {
      case 'mock': startMock(); break
      case 'ws': startFaikoutWs(); break
      case 'mqtt': startFaikoutMqtt(); break
      case 'http':
      default:
        if (node.backend === 'stock') startStockHttp()
        else startFaikoutWs()
    }

    /**
     * Apply a canonical delta.
     * Managed transports send it themselves -> { sent: true, out: null }.
     * MQTT returns the encoded message for gyb-daikin-ac to emit -> { sent: false, out: {topic,payload} }.
     */
    node.applyCommand = async (delta) => {
      if (!transportHandle) return { sent: false, out: null }
      // optimistic local update so the UI feels instant; the device confirms right after
      state = rt.deepMerge(state, delta)
      publish()
      try {
        return await transportHandle.apply(delta)
      } catch (err) {
        node.error(`${node.unitName}: command failed — ${err.message}`)
        setOffline(err)
        return { sent: false, out: null }
      }
    }

    /** In MQTT mode: the message to publish on connect so the device reports immediately. */
    node.forceStatusMessage = () => {
      if (node.transport !== 'mqtt') return null
      return { topic: rt.faikout.topics(node.mqttHost).forceStatus, payload: '' }
    }

    node.on('close', (done) => {
      subscribers.clear()
      clearInterval(pollTimer)
      if (transportHandle) transportHandle.close()
      transportHandle = null
      done()
    })
  }

  RED.nodes.registerType('gyb-daikin-unit', DaikinUnitNode)
}

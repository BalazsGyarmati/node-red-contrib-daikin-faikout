const rt = require('../dist/runtime.cjs')

/**
 * gyb-daikin-ac — headless controller core. Speaks the canonical schema, so it is useful with or
 * without any dashboard (automations, other UIs, logging).
 *
 * Input  : a canonical command delta, e.g. { setpoint: 22 } or { power: true, mode: 'cool' }
 *          (in Faikout MQTT mode it also accepts the RAW device status coming from `mqtt in`)
 * Output 1: the full canonical state, on every change
 * Output 2: the protocol-encoded device command (Faikout MQTT mode only) -> wire to `mqtt out`
 */
module.exports = function (RED) {
  function DaikinAcNode (config) {
    RED.nodes.createNode(this, config)
    const node = this
    const unit = RED.nodes.getNode(config.unit)

    if (!unit) {
      node.status({ fill: 'red', shape: 'ring', text: 'no unit configured' })
      node.error('No Daikin unit configured')
      return
    }

    const setStatus = (state) => {
      if (!state || state.online === false) {
        node.status({ fill: 'red', shape: 'ring', text: 'offline' })
        return
      }
      if (rt.hasError(state.error)) {
        node.status({ fill: 'red', shape: 'dot', text: `fault: ${state.error}` })
        return
      }
      const bits = [state.power ? 'on' : 'off']
      if (state.power && state.mode) bits.push(state.mode)
      if (rt.isNum(state.setpoint)) bits.push(`${state.setpoint}°C`)
      if (rt.isNum(state.roomTemp)) bits.push(`(room ${state.roomTemp}°)`)
      node.status({ fill: state.power ? 'green' : 'grey', shape: 'dot', text: bits.join(' ') })
    }

    // Emit the full canonical state whenever the unit changes.
    const unsubscribe = unit.subscribe((state) => {
      setStatus(state)
      node.send([{ payload: state }, null])
    })

    /**
     * In Faikout MQTT mode the raw device status arrives on our input (from `mqtt in`).
     * Distinguish it from a canonical command primarily by the topic, with a shape fallback.
     */
    const isRawDeviceStatus = (msg) => {
      if (unit.transport !== 'mqtt') return false
      if (unit.topics && msg.topic === unit.topics.status) return true
      const p = msg.payload
      if (!p || typeof p !== 'object') return false
      // Faikout-only raw keys (canonical uses roomTemp/setpoint/swingV instead)
      return p.home !== undefined || p.swingv !== undefined || p.temp !== undefined ||
        (typeof p.mode === 'string' && p.mode.length === 1)
    }

    /** The Faikout error topic (a rejected command) — wire it into the same `mqtt in`. */
    const isErrorMessage = (msg) =>
      unit.transport === 'mqtt' && unit.topics && msg.topic === unit.topics.error

    node.on('input', async (msg, send, done) => {
      try {
        if (isErrorMessage(msg)) {
          unit.ingestError(msg.payload)
          return done()
        }
        if (isRawDeviceStatus(msg)) {
          const raw = typeof msg.payload === 'string' ? JSON.parse(msg.payload) : msg.payload
          unit.ingestRaw(raw)
          return done()
        }

        const delta = msg.payload
        if (!delta || typeof delta !== 'object' || Array.isArray(delta)) {
          node.warn('Expected a canonical command object on the input, e.g. { setpoint: 22 }')
          return done()
        }

        const res = await unit.applyCommand(delta)
        // MQTT mode: we cannot send ourselves — hand the encoded command to output 2.
        if (res && res.out) {
          send([null, { topic: res.out.topic, payload: res.out.payload }])
        }
        done()
      } catch (err) {
        done(err)
      }
    })

    // MQTT mode: ask the device to report immediately once the broker link is up, so a
    // Node-RED restart re-syncs without waiting for the next periodic status.
    let forceTimer = null
    if (unit.transport === 'mqtt') {
      const force = unit.forceStatusMessage()
      if (force) {
        forceTimer = setTimeout(() => node.send([null, force]), 2000)
      }
    }

    node.on('close', (done) => {
      clearTimeout(forceTimer)
      if (unsubscribe) unsubscribe()
      done()
    })
  }

  RED.nodes.registerType('gyb-daikin-ac', DaikinAcNode)
}

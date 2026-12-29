'use strict'

const http = require('node:http')
const { randomUUID } = require('node:crypto')

// Ephemeral loopback-only WebDAV server. No on-disk data and no third-party endpoints.
async function startWebDav({ intercept } = {}) {
  const user = 'citeora-test'
  const password = randomUUID()
  const authorization = 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
  const directories = new Set(['/dav'])
  const files = new Map()

  function resource(key) {
    const folder = directories.has(key)
    const href = key.split('/').map(encodeURIComponent).join('/') + (folder ? '/' : '')
    return '<D:response><D:href>' + href + '</D:href><D:propstat><D:prop>' +
      '<D:resourcetype>' + (folder ? '<D:collection/>' : '') + '</D:resourcetype>' +
      '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>'
  }

  const server = http.createServer(async (req, res) => {
    function send(status, body, type = 'text/plain') {
      res.writeHead(status, { 'Content-Type': type })
      res.end(body)
    }
    try {
      if (req.headers.authorization !== authorization) return send(401)
      const key = decodeURIComponent(req.url).replace(/\/$/, '')
      if (!/^\/dav(?:\/|$)/.test(key)) return send(403)
      const parent = key.slice(0, key.lastIndexOf('/'))
      const exists = directories.has(key) || files.has(key)
      if (intercept && await intercept({ method: req.method, path: key, headers: req.headers, res })) return
      switch (req.method) {
        case 'PROPFIND': {
          req.resume()
          if (!exists) return send(404)
          if (!['0', '1'].includes(req.headers.depth)) return send(400)
          const keys = [key]
          if (req.headers.depth === '1') {
            for (const name of [...directories, ...files.keys()]) {
              if (name.slice(0, name.lastIndexOf('/')) === key) keys.push(name)
            }
          }
          return send(207, '<?xml version="1.0" encoding="utf-8"?>' +
            '<D:multistatus xmlns:D="DAV:">' + keys.map(resource).join('') + '</D:multistatus>', 'application/xml')
        }
        case 'MKCOL':
          if (exists) return send(405)
          if (!directories.has(parent)) return send(409)
          directories.add(key)
          return send(201)
        case 'GET':
          if (!files.has(key)) return send(404)
          return send(200, files.get(key), 'application/octet-stream')
        case 'PUT': {
          if (!directories.has(parent)) return send(409)
          if (req.headers['if-none-match'] !== '*') return send(428)
          const chunks = []
          for await (const chunk of req) chunks.push(chunk)
          if (files.has(key) || directories.has(key)) return send(412)
          files.set(key, Buffer.concat(chunks))
          return send(201)
        }
        default: return send(405)
      }
    } catch {
      if (!res.headersSent) send(500)
      else res.destroy()
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    server: 'http://127.0.0.1:' + server.address().port + '/dav/',
    user,
    password,
    close: async () => new Promise(resolve => {
      server.close(resolve)
      server.closeAllConnections()
    })
  }
}

module.exports = { startWebDav }

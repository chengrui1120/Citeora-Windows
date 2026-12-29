'use strict'

const http = require('node:http')
const { createHash, randomUUID } = require('node:crypto')

function etag(bytes) {
  return '"' + createHash('sha256').update(bytes).digest('hex') + '"'
}

// In-memory fixtures use decoded paths, e.g. /dav/Citeora/.citeora-sync/library.citeora.
async function startCompatDav({ intercept } = {}) {
  const user = 'citeora-local'
  const password = randomUUID()
  const auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
  const dirs = new Set(['/dav'])
  const files = new Map()
  const server = http.createServer(async (request, res) => {
    const { method, headers } = request
    function send(status, body, extra = {}) {
      res.writeHead(status, extra)
      res.end(body)
    }
    try {
      if (headers.authorization !== auth) return send(401)
      const path = decodeURIComponent(request.url).replace(/\/$/, '')
      if (!/^\/dav(?:\/|$)/.test(path)) return send(403)
      if (intercept && await intercept({ method, headers, path, res, files })) return
      const parent = path.slice(0, path.lastIndexOf('/'))
      switch (method) {
        case 'MKCOL': {
          if (dirs.has(path) || files.has(path)) return send(405)
          if (!dirs.has(parent)) return send(409)
          dirs.add(path)
          return send(201)
        }
        case 'PROPFIND': {
          request.resume()
          if (!dirs.has(path) && !files.has(path)) return send(404)
          const dir = dirs.has(path)
          const href = path.split('/').map(encodeURIComponent).join('/') + (dir ? '/' : '')
          const props = dir ? '<d:resourcetype><d:collection/></d:resourcetype>' :
            '<d:resourcetype/><d:getetag>' + etag(files.get(path)) + '</d:getetag>'
          return send(207, '<?xml version="1.0" encoding="utf-8"?>' +
            '<d:multistatus xmlns:d="DAV:"><d:response><d:href>' + href + '</d:href><d:propstat>' +
            '<d:prop>' + props + '</d:prop><d:status>HTTP/1.1 200 OK</d:status>' +
            '</d:propstat></d:response></d:multistatus>', { 'Content-Type': 'application/xml' })
        }
        case 'HEAD':
        case 'GET': {
          if (!files.has(path)) return send(404)
          const bytes = files.get(path)
          const tag = etag(bytes)
          if (headers['if-match'] && headers['if-match'] !== tag) return send(412)
          if (headers['if-none-match'] === '*' || headers['if-none-match'] === tag) return send(304)
          return send(200, method === 'HEAD' ? undefined : bytes, {
            'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, ETag: tag
          })
        }
        case 'PUT': {
          if (!dirs.has(parent) || dirs.has(path)) return send(409)
          const chunks = []
          for await (const chunk of request) chunks.push(chunk)
          const present = files.has(path)
          const match = headers['if-match']
          if (headers['if-none-match'] === '*' && !match) {
            if (present) return send(412)
          } else if (match && !headers['if-none-match']) {
            if (!present || etag(files.get(path)) !== match) return send(412)
          } else return send(428)
          const bytes = Buffer.concat(chunks)
          files.set(path, bytes)
          return send(present ? 204 : 201, undefined, { ETag: etag(bytes) })
        }
        default: return send(405)
      }
    } catch {
      if (!res.headersSent) return send(500)
      res.destroy()
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    server: 'http://127.0.0.1:' + server.address().port + '/dav/',
    user, password, files,
    close: async () => new Promise(resolve => {
      server.close(resolve)
      server.closeAllConnections()
    })
  }
}

module.exports = { startCompatDav }

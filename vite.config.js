import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import mysql from 'mysql2/promise'
import { vmmDemoSqlApi } from './server/demoSqlApi.js'

const SERVICE_TYPES = ['AC AMC', 'Lift AMC', 'Pest Control AMC']
const DEMO_DB = 'demo_vmm'

function vmmAmcApi(env) {
  let pool

  const db = () => {
    const dbName = env.DB_NAME || 'vmmdb'
    if (dbName !== DEMO_DB) {
      throw new Error(`Vendor API is demo-only; set DB_NAME=${DEMO_DB} (got ${dbName})`)
    }
    if (!pool) {
      pool = mysql.createPool({
        host: env.DB_HOST,
        port: Number(env.DB_PORT || 3306),
        user: env.DB_USER,
        password: env.DB_PASSWORD,
        database: dbName,
        waitForConnections: true,
        connectionLimit: 5,
      })
    }
    return pool
  }

  const send = (res, status, payload) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(payload))
  }

  const readBody = (req) => new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}) } catch (err) { reject(err) }
    })
    req.on('error', reject)
  })

  const isMissingTable = (err) => err && (
    err.code === 'ER_NO_SUCH_TABLE' ||
    /doesn't exist|unknown table|no such table/i.test(err.message || '')
  )

  const mapAmcRow = (r) => ({
    id: `${r.serviceType}|${r.storeCode}`,
    storeCode: r.storeCode,
    storeName: r.storeName,
    serviceType: r.serviceType,
    vendorName: r.vendorName,
    vendorEmail: r.vendorEmail,
    vendorPhone: r.vendorPhone,
  })

  const mapWarrantyRow = (r) => ({
    ...r,
    id: r.id || r.vendorName,
    aliases: r.aliases
      ? String(r.aliases).split(',').map(a => a.trim()).filter(Boolean)
      : [],
  })

  const AMC_SELECT = `
    SELECT store_code       AS storeCode,
           store_name       AS storeName,
           service_type     AS serviceType,
           vendor_name      AS vendorName,
           vendor_email     AS vendorEmail,
           vendor_phone     AS vendorPhone
    FROM vmm_amc_vendors
    WHERE is_active = 1
    ORDER BY FIELD(service_type, 'AC AMC', 'Lift AMC', 'Pest Control AMC'), store_code
  `

  return {
    name: 'vmm-amc-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = new URL(req.url || '/', 'http://localhost').pathname.replace(/^\/crm-vmm/, '')

        // ── AMC read / single save ─────────────────────────────────────────
        if (path === '/api/amc-vendors') {
          try {
            if (req.method === 'GET') {
              const [rows] = await db().query(AMC_SELECT)
              return send(res, 200, {
                rows: rows.map(mapAmcRow),
                source: `${env.DB_NAME || 'vmmdb'}.vmm_amc_vendors`,
              })
            }

            if (req.method === 'POST') {
              const body = await readBody(req)
              const storeCode = String(body.storeCode || '').trim().toUpperCase()
              const serviceType = String(body.serviceType || '').trim()
              const vendorName = String(body.vendorName || '').trim()
              if (!storeCode || !SERVICE_TYPES.includes(serviceType) || !vendorName) {
                return send(res, 400, { success: false, error: 'storeCode, serviceType and vendorName are required' })
              }
              const values = [
                body.storeName || null,
                vendorName,
                body.vendorEmail || null,
                body.vendorPhone || null,
                storeCode,
                serviceType,
              ]
              const [result] = await db().query(`
                UPDATE vmm_amc_vendors
                SET store_name = ?, vendor_name = ?, vendor_email = ?, vendor_phone = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE store_code = ? AND service_type = ?
              `, values)
              if (!result.affectedRows) {
                return send(res, 404, { success: false, error: 'AMC vendor row not found' })
              }
              return send(res, 200, {
                success: true,
                row: mapAmcRow({
                  storeCode,
                  storeName: values[0],
                  serviceType,
                  vendorName,
                  vendorEmail: values[2],
                  vendorPhone: values[3],
                }),
              })
            }

            return send(res, 405, { success: false, error: 'Method not allowed' })
          } catch (err) {
            console.error('[vmm-amc-api]', err)
            return send(res, 500, { success: false, error: err.message || 'AMC API failed' })
          }
        }

        // ── AMC bulk import ────────────────────────────────────────────────
        if (path === '/api/amc-vendors/import') {
          if (req.method !== 'POST') return send(res, 405, { success: false, error: 'Method not allowed' })
          try {
            const body = await readBody(req)
            const input = Array.isArray(body.rows) ? body.rows : []
            const values = []
            for (const row of input) {
              const storeCode = String(row.storeCode || '').trim().toUpperCase()
              const serviceType = String(row.serviceType || '').trim()
              const vendorName = String(row.vendorName || '').trim()
              if (!storeCode || !SERVICE_TYPES.includes(serviceType) || !vendorName) continue
              values.push([
                storeCode,
                row.storeName || null,
                serviceType,
                vendorName,
                row.vendorEmail || null,
                row.vendorPhone || null,
              ])
            }
            if (!values.length) {
              return send(res, 400, { success: false, error: 'No valid rows to import' })
            }
            await db().query(`
              INSERT INTO vmm_amc_vendors
                (store_code, store_name, service_type, vendor_name, vendor_email, vendor_phone, is_active)
              VALUES ?
              ON DUPLICATE KEY UPDATE
                store_name   = COALESCE(VALUES(store_name), store_name),
                vendor_name  = VALUES(vendor_name),
                vendor_email = COALESCE(VALUES(vendor_email), vendor_email),
                vendor_phone = COALESCE(VALUES(vendor_phone), vendor_phone),
                is_active    = 1,
                updated_at   = CURRENT_TIMESTAMP
            `, [values])
            return send(res, 200, { success: true, imported: values.length })
          } catch (err) {
            console.error('[vmm-amc-api] import', err)
            return send(res, 500, { success: false, error: err.message || 'AMC import failed' })
          }
        }

        // ── Warranty vendor master (read / single save) ────────────────────
        if (path === '/api/warranty-vendors') {
          try {
            if (req.method === 'GET') {
              const [rows] = await db().query(`
                SELECT id, vendor_name AS vendorName, vendor_email AS vendorEmail,
                       vendor_phone AS vendorPhone, aliases, source
                FROM vmm_warranty_vendors
                WHERE is_active = 1
                ORDER BY vendor_name
              `)
              return send(res, 200, {
                rows: rows.map(mapWarrantyRow),
                source: `${env.DB_NAME || 'vmmdb'}.vmm_warranty_vendors`,
              })
            }

            if (req.method === 'POST') {
              const body = await readBody(req)
              const vendorName = String(body.vendorName || '').trim()
              if (!vendorName) {
                return send(res, 400, { success: false, error: 'vendorName is required' })
              }
              const aliases = Array.isArray(body.aliases)
                ? body.aliases.join(',')
                : (body.aliases || null)
              await db().query(`
                INSERT INTO vmm_warranty_vendors
                  (vendor_name, vendor_email, vendor_phone, aliases, source, is_active)
                VALUES (?, ?, ?, ?, ?, 1)
                ON DUPLICATE KEY UPDATE
                  vendor_email = VALUES(vendor_email),
                  vendor_phone = VALUES(vendor_phone),
                  aliases      = VALUES(aliases),
                  source       = VALUES(source),
                  is_active    = 1,
                  updated_at   = CURRENT_TIMESTAMP
              `, [vendorName, body.vendorEmail || null, body.vendorPhone || null, aliases, body.source || 'Manual edit'])
              return send(res, 200, {
                success: true,
                row: mapWarrantyRow({
                  id: body.id || vendorName,
                  vendorName,
                  vendorEmail: body.vendorEmail || '',
                  vendorPhone: body.vendorPhone || '',
                  aliases: body.aliases || [],
                  source: body.source || 'Manual edit',
                }),
              })
            }

            return send(res, 405, { success: false, error: 'Method not allowed' })
          } catch (err) {
            if (isMissingTable(err)) {
              return send(res, 503, {
                success: false,
                code: 'TABLE_MISSING',
                error: 'vmm_warranty_vendors is not installed — run docs/sql/vmm_warranty_vendors.sql',
              })
            }
            console.error('[vmm-amc-api] warranty', err)
            return send(res, 500, { success: false, error: err.message || 'Warranty API failed' })
          }
        }

        // ── Warranty bulk import ───────────────────────────────────────────
        if (path === '/api/warranty-vendors/import') {
          if (req.method !== 'POST') return send(res, 405, { success: false, error: 'Method not allowed' })
          try {
            const body = await readBody(req)
            const input = Array.isArray(body.rows) ? body.rows : []
            const values = []
            for (const row of input) {
              const vendorName = String(row.vendorName || '').trim()
              if (!vendorName) continue
              const aliases = Array.isArray(row.aliases)
                ? row.aliases.join(',')
                : (row.aliases || null)
              values.push([
                vendorName,
                row.vendorEmail || null,
                row.vendorPhone || null,
                aliases,
                row.source || 'CSV import',
              ])
            }
            if (!values.length) {
              return send(res, 400, { success: false, error: 'No valid rows to import' })
            }
            await db().query(`
              INSERT INTO vmm_warranty_vendors
                (vendor_name, vendor_email, vendor_phone, aliases, source, is_active)
              VALUES ?
              ON DUPLICATE KEY UPDATE
                vendor_email = COALESCE(VALUES(vendor_email), vendor_email),
                vendor_phone = COALESCE(VALUES(vendor_phone), vendor_phone),
                aliases      = COALESCE(VALUES(aliases), aliases),
                source       = VALUES(source),
                is_active    = 1,
                updated_at   = CURRENT_TIMESTAMP
            `, [values])
            return send(res, 200, { success: true, imported: values.length })
          } catch (err) {
            if (isMissingTable(err)) {
              return send(res, 503, {
                success: false,
                code: 'TABLE_MISSING',
                error: 'vmm_warranty_vendors is not installed — run docs/sql/vmm_warranty_vendors.sql',
              })
            }
            console.error('[vmm-amc-api] warranty import', err)
            return send(res, 500, { success: false, error: err.message || 'Warranty import failed' })
          }
        }

        return next()
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react(), vmmAmcApi(env), vmmDemoSqlApi(env)],
    base: env.VITE_BASE_PATH || '/crm-vmm/',
    server: {
      proxy: {
        '/webhook': {
          target: 'https://automation.openmindhelpline.com',
          changeOrigin: true,
          secure: true,
        },
        '/cloud-webhook': {
          target: 'https://inder20216.app.n8n.cloud',
          changeOrigin: true,
          secure: true,
          rewrite: (path) => path.replace(/^\/cloud-webhook/, '/webhook'),
        }
      }
    }
  }
})

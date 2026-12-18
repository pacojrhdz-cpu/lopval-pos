import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { Download, ArrowDown, ArrowUp, Search } from 'lucide-react'
import { mxn, startOfDay, endOfDay, startOfWeek, startOfMonth, startOfYear } from '../../utils/format'
import {
  LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer, PieChart, Pie, Cell
} from 'recharts'

const PERIODS = [
  { id: 'today',   label: 'Hoy' },
  { id: 'week',    label: 'Esta semana' },
  { id: 'month',   label: 'Este mes' },
  { id: 'year',    label: 'Este año' },
  { id: 'custom',  label: 'Personalizado' },
]

const PIE_COLORS = ['#DC2626', '#2563EB', '#9333EA', '#16A34A', '#CA8A04']

// Supabase regresa máximo 1000 filas por consulta: se piden por páginas
async function fetchAll(build) {
  const out = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999)
    if (error) { console.error(error.message); break }
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

export default function Statistics() {
  const [period,    setPeriod]    = useState('week')
  const [dateFrom,  setDateFrom]  = useState('')
  const [dateTo,    setDateTo]    = useState('')
  const [sales,     setSales]     = useState([])
  const [items,     setItems]     = useState([])
  const [loading,   setLoading]   = useState(true)
  const [branches,  setBranches]  = useState([])
  const [branchId,  setBranchId]  = useState('all')
  const [catByProd, setCatByProd] = useState({})
  const now = new Date()

  useEffect(() => {
    supabase.from('branches').select('id, name').eq('active', true).order('name')
      .then(({ data }) => setBranches(data ?? []))
    fetchAll(() => supabase.from('products').select('id, categories(name)'))
      .then(rows => setCatByProd(Object.fromEntries(rows.map(p => [p.id, p.categories?.name ?? 'Sin categoría']))))
  }, [])

  useEffect(() => { fetchData() }, [period, dateFrom, dateTo, branchId])

  function getRange() {
    switch (period) {
      case 'today':  return { from: startOfDay(now),   to: endOfDay(now) }
      case 'week':   return { from: startOfWeek(now),  to: endOfDay(now) }
      case 'month':  return { from: startOfMonth(now), to: endOfDay(now) }
      case 'year':   return { from: startOfYear(now),  to: endOfDay(now) }
      case 'custom': return { from: dateFrom + 'T00:00:00', to: dateTo + 'T23:59:59' }
      default: return { from: startOfWeek(now), to: endOfDay(now) }
    }
  }

  async function fetchData() {
    if (period === 'custom' && (!dateFrom || !dateTo)) return
    setLoading(true)
    const { from, to } = getRange()

    const [s, i] = await Promise.all([
      fetchAll(() => {
        let q = supabase.from('sales').select('*').gte('created_at', from).lte('created_at', to).eq('status','completed').order('created_at')
        return branchId === 'all' ? q : q.eq('branch_id', branchId)
      }),
      fetchAll(() => {
        let q = supabase.from('sale_items')
          .select('id, product_id, product_name, quantity, subtotal, sales!inner(created_at,status,branch_id,origin)')
          .gte('sales.created_at', from).lte('sales.created_at', to).eq('sales.status','completed').order('id')
        return branchId === 'all' ? q : q.eq('sales.branch_id', branchId)
      }),
    ])
    setSales(s)
    setItems(i)
    setLoading(false)
  }

  // ── Métricas ──────────────────────────────────────────────
  const totalRevenue  = sales.reduce((s, v) => s + Number(v.total), 0)
  const totalDiscount = sales.reduce((s, v) => s + Number(v.discount), 0)
  const avgTicket     = sales.length ? totalRevenue / sales.length : 0
  const totalItems    = items.reduce((s, i) => s + i.quantity, 0)

  // ── Ventas por día ────────────────────────────────────────
  const dayMap = {}
  sales.forEach(s => {
    const day = new Date(s.created_at).toLocaleDateString('es-MX', { month: 'short', day: 'numeric' })
    dayMap[day] = (dayMap[day] || 0) + Number(s.total)
  })
  const dailyData = Object.entries(dayMap).map(([day, total]) => ({ day, total }))

  // ── Por hora (solo para hoy/semana) ──────────────────────
  const hourBuckets = Array(24).fill(0)
  sales.forEach(s => { hourBuckets[new Date(s.created_at).getHours()] += Number(s.total) })
  const hourlyData = hourBuckets.map((v,i) => ({ hora: `${String(i).padStart(2,'0')}h`, ventas: v })).filter(h => h.ventas > 0)

  // ── Por método ────────────────────────────────────────────
  const methodMap = {}
  sales.forEach(s => {
    const k = s.payment_method === 'plataforma' ? (s.platform_name ?? 'Plataforma') : s.payment_method
    if (!methodMap[k]) methodMap[k] = { count: 0, total: 0 }
    methodMap[k].count++
    methodMap[k].total += Number(s.total)
  })
  const methodData = Object.entries(methodMap).map(([name, d]) => ({ name: capitalize(name), ...d }))

  // ── Top productos ─────────────────────────────────────────
  const prodMap = {}
  items.forEach(i => {
    if (!prodMap[i.product_name]) prodMap[i.product_name] = { qty: 0, revenue: 0 }
    prodMap[i.product_name].qty     += i.quantity
    prodMap[i.product_name].revenue += Number(i.subtotal)
  })
  const topProds = Object.entries(prodMap)
    .sort((a, b) => b[1].revenue - a[1].revenue)
    .slice(0, 10)
    .map(([name, d]) => ({ name, ...d }))

  function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1) }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-2xl font-bold text-gray-900">Estadísticas</h1>
        <select value={branchId} onChange={e => setBranchId(e.target.value)}
          className="border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-400">
          <option value="all">Todas las sucursales</option>
          {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </div>

      {/* Selector de período */}
      <div className="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap gap-2 items-center">
        {PERIODS.map(p => (
          <button
            key={p.id}
            onClick={() => setPeriod(p.id)}
            className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${
              period === p.id ? 'bg-red-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}
          >
            {p.label}
          </button>
        ))}
        {period === 'custom' && (
          <>
            <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}
              className="border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-400" />
            <span className="text-gray-400">—</span>
            <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}
              className="border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-400" />
          </>
        )}
      </div>

      {loading ? (
        <div className="text-center py-16 text-gray-400">Cargando estadísticas...</div>
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: 'Ingresos totales', value: mxn(totalRevenue), sub: `${sales.length} ventas` },
              { label: 'Ticket promedio',  value: mxn(avgTicket),    sub: 'por orden' },
              { label: 'Productos vendidos',value: totalItems,        sub: 'unidades' },
              { label: 'Descuentos',        value: mxn(totalDiscount), sub: 'aplicados' },
            ].map(k => (
              <div key={k.label} className="bg-white rounded-2xl p-4 shadow-sm">
                <p className="text-gray-500 text-xs mb-1">{k.label}</p>
                <p className="text-xl font-black text-gray-900">{k.value}</p>
                <p className="text-gray-400 text-xs mt-0.5">{k.sub}</p>
              </div>
            ))}
          </div>

          {/* Gráfica de ventas diarias */}
          {dailyData.length > 1 && (
            <div className="bg-white rounded-2xl p-5 shadow-sm">
              <h2 className="font-semibold text-gray-800 mb-4">Ventas por día</h2>
              <ResponsiveContainer width="100%" height={220}>
                <LineChart data={dailyData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                  <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={v => `$${(v/1000).toFixed(0)}k`} />
                  <Tooltip formatter={v => mxn(v)} />
                  <Line type="monotone" dataKey="total" stroke="#DC2626" strokeWidth={2} dot={{ fill: '#DC2626' }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}

          {/* Histograma horario */}
          {hourlyData.length > 0 && (
            <div className="bg-white rounded-2xl p-5 shadow-sm">
              <h2 className="font-semibold text-gray-800 mb-4">Histograma de ventas por hora</h2>
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={hourlyData}>
                  <XAxis dataKey="hora" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={v => `$${(v/1000).toFixed(0)}k`} />
                  <Tooltip formatter={v => mxn(v)} />
                  <Bar dataKey="ventas" fill="#DC2626" radius={[4,4,0,0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Métodos de pago */}
            <div className="bg-white rounded-2xl p-5 shadow-sm">
              <h2 className="font-semibold text-gray-800 mb-4">Desglose por método de pago</h2>
              {methodData.length > 0 ? (
                <>
                  <div className="space-y-3 mb-4">
                    {methodData.map((m, i) => (
                      <div key={m.name} className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div className="w-3 h-3 rounded-full" style={{ background: PIE_COLORS[i % PIE_COLORS.length] }} />
                          <span className="text-sm text-gray-700">{m.name}</span>
                        </div>
                        <div className="text-right">
                          <p className="text-sm font-bold text-gray-800">{mxn(m.total)}</p>
                          <p className="text-xs text-gray-400">{m.count} ventas</p>
                        </div>
                      </div>
                    ))}
                  </div>
                  <ResponsiveContainer width="100%" height={150}>
                    <PieChart>
                      <Pie data={methodData} dataKey="total" cx="50%" cy="50%" outerRadius={65}>
                        {methodData.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                      </Pie>
                      <Tooltip formatter={v => mxn(v)} />
                    </PieChart>
                  </ResponsiveContainer>
                </>
              ) : <p className="text-gray-400 text-sm text-center py-8">Sin datos</p>}
            </div>

            {/* Top productos */}
            <div className="bg-white rounded-2xl p-5 shadow-sm">
              <h2 className="font-semibold text-gray-800 mb-4">Top 10 productos por ingresos</h2>
              {topProds.length > 0 ? (
                <div className="space-y-2">
                  {topProds.map((p, i) => (
                    <div key={p.name} className="flex items-center gap-3">
                      <span className="text-sm font-black text-gray-200 w-5">{i+1}</span>
                      <div className="flex-1 min-w-0">
                        <div className="flex justify-between">
                          <span className="text-xs font-medium text-gray-700 truncate">{p.name}</span>
                          <span className="text-xs text-gray-400 ml-1">{p.qty} pzas</span>
                        </div>
                        <div className="mt-0.5 bg-gray-100 rounded-full h-1.5">
                          <div className="bg-red-500 h-1.5 rounded-full"
                            style={{ width: `${(p.revenue / topProds[0].revenue) * 100}%` }} />
                        </div>
                      </div>
                      <span className="text-xs font-bold text-red-600 w-16 text-right">{mxn(p.revenue)}</span>
                    </div>
                  ))}
                </div>
              ) : <p className="text-gray-400 text-sm text-center py-8">Sin datos</p>}
            </div>
          </div>

          <ProductRanking items={items} branches={branches} catByProd={catByProd}
            showBranches={branchId === 'all'} />
        </>
      )}
    </div>
  )
}

// ── Ranking completo de productos (todas las sucursales, ordenable) ─────────
function ProductRanking({ items, branches, catByProd, showBranches }) {
  const [sortBy,   setSortBy]   = useState('qty')      // qty | revenue
  const [desc,     setDesc]     = useState(true)
  const [category, setCategory] = useState('all')
  const [origin,   setOrigin]   = useState('all')      // all | mostrador | cuenta
  const [search,   setSearch]   = useState('')
  const [limit,    setLimit]    = useState(50)

  const branchName = Object.fromEntries(branches.map(b => [b.id, b.name]))

  // Se agrupa por nombre: cada sucursal tiene su propio producto con el mismo nombre
  const rows = (() => {
    const map = {}
    for (const it of items) {
      if (origin !== 'all' && (it.sales?.origin ?? 'mostrador') !== origin) continue
      const key = (it.product_name ?? 'Sin nombre').trim()
      const cat = catByProd[it.product_id] ?? 'Sin categoría'
      const r = map[key] ??= { name: key, category: cat, qty: 0, revenue: 0, byBranch: {} }
      r.qty     += Number(it.quantity ?? 0)
      r.revenue += Number(it.subtotal ?? 0)
      const b = it.sales?.branch_id ?? 'x'
      r.byBranch[b] = (r.byBranch[b] ?? 0) + Number(it.quantity ?? 0)
    }
    return Object.values(map)
  })()

  const categories = [...new Set(rows.map(r => r.category))].sort()
  const totalQty = rows.reduce((t, r) => t + r.qty, 0)
  const totalRev = rows.reduce((t, r) => t + r.revenue, 0)
  const branchCols = showBranches ? branches.filter(b => rows.some(r => r.byBranch[b.id])) : []

  const filtered = rows
    .filter(r => category === 'all' || r.category === category)
    .filter(r => !search || r.name.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (desc ? -1 : 1) * (a[sortBy] - b[sortBy]) || a.name.localeCompare(b.name))

  const maxVal = Math.max(0, ...filtered.map(r => r[sortBy]))

  function exportCsv() {
    const head = ['#', 'Producto', 'Categoría', 'Unidades', 'Ingresos', '% unidades', '% ingresos', ...branchCols.map(b => `Unid. ${b.name}`)]
    const body = filtered.map((r, i) => [
      i + 1, r.name, r.category, r.qty, r.revenue.toFixed(2),
      (totalQty ? r.qty / totalQty * 100 : 0).toFixed(1), (totalRev ? r.revenue / totalRev * 100 : 0).toFixed(1),
      ...branchCols.map(b => r.byBranch[b.id] ?? 0),
    ])
    const csv = [head, ...body].map(row => row.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }))
    Object.assign(document.createElement('a'), { href: url, download: 'ranking_productos.csv' }).click()
    URL.revokeObjectURL(url)
  }

  const SortBtn = ({ id, children }) => (
    <button onClick={() => sortBy === id ? setDesc(d => !d) : (setSortBy(id), setDesc(true))}
      className={`inline-flex items-center gap-1 ${sortBy === id ? 'text-gray-900' : 'text-gray-500 hover:text-gray-800'}`}>
      {children}
      {sortBy === id && (desc ? <ArrowDown className="w-3 h-3" /> : <ArrowUp className="w-3 h-3" />)}
    </button>
  )

  return (
    <div className="bg-white rounded-2xl p-5 shadow-sm space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="font-semibold text-gray-800">Ranking de productos</h2>
          <p className="text-xs text-gray-400">{rows.length} productos · {totalQty} unidades · {mxn(totalRev)} en el periodo</p>
        </div>
        <button onClick={exportCsv} className="flex items-center gap-1.5 text-sm bg-gray-900 text-white px-3 py-1.5 rounded-lg">
          <Download className="w-4 h-4" /> Exportar a Excel
        </button>
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        <div className="flex rounded-lg bg-gray-100 p-0.5 text-xs font-medium">
          {[['qty', 'Por unidades'], ['revenue', 'Por ingresos']].map(([k, l]) => (
            <button key={k} onClick={() => setSortBy(k)}
              className={`px-3 py-1.5 rounded-md ${sortBy === k ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500'}`}>{l}</button>
          ))}
        </div>
        <button onClick={() => setDesc(d => !d)}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-gray-100 text-xs font-medium text-gray-700">
          {desc ? <><ArrowDown className="w-3.5 h-3.5" /> Mayor a menor</> : <><ArrowUp className="w-3.5 h-3.5" /> Menor a mayor</>}
        </button>
        <select value={category} onChange={e => setCategory(e.target.value)}
          className="border rounded-lg px-2 py-1.5 text-xs bg-white">
          <option value="all">Todas las categorías</option>
          {categories.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={origin} onChange={e => setOrigin(e.target.value)}
          className="border rounded-lg px-2 py-1.5 text-xs bg-white">
          <option value="all">Mostrador y Cuentas</option>
          <option value="mostrador">Solo mostrador</option>
          <option value="cuenta">Solo cuentas</option>
        </select>
        <div className="relative ml-auto">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar producto"
            className="pl-8 pr-3 py-1.5 bg-gray-100 rounded-lg text-xs w-52" />
        </div>
      </div>

      {filtered.length === 0 ? <p className="text-gray-400 text-sm text-center py-8">Sin datos</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="border-b text-gray-500">
              <tr>
                <th className="text-left py-2 pr-2 w-8">#</th>
                <th className="text-left py-2 pr-2">Producto</th>
                <th className="text-left py-2 pr-2">Categoría</th>
                <th className="text-right py-2 pr-2"><SortBtn id="qty">Unidades</SortBtn></th>
                <th className="text-right py-2 pr-2"><SortBtn id="revenue">Ingresos</SortBtn></th>
                <th className="text-left py-2 pr-2 w-40">% del total</th>
                {branchCols.map(b => <th key={b.id} className="text-right py-2 pr-2 whitespace-nowrap">{b.name}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {filtered.slice(0, limit).map((r, i) => {
                const pct = sortBy === 'qty' ? (totalQty ? r.qty / totalQty : 0) : (totalRev ? r.revenue / totalRev : 0)
                const bar = maxVal ? r[sortBy] / maxVal * 100 : 0
                return (
                  <tr key={r.name} className="hover:bg-gray-50">
                    <td className={`py-2 pr-2 font-black ${desc && i < 3 ? 'text-red-600' : 'text-gray-300'}`}>{i + 1}</td>
                    <td className="py-2 pr-2 font-medium text-gray-800">{r.name}</td>
                    <td className="py-2 pr-2 text-gray-500">{r.category}</td>
                    <td className="py-2 pr-2 text-right font-semibold text-gray-800">{r.qty}</td>
                    <td className="py-2 pr-2 text-right text-gray-700">{mxn(r.revenue)}</td>
                    <td className="py-2 pr-2">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 bg-gray-100 rounded-full h-1.5">
                          <div className="bg-red-500 h-1.5 rounded-full" style={{ width: `${bar}%` }} />
                        </div>
                        <span className="text-gray-400 w-10 text-right">{(pct * 100).toFixed(1)}%</span>
                      </div>
                    </td>
                    {branchCols.map(b => <td key={b.id} className="py-2 pr-2 text-right text-gray-500">{r.byBranch[b.id] ?? '—'}</td>)}
                  </tr>
                )
              })}
            </tbody>
          </table>
          {filtered.length > limit && (
            <button onClick={() => setLimit(l => l + 50)} className="mt-3 text-xs text-gray-500 underline">
              Ver más ({filtered.length - limit} restantes)
            </button>
          )}
        </div>
      )}
    </div>
  )
}

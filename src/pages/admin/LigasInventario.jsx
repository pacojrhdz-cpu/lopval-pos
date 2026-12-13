import { useState, useEffect, useMemo } from 'react'
import { supabase } from '../../lib/supabase'
import { Link2, Wand2, Check, Search } from 'lucide-react'

// Liga cada opción (modificador) de Pizza & Totó con la receta que descuenta del inventario.
// Producto: se descuenta su receta (Alfredo → Pasta Alfredo). Insumo: para extras
// (se descuenta la cantidad que ese insumo tiene en la receta de la pizza/platillo).

const PT_BRANCHES = [
  'aaaaaaaa-0000-0000-0000-000000000001',
  'aaaaaaaa-0000-0000-0000-000000000003',
  'aaaaaaaa-0000-0000-0000-000000000004',
]

const STATUS = {
  sin_liga:  { label: 'Sin liga',        cls: 'bg-red-100 text-red-700' },
  ambiguo:   { label: 'Revisar',         cls: 'bg-amber-100 text-amber-700' },
  auto:      { label: 'Automática',      cls: 'bg-green-100 text-green-700' },
  manual:    { label: 'Manual',          cls: 'bg-blue-100 text-blue-700' },
  no_aplica: { label: 'No descuenta',    cls: 'bg-gray-100 text-gray-500' },
}

export default function LigasInventario() {
  const [branches, setBranches] = useState([])
  const [branchId, setBranchId] = useState(PT_BRANCHES[0])
  const [rows,     setRows]     = useState([])
  const [products, setProducts] = useState([])
  const [ingreds,  setIngreds]  = useState([])
  const [filter,   setFilter]   = useState('pendientes')
  const [search,   setSearch]   = useState('')
  const [loading,  setLoading]  = useState(true)
  const [busy,     setBusy]     = useState(false)
  const [msg,      setMsg]      = useState('')
  const [saved,    setSaved]    = useState({})

  useEffect(() => {
    supabase.from('branches').select('id, name').in('id', PT_BRANCHES).order('name')
      .then(({ data }) => setBranches(data ?? []))
    supabase.from('ingredients').select('id, name, unit').eq('active', true).order('name')
      .then(({ data }) => setIngreds(data ?? []))
  }, [])

  useEffect(() => { load() }, [branchId])

  async function load() {
    setLoading(true)
    // Los grupos de Pizza & Totó no tienen branch_id: la sucursal sale de los productos asignados
    const [{ data: asg }, { data: prods }] = await Promise.all([
      supabase.from('product_modifier_group_assignments').select('group_id, products!inner(branch_id)').eq('products.branch_id', branchId),
      supabase.from('products').select('id, name, branch_id').in('branch_id', PT_BRANCHES).eq('active', true).order('name'),
    ])
    const ids = [...new Set((asg ?? []).map(a => a.group_id))]
    const { data: groups } = ids.length
      ? await supabase.from('modifier_groups').select('id, name, modifiers(*)').in('id', ids).order('name')
      : { data: [] }
    setProducts(prods ?? [])
    setRows((groups ?? []).flatMap(g => (g.modifiers ?? []).map(m => ({ ...m, groupName: g.name }))))
    setLoading(false)
  }

  async function autoLink() {
    setBusy(true); setMsg('')
    const { data, error } = await supabase.rpc('inv_autoligar_modificadores')
    setBusy(false)
    if (error) { setMsg(`Error: ${error.message}`); return }
    setMsg('Ligado automático listo: ' + (data ?? []).map(r => `${STATUS[r.estado]?.label ?? r.estado} ${r.total}`).join(' · ') + '. Las ligas manuales no se tocaron.')
    load()
  }

  function change(id, patch) {
    setRows(rs => rs.map(r => r.id === id ? { ...r, ...patch } : r))
    setSaved(s => ({ ...s, [id]: false }))
  }

  async function save(r) {
    const noAplica = r.link_status === 'no_aplica'
    const payload = {
      recipe_product_id:     noAplica ? null : (r.recipe_product_id || null),
      recipe_product_ind_id: noAplica ? null : (r.recipe_product_ind_id || null),
      recipe_ingredient_id:  noAplica ? null : (r.recipe_ingredient_id || null),
      recipe_factor:         Number(r.recipe_factor) || 1,
      extra_qty:             r.extra_qty === '' || r.extra_qty == null ? null : Number(r.extra_qty),
      link_status:           noAplica ? 'no_aplica' : 'manual',
    }
    const { error } = await supabase.from('modifiers').update(payload).eq('id', r.id)
    if (error) { setMsg(`Error al guardar ${r.name}: ${error.message}`); return }
    change(r.id, payload)
    setSaved(s => ({ ...s, [r.id]: true }))
  }

  const visible = useMemo(() => rows.filter(r => {
    if (filter === 'pendientes' && !['sin_liga', 'ambiguo', null, undefined].includes(r.link_status)) return false
    const t = search.toLowerCase()
    return !t || r.name.toLowerCase().includes(t) || r.groupName.toLowerCase().includes(t)
  }), [rows, filter, search])

  const pend = rows.filter(r => ['sin_liga', 'ambiguo', null, undefined].includes(r.link_status)).length

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <Link2 className="w-6 h-6 text-gray-800" />
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Ligas de inventario</h1>
            <p className="text-xs text-gray-500">Qué receta descuenta cada opción de paquetes, mitades, bebidas y extras</p>
          </div>
        </div>
        <button onClick={autoLink} disabled={busy}
          className="flex items-center gap-2 bg-gray-900 text-white text-sm font-semibold px-4 py-2.5 rounded-xl disabled:opacity-50">
          <Wand2 className="w-4 h-4" /> {busy ? 'Ligando...' : 'Ligar automático por nombre'}
        </button>
      </div>

      {msg && <p className="text-sm bg-gray-50 border rounded-lg px-3 py-2 text-gray-700">{msg}</p>}

      <div className="flex gap-2 flex-wrap items-center">
        {branches.map(b => (
          <button key={b.id} onClick={() => setBranchId(b.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium ${branchId === b.id ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600'}`}>
            {b.name}
          </button>
        ))}
        <span className="mx-2 h-5 w-px bg-gray-200" />
        {[['pendientes', `Por revisar (${pend})`], ['todas', 'Todas']].map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium ${filter === k ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600'}`}>
            {l}
          </button>
        ))}
        <div className="relative ml-auto">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar opción o grupo"
            className="pl-8 pr-3 py-2 bg-gray-100 rounded-lg text-sm w-60" />
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-x-auto">
        {loading ? <p className="text-center py-10 text-gray-400">Cargando...</p> : (
          <table className="w-full text-xs">
            <thead className="bg-gray-50 border-b">
              <tr>
                {['Grupo', 'Opción', 'Estado', 'Descuenta receta de', 'Si es individual', 'Extra: insumo', 'Cant. fija', 'Factor', ''].map(h => (
                  <th key={h} className="text-left px-3 py-2 text-gray-500 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {visible.length === 0 && (
                <tr><td colSpan={9} className="text-center py-10 text-gray-400 text-sm">Nada pendiente en esta sucursal.</td></tr>
              )}
              {visible.map(r => {
                const st = STATUS[r.link_status] ?? { label: 'Sin revisar', cls: 'bg-red-100 text-red-700' }
                const off = r.link_status === 'no_aplica'
                return (
                  <tr key={r.id} className={off ? 'opacity-60' : ''}>
                    <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{r.groupName}</td>
                    <td className="px-3 py-2 font-semibold text-gray-800 whitespace-nowrap">{r.name}</td>
                    <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full font-medium ${st.cls}`}>{st.label}</span></td>
                    <td className="px-3 py-2">
                      <select disabled={off} value={r.recipe_product_id ?? ''} onChange={e => change(r.id, { recipe_product_id: e.target.value || null, recipe_ingredient_id: e.target.value ? null : r.recipe_ingredient_id })}
                        className="border border-gray-200 rounded-md px-2 py-1 w-44 bg-white">
                        <option value="">—</option>
                        {products.filter(p => p.branch_id === branchId || p.id === r.recipe_product_id).map(p => (
                          <option key={p.id} value={p.id}>{p.name}{p.branch_id !== branchId ? ' (mismo nombre en esta sucursal)' : ''}</option>
                        ))}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <select disabled={off} value={r.recipe_product_ind_id ?? ''} onChange={e => change(r.id, { recipe_product_ind_id: e.target.value || null })}
                        className="border border-gray-200 rounded-md px-2 py-1 w-44 bg-white">
                        <option value="">—</option>
                        {products.filter(p => /individual/i.test(p.name) && (p.branch_id === branchId || p.id === r.recipe_product_ind_id)).map(p => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <select disabled={off} value={r.recipe_ingredient_id ?? ''} onChange={e => change(r.id, { recipe_ingredient_id: e.target.value || null, recipe_product_id: e.target.value ? null : r.recipe_product_id })}
                        className="border border-gray-200 rounded-md px-2 py-1 w-40 bg-white">
                        <option value="">—</option>
                        {ingreds.map(i => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <input disabled={off || !r.recipe_ingredient_id} type="number" step="0.001" value={r.extra_qty ?? ''} onChange={e => change(r.id, { extra_qty: e.target.value })}
                        title="Solo si el insumo no está en la receta de la pizza/platillo" className="border border-gray-200 rounded-md px-2 py-1 w-20" />
                    </td>
                    <td className="px-3 py-2">
                      <input disabled={off} type="number" step="0.1" value={r.recipe_factor ?? 1} onChange={e => change(r.id, { recipe_factor: e.target.value })}
                        className="border border-gray-200 rounded-md px-2 py-1 w-16" />
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <label className="mr-2 text-gray-500">
                        <input type="checkbox" checked={off} onChange={e => change(r.id, { link_status: e.target.checked ? 'no_aplica' : 'manual' })} className="mr-1" />
                        No descuenta
                      </label>
                      <button onClick={() => save(r)} className="px-2.5 py-1 rounded-md bg-gray-900 text-white font-medium">
                        {saved[r.id] ? <Check className="w-3.5 h-3.5" /> : 'Guardar'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
      <p className="text-xs text-gray-400">
        Mitades: se descuenta 50% del sabor principal y 50% de la mitad. Extras: la cantidad que ese insumo tiene en la receta de la pizza o platillo;
        "Cant. fija" solo se usa si el insumo no está en esa receta. Factor: 1 = misma porción que el platillo suelto.
      </p>
    </div>
  )
}

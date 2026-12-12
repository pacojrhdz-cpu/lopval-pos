import { useState, useEffect, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { mxn } from '../../utils/format'
import {
  Search, Plus, Minus, Trash2, Tag, ArrowLeft, Clock,
  CreditCard, Banknote, Smartphone, X, CheckCircle,
  AlertTriangle, Printer, ChefHat, Scissors
} from 'lucide-react'
import { printTicket } from '../../utils/thermalPrinter'
import { loadPackagingIds, deductPackaging } from '../../utils/packaging'

// ─── Helpers para mods ──────────────────────────────────────────
function formatModLabel(m) {
  const gn = (m.groupName ?? '').toLowerCase()
  if (!gn.includes('mitad')) return m.name
  const pMatch = gn.match(/pizza\s*(\d+)/)
  if (pMatch) return `P${pMatch[1]}: Mitad ${m.name}`
  return `Mitad ${m.name}`
}
function modsSummary(mods) {
  if (!mods?.length) return null
  return mods.map(m => formatModLabel(m)).join(', ')
}
function modsJson(mods) {
  if (!mods?.length) return null
  return mods.map(m => ({ id: m.id ?? null, name: m.name, group: m.groupName ?? null }))
}

const CAT_COLORS = {
  'Pizzas':    'bg-stone-100 text-stone-700 ring-stone-200',
  'Pastas':    'bg-amber-100 text-amber-700 ring-amber-200',
  'Ensaladas': 'bg-green-100 text-green-700 ring-green-200',
  'Bebidas':   'bg-blue-100 text-blue-700 ring-blue-200',
  'Postres':   'bg-purple-100 text-purple-700 ring-purple-200',
  'Extras':    'bg-yellow-100 text-yellow-700 ring-yellow-200',
}

export default function CuentaDetalle() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user, profile, activeBranch } = useAuth()

  const [account,    setAccount]    = useState(null)
  const [categories, setCategories] = useState([])
  const [products,   setProducts]   = useState([])
  const [cart,       setCart]       = useState([])
  const [selCat,     setSelCat]     = useState('Todos')
  const [search,     setSearch]     = useState('')
  const [discount,   setDiscount]   = useState('')
  const [discReason, setDiscReason] = useState('')
  const [loading,    setLoading]    = useState(true)
  const [saving,     setSaving]     = useState(false)
  const [showPay,    setShowPay]    = useState(false)
  const [showCancel, setShowCancel] = useState(false)
  const [lastSale,   setLastSale]   = useState(null)
  const [sendingCmd,     setSendingCmd]     = useState(false)
  const [cmdSent,        setCmdSent]        = useState(false)
  const [pendingProduct, setPendingProduct] = useState(null)
  const [packagingIds,   setPackagingIds]   = useState({})

  useEffect(() => { loadPackagingIds().then(setPackagingIds) }, [])

  useEffect(() => { fetchAll() }, [id])

  async function fetchAll() {
    setLoading(true)
    const branchId = activeBranch?.id
    const [accRes, catRes, prodRes] = await Promise.all([
      supabase.from('accounts').select('*, account_items(*)').eq('id', id).single(),
      branchId
        ? supabase.from('categories').select('*').eq('active', true).eq('branch_id', branchId).order('sort_order')
        : supabase.from('categories').select('*').eq('active', true).order('sort_order'),
      branchId
        ? supabase.from('products').select('*, categories(name,icon,color)').eq('active', true).eq('branch_id', branchId).order('name')
        : supabase.from('products').select('*, categories(name,icon,color)').eq('active', true).order('name'),
    ])
    const acc = accRes.data
    if (!acc || acc.status !== 'open') { navigate('/pos/cuentas'); return }
    setAccount(acc)
    setCategories(catRes.data ?? [])

    // Marcar qué productos tienen modificadores + cargar combos
    const [{ data: assignments }, { data: combos }, { data: allProds }] = await Promise.all([
      supabase.from('product_modifier_group_assignments').select('product_id'),
      supabase.from('combo_items').select('combo_product_id, product_id, quantity'),
      supabase.from('products').select('id, name'),
    ])
    const hasMods   = new Set((assignments ?? []).map(a => a.product_id))
    const prodNames = Object.fromEntries((allProds ?? []).map(p => [p.id, p.name]))

    const comboMap = {}
    for (const ci of (combos ?? [])) {
      if (!comboMap[ci.combo_product_id]) comboMap[ci.combo_product_id] = []
      comboMap[ci.combo_product_id].push({ ...ci, products: { name: prodNames[ci.product_id] ?? 'Producto' } })
    }

    setProducts((prodRes.data ?? []).map(p => ({
      ...p,
      hasMods:    hasMods.has(p.id),
      comboItems: comboMap[p.id] ?? [],
    })))
    setCart((acc.account_items ?? []).map(ai => ({
      cartKey:    ai.id,
      product_id: ai.product_id,
      name:       ai.product_name,
      price:      Number(ai.unit_price),
      qty:        ai.quantity,
      // Los mods se guardan como texto ya formateado ("Mitad Pastor, Extra queso");
      // se reconstruyen para que no se pierdan al reabrir y volver a guardar la cuenta
      mods:       Array.isArray(ai.mods_json)
                    ? ai.mods_json.map(m => ({ id: m.id, name: m.name, groupName: m.group }))
                    : ai.mods ? ai.mods.split(', ').filter(Boolean).map(name => ({ name })) : [],
      comboItems: comboMap[ai.product_id] ?? [],
    })))
    setLoading(false)
  }

  const filtered = products.filter(p => {
    const matchCat    = selCat === 'Todos' || p.categories?.name === selCat
    const matchSearch = p.name.toLowerCase().includes(search.toLowerCase())
    return matchCat && matchSearch
  })

  const addToCart = useCallback((product, selectedMods = [], fromModal = false, comboItems = null) => {
    if (product.hasMods && selectedMods.length === 0 && !fromModal) {
      setPendingProduct(product)
      return
    }
    const extraPrice    = selectedMods.reduce((s, m) => s + Number(m.price_extra ?? 0), 0)
    const finalPrice    = Number(product.price) + extraPrice
    const cartKey       = product.id + (selectedMods.length ? '|' + selectedMods.map(m => m.id).sort().join(',') : '')
    const resolvedCombo = comboItems ?? product.comboItems ?? []
    setCart(prev => {
      const idx = prev.findIndex(i => i.cartKey === cartKey)
      if (idx >= 0) {
        const next = [...prev]; next[idx] = { ...next[idx], qty: next[idx].qty + 1 }; return next
      }
      return [...prev, { cartKey, product_id: product.id, name: product.name, price: finalPrice, mods: selectedMods, comboItems: resolvedCombo, qty: 1 }]
    })
  }, [])

  const updateQty  = (idx, delta) => setCart(prev => prev.map((i, ii) => ii === idx ? { ...i, qty: i.qty + delta } : i).filter(i => i.qty > 0))
  const removeItem = (idx)        => setCart(prev => prev.filter((_, ii) => ii !== idx))

  const subtotal    = cart.reduce((s, i) => s + i.price * i.qty, 0)
  const discountAmt = Math.min(parseFloat(discount) || 0, subtotal)
  const total       = subtotal - discountAmt

  async function persistItems() {
    await supabase.from('account_items').delete().eq('account_id', id)
    if (cart.length > 0) {
      await supabase.from('account_items').insert(
        cart.map(i => ({
          account_id:   id,
          product_id:   i.product_id,
          product_name: i.name,
          quantity:     i.qty,
          unit_price:   i.price,
          mods:         modsSummary(i.mods),
          mods_json:    modsJson(i.mods),
        }))
      )
    }
  }

  async function saveAndExit() {
    setSaving(true)
    await persistItems()
    setSaving(false)
    navigate('/pos/cuentas')
  }

  function buildItemNotes(i) {
    const parts = []
    if (i.mods?.length)       parts.push(i.mods.map(m => formatModLabel(m)).join(', '))
    if (i.comboItems?.length) parts.push('Incluye: ' + i.comboItems.map(c => `${c.products?.name} ×${c.quantity}`).join(', '))
    return parts.length ? parts.join(' — ') : undefined
  }

  function printOrder() {
    if (cart.length === 0) return
    const now    = new Date()
    const fecha  = now.toLocaleDateString('es-MX')
    const hora   = now.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })
    const label  = account?.table_name ?? `Cuenta ${account?.id?.slice(0, 4).toUpperCase()}`
    const origin = window.location.origin
    const logo   = BRANCH_LOGOS_CUENTA[activeBranch?.id]
    const fmt    = n => `$${Number(n ?? 0).toFixed(2)}`

    const rows = cart.map(i => {
      const mods  = i.mods?.length
        ? i.mods.map(m => `<div class="mod">+ ${formatModLabel(m)}</div>`).join('')
        : ''
      const combo = i.comboItems?.length
        ? `<div class="mod">Incluye: ${i.comboItems.map(c => `${c.products?.name} ×${c.quantity}`).join(', ')}</div>` : ''
      return `<div class="item">
        <div class="item-row"><span>${i.name} x${i.qty}</span><span>${fmt((i.price ?? 0) * (i.qty ?? 1))}</span></div>
        ${mods}${combo}
      </div>`
    }).join('')

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Cuenta</title>
    <style>
      @page { size: 80mm auto; margin: 0; }
      * { box-sizing: border-box; }
      body { font-family: Arial, sans-serif; font-size: 14px; font-weight: 700; width: 72mm; margin: 0 auto; padding: 2mm 1mm; color: #000; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      .center { text-align: center; }
      .big { font-size: 18px; font-weight: 900; letter-spacing: -0.3px; }
      .sub { font-size: 13px; font-weight: 700; color: #111; margin: 2px 0; }
      .dash { border-top: 2px dashed #000; margin: 6px 0; }
      .item { margin: 6px 0; padding-bottom: 5px; border-bottom: 1px dashed #999; }
      .item-row { display: flex; justify-content: space-between; font-size: 16px; font-weight: 900; }
      .mod { font-size: 13px; font-weight: 700; color: #333; padding-left: 6px; }
      .total-row { display: flex; justify-content: space-between; font-size: 21px; font-weight: 900; border-top: 2px solid #000; padding-top: 5px; margin-top: 4px; }
      img { display: block; margin: 0 auto; }
    </style></head><body>
    <div class="center">
      ${logo ? `<img src="${origin}${logo}" style="height:40px;object-fit:contain;margin-bottom:4px;">` : ''}
      <div class="big">${activeBranch?.name ?? 'Pizza & Totó'}</div>
      <div class="sub">Grupo Lopval</div>
      <div class="sub">${fecha} &nbsp; ${hora}</div>
      <div class="sub" style="font-size:15px;font-weight:900;margin-top:4px;">${label}</div>
    </div>
    <div class="dash"></div>
    ${rows}
    <div class="dash"></div>
    <div class="total-row"><span>TOTAL</span><span>${fmt(total)}</span></div>
    <div style="text-align:center;font-size:12px;font-weight:700;margin-top:8px;color:#555;">Cuenta pendiente de pago</div>
    </body></html>`

    const w = window.open('', '_blank', 'width=320,height=600')
    if (!w) return
    w.document.write(html); w.document.close(); w.focus()
    setTimeout(() => { w.print(); w.close() }, 400)
  }

  async function sendComanda() {
    if (cart.length === 0) return
    setSendingCmd(true)
    await persistItems()
    const label = account?.table_name
      ? account.table_name
      : `Cuenta ${account?.id?.slice(0, 4).toUpperCase()}`
    const { error } = await supabase.from('kitchen_tickets').insert({
      branch_id:    activeBranch?.id ?? null,
      ticket_label: label,
      items:        cart.map(i => ({ name: i.name, qty: i.qty, notes: buildItemNotes(i) })),
      source:       'cuenta',
      reference_id: account?.id ?? null,
    })
    setSendingCmd(false)
    if (error) {
      alert('Error comanda: ' + error.message)
      return
    }
    setCmdSent(true)
    setTimeout(() => setCmdSent(false), 3000)
  }

  async function completeSale(paymentMethod, platformName, cashReceived, payments = null) {
    await persistItems()
    const changeGiven = paymentMethod === 'efectivo' ? (cashReceived - total) : 0

    // Buscar la caja abierta del cajero logueado (igual que lo hace el POS)
    // Usar cashier_id para evitar ambigüedad cuando hay varias cajas abiertas en la sucursal
    const { data: openReg } = await supabase
      .from('cash_registers')
      .select('id')
      .eq('cashier_id', user?.id)
      .eq('status', 'open')
      .order('opening_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    // Si quien cobra no tiene caja abierta (p. ej. mesero), usar la caja abierta de la sucursal
    // para que la venta entre al corte igual que las del mostrador
    let registerId = openReg?.id ?? null
    if (!registerId && activeBranch?.id) {
      const { data: branchReg } = await supabase
        .from('cash_registers')
        .select('id')
        .eq('branch_id', activeBranch.id)
        .eq('status', 'open')
        .order('opening_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      registerId = branchReg?.id ?? null
    }

    const { data: sale, error } = await supabase.from('sales').insert({
      cashier_id:       user?.id,
      cashier_name:     profile?.name ?? 'Cajero',
      cash_register_id: registerId,
      branch_id:        activeBranch?.id   ?? null,
      branch_name:      activeBranch?.name ?? null,
      subtotal,
      discount:        discountAmt,
      discount_reason: discReason || null,
      total,
      payment_method:  paymentMethod,
      platform_name:   platformName || null,
      cash_received:   paymentMethod === 'efectivo' ? cashReceived : null,
      change_given:    paymentMethod === 'efectivo' ? changeGiven  : null,
      payments:        payments ?? null,
      origin:          'cuenta',
      table_name:      account?.table_name ?? null,
      customer_name:   account?.table_name ?? null,
      takeout:         false,
      status:          'completed',
    }).select().single()
    if (error) throw error

    const { error: itemsErr } = await supabase.from('sale_items').insert(
      cart.map(i => ({
        sale_id:      sale.id,
        product_id:   i.product_id,
        product_name: i.name,
        quantity:     i.qty,
        unit_price:   i.price,
        subtotal:     i.price * i.qty,
        mods:         modsSummary(i.mods),
        mods_json:    modsJson(i.mods),
      }))
    )
    if (itemsErr) {
      console.error('[sale_items]', itemsErr.message)
      alert(`La cuenta se cobró, pero los productos no se guardaron en la venta: ${itemsErr.message}\nAvisa al administrador (folio #${sale.id.slice(0, 6).toUpperCase()}).`)
    }

    // Empaques (en mesa: plato de cartón), igual que en el mostrador
    try {
      const catById = Object.fromEntries(products.map(p => [p.id, p.categories?.name]))
      await deductPackaging({
        branchId: activeBranch?.id, ids: packagingIds, items: cart,
        categoryOf: i => catById[i.product_id], takeout: false, saleId: sale.id,
      })
    } catch (pkgErr) {
      console.warn('Error descontando empaque:', pkgErr)
    }

    await supabase.from('accounts').update({
      status: 'closed', closed_at: new Date().toISOString(), sale_id: sale.id,
    }).eq('id', id)

    setLastSale({ ...sale, items: cart, change: changeGiven, cashier: profile?.name ?? 'Cajero', tableName: account?.table_name, branchName: activeBranch?.name, branchAddress: activeBranch?.address ?? null, branchPhone: activeBranch?.phone ?? null, branchGroup: activeBranch?.group_name ?? null })
    setShowPay(false)
  }

  async function cancelAccount(reason) {
    await supabase.from('accounts').update({
      status: 'cancelled', closed_at: new Date().toISOString(), cancel_reason: reason || null,
    }).eq('id', id)
    navigate('/pos/cuentas')
  }

  if (loading) {
    return (
      <div className="min-h-full flex items-center justify-center" style={{ background: '#faf8f4' }}>
        <p className="text-gray-400 animate-pulse">Cargando cuenta...</p>
      </div>
    )
  }

  if (lastSale) return <SuccessModal sale={lastSale} onClose={() => navigate('/pos/cuentas')} />

  return (
    <div className="flex h-full">
      {/* ── Panel izquierdo ── */}
      <div className="flex-1 flex flex-col overflow-hidden border-r border-gray-200 bg-white">
        <div className="p-4 bg-white border-b flex gap-2 items-center">
          <button onClick={() => navigate('/pos/cuentas')}
            className="text-gray-500 hover:text-gray-900 transition-colors flex-shrink-0">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="flex-shrink-0">
            <p className="font-bold text-gray-900 text-sm">{account?.table_name}</p>
            <p className="text-xs text-gray-400 flex items-center gap-1">
              <Clock className="w-3 h-3" />
              {account?.created_at ? new Date(account.created_at).toLocaleTimeString('es-MX', {hour:'2-digit',minute:'2-digit'}) : ''}
            </p>
          </div>
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Buscar producto..."
              className="w-full pl-9 pr-4 py-2 bg-gray-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-gray-400" />
          </div>
        </div>

        <div className="flex gap-2 px-4 py-3 overflow-x-auto scrollbar-hide bg-white border-b">
          {['Todos', ...categories.map(c => c.name)].map(cat => (
            <button key={cat} onClick={() => setSelCat(cat)}
              className={`flex-shrink-0 px-4 py-1.5 rounded-full text-sm font-medium transition-colors ${
                selCat === cat ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}>
              {cat}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4" style={{ background: '#faf8f4' }}>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {filtered.map(product => {
              const inCart   = cart.find(i => i.product_id === product.id)
              const colorCls = CAT_COLORS[product.categories?.name] ?? 'bg-gray-100 text-gray-700 ring-gray-200'
              return (
                <button key={product.id} onClick={() => addToCart(product)}
                  className={`relative bg-white rounded-2xl p-3 shadow-sm border text-left hover:shadow-md active:scale-95 transition-all
                    ${inCart ? 'border-gray-800 ring-2 ring-gray-200' : 'border-gray-100 hover:border-gray-300'}`}>
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-lg mb-2 ring-1 ${colorCls}`}>
                    {product.categories?.icon ?? '🍽️'}
                  </div>
                  <p className="text-sm font-semibold text-gray-800 leading-tight line-clamp-2">{product.name}</p>
                  <p className="text-gray-800 font-bold mt-1">{mxn(product.price)}</p>
                  {inCart && (
                    <span className="absolute top-2 right-2 bg-gray-900 text-white text-xs w-5 h-5 rounded-full flex items-center justify-center font-bold">
                      {inCart.qty}
                    </span>
                  )}
                </button>
              )
            })}
            {filtered.length === 0 && (
              <div className="col-span-full text-center py-12 text-gray-400">
                <p className="text-4xl mb-2">🔍</p><p>Sin resultados</p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Panel derecho: orden ── */}
      <div className="w-80 flex flex-col bg-white">
        <div className="px-4 py-3 border-b flex items-center justify-between">
          <p className="font-semibold text-gray-800 truncate">{account?.table_name}</p>
          <button onClick={() => setShowCancel(true)} className="text-gray-300 hover:text-red-500 transition-colors flex-shrink-0 ml-2">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {cart.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-gray-300 p-8 text-center">
              <p className="text-sm">Agrega productos a la cuenta</p>
            </div>
          ) : (
            <div className="p-3 space-y-2">
              {cart.map((item, idx) => (
                <div key={item.cartKey ?? idx} className="bg-gray-50 rounded-xl p-2">
                  <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-800">{item.name}</p>
                    {item.mods?.length > 0 && (
                      <p className="text-xs text-amber-600">+ {item.mods.map(m => formatModLabel(m)).join(', ')}</p>
                    )}
                    {item.comboItems?.length > 0 && (
                      <p className="text-xs text-gray-400">· {item.comboItems.map(c => `${c.products?.name} ×${c.quantity}`).join(', ')}</p>
                    )}
                    <p className="text-xs text-gray-500">{mxn(item.price)} c/u</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button onClick={() => updateQty(idx, -1)} className="w-7 h-7 rounded-full bg-gray-200 hover:bg-gray-300 flex items-center justify-center transition-colors">
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="w-6 text-center text-sm font-bold">{item.qty}</span>
                    <button onClick={() => updateQty(idx, 1)} className="w-7 h-7 rounded-full bg-gray-200 hover:bg-gray-300 flex items-center justify-center transition-colors">
                      <Plus className="w-3 h-3" />
                    </button>
                    <button onClick={() => removeItem(idx)} className="w-7 h-7 rounded-full hover:bg-red-100 flex items-center justify-center text-gray-400 hover:text-red-500 ml-1 transition-colors">
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                  <p className="text-sm font-bold text-gray-800 w-14 text-right">{mxn(item.price * item.qty)}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {cart.length > 0 && (
          <div className="px-3 pb-2 border-t pt-3">
            <div className="flex gap-2 items-center">
              <Tag className="w-4 h-4 text-gray-400 flex-shrink-0" />
              <input type="number" min="0" max={subtotal} value={discount}
                onChange={e => setDiscount(e.target.value)} placeholder="Descuento $"
                className="flex-1 bg-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-400" />
              <input value={discReason} onChange={e => setDiscReason(e.target.value)} placeholder="Motivo"
                className="flex-1 bg-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-400" />
            </div>
          </div>
        )}

        <div className="p-4 border-t space-y-2">
          {cart.length > 0 && (
            <>
              <div className="flex justify-between text-sm text-gray-500">
                <span>Subtotal</span><span>{mxn(subtotal)}</span>
              </div>
              {discountAmt > 0 && (
                <div className="flex justify-between text-sm text-amber-600">
                  <span>Descuento</span><span>-{mxn(discountAmt)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-lg text-gray-900 border-t pt-2">
                <span>Total</span><span>{mxn(total)}</span>
              </div>
              <button onClick={() => setShowPay(true)}
                className="w-full bg-gray-900 hover:bg-gray-800 text-white font-bold rounded-xl py-3.5 transition-colors">
                Cobrar {mxn(total)}
              </button>
            </>
          )}
          {/* Botones comanda + imprimir */}
          <div className="flex gap-2">
          <button
            onClick={sendComanda}
            disabled={sendingCmd || cart.length === 0}
            className={`flex-1 font-medium rounded-xl py-3 text-sm transition-colors flex items-center justify-center gap-2
              ${cmdSent
                ? 'bg-green-100 text-green-700 border border-green-200'
                : 'bg-amber-50 border border-amber-200 text-amber-800 hover:bg-amber-100 disabled:opacity-50'}`}
          >
            <ChefHat className="w-4 h-4" />
            {cmdSent ? '¡Enviada!' : sendingCmd ? 'Enviando...' : 'Comanda'}
          </button>
          <button
            onClick={printOrder}
            disabled={cart.length === 0}
            className="flex-1 font-medium rounded-xl py-3 text-sm border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50 flex items-center justify-center gap-2 transition-colors"
          >
            <Printer className="w-4 h-4" />
            Imprimir orden
          </button>
          </div>

          <button onClick={saveAndExit} disabled={saving}
            className="w-full border border-gray-200 text-gray-600 hover:bg-gray-50 font-medium rounded-xl py-3 text-sm transition-colors disabled:opacity-60">
            {saving ? 'Guardando...' : 'Guardar y salir'}
          </button>
        </div>
      </div>

      {showPay    && <PaymentModal total={total} onClose={() => setShowPay(false)} onComplete={completeSale} />}
      {showCancel && <CancelModal onClose={() => setShowCancel(false)} onConfirm={cancelAccount} />}
      {pendingProduct && (
        <ModifierModal
          product={pendingProduct}
          onConfirm={(mods, combo) => { addToCart(pendingProduct, mods, true, combo); setPendingProduct(null) }}
          onClose={() => setPendingProduct(null)}
        />
      )}
    </div>
  )
}

// ─── Modifier Modal ───────────────────────────────────────────
function ModifierModal({ product, onClose, onConfirm }) {
  const [groups,     setGroups]     = useState([])
  const [selected,   setSelected]   = useState({})
  const [comboItems, setComboItems] = useState([])
  const [loading,    setLoading]    = useState(true)

  useEffect(() => {
    async function load() {
      const [{ data: assignments }, { data: cData }] = await Promise.all([
        supabase
          .from('product_modifier_group_assignments')
          .select('sort_order, modifier_groups(*, modifiers(*))')
          .eq('product_id', product.id)
          .order('sort_order'),
        supabase
          .from('combo_items')
          .select('product_id, quantity')
          .eq('combo_product_id', product.id),
      ])
      const baseGroups = (assignments ?? []).map(a => a.modifier_groups).filter(Boolean)

      // ── Combo items ──────────────────────────────────────────
      if (cData?.length) {
        const ids = cData.map(c => c.product_id)
        const { data: pData } = await supabase
          .from('products').select('id, name').in('id', ids)
        const pMap = Object.fromEntries((pData ?? []).map(p => [p.id, p]))
        setComboItems(cData.map(c => ({
          ...c,
          products: { name: pMap[c.product_id]?.name ?? 'Producto' },
        })))
      }

      // ── Detectar pizzas desde grupos del combo ────────────────
      // Solo detecta grupos explícitamente numerados (Pizza 1, Pizza 2)
      // "Elige tu pizza" genérico o "Elige pasta" no deben contar
      const pizzaSlotGroups = baseGroups.filter(g => {
        const n = (g.name ?? '').toLowerCase()
        return n.includes('pizza 1') || n.includes('pizza 2')
      })
      const pizzaCountFromGroups = pizzaSlotGroups.length
      const pizzaCountFromCombo  = cData?.reduce((s, ci) => s + ci.quantity, 0) ?? 0
      const pizzaCount = pizzaCountFromGroups >= 2 ? pizzaCountFromGroups
                        : pizzaCountFromCombo  >= 2 ? pizzaCountFromCombo
                        : 0
      const pizzaProductId = cData?.length ? cData[0]?.product_id : null

      if (pizzaCount >= 2) {
        const ownMitad  = baseGroups.filter(g =>  g.name?.toLowerCase().includes('mitad'))
        const otherGrps = baseGroups.filter(g => !g.name?.toLowerCase().includes('mitad'))

        if (ownMitad.length > 0) {
          const expanded = [...otherGrps]
          for (let p = 1; p <= pizzaCount; p++) {
            for (const mg of ownMitad) {
              expanded.push({
                ...mg,
                id:       `${mg.id}__p${p}`,
                name:     `Pizza ${p} — ${mg.name}`,
                required: mg.required,
              })
            }
          }
          setGroups(expanded)
        } else if (pizzaProductId) {
          const { data: pizzaAssignments } = await supabase
            .from('product_modifier_group_assignments')
            .select('sort_order, modifier_groups(*, modifiers(*))')
            .eq('product_id', pizzaProductId)
            .order('sort_order')

          const fetchedMitad = (pizzaAssignments ?? [])
            .map(a => a.modifier_groups)
            .filter(g => g?.name?.toLowerCase().includes('mitad'))

          if (fetchedMitad.length > 0) {
            const extraGroups = []
            for (let p = 1; p <= pizzaCount; p++) {
              for (const mg of fetchedMitad) {
                extraGroups.push({
                  ...mg,
                  id:       `${mg.id}__p${p}`,
                  name:     `Pizza ${p} — ${mg.name}`,
                  required: false,
                })
              }
            }
            setGroups([...baseGroups, ...extraGroups])
          } else {
            setGroups(baseGroups)
          }
        } else {
          setGroups(baseGroups)
        }
      } else {
        setGroups(baseGroups)
      }

      setLoading(false)
    }
    load()
  }, [product.id])

  // Lógica condicional: ocultar "Tipo de pasta" si eligen ensalada en Familiar 1
  const ensaladaSelected = groups.some(g => {
    if (!(g.name?.toLowerCase().includes('pasta') && g.name?.toLowerCase().includes('ensalada'))) return false
    const selIds = selected[g.id] ?? new Set()
    return [...selIds].some(id => {
      const mod = g.modifiers?.find(m => m.id === id)
      return mod?.name?.toLowerCase().includes('ensalada')
    })
  })
  const isPastaTypeGroup = g => g.name?.toLowerCase().includes('tipo de pasta')
  function isGroupVisible(g) {
    if (ensaladaSelected && isPastaTypeGroup(g)) return false
    return true
  }
  function isGroupRequired(g) {
    const hasPastaEnsaladaGroup = groups.some(x =>
      x.name?.toLowerCase().includes('pasta') && x.name?.toLowerCase().includes('ensalada')
    )
    if (hasPastaEnsaladaGroup && isPastaTypeGroup(g)) return false
    return g.required
  }

  function toggle(group, mod) {
    setSelected(prev => {
      const cur = new Set(prev[group.id] ?? [])
      if (group.multi_select) { cur.has(mod.id) ? cur.delete(mod.id) : cur.add(mod.id) }
      else { cur.clear(); cur.add(mod.id) }
      return { ...prev, [group.id]: cur }
    })
  }

  function getModObj(id, hintGroup) {
    if (hintGroup) { const m = hintGroup.modifiers?.find(x => x.id === id); if (m) return m }
    for (const g of groups) { const m = g.modifiers?.find(x => x.id === id); if (m) return m }
    return null
  }

  function handleConfirm() {
    const allMods = []
    for (const g of groups) {
      if (!isGroupVisible(g)) continue
      const selIds = selected[g.id] ?? new Set()
      if (isGroupRequired(g) && selIds.size === 0) { alert(`Debes elegir una opción en "${g.name}"`); return }
      for (const id of selIds) {
        const mod = getModObj(id, g)
        if (mod) allMods.push({ ...mod, groupName: g.name })
      }
    }
    onConfirm(allMods, comboItems)
  }

  const extraTotal = Object.values(selected).flatMap(s => [...s])
    .reduce((sum, id) => sum + Number(getModObj(id)?.price_extra ?? 0), 0)

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b">
          <div>
            <h2 className="font-bold text-gray-800">{product.name}</h2>
            <p className="text-sm text-gray-500 mt-0.5">Personaliza tu pedido</p>
          </div>
          <button onClick={onClose}><X className="w-5 h-5 text-gray-400" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {loading ? (
            <p className="text-center text-gray-400 py-4">Cargando opciones...</p>
          ) : (
            <>
              {comboItems.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-2">📦 Este combo incluye</p>
                  <div className="bg-gray-50 rounded-xl p-3 space-y-1">
                    {comboItems.map(ci => (
                      <div key={ci.id} className="flex justify-between text-sm text-gray-700">
                        <span>{ci.products?.name}</span>
                        <span className="text-gray-400">× {ci.quantity}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {groups.filter(isGroupVisible).map(g => (
                <div key={g.id}>
                  <div className="flex items-center gap-2 mb-2">
                    <p className="text-sm font-semibold text-gray-800">{g.name}</p>
                    {isGroupRequired(g)
                      ? <span className="text-xs bg-red-100 text-red-600 px-1.5 py-0.5 rounded-full">Obligatorio</span>
                      : <span className="text-xs bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded-full">Opcional</span>}
                    {g.multi_select && <span className="text-xs text-gray-400">· Varios</span>}
                  </div>
                  <div className="space-y-2">
                    {(g.modifiers ?? []).filter(m => m.active).sort((a, b) => a.sort_order - b.sort_order).map(mod => {
                      const sel = selected[g.id]?.has(mod.id)
                      return (
                        <button key={mod.id} onClick={() => toggle(g, mod)}
                          className={`w-full flex items-center justify-between px-4 py-2.5 rounded-xl border-2 text-sm transition-all ${
                            sel ? 'border-gray-900 bg-gray-50' : 'border-gray-200 hover:border-gray-300'
                          }`}>
                          <span className="font-medium text-gray-800">{mod.name}</span>
                          <div className="flex items-center gap-2">
                            {Number(mod.price_extra) > 0
                              ? <span className="text-green-700 font-medium">+{mxn(mod.price_extra)}</span>
                              : <span className="text-gray-400">Gratis</span>}
                            <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${sel ? 'bg-gray-900 border-gray-900' : 'border-gray-300'}`}>
                              {sel && <div className="w-2 h-2 bg-white rounded-full" />}
                            </div>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>

        <div className="p-5 border-t space-y-3">
          <div className="flex justify-between text-sm">
            <span className="text-gray-600">Precio base</span>
            <span className="font-medium text-gray-800">{mxn(product.price)}</span>
          </div>
          {extraTotal > 0 && (
            <div className="flex justify-between text-sm">
              <span className="text-gray-600">Extras</span>
              <span className="font-medium text-green-700">+{mxn(extraTotal)}</span>
            </div>
          )}
          <div className="flex justify-between font-bold text-gray-900 border-t pt-2">
            <span>Total</span><span>{mxn(product.price + extraTotal)}</span>
          </div>
          <button onClick={handleConfirm}
            className="w-full bg-gray-900 hover:bg-gray-800 text-white font-bold rounded-xl py-3 transition-colors">
            Agregar al carrito
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Cancel Modal ─────────────────────────────────────────────
function CancelModal({ onClose, onConfirm }) {
  const [reason, setReason] = useState('')
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6 space-y-4">
        <div className="flex items-center gap-3">
          <AlertTriangle className="w-6 h-6 text-red-500" />
          <h2 className="font-bold text-gray-800">Cancelar cuenta</h2>
        </div>
        <p className="text-sm text-gray-600">Esta acción cancelará la cuenta. Los productos no se cobrarán.</p>
        <input value={reason} onChange={e => setReason(e.target.value)} placeholder="Motivo (opcional)"
          className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-400" />
        <div className="flex gap-2">
          <button onClick={onClose}
            className="flex-1 border border-gray-200 text-gray-600 hover:bg-gray-50 rounded-xl py-2.5 text-sm font-medium transition-colors">
            Volver
          </button>
          <button onClick={() => onConfirm(reason)}
            className="flex-1 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl py-2.5 text-sm transition-colors">
            Cancelar cuenta
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Payment Modal ─────────────────────────────────────────────
function PaymentModal({ total, onClose, onComplete }) {
  const [method,           setMethod]           = useState('efectivo')
  const [platform,         setPlatform]         = useState('')
  const [cash,             setCash]             = useState('')
  const [loading,          setLoading]          = useState(false)
  const [error,            setError]            = useState('')
  // Mixto
  const [mixEfectivo,      setMixEfectivo]      = useState('')
  const [mixTarjeta,       setMixTarjeta]       = useState('')
  const [mixTransferencia, setMixTransferencia] = useState('')
  const [mixPlataforma,    setMixPlataforma]    = useState('')
  const [mixPlatName,      setMixPlatName]      = useState('')

  const cashNum    = parseFloat(cash) || 0
  const change     = cashNum - total
  const validCash  = method !== 'efectivo' || cashNum >= total
  const mixTotal   = (parseFloat(mixEfectivo) || 0) + (parseFloat(mixTarjeta) || 0)
    + (parseFloat(mixTransferencia) || 0) + (parseFloat(mixPlataforma) || 0)
  const mixPending = total - mixTotal

  async function handleConfirm() {
    setError('')
    if (method === 'mixto') {
      if (Math.abs(mixPending) > 0.01) { setError(`Faltan ${mxn(mixPending)} por asignar`); return }
      if (parseFloat(mixPlataforma) > 0 && !mixPlatName) { setError('Selecciona la plataforma'); return }
      const payments = []
      if (parseFloat(mixEfectivo)      > 0) payments.push({ method: 'efectivo',      amount: parseFloat(mixEfectivo) })
      if (parseFloat(mixTarjeta)       > 0) payments.push({ method: 'tarjeta',       amount: parseFloat(mixTarjeta) })
      if (parseFloat(mixTransferencia) > 0) payments.push({ method: 'transferencia', amount: parseFloat(mixTransferencia) })
      if (parseFloat(mixPlataforma)    > 0) payments.push({ method: 'plataforma',    amount: parseFloat(mixPlataforma), platform: mixPlatName })
      setLoading(true)
      try { await onComplete('mixto', null, 0, payments) }
      catch (err) { setError('Error: ' + (err?.message ?? JSON.stringify(err))); setLoading(false) }
      return
    }
    if (!validCash) { setError('El efectivo es menor al total'); return }
    if (method === 'plataforma' && !platform) { setError('Selecciona la plataforma'); return }
    setLoading(true)
    try { await onComplete(method, platform, cashNum) }
    catch (err) { setError('Error: ' + (err?.message ?? JSON.stringify(err))); setLoading(false) }
  }

  const METHODS = [
    { id: 'efectivo',      icon: Banknote,   label: 'Efectivo'      },
    { id: 'tarjeta',       icon: CreditCard, label: 'Tarjeta'       },
    { id: 'transferencia', icon: Smartphone, label: 'Transferencia' },
    { id: 'plataforma',    icon: Smartphone, label: 'Plataforma'    },
    { id: 'mixto',         icon: Tag,        label: 'Mixto'         },
  ]

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b">
          <h2 className="font-bold text-gray-800 text-lg">Cobrar cuenta</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          <p className="text-center text-3xl font-black text-gray-900">{mxn(total)}</p>

          <div className="grid grid-cols-5 gap-1.5">
            {METHODS.map(({ id, icon: Icon, label }) => (
              <button key={id} onClick={() => setMethod(id)}
                className={`flex flex-col items-center gap-1 p-2 rounded-xl border-2 transition-all ${
                  method === id ? 'border-gray-900 bg-gray-50 text-gray-900' : 'border-gray-200 text-gray-500 hover:border-gray-300'
                }`}>
                <Icon className="w-4 h-4" />
                <span className="text-[10px] font-medium leading-tight text-center">{label}</span>
              </button>
            ))}
          </div>

          {method === 'efectivo' && (
            <div>
              <label className="block text-sm text-gray-600 mb-1">Efectivo recibido</label>
              <input type="number" value={cash} onChange={e => setCash(e.target.value)} placeholder="$0.00" autoFocus
                className="w-full border rounded-xl px-4 py-2.5 text-lg font-bold text-center focus:outline-none focus:ring-2 focus:ring-gray-400" />
              <div className="flex gap-2 mt-2">
                {[50,100,200,500].map(v => (
                  <button key={v} onClick={() => setCash(String(v))}
                    className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg py-1.5 text-sm font-medium transition-colors">${v}</button>
                ))}
              </div>
              {cashNum >= total && (
                <div className="mt-2 bg-green-50 border border-green-200 rounded-xl px-4 py-2 text-center">
                  <p className="text-sm text-green-700">Cambio: <span className="font-bold text-lg">{mxn(change)}</span></p>
                </div>
              )}
            </div>
          )}

          {method === 'plataforma' && (
            <div>
              <label className="block text-sm text-gray-600 mb-1">Plataforma</label>
              <select value={platform} onChange={e => setPlatform(e.target.value)}
                className="w-full border rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-gray-400">
                <option value="">Seleccionar...</option>
                <option>Rappi</option><option>Uber Eats</option><option>Mercado Pago</option>
                <option>DiDi Food</option><option>WhatsApp / Teléfono</option><option>Otra</option>
              </select>
            </div>
          )}

          {method === 'mixto' && (
            <div className="space-y-2">
              <p className="text-xs text-gray-500">Distribuye el total entre los métodos que uses</p>
              {[
                { label: 'Efectivo',      value: mixEfectivo,      set: setMixEfectivo      },
                { label: 'Tarjeta',       value: mixTarjeta,       set: setMixTarjeta       },
                { label: 'Transferencia', value: mixTransferencia, set: setMixTransferencia  },
                { label: 'Plataforma',    value: mixPlataforma,    set: setMixPlataforma     },
              ].map(({ label, value, set }) => (
                <div key={label} className="flex items-center gap-2">
                  <span className="text-sm text-gray-600 w-28 flex-shrink-0">{label}</span>
                  <input type="number" min="0" value={value} onChange={e => set(e.target.value)}
                    placeholder="$0"
                    className="flex-1 border rounded-lg px-3 py-1.5 text-sm text-right focus:outline-none focus:ring-2 focus:ring-gray-400" />
                </div>
              ))}
              {parseFloat(mixPlataforma) > 0 && (
                <select value={mixPlatName} onChange={e => setMixPlatName(e.target.value)}
                  className="w-full border rounded-xl px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-400">
                  <option value="">Selecciona plataforma...</option>
                  <option>Rappi</option><option>Uber Eats</option><option>Mercado Pago</option>
                  <option>DiDi Food</option><option>WhatsApp / Teléfono</option><option>Otra</option>
                </select>
              )}
              <div className={`rounded-xl px-4 py-2 flex justify-between text-sm font-medium ${
                Math.abs(mixPending) < 0.01 ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-700'
              }`}>
                <span>{Math.abs(mixPending) < 0.01 ? '✓ Completo' : 'Pendiente'}</span>
                <span>{Math.abs(mixPending) < 0.01 ? mxn(total) : mxn(mixPending)}</span>
              </div>
            </div>
          )}

          {error && <p className="text-red-500 text-sm text-center">{error}</p>}
          <button onClick={handleConfirm} disabled={loading}
            className="w-full bg-gray-900 hover:bg-gray-800 disabled:opacity-60 text-white font-bold rounded-xl py-3.5 transition-colors">
            {loading ? 'Procesando...' : 'Confirmar cobro'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Success Modal ─────────────────────────────────────────────
const BRANCH_LOGOS_CUENTA = {
  'aaaaaaaa-0000-0000-0000-000000000001': '/logo.svg',
  'aaaaaaaa-0000-0000-0000-000000000002': '/logo-foviste.svg',
  'aaaaaaaa-0000-0000-0000-000000000003': '/logo.svg',
  'aaaaaaaa-0000-0000-0000-000000000004': '/logo.svg',
}
const BRANCH_QR_CUENTA = {
  'aaaaaaaa-0000-0000-0000-000000000001': '/QR_Resena_Google_Matilde.png',
  'aaaaaaaa-0000-0000-0000-000000000003': '/QR_Resena_Google_Puebla.png',
  'aaaaaaaa-0000-0000-0000-000000000004': '/QR_Resena_Google_Pachuca.png',
}

function openCuentaTicket(sale) {
  const now    = new Date()
  const fecha  = now.toLocaleDateString('es-MX')
  const hora   = now.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })
  const logo   = BRANCH_LOGOS_CUENTA[sale.branch_id]
  const qr     = BRANCH_QR_CUENTA[sale.branch_id]
  const origin = window.location.origin
  const fmt    = n => `$${Number(n ?? 0).toFixed(2)}`
  const cajero = sale.cashier?.includes('@') ? sale.cashier.split('@')[0] : sale.cashier
  const iva    = (sale.total ?? 0) * 16 / 116
  const base   = (sale.total ?? 0) - iva
  const METHOD = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', plataforma: sale.platform_name ?? 'Plataforma', mixto: 'Mixto' }

  const itemRows = (sale.items ?? []).map(i => {
    const mods = i.mods?.length ? i.mods.map(m => `<div class="mod">+ ${formatModLabel(m)}</div>`).join('') : ''
    return `<div class="item">
      <div class="item-row"><span>${i.name} x${i.qty}</span><span>${fmt((i.price ?? 0) * (i.qty ?? 1))}</span></div>
      ${mods}
    </div>`
  }).join('')

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Ticket</title>
  <style>
    @page { size: 80mm auto; margin: 0; }
    * { box-sizing: border-box; }
    body { font-family: Arial, sans-serif; font-size: 14px; font-weight: 700; width: 72mm; margin: 0 auto; padding: 2mm 1mm; color: #000; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .center { text-align: center; }
    .big { font-size: 18px; font-weight: 900; letter-spacing: -0.3px; }
    .sub { font-size: 13px; font-weight: 700; color: #111; margin: 2px 0; }
    .dash { border-top: 2px dashed #000; margin: 6px 0; }
    .row { display: flex; justify-content: space-between; margin: 3px 0; font-size: 14px; font-weight: 700; }
    .item { margin: 6px 0; padding-bottom: 5px; border-bottom: 1px dashed #999; }
    .item-row { display: flex; justify-content: space-between; font-size: 16px; font-weight: 900; }
    .mod { font-size: 14px; font-weight: 700; color: #222; padding-left: 6px; }
    .total-row { display: flex; justify-content: space-between; font-size: 21px; font-weight: 900; border-top: 2px solid #000; padding-top: 5px; margin-top: 4px; }
    .iva { font-size: 13px; font-weight: 700; color: #222; margin-top: 5px; border-top: 1px dashed #999; padding-top: 4px; }
    .iva .row { font-size: 13px; font-weight: 700; }
    .gracias { font-size: 15px; font-weight: 800; margin: 3px 0; }
    img { display: block; margin: 0 auto; }
  </style></head><body>
  <div class="center">
    ${logo ? `<img src="${origin}${logo}" style="height:48px;object-fit:contain;margin-bottom:4px;">` : ''}
    <div class="big">${sale.branchName ?? 'Pizza & Totó'}</div>
    ${sale.branchGroup  ? `<div class="sub">${sale.branchGroup}</div>` : ''}
    ${sale.branchAddress ? `<div class="sub">${sale.branchAddress}</div>` : ''}
    ${sale.branchPhone  ? `<div class="sub">Tel: ${sale.branchPhone}</div>` : ''}
    <div class="sub">${fecha} &nbsp; ${hora}</div>
    ${sale.id     ? `<div class="sub" style="font-weight:900;font-size:14px;">Folio: #${sale.id.slice(0,6).toUpperCase()}</div>` : ''}
    ${cajero      ? `<div class="sub">Cajero: ${cajero}</div>` : ''}
    ${sale.tableName ? `<div class="sub" style="font-weight:900;font-size:15px;">${sale.tableName}</div>` : ''}
  </div>
  <div class="dash"></div>
  ${itemRows}
  <div class="dash"></div>
  ${sale.discount > 0 ? `<div class="row"><span>Descuento</span><span>-${fmt(sale.discount)}</span></div>` : ''}
  <div class="total-row"><span>TOTAL</span><span>${fmt(sale.total)}</span></div>
  <div class="iva">
    <div class="row"><span>Subtotal s/IVA</span><span>${fmt(base)}</span></div>
    <div class="row"><span>IVA (16%)</span><span>${fmt(iva)}</span></div>
    <div class="sub">* Precios con IVA incluido · Moneda Nacional</div>
  </div>
  <div class="dash"></div>
  <div class="row"><span>Pago:</span><span>${METHOD[sale.payment_method] ?? ''}</span></div>
  ${sale.change > 0 ? `<div class="row"><span>Cambio:</span><span>${fmt(sale.change)}</span></div>` : ''}
  <div class="center" style="margin-top:10px;">
    <div class="gracias">¡Gracias por su visita!</div>
    <div class="gracias">Vuelva pronto</div>
  </div>
  ${qr ? `<div class="center" style="margin-top:8px;border-top:1px dashed #999;padding-top:6px;">
    <div class="sub">¿Cómo fue tu experiencia? ¡Cuéntanos!</div>
    <img src="${origin}${qr}" style="width:76px;height:76px;margin:4px auto;">
    <div class="sub">Escanea para calificarnos en Google</div>
  </div>` : ''}
  </body></html>`

  const w = window.open('', '_blank', 'width=400,height=600')
  w.document.write(html); w.document.close(); w.focus()
  setTimeout(() => { w.print(); w.close() }, 500)
}

function SuccessModal({ sale, onClose }) {
  const methodLabel = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', plataforma: sale.platform_name }
  const branchInfo  = { address: sale.branchAddress, phone: sale.branchPhone, group_name: sale.branchGroup }

  useEffect(() => {
    const timer = setTimeout(() => {
      printTicket(sale, branchInfo).then(ok => { if (!ok) openCuentaTicket(sale) })
    }, 600)
    return () => clearTimeout(timer)
  }, [])

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm text-center p-8">
        <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
          <CheckCircle className="w-9 h-9 text-green-600" />
        </div>
        <h2 className="text-xl font-bold text-gray-800 mb-1">¡Cuenta cobrada!</h2>
        {sale.tableName && <p className="text-sm text-gray-500 mb-2">{sale.tableName}</p>}
        <p className="text-3xl font-black text-gray-900 mb-3">{mxn(sale.total)}</p>
        <p className="text-sm text-gray-500 mb-1">Pago: {methodLabel[sale.payment_method]}</p>
        {sale.change > 0 && (
          <p className="text-sm font-semibold text-green-700 mb-4">Cambio: {mxn(sale.change)}</p>
        )}
        <div className="text-left bg-gray-50 rounded-xl p-3 mb-4 text-xs space-y-1">
          {sale.items?.map((i, idx) => (
            <div key={idx} className="flex justify-between text-gray-600">
              <span>{i.name} x{i.qty}</span><span>{mxn(i.price * i.qty)}</span>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <button onClick={() => printTicket(sale, branchInfo).then(ok => { if (!ok) openCuentaTicket(sale) })}
            className="flex-1 flex items-center justify-center gap-2 border border-gray-200 text-gray-600 hover:bg-gray-50 rounded-xl py-3 text-sm font-medium transition-colors">
            <Printer className="w-4 h-4" /> Reimprimir
          </button>
          <button onClick={onClose}
            className="flex-1 bg-gray-900 hover:bg-gray-800 text-white font-bold rounded-xl py-3 transition-colors">
            Finalizar
          </button>
        </div>
      </div>
    </div>
  )
}

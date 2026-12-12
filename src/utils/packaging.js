import { supabase } from '../lib/supabase'

// Empaques de pizza que se descuentan del inventario al cobrar
export const PACKAGING_NAMES = ['Plato cartón No. 7', 'Caja pizza 14"', 'Plato individual pizza']

export async function loadPackagingIds() {
  const { data } = await supabase.from('ingredients').select('id, name').in('name', PACKAGING_NAMES)
  return Object.fromEntries((data ?? []).map(i => [i.name, i.id]))
}

// Cuenta pizzas grandes e individuales. categoryOf(item) devuelve el nombre de la categoría.
export function countPizzaPackaging(items, categoryOf) {
  let large = 0, individual = 0
  for (const item of items) {
    const cat  = categoryOf(item) ?? ''
    const name = item.name ?? ''
    if (cat === 'Pizzas') {
      if (/individual/i.test(name)) individual += item.qty
      else                          large      += item.qty
    } else if (cat === 'Paquetes') {
      // Familiar 2 y Promoción llevan 2 pizzas; el resto 1. Paquete Pasta: sin pizza grande
      if (/familiar\s*2|promoci[oó]n/i.test(name))    large += 2 * item.qty
      else if (/familiar|paquete pizza/i.test(name)) large += 1 * item.qty
    }
  }
  return { large, individual }
}

// Descuenta empaques. takeout = caja de 14"; en mesa = plato de cartón.
export async function deductPackaging({ branchId, ids, items, categoryOf, takeout, saleId }) {
  if (!branchId || !ids || Object.keys(ids).length === 0) return
  const { large, individual } = countPizzaPackaging(items, categoryOf)
  const largeKey = takeout ? 'Caja pizza 14"' : 'Plato cartón No. 7'
  const jobs = []
  if (large > 0 && ids[largeKey])
    jobs.push(['Empaque: ' + largeKey, ids[largeKey], -large])
  if (individual > 0 && ids['Plato individual pizza'])
    jobs.push(['Empaque: Plato individual pizza', ids['Plato individual pizza'], -individual])
  for (const [notes, ingredientId, delta] of jobs) {
    const { error } = await supabase.rpc('update_stock', {
      p_branch_id: branchId, p_ingredient_id: ingredientId, p_delta: delta,
      p_type: 'exit', p_reference_id: saleId ?? null, p_notes: notes,
    })
    if (error) console.warn('[empaque]', error.message)
  }
}

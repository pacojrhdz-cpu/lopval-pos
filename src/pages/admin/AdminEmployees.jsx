import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { Users, Plus, Edit2, Trash2, Eye, EyeOff, X, Check, Lock } from 'lucide-react'

const EMPTY_FORM = {
  name: '', pin: '', position: '', weekly_salary: '', branch_id: '', active: true,
  employment_type: 'completo', work_days: [], shift_start: '', shift_end: '',
}

const WEEK_DAYS = [[1,'Lun'],[2,'Mar'],[3,'Mié'],[4,'Jue'],[5,'Vie'],[6,'Sáb'],[7,'Dom']]

// pinRequired: en sucursales Pizza & Totó el PIN se guarda cifrado; al editar se puede dejar vacío para conservarlo
function validate(form, { isV2, pinRequired }) {
  if (!form.name.trim())  return 'El nombre es requerido'
  if (!form.branch_id)    return 'Selecciona una sucursal'
  if (!isV2 || pinRequired || form.pin) {
    if (!/^\d{4}$/.test(form.pin)) return 'El PIN debe ser exactamente 4 dígitos'
  }
  if (isV2 && form.employment_type === 'fin_semana' && form.work_days.length === 0)
    return 'Elige los días que trabaja'
  if (isV2 && (!!form.shift_start !== !!form.shift_end))
    return 'Pon hora de entrada y de salida, o deja ambas vacías'
  return null
}

export default function AdminEmployees() {
  const { activeBranch } = useAuth()
  const [employees, setEmployees] = useState([])
  const [branches,  setBranches]  = useState([])
  const [loading,   setLoading]   = useState(true)
  const [modal,     setModal]     = useState(false)
  const [form,      setForm]      = useState(EMPTY_FORM)
  const [editId,    setEditId]    = useState(null)
  const [saving,    setSaving]    = useState(false)
  const [error,     setError]     = useState('')
  const [showPin,   setShowPin]   = useState({})   // { [id]: true/false }
  const [deleting,  setDeleting]  = useState(null)
  const [branchFilter, setBranchFilter] = useState('all')
  const [editEmp,      setEditEmp]      = useState(null)
  const isV2Branch = id => !!branches.find(b => b.id === id)?.asistencia_v2

  useEffect(() => {
    supabase.from('branches').select('*').eq('active', true).order('name')
      .then(({ data }) => setBranches(data ?? []))
    fetchAll()
  }, [])

  async function fetchAll() {
    setLoading(true)
    const { data } = await supabase
      .from('employees')
      .select('*, branches(name)')
      .order('name')
    setEmployees(data ?? [])
    setLoading(false)
  }

  function openNew() {
    setForm({ ...EMPTY_FORM, branch_id: activeBranch?.id ?? '' })
    setEditId(null)
    setEditEmp(null)
    setError('')
    setModal(true)
  }

  function openEdit(emp) {
    setForm({
      name:            emp.name,
      pin:             emp.pin ?? '',
      position:        emp.position ?? '',
      weekly_salary:   emp.weekly_salary ?? '',
      branch_id:       emp.branch_id ?? '',
      active:          emp.active,
      employment_type: emp.employment_type ?? 'completo',
      work_days:       emp.work_days ?? [],
      shift_start:     emp.shift_start?.slice(0, 5) ?? '',
      shift_end:       emp.shift_end?.slice(0, 5) ?? '',
    })
    setEditId(emp.id)
    setEditEmp(emp)
    setError('')
    setModal(true)
  }

  async function handleSave() {
    const isV2 = isV2Branch(form.branch_id)
    const pinRequired = !editId || !editEmp?.pin_hash || editEmp?.branch_id !== form.branch_id
    const err = validate(form, { isV2, pinRequired })
    if (err) { setError(err); return }
    setSaving(true)
    setError('')

    const payload = {
      name:          form.name.trim(),
      position:      form.position.trim() || null,
      weekly_salary: parseFloat(form.weekly_salary) || 0,
      branch_id:     form.branch_id,
      active:        form.active,
    }
    if (isV2) {
      // Pizza & Totó: el PIN se guarda cifrado con la función asistencia_set_pin
      payload.employment_type = form.employment_type
      payload.work_days       = form.work_days.length ? [...form.work_days].sort() : null
      payload.shift_start     = form.shift_start || null
      payload.shift_end       = form.shift_end || null
    } else {
      payload.pin = form.pin
    }

    let empId = editId
    if (editId) {
      const { error: e } = await supabase.from('employees').update(payload).eq('id', editId)
      if (e) { setError(e.message.includes('unique') ? 'Ese PIN ya está en uso' : e.message); setSaving(false); return }
    } else {
      const { data, error: e } = await supabase.from('employees').insert(payload).select('id').single()
      if (e) { setError(e.message.includes('unique') ? 'Ese PIN ya está en uso' : e.message); setSaving(false); return }
      empId = data.id
    }

    if (isV2 && form.pin) {
      const { error: e } = await supabase.rpc('asistencia_set_pin', { p_employee: empId, p_pin: form.pin })
      if (e) {
        setError(`Empleado guardado, pero el PIN no: ${e.message}`)
        setSaving(false); setEditId(empId); fetchAll(); return
      }
    }

    setSaving(false)
    setModal(false)
    fetchAll()
  }

  async function handleDelete(id) {
    await supabase.from('employees').update({ active: false }).eq('id', id)
    setDeleting(null)
    fetchAll()
  }

  function toggleShowPin(id) {
    setShowPin(prev => ({ ...prev, [id]: !prev[id] }))
  }

  const filtered = branchFilter === 'all'
    ? employees
    : employees.filter(e => e.branch_id === branchFilter)

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Users className="w-6 h-6 text-gray-800" />
          <h1 className="text-2xl font-bold text-gray-900">Empleados</h1>
          <span className="bg-gray-100 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full">
            {employees.filter(e => e.active).length} activos
          </span>
        </div>
        <button onClick={openNew}
          className="flex items-center gap-2 bg-gray-900 hover:bg-gray-800 text-white text-sm font-semibold px-4 py-2.5 rounded-xl transition-colors">
          <Plus className="w-4 h-4" /> Nuevo empleado
        </button>
      </div>

      {/* Filtro de sucursal */}
      <div className="flex gap-2 flex-wrap">
        <button onClick={() => setBranchFilter('all')}
          className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
            branchFilter === 'all' ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
          }`}>
          Todas las sucursales
        </button>
        {branches.map(b => (
          <button key={b.id} onClick={() => setBranchFilter(b.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
              branchFilter === b.id ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}>
            {b.name}
          </button>
        ))}
      </div>

      {/* Tabla */}
      <div className="bg-white rounded-2xl shadow-sm overflow-hidden border border-gray-100">
        {loading ? (
          <p className="text-center py-12 text-gray-400">Cargando...</p>
        ) : filtered.length === 0 ? (
          <div className="text-center py-12 text-gray-400">
            <Users className="w-10 h-10 mx-auto mb-2 opacity-30" />
            <p>Sin empleados registrados</p>
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                {['Nombre','Puesto','Sucursal','PIN','Sueldo semanal','Estado',''].map(h => (
                  <th key={h} className="text-left px-4 py-3 text-xs text-gray-500 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {filtered.map(emp => (
                <tr key={emp.id} className={`hover:bg-gray-50 transition-colors ${!emp.active ? 'opacity-50' : ''}`}>
                  <td className="px-4 py-3 font-semibold text-gray-800">{emp.name}</td>
                  <td className="px-4 py-3 text-gray-500">{emp.position || '—'}</td>
                  <td className="px-4 py-3 text-gray-600">{emp.branches?.name ?? '—'}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      {emp.pin_hash ? (
                        <span className="flex items-center gap-1 text-xs text-gray-500" title="Cifrado: no se puede ver, solo cambiar">
                          <Lock className="w-3.5 h-3.5" /> Cifrado
                        </span>
                      ) : (<>
                        <span className="font-mono text-gray-700">
                          {showPin[emp.id] ? emp.pin : '••••'}
                        </span>
                        <button onClick={() => toggleShowPin(emp.id)}
                          className="text-gray-400 hover:text-gray-700">
                          {showPin[emp.id] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </>)}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-gray-700 font-medium">
                    {emp.weekly_salary > 0
                      ? `$${Number(emp.weekly_salary).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`
                      : '—'
                    }
                  </td>
                  <td className="px-4 py-3">
                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                      emp.active ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'
                    }`}>
                      {emp.active ? 'Activo' : 'Inactivo'}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <button onClick={() => openEdit(emp)}
                        className="text-gray-400 hover:text-gray-700 transition-colors">
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button onClick={() => setDeleting(emp.id)}
                        className="text-gray-400 hover:text-red-500 transition-colors">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Modal: Nuevo / Editar */}
      {modal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-gray-800">{editId ? 'Editar empleado' : 'Nuevo empleado'}</h2>
              <button onClick={() => setModal(false)}><X className="w-5 h-5 text-gray-400 hover:text-gray-700" /></button>
            </div>

            {error && <p className="text-red-500 text-sm bg-red-50 rounded-lg px-3 py-2">{error}</p>}

            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="block text-xs text-gray-500 mb-1">Nombre completo *</label>
                <input value={form.name} onChange={e => setForm(f => ({...f, name: e.target.value}))}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-400"
                  placeholder="Ej: Juan López García" />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">
                  {isV2Branch(form.branch_id) && editEmp?.pin_hash && editEmp?.branch_id === form.branch_id
                    ? 'Nuevo PIN (vacío = no cambiar)' : 'PIN (4 dígitos) *'}
                </label>
                <input value={form.pin} onChange={e => setForm(f => ({...f, pin: e.target.value.replace(/\D/,'').slice(0,4)}))}
                  maxLength={4} inputMode="numeric"
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-gray-400"
                  placeholder="0000" />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Puesto</label>
                <input value={form.position} onChange={e => setForm(f => ({...f, position: e.target.value}))}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-400"
                  placeholder="Ej: Cajero" />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Sucursal *</label>
                <select value={form.branch_id} onChange={e => setForm(f => ({...f, branch_id: e.target.value}))}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-400 bg-white">
                  <option value="">Seleccionar...</option>
                  {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Sueldo semanal ($)</label>
                <input type="number" min="0" step="0.01"
                  value={form.weekly_salary} onChange={e => setForm(f => ({...f, weekly_salary: e.target.value}))}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-400"
                  placeholder="0.00" />
              </div>
              {isV2Branch(form.branch_id) && (
                <div className="col-span-2 border-t pt-3 space-y-3">
                  <p className="text-xs font-semibold text-gray-600">Asistencia (Pizza & Totó)</p>
                  <div className="flex gap-2">
                    {[['completo','Tiempo completo'],['fin_semana','Fin de semana']].map(([v, l]) => (
                      <button key={v} type="button"
                        onClick={() => setForm(f => ({ ...f, employment_type: v,
                          work_days: v === 'fin_semana' && f.work_days.length === 0 ? [6, 7] : f.work_days }))}
                        className={`flex-1 py-2 rounded-lg text-xs font-medium border ${form.employment_type === v ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-200 text-gray-600'}`}>
                        {l}
                      </button>
                    ))}
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">
                      Días que trabaja {form.employment_type === 'completo' && '(vacío = cualquier día)'}
                    </label>
                    <div className="flex gap-1">
                      {WEEK_DAYS.map(([n, l]) => {
                        const on = form.work_days.includes(n)
                        return (
                          <button key={n} type="button"
                            onClick={() => setForm(f => ({ ...f, work_days: on ? f.work_days.filter(d => d !== n) : [...f.work_days, n] }))}
                            className={`flex-1 py-1.5 rounded-md text-xs font-medium border ${on ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-200 text-gray-500'}`}>
                            {l}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">Entrada propia</label>
                      <input type="time" value={form.shift_start} onChange={e => setForm(f => ({ ...f, shift_start: e.target.value }))}
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">Salida propia</label>
                      <input type="time" value={form.shift_end} onChange={e => setForm(f => ({ ...f, shift_end: e.target.value }))}
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
                    </div>
                    <p className="col-span-2 text-xs text-gray-400 -mt-1">Vacío = usa el horario de la sucursal.</p>
                  </div>
                </div>
              )}
              <div className="col-span-2 flex items-center gap-2">
                <input type="checkbox" id="active" checked={form.active}
                  onChange={e => setForm(f => ({...f, active: e.target.checked}))}
                  className="rounded" />
                <label htmlFor="active" className="text-sm text-gray-700">Empleado activo</label>
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <button onClick={() => setModal(false)}
                className="flex-1 border border-gray-200 text-gray-600 hover:bg-gray-50 rounded-xl py-2.5 text-sm font-medium transition-colors">
                Cancelar
              </button>
              <button onClick={handleSave} disabled={saving}
                className="flex-1 bg-gray-900 hover:bg-gray-800 disabled:opacity-60 text-white font-semibold rounded-xl py-2.5 text-sm transition-colors">
                {saving ? 'Guardando...' : editId ? 'Guardar cambios' : 'Crear empleado'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmar desactivar */}
      {deleting && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6 space-y-4">
            <h2 className="font-bold text-gray-800">¿Desactivar empleado?</h2>
            <p className="text-sm text-gray-600">El empleado no podrá registrar asistencia. Puedes reactivarlo editándolo.</p>
            <div className="flex gap-2">
              <button onClick={() => setDeleting(null)}
                className="flex-1 border border-gray-200 text-gray-600 hover:bg-gray-50 rounded-xl py-2.5 text-sm font-medium transition-colors">
                Cancelar
              </button>
              <button onClick={() => handleDelete(deleting)}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl py-2.5 text-sm transition-colors">
                Desactivar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

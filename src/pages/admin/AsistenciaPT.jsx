import { useState, useEffect, useMemo } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import {
  Clock, ChevronLeft, ChevronRight, AlertTriangle, Download, X, Plus,
  Settings, Users, CalendarDays, Camera, History,
} from 'lucide-react'

// Asistencia v2 — Pizza & Totó (Matilde, Puebla, Explanada).
// Lee attendance_shifts / attendance_events. Toda modificación pasa por
// las funciones asistencia_corregir / asistencia_anular (quedan en bitácora).

const TZ = 'America/Mexico_City'
const DAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']

const ymd   = d => d.toLocaleDateString('en-CA', { timeZone: TZ })               // 2026-12-14
const hhmm  = ts => ts ? new Date(ts).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', timeZone: TZ }) : '—'
const hours = m => m == null ? '—' : (m / 60).toFixed(1)
const dayLabel = s => new Date(s + 'T12:00:00').toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' })
// Fecha/hora → valor para <input type="datetime-local"> en hora de México
const toLocalInput = ts => {
  if (!ts) return ''
  const d = new Date(ts)
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d).map(x => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`
}
// La computadora está en hora de México, así que new Date(valor) interpreta bien el input
const fromLocalInput = v => v ? new Date(v).toISOString() : null

function mondayOf(date) {
  const d = new Date(ymd(date) + 'T12:00:00')
  const dow = d.getDay() === 0 ? 7 : d.getDay()
  d.setDate(d.getDate() - (dow - 1))
  return d
}
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
const isoDow  = s => { const g = new Date(s + 'T12:00:00').getDay(); return g === 0 ? 7 : g }

export default function AsistenciaPT() {
  const { activeBranch, isAdmin } = useAuth()
  const [branches, setBranches] = useState([])
  const [branchId, setBranchId] = useState(null)
  const [tab,      setTab]      = useState('vivo')
  const [monday,   setMonday]   = useState(mondayOf(new Date()))
  const [settings, setSettings] = useState(null)
  const [emps,     setEmps]     = useState([])
  const [shifts,   setShifts]   = useState([])
  const [open,     setOpen]     = useState([])
  const [events,   setEvents]   = useState([])
  const [people,   setPeople]   = useState({})     // profiles id → name
  const [loading,  setLoading]  = useState(true)
  const [edit,     setEdit]     = useState(null)   // { shift } | { employee } (alta manual)

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => ymd(addDays(monday, i))), [monday])

  useEffect(() => {
    supabase.from('branches').select('id, name, asistencia_v2').eq('asistencia_v2', true).order('name')
      .then(({ data }) => {
        setBranches(data ?? [])
        const mine = data?.find(b => b.id === activeBranch?.id)
        setBranchId((mine ?? data?.[0])?.id ?? null)
      })
    supabase.from('profiles').select('id, name').then(({ data }) =>
      setPeople(Object.fromEntries((data ?? []).map(p => [p.id, p.name]))))
  }, [])

  useEffect(() => { if (branchId) load() }, [branchId, monday])

  async function load() {
    setLoading(true)
    await supabase.rpc('asist_marcar_vencidos', { p_branch: branchId })
    const [cfg, e, s, o, ev] = await Promise.all([
      supabase.from('attendance_settings').select('*').eq('branch_id', branchId).single(),
      supabase.from('employees').select('id, name, position, active, employment_type, work_days, shift_start, shift_end, weekly_salary')
        .eq('branch_id', branchId).order('name'),
      supabase.from('attendance_shifts').select('*').eq('branch_id', branchId)
        .gte('work_date', days[0]).lte('work_date', days[6]).order('check_in'),
      supabase.from('attendance_shifts').select('*').eq('branch_id', branchId).eq('status', 'abierto').order('check_in'),
      supabase.from('attendance_events').select('*').eq('branch_id', branchId)
        .in('event', ['correccion', 'alta_manual', 'anulacion', 'salida_faltante'])
        .gte('at', new Date(days[0] + 'T00:00:00').toISOString())
        .lte('at', new Date(days[6] + 'T23:59:59').toISOString())
        .order('at', { ascending: false }),
    ])
    setSettings(cfg.data)
    setEmps(e.data ?? [])
    setShifts(s.data ?? [])
    setOpen(o.data ?? [])
    setEvents(ev.data ?? [])
    setLoading(false)
  }

  const empById = useMemo(() => Object.fromEntries(emps.map(e => [e.id, e])), [emps])
  const valid   = shifts.filter(s => s.status !== 'anulado')

  // ── Resumen semanal por empleado ─────────────────────────────
  const week = useMemo(() => {
    const max = Number(settings?.weekly_max_hours ?? 46) * 60
    return emps
      .filter(e => e.active || valid.some(s => s.employee_id === e.id))
      .map(e => {
        const mine  = valid.filter(s => s.employee_id === e.id)
        const paid  = mine.reduce((t, s) => t + (s.paid_minutes ?? 0), 0)
        const late  = mine.filter(s => s.late_minutes > 0).length
        const miss  = mine.filter(s => s.status === 'salida_faltante').length
        const offDay = mine.filter(s => e.work_days?.length && !e.work_days.includes(isoDow(s.work_date))).length
        return { emp: e, byDay: days.map(d => mine.filter(s => s.work_date === d)), paid, late, miss, offDay,
                 extra: Math.max(0, paid - max), daysWorked: new Set(mine.map(s => s.work_date)).size }
      })
  }, [emps, valid, days, settings])

  // ── Incidencias ──────────────────────────────────────────────
  const incidents = useMemo(() => {
    const list = []
    for (const s of valid) {
      const e = empById[s.employee_id]; if (!e) continue
      if (s.status === 'salida_faltante') list.push({ s, e, kind: 'Salida sin checar', tone: 'red' })
      if (s.late_minutes > 0)             list.push({ s, e, kind: `Retardo ${s.late_minutes} min`, tone: 'amber' })
      if (e.work_days?.length && !e.work_days.includes(isoDow(s.work_date)))
                                          list.push({ s, e, kind: 'Día no programado', tone: 'amber' })
      if (settings?.require_photo && !s.imported && !s.corrected && !s.check_in_photo)
                                          list.push({ s, e, kind: 'Entrada sin foto', tone: 'gray' })
    }
    for (const w of week) if (w.extra > 0)
      list.push({ e: w.emp, kind: `Semana con ${hours(w.paid)} h (tope ${settings?.weekly_max_hours} h)`, tone: 'red' })
    return list
  }, [valid, empById, settings, week])

  function exportCsv() {
    const head = ['Empleado', 'Puesto', 'Tipo', ...days.map(d => dayLabel(d)), 'Días', 'Horas pagadas', 'Horas arriba del tope', 'Retardos', 'Salidas sin checar']
    const rows = week.map(w => [
      w.emp.name, w.emp.position ?? '', w.emp.employment_type === 'fin_semana' ? 'Fin de semana' : 'Completo',
      ...w.byDay.map(list => list.map(s => `${hhmm(s.check_in)}-${s.check_out ? hhmm(s.check_out) : '?'} (${hours(s.paid_minutes)}h)`).join(' / ')),
      w.daysWorked, hours(w.paid), hours(w.extra), w.late, w.miss,
    ])
    const csv = [head, ...rows].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }))
    const a = Object.assign(document.createElement('a'), {
      href: url, download: `asistencia_${branches.find(b => b.id === branchId)?.name ?? ''}_${days[0]}.csv`.replace(/\s+/g, '_'),
    })
    a.click(); URL.revokeObjectURL(url)
  }

  const TABS = [
    ['vivo', 'En vivo', Clock], ['semana', 'Semana', CalendarDays],
    ['incidencias', `Incidencias${incidents.length ? ` (${incidents.length})` : ''}`, AlertTriangle],
    ['bitacora', 'Correcciones', History],
    ...(isAdmin ? [['config', 'Configuración', Settings]] : []),
  ]

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <Clock className="w-6 h-6 text-gray-800" />
          <h1 className="text-2xl font-bold text-gray-900">Asistencia Pizza & Totó</h1>
        </div>
        <div className="flex gap-2">
          {branches.map(b => (
            <button key={b.id} onClick={() => setBranchId(b.id)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium ${branchId === b.id ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
              {b.name}
            </button>
          ))}
        </div>
      </div>

      {settings && (
        <p className="text-xs text-gray-500">
          Horario {settings.open_time.slice(0, 5)}–{settings.close_time.slice(0, 5)} · comida {settings.lunch_minutes} min
          (turnos de {Number(settings.lunch_min_hours)} h o más) · tope {Number(settings.weekly_max_hours)} h/semana ·
          tolerancia {settings.late_tolerance_min} min
        </p>
      )}

      <div className="flex gap-1 border-b">
        {TABS.map(([k, l, Icon]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`flex items-center gap-1.5 px-3 py-2 text-sm -mb-px border-b-2 ${tab === k ? 'border-gray-900 text-gray-900 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>
            <Icon className="w-4 h-4" /> {l}
          </button>
        ))}
      </div>

      {['semana', 'incidencias', 'bitacora'].includes(tab) && (
        <div className="flex items-center gap-2">
          <button onClick={() => setMonday(addDays(monday, -7))} className="p-1.5 rounded-lg hover:bg-gray-100"><ChevronLeft className="w-4 h-4" /></button>
          <span className="text-sm font-medium text-gray-700">{dayLabel(days[0])} – {dayLabel(days[6])}</span>
          <button onClick={() => setMonday(addDays(monday, 7))} className="p-1.5 rounded-lg hover:bg-gray-100"><ChevronRight className="w-4 h-4" /></button>
          <button onClick={() => setMonday(mondayOf(new Date()))} className="text-xs text-gray-500 underline ml-1">Esta semana</button>
          {tab === 'semana' && (
            <button onClick={exportCsv} className="ml-auto flex items-center gap-1.5 text-sm bg-gray-900 text-white px-3 py-1.5 rounded-lg">
              <Download className="w-4 h-4" /> Exportar a Excel
            </button>
          )}
        </div>
      )}

      {loading ? <p className="text-center py-12 text-gray-400">Cargando...</p> : <>

        {/* ── EN VIVO ── */}
        {tab === 'vivo' && (
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm">
            <div className="px-4 py-3 border-b flex items-center gap-2 text-sm font-semibold text-gray-700">
              <Users className="w-4 h-4" /> Trabajando ahora: {open.length}
            </div>
            {open.length === 0 ? <p className="text-center py-10 text-gray-400 text-sm">Nadie ha checado entrada.</p> : (
              <div className="divide-y">
                {open.map(s => (
                  <div key={s.id} className="px-4 py-3 flex items-center gap-3">
                    <Photo path={s.check_in_photo} />
                    <div className="flex-1">
                      <p className="font-semibold text-gray-800">{empById[s.employee_id]?.name ?? '—'}</p>
                      <p className="text-xs text-gray-500">{empById[s.employee_id]?.position}</p>
                    </div>
                    <div className="text-right text-sm">
                      <p className="text-gray-800">Entró {hhmm(s.check_in)}</p>
                      <p className="text-xs text-gray-500">{hours((Date.now() - new Date(s.check_in)) / 60000)} h
                        {s.late_minutes > 0 && <span className="text-amber-600"> · retardo {s.late_minutes} min</span>}</p>
                    </div>
                    <button onClick={() => setEdit({ shift: s })} className="text-xs text-gray-500 underline">Corregir</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── SEMANA ── */}
        {tab === 'semana' && (
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="text-left px-3 py-2 text-gray-500 font-medium">Empleado</th>
                  {days.map((d, i) => <th key={d} className="px-2 py-2 text-gray-500 font-medium">{DAYS[i]} {d.slice(8)}</th>)}
                  <th className="px-2 py-2 text-gray-500 font-medium">Horas</th>
                  <th className="px-2 py-2 text-gray-500 font-medium">Extra</th>
                  <th />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {week.map(w => (
                  <tr key={w.emp.id}>
                    <td className="px-3 py-2">
                      <p className="font-semibold text-gray-800 text-sm">{w.emp.name}</p>
                      <p className="text-gray-400">{w.emp.employment_type === 'fin_semana' ? 'Fin de semana' : (w.emp.position || 'Completo')}</p>
                    </td>
                    {w.byDay.map((list, i) => {
                      const scheduled = !w.emp.work_days?.length || w.emp.work_days.includes(i + 1)
                      return (
                        <td key={i} className={`px-1 py-1 align-top text-center ${scheduled ? '' : 'bg-gray-50'}`}>
                          {list.map(s => (
                            <button key={s.id} onClick={() => setEdit({ shift: s })}
                              className={`block w-full rounded-md px-1 py-1 mb-0.5 hover:ring-1 ring-gray-300 ${
                                s.status === 'salida_faltante' ? 'bg-red-50 text-red-700'
                                : s.status === 'abierto' ? 'bg-blue-50 text-blue-700'
                                : s.late_minutes > 0 ? 'bg-amber-50 text-amber-800' : 'bg-green-50 text-green-800'}`}>
                              {hhmm(s.check_in)}–{s.check_out ? hhmm(s.check_out) : '?'}
                              <span className="block opacity-70">{s.paid_minutes != null ? `${hours(s.paid_minutes)} h` : s.status === 'abierto' ? 'en turno' : 'sin salida'}{s.corrected ? ' ✎' : ''}</span>
                            </button>
                          ))}
                        </td>
                      )
                    })}
                    <td className={`px-2 py-2 text-center font-semibold text-sm ${w.extra > 0 ? 'text-red-600' : 'text-gray-800'}`}>{hours(w.paid)}</td>
                    <td className="px-2 py-2 text-center text-red-600">{w.extra > 0 ? hours(w.extra) : ''}</td>
                    <td className="px-2"><button onClick={() => setEdit({ employee: w.emp })} title="Agregar turno" className="text-gray-400 hover:text-gray-800"><Plus className="w-4 h-4" /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="px-3 py-2 text-xs text-gray-400 border-t">
              Verde: normal · Ámbar: retardo · Rojo: salida sin checar · Azul: en turno · ✎ corregido · Gris: día no programado
            </p>
          </div>
        )}

        {/* ── INCIDENCIAS ── */}
        {tab === 'incidencias' && (
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm divide-y">
            {incidents.length === 0 && <p className="text-center py-10 text-gray-400 text-sm">Sin incidencias esta semana.</p>}
            {incidents.map((x, i) => (
              <div key={i} className="px-4 py-3 flex items-center gap-3 text-sm">
                <span className={`w-2 h-2 rounded-full ${x.tone === 'red' ? 'bg-red-500' : x.tone === 'amber' ? 'bg-amber-500' : 'bg-gray-400'}`} />
                <span className="font-semibold text-gray-800 w-48 truncate">{x.e.name}</span>
                <span className="flex-1 text-gray-600">{x.kind}</span>
                {x.s && <span className="text-gray-400 text-xs">{dayLabel(x.s.work_date)} · {hhmm(x.s.check_in)}</span>}
                {x.s && <button onClick={() => setEdit({ shift: x.s })} className="text-xs text-gray-500 underline">Revisar</button>}
              </div>
            ))}
          </div>
        )}

        {/* ── BITÁCORA ── */}
        {tab === 'bitacora' && (
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm divide-y">
            {events.length === 0 && <p className="text-center py-10 text-gray-400 text-sm">Sin correcciones esta semana.</p>}
            {events.map(ev => (
              <div key={ev.id} className="px-4 py-3 text-sm">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-gray-800">{empById[ev.employee_id]?.name ?? '—'}</span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">
                    {{ correccion: 'Corrección', alta_manual: 'Turno agregado', anulacion: 'Anulado', salida_faltante: 'Salida sin checar' }[ev.event]}
                  </span>
                  <span className="ml-auto text-xs text-gray-400">
                    {new Date(ev.at).toLocaleString('es-MX', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' })}
                    {ev.actor ? ` · ${people[ev.actor] ?? 'usuario'}` : ' · sistema'}
                  </span>
                </div>
                {ev.reason && <p className="text-gray-600 mt-0.5">Motivo: {ev.reason}</p>}
                {ev.detail?.antes && (
                  <p className="text-xs text-gray-400 mt-0.5">
                    Antes {hhmm(ev.detail.antes.entrada)}–{hhmm(ev.detail.antes.salida)} → después {hhmm(ev.detail.despues?.entrada)}–{hhmm(ev.detail.despues?.salida)}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}

        {/* ── CONFIGURACIÓN ── */}
        {tab === 'config' && settings && <ConfigForm settings={settings} onSaved={load} />}
      </>}

      {edit && (
        <ShiftModal
          edit={edit} emp={edit.employee ?? empById[edit.shift?.employee_id]} people={people}
          onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load() }}
        />
      )}
    </div>
  )
}

// Miniatura de foto (bucket privado → URL firmada)
function Photo({ path, size = 40 }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    if (!path) return
    supabase.storage.from('asistencia').createSignedUrl(path, 600).then(({ data }) => setUrl(data?.signedUrl ?? null))
  }, [path])
  if (!path) return <div style={{ width: size, height: size }} className="rounded-lg bg-gray-100 flex items-center justify-center"><Camera className="w-4 h-4 text-gray-300" /></div>
  return url
    ? <a href={url} target="_blank" rel="noreferrer"><img src={url} style={{ width: size, height: size }} className="rounded-lg object-cover" /></a>
    : <div style={{ width: size, height: size }} className="rounded-lg bg-gray-100 animate-pulse" />
}

function ShiftModal({ edit, emp, people, onClose, onSaved }) {
  const s = edit.shift
  const [checkIn,  setCheckIn]  = useState(toLocalInput(s?.check_in))
  const [checkOut, setCheckOut] = useState(toLocalInput(s?.check_out))
  const [reason,   setReason]   = useState('')
  const [err,      setErr]      = useState('')
  const [busy,     setBusy]     = useState(false)
  const [history,  setHistory]  = useState([])

  useEffect(() => {
    if (!s) return
    supabase.from('attendance_events').select('*').eq('shift_id', s.id).order('at').then(({ data }) => setHistory(data ?? []))
  }, [s?.id])

  async function save() {
    setBusy(true); setErr('')
    const { error } = await supabase.rpc('asistencia_corregir', {
      p_shift: s?.id ?? null, p_employee: s ? null : emp.id,
      p_check_in: fromLocalInput(checkIn), p_check_out: fromLocalInput(checkOut), p_reason: reason,
    })
    setBusy(false)
    if (error) setErr(error.message); else onSaved()
  }
  async function anular() {
    if (!reason.trim()) { setErr('Escribe el motivo para anular'); return }
    setBusy(true)
    const { error } = await supabase.rpc('asistencia_anular', { p_shift: s.id, p_reason: reason })
    setBusy(false)
    if (error) setErr(error.message); else onSaved()
  }

  const EV = { entrada: 'Entrada', salida: 'Salida', correccion: 'Corrección', alta_manual: 'Alta manual', anulacion: 'Anulado', salida_faltante: 'Salida sin checar' }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-bold text-gray-800">{s ? 'Turno' : 'Agregar turno'} · {emp?.name}</h2>
            {s && <p className="text-xs text-gray-500">{dayLabel(s.work_date)} · {s.status.replace('_', ' ')}{s.imported ? ' · importado' : ''}</p>}
          </div>
          <button onClick={onClose}><X className="w-5 h-5 text-gray-400" /></button>
        </div>

        {s && (
          <div className="flex gap-4">
            <div className="text-center text-xs text-gray-500 space-y-1"><Photo path={s.check_in_photo} size={88} /><p>Entrada</p></div>
            <div className="text-center text-xs text-gray-500 space-y-1"><Photo path={s.check_out_photo} size={88} /><p>Salida</p></div>
            <div className="text-xs text-gray-600 space-y-0.5 pt-1">
              <p>Trabajado: {hours(s.worked_minutes)} h</p>
              <p>Comida: {s.lunch_minutes ?? '—'} min</p>
              <p className="font-semibold">Pagado: {hours(s.paid_minutes)} h</p>
              {s.late_minutes > 0 && <p className="text-amber-600">Retardo: {s.late_minutes} min</p>}
            </div>
          </div>
        )}

        {err && <p className="text-red-600 text-sm bg-red-50 rounded-lg px-3 py-2">{err}</p>}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Entrada</label>
            <input type="datetime-local" value={checkIn} onChange={e => setCheckIn(e.target.value)} className="w-full border border-gray-200 rounded-lg px-2 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Salida</label>
            <input type="datetime-local" value={checkOut} onChange={e => setCheckOut(e.target.value)} className="w-full border border-gray-200 rounded-lg px-2 py-2 text-sm" />
          </div>
          <div className="col-span-2">
            <label className="block text-xs text-gray-500 mb-1">Motivo (obligatorio, queda registrado)</label>
            <input value={reason} onChange={e => setReason(e.target.value)} placeholder="Ej. Olvidó checar salida, confirmado por encargado"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
          </div>
        </div>

        <div className="flex gap-2">
          {s && s.status !== 'anulado' && (
            <button onClick={anular} disabled={busy} className="px-3 py-2.5 rounded-xl text-sm text-red-600 border border-red-200 hover:bg-red-50">Anular</button>
          )}
          <button onClick={onClose} className="flex-1 border border-gray-200 text-gray-600 rounded-xl py-2.5 text-sm">Cancelar</button>
          <button onClick={save} disabled={busy || !reason.trim() || !checkIn}
            className="flex-1 bg-gray-900 disabled:opacity-50 text-white font-semibold rounded-xl py-2.5 text-sm">
            {busy ? 'Guardando...' : 'Guardar'}
          </button>
        </div>

        {history.length > 0 && (
          <div className="border-t pt-3 space-y-1">
            <p className="text-xs font-semibold text-gray-500">Historial</p>
            {history.map(h => (
              <p key={h.id} className="text-xs text-gray-500">
                {new Date(h.at).toLocaleString('es-MX', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' })} · {EV[h.event] ?? h.event}
                {h.actor ? ` · ${people[h.actor] ?? 'usuario'}` : ''}{h.reason ? ` — ${h.reason}` : ''}
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function ConfigForm({ settings, onSaved }) {
  const [f, setF] = useState({
    open_time: settings.open_time.slice(0, 5), close_time: settings.close_time.slice(0, 5),
    lunch_minutes: settings.lunch_minutes, lunch_min_hours: settings.lunch_min_hours,
    weekly_max_hours: settings.weekly_max_hours, late_tolerance_min: settings.late_tolerance_min,
    max_shift_hours: settings.max_shift_hours, require_photo: settings.require_photo,
  })
  const [msg, setMsg] = useState('')
  const set = k => e => setF(x => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))

  async function save() {
    const { data: { user } } = await supabase.auth.getUser()
    const { error } = await supabase.from('attendance_settings').update({
      ...f,
      lunch_minutes: +f.lunch_minutes, lunch_min_hours: +f.lunch_min_hours, weekly_max_hours: +f.weekly_max_hours,
      late_tolerance_min: +f.late_tolerance_min, max_shift_hours: +f.max_shift_hours,
      updated_at: new Date().toISOString(), updated_by: user?.id,
    }).eq('branch_id', settings.branch_id)
    setMsg(error ? `Error: ${error.message}` : 'Guardado. Aplica a los turnos que se cierren de aquí en adelante.')
    if (!error) onSaved()
  }

  const Field = ({ k, label, type = 'number', step, hint }) => (
    <div>
      <label className="block text-xs text-gray-500 mb-1">{label}</label>
      <input type={type} step={step} value={f[k]} onChange={set(k)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
      {hint && <p className="text-xs text-gray-400 mt-0.5">{hint}</p>}
    </div>
  )

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5 max-w-xl space-y-4">
      <div className="grid grid-cols-2 gap-4">
        {Field({ k: 'open_time', label: 'Hora de entrada de la sucursal', type: 'time' })}
        {Field({ k: 'close_time', label: 'Hora de cierre', type: 'time' })}
        {Field({ k: 'lunch_minutes', label: 'Minutos de comida a descontar', hint: 'Pon 0 si ya no se descuenta' })}
        {Field({ k: 'lunch_min_hours', label: 'Descontar comida desde (horas)', step: '0.5', hint: 'Turnos más cortos no la descuentan' })}
        {Field({ k: 'weekly_max_hours', label: 'Tope de horas por semana', step: '0.5', hint: '2027: 46 · 2028: 44 · 2029: 42 · 2030: 40' })}
        {Field({ k: 'late_tolerance_min', label: 'Tolerancia de retardo (min)' })}
        {Field({ k: 'max_shift_hours', label: 'Turno abierto máximo (h)', step: '0.5', hint: 'Después se marca "salida sin checar"' })}
      </div>
      <label className="flex items-center gap-2 text-sm text-gray-700">
        <input type="checkbox" checked={f.require_photo} onChange={set('require_photo')} /> Pedir foto al checar
      </label>
      {msg && <p className="text-sm text-gray-600">{msg}</p>}
      <button onClick={save} className="bg-gray-900 text-white text-sm font-semibold px-4 py-2.5 rounded-xl">Guardar configuración</button>
    </div>
  )
}

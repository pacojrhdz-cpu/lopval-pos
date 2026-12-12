import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { ArrowLeft, CheckCircle, Delete, LogIn, LogOut, Camera, CameraOff, AlertTriangle } from 'lucide-react'

// Reloj checador v2 — solo sucursales Pizza & Totó (branches.asistencia_v2 = true).
// Corre en la computadora de caja con sesión iniciada. La hora la pone el servidor.

const PIN_LEN = 4

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })
}
function fmtMin(m) {
  if (m == null) return '—'
  const h = Math.floor(m / 60), r = m % 60
  return r ? `${h} h ${r} min` : `${h} h`
}
function greeting(d) {
  const h = d.getHours()
  return h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches'
}

export default function RelojChecador() {
  const navigate = useNavigate()
  const { activeBranch } = useAuth()
  const [branch,  setBranch]  = useState(null)      // fila completa (incluye asistencia_v2)
  const [now,     setNow]     = useState(new Date())
  const [pin,     setPin]     = useState('')
  const [busy,    setBusy]    = useState(false)
  const [error,   setError]   = useState('')
  const [result,  setResult]  = useState(null)
  const [camOk,   setCamOk]   = useState(null)      // null = probando, true/false
  const videoRef  = useRef(null)
  const streamRef = useRef(null)

  // Datos de la sucursal
  useEffect(() => {
    if (!activeBranch?.id) return
    supabase.from('branches').select('id, name, asistencia_v2').eq('id', activeBranch.id).single()
      .then(({ data }) => setBranch(data ?? { ...activeBranch, asistencia_v2: false }))
  }, [activeBranch?.id])

  // Reloj
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [])

  // Cámara (si falla, se checa igual y queda "sin foto")
  useEffect(() => {
    let cancelled = false
    navigator.mediaDevices?.getUserMedia({ video: { width: 320, height: 240, facingMode: 'user' }, audio: false })
      .then(stream => {
        if (cancelled) { stream.getTracks().forEach(t => t.stop()); return }
        streamRef.current = stream
        if (videoRef.current) videoRef.current.srcObject = stream
        setCamOk(true)
      })
      .catch(() => setCamOk(false))
    if (!navigator.mediaDevices) setCamOk(false)
    return () => { cancelled = true; streamRef.current?.getTracks().forEach(t => t.stop()) }
  }, [])

  // Volver al teclado después del resultado
  useEffect(() => {
    if (!result) return
    const t = setTimeout(reset, 5000)
    return () => clearTimeout(t)
  }, [result])

  // Teclado físico
  useEffect(() => {
    function onKey(e) {
      if (result) return
      if (/^\d$/.test(e.key)) addDigit(e.key)
      else if (e.key === 'Backspace') delDigit()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function reset() { setPin(''); setError(''); setResult(null) }

  function addDigit(d) {
    if (busy || pin.length >= PIN_LEN) return
    const next = pin + d
    setPin(next); setError('')
    if (next.length === PIN_LEN) submit(next)
  }
  function delDigit() { if (!busy) { setPin(p => p.slice(0, -1)); setError('') } }

  async function takePhoto() {
    const v = videoRef.current
    if (!camOk || !v || !v.videoWidth) return null
    try {
      const c = document.createElement('canvas')
      c.width = 320; c.height = Math.round(320 * v.videoHeight / v.videoWidth)
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height)
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.7))
      if (!blob) return null
      const day  = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
      const path = `${branch.id}/${day}/${crypto.randomUUID()}.jpg`
      const { error } = await supabase.storage.from('asistencia').upload(path, blob, { contentType: 'image/jpeg' })
      return error ? null : path
    } catch { return null }
  }

  async function submit(p) {
    setBusy(true)
    const photo = await takePhoto()
    const { data, error: rpcErr } = await supabase.rpc('asistencia_checar', {
      p_branch: branch.id, p_pin: p, p_photo: photo,
    })
    setBusy(false)
    if (rpcErr || data?.error) {
      setError(data?.error ?? rpcErr.message.replace(/^.*?:\s*/, ''))
      setPin('')
      return
    }
    setResult({ ...data, sinFoto: !photo })
  }

  const timeStr = now.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const dateStr = now.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' })

  // Sucursal sin el sistema nuevo
  if (branch && !branch.asistencia_v2) {
    return (
      <Shell onBack={() => navigate('/pos')} timeStr={timeStr} dateStr={dateStr}>
        <div className="text-center space-y-3">
          <AlertTriangle className="w-10 h-10 text-amber-400 mx-auto" />
          <p className="text-white font-semibold">{branch.name} usa el reloj anterior</p>
          <button onClick={() => navigate('/asistencia')} className="text-sm text-gray-300 underline">Abrir reloj anterior</button>
        </div>
      </Shell>
    )
  }

  const keys = ['1','2','3','4','5','6','7','8','9','del','0','']

  return (
    <Shell onBack={() => navigate('/pos')} timeStr={timeStr} dateStr={dateStr} branchName={branch?.name}>
      {!result ? (
        <div className="space-y-5">
          {/* Cámara */}
          <div className="relative mx-auto w-40 h-30 rounded-2xl overflow-hidden bg-white/5 border border-white/10" style={{ height: 120 }}>
            <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover" style={{ transform: 'scaleX(-1)' }} />
            {camOk === false && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-gray-500 text-xs gap-1">
                <CameraOff className="w-5 h-5" /> Sin cámara
              </div>
            )}
            {camOk && <Camera className="absolute top-1.5 right-1.5 w-3.5 h-3.5 text-white/50" />}
          </div>

          <div className="text-center">
            <p className="text-white text-xl font-semibold">Registro de asistencia</p>
            <p className="text-gray-500 text-sm mt-1">Escribe tu PIN</p>
          </div>

          <div className="flex justify-center gap-4">
            {Array.from({ length: PIN_LEN }).map((_, i) => (
              <div key={i} className={`w-4 h-4 rounded-full border-2 ${pin.length > i ? 'bg-white border-white' : 'border-gray-600'}`} />
            ))}
          </div>

          {error && <p className="text-red-400 text-sm text-center">{error}</p>}
          {busy  && <p className="text-gray-400 text-sm text-center animate-pulse">Registrando...</p>}

          <div className={`grid grid-cols-3 gap-2 ${busy || !branch ? 'opacity-50 pointer-events-none' : ''}`}>
            {keys.map((k, i) => k === 'del' ? (
              <button key={i} onClick={delDigit} className="h-16 rounded-xl bg-white/10 hover:bg-white/20 active:scale-95 text-white flex items-center justify-center">
                <Delete className="w-5 h-5" />
              </button>
            ) : k === '' ? <div key={i} /> : (
              <button key={i} onClick={() => addDigit(k)} className="h-16 rounded-xl bg-white/10 hover:bg-white/20 active:scale-95 text-white text-2xl font-semibold">
                {k}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="text-center space-y-3">
          <div className={`w-20 h-20 rounded-full flex items-center justify-center mx-auto ${result.accion === 'entrada' ? 'bg-green-500' : 'bg-blue-500'}`}>
            {result.accion === 'entrada' ? <LogIn className="w-9 h-9 text-white" /> : <LogOut className="w-9 h-9 text-white" />}
          </div>
          <p className="text-gray-400 text-sm">{result.accion === 'entrada' ? greeting(now) : 'Hasta luego'},</p>
          <p className="text-white text-2xl font-bold">{result.nombre}</p>
          <p className="text-white text-lg">
            {result.accion === 'entrada' ? 'Entrada' : 'Salida'} · {fmtTime(result.hora)}
          </p>
          {result.accion === 'salida' && (
            <p className="text-gray-400 text-sm">Entraste a las {fmtTime(result.entrada)} · {fmtMin(result.minutos_pagados)} pagadas</p>
          )}
          {result.retardo_min > 0 && (
            <p className="text-amber-400 text-sm">Retardo de {result.retardo_min} min</p>
          )}
          {result.dia_no_programado && (
            <p className="text-amber-400 text-sm">Hoy no es uno de tus días programados</p>
          )}
          {result.sinFoto && <p className="text-gray-500 text-xs">Registrado sin foto</p>}
          <button onClick={reset} className="text-gray-400 hover:text-white text-sm underline pt-2">
            <CheckCircle className="w-4 h-4 inline mr-1" /> Listo
          </button>
        </div>
      )}
    </Shell>
  )
}

function Shell({ children, onBack, timeStr, dateStr, branchName }) {
  return (
    <div className="min-h-screen flex flex-col" style={{ background: '#111' }}>
      <div className="flex items-center justify-between px-6 pt-6 pb-2">
        <button onClick={onBack} className="flex items-center gap-2 text-gray-500 hover:text-gray-300 text-sm">
          <ArrowLeft className="w-4 h-4" /> Volver al POS
        </button>
        <div className="text-right">
          <p className="text-white text-3xl font-mono font-bold tracking-widest">{timeStr}</p>
          <p className="text-gray-500 text-xs capitalize">{dateStr}{branchName ? ` · ${branchName}` : ''}</p>
        </div>
      </div>
      <div className="flex-1 flex items-center justify-center px-4 pb-8">
        <div className="w-full max-w-xs">{children}</div>
      </div>
    </div>
  )
}

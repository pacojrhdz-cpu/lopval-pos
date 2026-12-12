import { Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider, useAuth } from './contexts/AuthContext'
import Login             from './pages/Login'
import BranchSelector   from './pages/BranchSelector'
import Layout            from './components/shared/Layout'
import POS               from './pages/pos/POS'
import Requisition       from './pages/pos/Requisition'
import Cuentas           from './pages/pos/Cuentas'
import CuentaDetalle     from './pages/pos/CuentaDetalle'
import Dashboard         from './pages/admin/Dashboard'
import Products          from './pages/admin/Products'
import Modifiers         from './pages/admin/Modifiers'
import Recipes           from './pages/admin/Recipes'
import Inventory         from './pages/admin/Inventory'
import Statistics        from './pages/admin/Statistics'
import SalesHistory      from './pages/admin/SalesHistory'
import AdminRequisitions from './pages/admin/AdminRequisitions'
import AdminCorteCaja    from './pages/admin/AdminCorteCaja'
import AdminCuentas      from './pages/admin/AdminCuentas'
import AdminEmployees    from './pages/admin/AdminEmployees'
import AdminAttendance   from './pages/admin/AdminAttendance'
import Reports           from './pages/admin/Reports'
import DeletionLog       from './pages/admin/DeletionLog'
import HistoricalSales   from './pages/admin/HistoricalSales'
import AttendanceClock   from './pages/AttendanceClock'
import RelojChecador     from './pages/pos/RelojChecador'
import AsistenciaPT      from './pages/admin/AsistenciaPT'
import KitchenDisplay    from './pages/KitchenDisplay'
import Autofactura       from './pages/Autofactura'

function PrivateRoute({ children }) {
  const { user, loading } = useAuth()
  if (loading) return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: '#111111' }}>
      <div className="text-white text-xl animate-pulse">Cargando...</div>
    </div>
  )
  return user ? children : <Navigate to="/login" replace />
}

function BranchRoute({ children }) {
  const { activeBranch, loading } = useAuth()
  if (loading) return null
  return activeBranch ? children : <Navigate to="/select-branch" replace />
}

function AdminRoute({ children }) {
  const { isAdmin, loading } = useAuth()
  if (loading) return null
  return isAdmin ? children : <Navigate to="/pos" replace />
}

// Ruta accesible para admin O manager/encargado
function ManagerRoute({ children }) {
  const { isAdmin, isManager, loading } = useAuth()
  if (loading) return null
  return (isAdmin || isManager) ? children : <Navigate to="/pos" replace />
}

function W({ children }) {
  return (
    <PrivateRoute>
      <BranchRoute>
        <Layout>{children}</Layout>
      </BranchRoute>
    </PrivateRoute>
  )
}

function A({ children }) {
  return (
    <PrivateRoute>
      <BranchRoute>
        <AdminRoute>
          <Layout>{children}</Layout>
        </AdminRoute>
      </BranchRoute>
    </PrivateRoute>
  )
}

// Wrapper para rutas admin + manager
function M({ children }) {
  return (
    <PrivateRoute>
      <BranchRoute>
        <ManagerRoute>
          <Layout>{children}</Layout>
        </ManagerRoute>
      </BranchRoute>
    </PrivateRoute>
  )
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login"         element={<Login />} />
      <Route path="/asistencia"    element={<AttendanceClock />} />
      <Route path="/cocina"        element={<KitchenDisplay />} />
      <Route path="/factura"       element={<Autofactura />} />
      <Route path="/select-branch" element={<PrivateRoute><BranchSelector /></PrivateRoute>} />

      {/* Cajero + Admin */}
      <Route path="/pos"              element={<W><POS /></W>} />
      <Route path="/pos/cuentas"      element={<W><Cuentas /></W>} />
      <Route path="/pos/cuenta/:id"   element={<W><CuentaDetalle /></W>} />
      <Route path="/pos/requisicion"  element={<W><Requisition /></W>} />
      <Route path="/pos/reloj"        element={<PrivateRoute><BranchRoute><RelojChecador /></BranchRoute></PrivateRoute>} />

      {/* Solo Admin */}
      <Route path="/admin"                   element={<A><Dashboard /></A>} />
      <Route path="/admin/ventas"            element={<W><SalesHistory /></W>} />
      <Route path="/admin/productos"         element={<A><Products /></A>} />
      <Route path="/admin/modificadores"     element={<A><Modifiers /></A>} />
      <Route path="/admin/recetas"           element={<A><Recipes /></A>} />
      <Route path="/admin/inventario"        element={<M><Inventory /></M>} />
      <Route path="/admin/estadisticas"      element={<A><Statistics /></A>} />
      <Route path="/admin/requisiciones"     element={<M><AdminRequisitions /></M>} />
      <Route path="/admin/cortes"            element={<A><AdminCorteCaja /></A>} />
      <Route path="/admin/cuentas"            element={<A><AdminCuentas /></A>} />
      <Route path="/admin/empleados"         element={<A><AdminEmployees /></A>} />
      <Route path="/admin/asistencia"        element={<A><AdminAttendance /></A>} />
      <Route path="/admin/asistencia-pt"     element={<M><AsistenciaPT /></M>} />
      <Route path="/admin/reportes"          element={<M><Reports /></M>} />
      <Route path="/admin/eliminados"        element={<M><DeletionLog /></M>} />
      <Route path="/admin/historicos"        element={<A><HistoricalSales /></A>} />

      <Route path="/"  element={<Navigate to="/pos" replace />} />
      <Route path="*"  element={<Navigate to="/pos" replace />} />
    </Routes>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  )
}

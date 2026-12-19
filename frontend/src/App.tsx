import { useEffect } from 'react'
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { BarChart3, PlayCircle, Ruler, Settings2 } from 'lucide-react'
import { Logo } from './components/ui'
import { useData } from './store'
import SetupPage from './pages/SetupPage'
import CalibrationPage from './pages/CalibrationPage'
import ExplorePage from './pages/ExplorePage'
import DataPage from './pages/DataPage'

const NAV = [
  { to: '/setup', label: 'Setup', icon: Settings2 },
  { to: '/explore', label: 'Explore', icon: PlayCircle },
  { to: '/data', label: 'Data lab', icon: BarChart3 },
  { to: '/calibration', label: 'Calibration', icon: Ruler },
]

function Header() {
  const { videos, batches } = useData()
  const doneBatches = batches.filter((b) => b.status === 'done').length
  return (
    <header className="app-header">
      <div className="header-inner">
        <NavLink to="/" className="brand">
          <Logo size={40} />
          <span className="brand-text">
            <span className="brand-name">ArcWatcher</span>
            <span className="brand-tag">ballistics from video</span>
          </span>
        </NavLink>
        <nav className="main-nav" aria-label="Main navigation">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
              <Icon size={16} strokeWidth={2.1} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="header-meta" title="Local workspace — nothing is uploaded to a cloud service">
          <span className="meta-dot" />
          <span>
            {videos.length} video{videos.length === 1 ? '' : 's'} · {doneBatches} batch{doneBatches === 1 ? '' : 'es'}
          </span>
        </div>
      </div>
    </header>
  )
}

function HomeRedirect() {
  const { loading, batches } = useData()
  if (loading) {
    return (
      <div className="app-loading">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-block" />
      </div>
    )
  }
  const hasResults = batches.some((b) => b.status === 'done')
  return <Navigate to={hasResults ? '/explore' : '/setup'} replace />
}

export default function App() {
  const location = useLocation()
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
  }, [location.pathname])
  return (
    <div className="app-shell">
      <Header />
      <main className="app-main">
        <Routes>
          <Route path="/" element={<HomeRedirect />} />
          <Route path="/setup" element={<SetupPage />} />
          <Route path="/explore" element={<ExplorePage />} />
          <Route path="/data" element={<DataPage />} />
          <Route path="/calibration" element={<CalibrationPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  )
}

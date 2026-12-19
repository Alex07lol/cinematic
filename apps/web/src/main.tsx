import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, ArrowRight, Check, ChevronDown, Clapperboard, Clock3, Film, Home, Info, ListPlus, LogOut, Menu, MonitorPlay, Pause, Play, Search, Settings, ShieldCheck, SkipBack, SkipForward, Tv, Upload, Volume2, VolumeX, X } from 'lucide-react'
import Hls from 'hls.js'
import Showcase from './Showcase'
import './style.css'

type JfUser = { Id: string; Name: string; Policy?: { IsAdministrator?: boolean } }
type JfStream = { Type: string; Index?: number; Codec?: string; Language?: string; DisplayTitle?: string; IsDefault?: boolean; IsExternal?: boolean; IsForced?: boolean; Width?: number; Height?: number }
type JfItem = { Id: string; Name: string; Type: string; SeriesId?: string; Overview?: string; ProductionYear?: number; RunTimeTicks?: number; CommunityRating?: number; OfficialRating?: string; Genres?: string[]; ImageTags?: Record<string, string>; BackdropImageTags?: string[]; UserData?: { Played?: boolean; PlaybackPositionTicks?: number; IsFavorite?: boolean; PlayedPercentage?: number }; MediaSources?: Array<{ Id: string; Name: string; Path?: string; SupportsDirectPlay?: boolean; TranscodingUrl?: string; MediaStreams?: JfStream[] }> }
type Auth = { token: string; user: JfUser; server: string }
const authKey = 'cinematic.auth.v1'
const readAuth = (): Auth | null => { try { return JSON.parse(localStorage.getItem(authKey) || 'null') } catch { return null } }
const ticksToSeconds = (ticks = 0) => Math.floor(ticks / 10_000_000)
const clock = (s: number) => `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s) % 60).padStart(2, '0')}`

function App() {
  const [auth, setAuth] = useState<Auth | null>(readAuth)
  const [page, setPage] = useState('Home')
  const [items, setItems] = useState<JfItem[]>([])
  const [resume, setResume] = useState<JfItem[]>([])
  const [latest, setLatest] = useState<JfItem[]>([])
  const [favorites, setFavorites] = useState<JfItem[]>([])
  const [feature, setFeature] = useState<JfItem | null>(null)
  const [selected, setSelected] = useState<JfItem | null>(null)
  const [playing, setPlaying] = useState<JfItem | null>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<JfItem[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [localUploadAllowed, setLocalUploadAllowed] = useState(false)
  const [serverInput, setServerInput] = useState(readAuth()?.server || `${location.origin}/jellyfin`)
  const [menuOpen, setMenuOpen] = useState(false)
  const tvMode = useMemo(() => location.pathname === '/tv' || localStorage.getItem('cinematic.tv') === 'true', [])
  const isAdmin = !!auth?.user.Policy?.IsAdministrator
  const canUpload = isAdmin && localUploadAllowed && !!auth && auth.server === `${location.origin}/jellyfin`

  useEffect(() => { void fetch('/api/access').then(r => r.ok ? r.json() : null).then(x => setLocalUploadAllowed(!!x?.localUploadAllowed)).catch(() => setLocalUploadAllowed(false)) }, [])

  useEffect(() => {
    if (!tvMode) return
    const moveFocus = (event: KeyboardEvent) => {
      const delta = ({ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, number[]>)[event.key]
      if (!delta || ['INPUT', 'SELECT', 'TEXTAREA', 'VIDEO'].includes((document.activeElement as HTMLElement | null)?.tagName || '')) return
      const nodes = [...document.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled)')].filter(node => node.offsetWidth && node.offsetHeight)
      const current = document.activeElement as HTMLElement | null
      if (!current || !nodes.includes(current)) { nodes[0]?.focus(); event.preventDefault(); return }
      const from = current.getBoundingClientRect(); const cx = from.left + from.width / 2; const cy = from.top + from.height / 2
      let best: HTMLElement | null = null; let bestScore = Infinity
      for (const node of nodes) {
        if (node === current) continue
        const rect = node.getBoundingClientRect(); const x = rect.left + rect.width / 2 - cx; const y = rect.top + rect.height / 2 - cy
        const primary = x * delta[0] + y * delta[1]; if (primary <= 3) continue
        const cross = Math.abs(x * delta[1] - y * delta[0]); const score = primary + cross * 2.2
        if (score < bestScore) { best = node; bestScore = score }
      }
      if (best) { best.focus(); event.preventDefault() }
    }
    window.addEventListener('keydown', moveFocus); return () => window.removeEventListener('keydown', moveFocus)
  }, [tvMode])

  const api = useCallback(async (path: string, init: RequestInit = {}) => {
    if (!auth) throw new Error('Sign in to your Jellyfin server first.')
    const headers = new Headers(init.headers)
    headers.set('Authorization', `MediaBrowser Client="Cinematic", Device="${navigator.userAgent.slice(0, 80)}", DeviceId="cinematic-web", Version="0.1.0", Token="${auth.token}"`)
    if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
    const response = await fetch(`${auth.server.replace(/\/$/, '')}${path}`, { ...init, headers })
    if (response.status === 401) { localStorage.removeItem(authKey); setAuth(null); throw new Error('Your session expired. Please sign in again.') }
    if (!response.ok) throw new Error(`Jellyfin returned ${response.status} for ${path.split('?')[0]}`)
    return response.status === 204 ? null : response.json()
  }, [auth])

  const refresh = useCallback(async () => {
    if (!auth) return
    setBusy(true); setError('')
    try {
      const userId = auth.user.Id
      const [resumeData, recent, library, favoriteData] = await Promise.all([
        api(`/Users/${userId}/Items/Resume?Limit=16&Recursive=true&Fields=Overview,Genres,MediaSources,ProductionYear,RunTimeTicks,CommunityRating,OfficialRating&ImageTypeLimit=1`),
        api(`/Users/${userId}/Items/Latest?Limit=18&Fields=Overview,Genres,MediaSources,ProductionYear,RunTimeTicks,CommunityRating,OfficialRating&ImageTypeLimit=1`),
        api(`/Users/${userId}/Items?Recursive=true&IncludeItemTypes=Movie,Series&Limit=100&SortBy=DateCreated&SortOrder=Descending&Fields=Overview,Genres,MediaSources,ProductionYear,RunTimeTicks,CommunityRating,OfficialRating&ImageTypeLimit=1`),
        api(`/Users/${userId}/Items?Recursive=true&IsFavorite=true&Limit=200&IncludeItemTypes=Movie,Series&Fields=Overview,Genres,ProductionYear,RunTimeTicks&ImageTypeLimit=1`),
      ])
      const catalog = library.Items || []
      const recentItems = recent?.length ? recent : catalog
      setResume(resumeData.Items || []); setLatest(recentItems); setItems(catalog); setFavorites(favoriteData.Items || [])
      const candidates = recentItems.filter((x: JfItem) => x.BackdropImageTags?.length || x.ImageTags?.Primary)
      setFeature(candidates[Math.floor(Math.random() * Math.min(candidates.length, 8))] || recentItems[0] || null)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to reach Jellyfin.') }
    finally { setBusy(false) }
  }, [api, auth])
  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    if (!auth || !query.trim()) { setResults([]); return }
    const controller = new AbortController(); const timer = setTimeout(async () => {
      try { const data = await api(`/Users/${auth.user.Id}/Items?SearchTerm=${encodeURIComponent(query.trim())}&Recursive=true&Limit=40&IncludeItemTypes=Movie,Series,Episode,Person&Fields=Overview,Genres,ProductionYear,RunTimeTicks`); if (!controller.signal.aborted) setResults(data.Items || []) }
      catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Search failed.') }
    }, 260)
    return () => { clearTimeout(timer); controller.abort() }
  }, [query, auth, api])

  const acceptAuth = (server: string, data: { AccessToken: string; User: JfUser }) => {
    const session = { token: data.AccessToken, user: data.User, server }
    localStorage.setItem(authKey, JSON.stringify(session)); setAuth(session); setServerInput(server); setPage('Home'); setSettingsOpen(false)
  }
  const image = (item: JfItem, type: 'Primary' | 'Backdrop' = 'Primary', width = 480) => {
    const tag = type === 'Backdrop' ? item.BackdropImageTags?.[0] : item.ImageTags?.Primary
    if (!tag || !auth) return ''
    return `${auth.server.replace(/\/$/, '')}/Items/${item.Id}/Images/${type}/0?tag=${encodeURIComponent(tag)}&maxWidth=${width}&quality=82&cinematic_token=${encodeURIComponent(auth.token)}`
  }
  const setWatched = async (item: JfItem) => { try { await api(`/Users/${auth!.user.Id}/PlayedItems/${item.Id}`, { method: item.UserData?.Played ? 'DELETE' : 'POST' }); await refresh(); setSelected({ ...item, UserData: { ...item.UserData, Played: !item.UserData?.Played } }) } catch (e) { setError(String(e)) } }
  const toggleFavorite = async (item: JfItem) => { try { await api(`/Users/${auth!.user.Id}/FavoriteItems/${item.Id}`, { method: item.UserData?.IsFavorite ? 'DELETE' : 'POST' }); await refresh(); setSelected({ ...item, UserData: { ...item.UserData, IsFavorite: !item.UserData?.IsFavorite } }) } catch (e) { setError(String(e)) } }

  const nav = [{ label: 'Home', icon: Home }, { label: 'Movies', icon: Film }, { label: 'TV Shows', icon: Tv }, { label: 'Search', icon: Search }, { label: 'My List', icon: ListPlus }]
  if (!auth) return <Login initialServer={serverInput} onAuthenticated={acceptAuth} />

  return <div className={`app ${tvMode ? 'tv-mode' : ''}`}>
    <header className="topbar">
      <button className="brand" onClick={() => { setPage('Home'); setSelected(null) }} aria-label="Cinematic home"><span className="brand-mark"><Clapperboard size={19} /></span><span>CINEMATIC</span></button>
      <nav className={`nav ${menuOpen ? 'nav-open' : ''}`} aria-label="Main navigation">{nav.map(({ label, icon: Icon }) => <button key={label} className={`nav-link ${page === label ? 'active' : ''}`} onClick={() => { setPage(label); setSelected(null); if (label === 'Search') document.querySelector<HTMLInputElement>('.search-box input')?.focus(); setMenuOpen(false) }}><Icon size={17} />{label}</button>)}</nav>
      <div className="header-actions">{canUpload && <button className="upload-button" onClick={() => setUploadOpen(true)}><Upload size={16} /> Upload</button>}<button className="icon-button mobile-menu" onClick={() => setMenuOpen(!menuOpen)} aria-label="Open menu"><Menu size={20} /></button><button className="avatar" title={auth.user.Name} onClick={() => setSettingsOpen(true)}>{auth.user.Name.slice(0, 1).toUpperCase()}</button></div>
    </header>
    {error && <button className="notice" onClick={() => setError('')}>{error}<X size={15} /></button>}
    {selected ? <Details item={selected} all={items} image={image} api={api} onBack={() => setSelected(null)} onPlay={() => setPlaying(selected)} onToggleFavorite={() => void toggleFavorite(selected)} onWatched={() => void setWatched(selected)} onOpen={setSelected} /> : <>
      {page === 'Home' && <>
        {feature && <section className="hero" style={image(feature, 'Backdrop', 1800) ? { backgroundImage: `linear-gradient(90deg, #080a0d 1%, rgba(8,10,13,.88) 24%, rgba(8,10,13,.23) 72%, rgba(8,10,13,.1)), linear-gradient(0deg,#080a0d 0%,transparent 40%), url("${image(feature, 'Backdrop', 1800)}")` } : undefined}>
          <div className="hero-content"><p className="eyebrow"><span className="live-dot" /> IN YOUR LIBRARY</p><h1>{feature.Name}</h1><div className="meta"><span>{feature.ProductionYear || '—'}</span>{feature.OfficialRating && <span className="rating">{feature.OfficialRating}</span>}<span>{feature.RunTimeTicks ? `${Math.round(ticksToSeconds(feature.RunTimeTicks) / 60)} min` : feature.Type === 'Series' ? 'Series' : ''}</span>{feature.CommunityRating && <span className="score">★ {feature.CommunityRating.toFixed(1)}</span>}</div><p className="hero-copy">{feature.Overview || 'A story from your personal collection.'}</p><div className="hero-buttons"><button className="primary-button" onClick={() => setPlaying(feature)}><Play size={17} fill="currentColor" />{feature.UserData?.PlaybackPositionTicks ? 'Resume' : 'Play now'}</button><button className="secondary-button" onClick={() => setSelected(feature)}><Info size={17} />More info</button></div></div>
          <div className="hero-index"><span>FEATURED FROM YOUR LIBRARY</span><i /><i /><i /></div>
        </section>}
        {!feature && <section className="empty-hero"><div className="empty-orbit"><Film size={30} /></div><p className="eyebrow">YOUR PRIVATE CINEMA</p><h1>Stories, on your terms.</h1><p>{auth ? 'Add a movie to your Jellyfin library to start watching.' : 'Connect a Jellyfin server to start exploring your own library.'}</p>{!auth && <button className="primary-button" onClick={() => setSettingsOpen(true)}><Settings size={17} />Connect server</button>}</section>}
        <main className="home-content">
          {resume.length > 0 && <Row title="Pick up where you left off" items={resume} image={image} onOpen={setSelected} onPlay={setPlaying} progress />}
          {latest.length > 0 && <Row title="Fresh from your library" items={latest} image={image} onOpen={setSelected} onPlay={setPlaying} />}
          {favorites.length > 0 && <Row title="Your list" items={favorites} image={image} onOpen={setSelected} onPlay={setPlaying} />}
          {busy && <div className="loading-line"><span />Finding your library…</div>}
          {!busy && !latest.length && !resume.length && <div className="library-hint"><span className="hint-icon"><MonitorPlay size={20} /></span><div><b>Your library is connected.</b><p>Drop movies into your Jellyfin library and refresh its scan to see them here.</p></div><button onClick={() => void api('/Library/Refresh', { method: 'POST' }).then(refresh)}>Refresh library <ArrowRight size={15} /></button></div>}
        </main>
      </>}
      {page === 'Movies' && <Catalog title="Movies" subtitle="The full collection, ready when you are." items={items.filter(x => x.Type === 'Movie')} image={image} onOpen={setSelected} />}
      {page === 'TV Shows' && <Catalog title="TV Shows" subtitle="Find your next world to get lost in." items={items.filter(x => x.Type === 'Series')} image={image} onOpen={setSelected} />}
      {page === 'My List' && <Catalog title="My List" subtitle="Saved for another night." items={favorites} image={image} onOpen={setSelected} />}
      {page === 'Search' && <section className="search-page"><p className="eyebrow">FIND SOMETHING TO WATCH</p><h1>Search your library</h1><div className="search-box"><Search size={21} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Titles, people, genres…" autoComplete="off" /><kbd>ESC</kbd></div>{query && <div className="search-results"><p className="result-count">{results.length} {results.length === 1 ? 'result' : 'results'}</p>{results.map(item => <button className="search-result" key={item.Id} onClick={() => item.Type === 'Person' ? setQuery(item.Name) : setSelected(item)}><img src={image(item)} /><span><b>{item.Name}</b><small>{item.ProductionYear || item.Type} · {item.Type}</small></span><ArrowRight size={17} /></button>)}</div>}</section>}
    </>}
    <footer className="footer"><span>Made for your movie nights.</span><span>Powered by Jellyfin <span className="footer-dot">·</span> Private by design</span></footer>
    {settingsOpen && <SettingsModal auth={auth} initialServer={serverInput} onClose={() => setSettingsOpen(false)} onAuthenticated={acceptAuth} onLogout={() => { localStorage.removeItem(authKey); setAuth(null); setSettingsOpen(false) }} onToggleTv={() => { const value = !tvMode; localStorage.setItem('cinematic.tv', String(value)); location.assign(value ? '/tv' : '/') }} />}
    {uploadOpen && <UploadModal auth={auth} onClose={() => setUploadOpen(false)} onComplete={() => { void refresh() }} />}
    {playing && <Player item={playing} auth={auth} api={api} onClose={() => setPlaying(null)} onEnded={() => { setPlaying(null); void refresh() }} />}
  </div>
}

function QuickConnectPanel({ initialServer, compact = false, onAuthenticated }: { initialServer: string; compact?: boolean; onAuthenticated: (server: string, data: { AccessToken: string; User: JfUser }) => void }) {
  const [server, setServer] = useState(initialServer)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => request.current?.abort(), [])

  const cancel = () => {
    request.current?.abort(); request.current = null
    setBusy(false); setPending(false); setCode('')
  }

  const start = async (event: React.FormEvent) => {
    event.preventDefault()
    cancel(); setError('')
    const normalized = server.trim().replace(/\/$/, '')
    if (!normalized) { setError('Enter your Jellyfin server address.'); return }
    const controller = new AbortController(); request.current = controller; setBusy(true)
    const headers = { Authorization: 'MediaBrowser Client="Cinematic", Device="Cinematic Web", DeviceId="cinematic-web", Version="0.1.0"' }
    try {
      const enabledResponse = await fetch(`${normalized}/QuickConnect/Enabled`, { headers, signal: controller.signal })
      if (!enabledResponse.ok) throw new Error(enabledResponse.status === 401 ? 'Enable Quick Connect in the Jellyfin dashboard, then try again.' : `Could not connect to Jellyfin (${enabledResponse.status}).`)
      if (!(await enabledResponse.json())) throw new Error('Enable Quick Connect in the Jellyfin dashboard, then try again.')

      const initOptions: RequestInit = { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}', signal: controller.signal }
      let initResponse = await fetch(`${normalized}/QuickConnect/Initiate`, initOptions)
      // Older Jellyfin releases exposed the initiation endpoint as GET only.
      if (initResponse.status === 404 || initResponse.status === 405) initResponse = await fetch(`${normalized}/QuickConnect/Initiate`, { headers, signal: controller.signal })
      if (!initResponse.ok) throw new Error(`Could not create a Quick Connect code (${initResponse.status}).`)
      const challenge = await initResponse.json() as { Code?: string; Secret?: string; Authenticated?: boolean }
      if (!challenge.Code || !challenge.Secret) throw new Error('Jellyfin returned an incomplete Quick Connect code.')
      setCode(challenge.Code); setPending(true)

      const expiresAt = Date.now() + 10 * 60 * 1000
      while (Date.now() < expiresAt && !controller.signal.aborted) {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => { window.clearTimeout(timer); reject(new DOMException('Cancelled', 'AbortError')) }
          const timer = window.setTimeout(() => { controller.signal.removeEventListener('abort', onAbort); resolve() }, 5000)
          controller.signal.addEventListener('abort', onAbort, { once: true })
        })
        const stateResponse = await fetch(`${normalized}/QuickConnect/Connect?secret=${encodeURIComponent(challenge.Secret)}`, { headers, signal: controller.signal, cache: 'no-store' })
        if (!stateResponse.ok) throw new Error(`Quick Connect status check failed (${stateResponse.status}).`)
        const state = await stateResponse.json() as { Authenticated?: boolean }
        if (!state.Authenticated) continue

        const authResponse = await fetch(`${normalized}/Users/AuthenticateWithQuickConnect`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ Secret: challenge.Secret }), signal: controller.signal })
        if (!authResponse.ok) throw new Error(`Jellyfin could not complete sign-in (${authResponse.status}).`)
        onAuthenticated(normalized, await authResponse.json())
        request.current = null; setPending(false); return
      }
      if (!controller.signal.aborted) throw new Error('This Quick Connect code expired. Generate a new code and try again.')
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : 'Could not connect to Jellyfin.')
    } finally {
      if (request.current === controller) {
        request.current = null
        setBusy(false); setPending(false)
      }
    }
  }

  return <form className={`login-form quick-connect-form ${compact ? 'quick-connect-compact' : ''}`} onSubmit={start}>
    {!compact && <><p className="eyebrow">WELCOME BACK</p><h2>Connect with Jellyfin</h2><p className="form-sub">Approve a one-time code on a device already signed in to Jellyfin.</p></>}
    <label>Jellyfin server<input value={server} onChange={e => setServer(e.target.value)} placeholder="http://192.168.1.20:8096" required disabled={busy} /></label>
    {code && <div className="quick-connect-code" aria-live="polite"><span>Enter this code in an already signed-in Jellyfin app</span><strong aria-label={`Quick Connect code ${code}`}>{code}</strong><small>{pending ? 'Waiting for approval…' : ''}</small></div>}
    {error && <div className="form-error">{error}</div>}
    <div className="quick-connect-actions"><button className="primary-button login-button" disabled={busy}>{pending ? 'Waiting for approval…' : busy ? 'Connecting…' : code ? 'Generate a new code' : 'Get Quick Connect code'}<ArrowRight size={16} /></button>{pending && <button type="button" className="secondary-button" onClick={cancel}>Cancel</button>}</div>
    {!compact && <p className="login-help"><ShieldCheck size={14} /> Approve the code on a device already signed in to Jellyfin.</p>}
  </form>
}

function Login({ initialServer, onAuthenticated }: { initialServer: string; onAuthenticated: (server: string, data: { AccessToken: string; User: JfUser }) => void }) {
  return <main className="login-shell"><div className="login-art"><div className="art-grain" /><div className="login-copy"><span className="brand-mark"><Clapperboard size={19} /></span><p className="eyebrow">A QUIETER KIND OF STREAMING</p><h1>Your stories.<br /><em>Your space.</em></h1><p>Your own collection, beautifully brought together. Approve a one-time code with Jellyfin to begin.</p><div className="login-note"><ShieldCheck size={16} /> Your account stays on your server.</div></div><div className="art-caption">A PERSONAL CINEMA, ANYWHERE</div></div><section className="login-form-wrap"><QuickConnectPanel initialServer={initialServer} onAuthenticated={onAuthenticated} /><span className="login-version">CINEMATIC <i /> PERSONAL MEDIA, REIMAGINED</span></section></main>
}

function Row({ title, items, image, onOpen, onPlay, progress = false }: { title: string; items: JfItem[]; image: (i: JfItem) => string; onOpen: (i: JfItem) => void; onPlay: (i: JfItem) => void; progress?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  return <section className="content-row"><div className="row-heading"><div><h2>{title}</h2><span>{items.length} {items.length === 1 ? 'title' : 'titles'}</span></div><div className="row-controls"><button onClick={() => ref.current?.scrollBy({ left: -680, behavior: 'smooth' })} aria-label="Scroll left"><ArrowLeft size={17} /></button><button onClick={() => ref.current?.scrollBy({ left: 680, behavior: 'smooth' })} aria-label="Scroll right"><ArrowRight size={17} /></button></div></div><div className="card-track" ref={ref}>{items.map(item => <button className="poster-card" key={item.Id} onClick={() => onOpen(item)} onDoubleClick={() => onPlay(item)}><span className="poster-wrap">{image(item) ? <img loading="lazy" src={image(item)} alt="" /> : <span className="poster-fallback"><Film size={24} /></span>}<span className="card-play"><Play fill="currentColor" size={18} /></span>{progress && <span className="progress-track"><i style={{ width: `${Math.min(100, item.UserData?.PlayedPercentage || 0)}%` }} /></span>}</span><b>{item.Name}</b><small>{item.ProductionYear || item.Type}{item.UserData?.Played ? ' · Watched' : ''}</small></button>)}</div></section>
}

function Catalog({ title, subtitle, items, image, onOpen }: { title: string; subtitle: string; items: JfItem[]; image: (i: JfItem) => string; onOpen: (i: JfItem) => void }) {
  const [sort, setSort] = useState('Recently added')
  const sorted = [...items].sort((a, b) => sort === 'A–Z' ? a.Name.localeCompare(b.Name) : sort === 'Year' ? (b.ProductionYear || 0) - (a.ProductionYear || 0) : 0)
  return <main className="catalog-page"><div className="catalog-top"><div><p className="eyebrow">YOUR COLLECTION</p><h1>{title}</h1><p>{subtitle}</p></div><label className="sort-select"><span>Sort by</span><select value={sort} onChange={e => setSort(e.target.value)}><option>Recently added</option><option>A–Z</option><option>Year</option></select><ChevronDown size={15} /></label></div>{items.length ? <div className="catalog-grid">{sorted.map(item => <button className="poster-card" key={item.Id} onClick={() => onOpen(item)}><span className="poster-wrap">{image(item) ? <img loading="lazy" src={image(item)} alt="" /> : <span className="poster-fallback"><Film size={24} /></span>}<span className="card-play"><Play fill="currentColor" size={18} /></span></span><b>{item.Name}</b><small>{item.ProductionYear || item.Type}</small></button>)}</div> : <div className="empty-catalog"><Film size={25} /><b>No titles here yet</b><span>Once Jellyfin scans this library, your collection will appear here.</span></div>}</main>
}

function Details({ item, all, image, api, onBack, onPlay, onToggleFavorite, onWatched, onOpen }: { item: JfItem; all: JfItem[]; image: (i: JfItem, type?: 'Primary' | 'Backdrop', width?: number) => string; api: (path: string, init?: RequestInit) => Promise<any>; onBack: () => void; onPlay: () => void; onToggleFavorite: () => void; onWatched: () => void; onOpen: (i: JfItem) => void }) {
  const [children, setChildren] = useState<JfItem[]>([])
  useEffect(() => { if (item.Type === 'Series') void api(`/Shows/${item.Id}/Seasons?UserId=${readAuth()?.user.Id}`).then(r => setChildren(r.Items || [])); else if (item.Type === 'Season') void api(`/Shows/${item.SeriesId}/Episodes?SeasonId=${item.Id}&UserId=${readAuth()?.user.Id}`).then(r => setChildren(r.Items || [])); else setChildren([]) }, [item, api])
  const related = all.filter(x => x.Id !== item.Id && (x.Genres || []).some(g => (item.Genres || []).includes(g))).slice(0, 8)
  return <main className="detail-page"><div className="detail-backdrop" style={image(item, 'Backdrop', 1800) ? { backgroundImage: `linear-gradient(90deg,#080a0d 0%,rgba(8,10,13,.82) 36%,rgba(8,10,13,.2) 100%),linear-gradient(0deg,#080a0d 0%,transparent 60%),url("${image(item, 'Backdrop', 1800)}")` } : undefined} /><button className="back-button" onClick={onBack}><ArrowLeft size={17} /> Back</button><section className="detail-main"><div className="detail-poster">{image(item) ? <img src={image(item)} alt={`${item.Name} poster`} /> : <Film size={32} />}</div><div className="detail-info"><p className="eyebrow">{item.Type === 'Series' ? 'SERIES' : 'FEATURE PRESENTATION'}</p><h1>{item.Name}</h1><div className="meta">{item.ProductionYear && <span>{item.ProductionYear}</span>}{item.OfficialRating && <span className="rating">{item.OfficialRating}</span>}{item.RunTimeTicks && <span>{Math.round(ticksToSeconds(item.RunTimeTicks) / 60)} min</span>}{item.CommunityRating && <span className="score">★ {item.CommunityRating.toFixed(1)}</span>}</div><div className="genre-list">{item.Genres?.slice(0, 4).map(x => <span key={x}>{x}</span>)}</div><p className="detail-overview">{item.Overview || 'No synopsis is available for this title.'}</p><div className="hero-buttons"><button className="primary-button" onClick={onPlay}><Play size={17} fill="currentColor" />{item.UserData?.PlaybackPositionTicks ? 'Resume' : 'Play'}</button><button className="round-action" onClick={onToggleFavorite} title={item.UserData?.IsFavorite ? 'Remove from My List' : 'Add to My List'}>{item.UserData?.IsFavorite ? <Check size={18} /> : <ListPlus size={18} />}</button><button className="round-action" onClick={onWatched} title={item.UserData?.Played ? 'Mark unwatched' : 'Mark watched'}><Check size={18} /></button></div><div className="detail-tech"><span><Clock3 size={14} /> {item.MediaSources?.[0]?.MediaStreams?.find(x => x.Type === 'Video')?.DisplayTitle || 'Jellyfin playback'}</span><span><ShieldCheck size={14} /> Your server, your rules</span></div></div></section>
    {children.length > 0 && <section className="episode-list"><h2>{item.Type === 'Series' ? 'Seasons' : 'Episodes'}</h2>{children.map(child => <button key={child.Id} onClick={() => onOpen(child)}><span className="episode-thumb">{image(child) ? <img src={image(child)} alt="" /> : <Tv size={17} />}</span><span><b>{child.Name}</b><small>{child.Overview || child.Type}</small></span><ArrowRight size={17} /></button>)}</section>}
    {related.length > 0 && <div className="detail-related"><Row title="More like this" items={related} image={image} onOpen={onOpen} onPlay={onPlay} /></div>}
  </main>
}

function Player({ item, auth, api, onClose, onEnded }: { item: JfItem; auth: Auth; api: (path: string, init?: RequestInit) => Promise<any>; onClose: () => void; onEnded: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null); const hlsRef = useRef<Hls | null>(null); const positionRef = useRef(ticksToSeconds(item.UserData?.PlaybackPositionTicks)); const timelineOffsetRef = useRef(0)
  const [playing, setIsPlaying] = useState(false); const [controls, setControls] = useState(true); const [volume, setVolume] = useState(1); const [error, setError] = useState('')
  const [position, setPosition] = useState(positionRef.current); const [duration, setDuration] = useState(ticksToSeconds(item.RunTimeTicks)); const [tracks, setTracks] = useState<JfStream[]>([])
  const [quality, setQuality] = useState('auto'); const [subtitleIndex, setSubtitleIndex] = useState<number | null>(null); const [audioIndex, setAudioIndex] = useState<number | null>(null)
  const [subtitleOpen, setSubtitleOpen] = useState(false); const [subtitleLanguage, setSubtitleLanguage] = useState('eng'); const [subtitleResults, setSubtitleResults] = useState<any[]>([])
  const [subtitleBusy, setSubtitleBusy] = useState(false); const [subtitleMessage, setSubtitleMessage] = useState(''); const [streamRevision, setStreamRevision] = useState(0)
  const seek = (seconds: number) => { const next = Math.max(0, Math.min(duration || Infinity, seconds)); if (videoRef.current) videoRef.current.currentTime = Math.max(0, next - timelineOffsetRef.current); positionRef.current = next; setPosition(next) }
  const qualityRates: Record<string, number> = { auto: 120_000_000, original: 120_000_000, '2160p': 40_000_000, '1080p': 12_000_000, '720p': 5_000_000, '480p': 2_000_000 }
  useEffect(() => {
    let alive = true; let progressTimer: number | undefined; let playSessionId: string | undefined; let restorePosition: (() => void) | undefined
    const start = async () => {
      try {
        const startPosition = positionRef.current
        const startTicks = Math.round(startPosition * 10_000_000)
        const info = await api(`/Items/${item.Id}/PlaybackInfo?UserId=${auth.user.Id}&StartTimeTicks=${startTicks}`, { method: 'POST', body: JSON.stringify({ UserId: auth.user.Id, StartTimeTicks: startTicks, IsPlayback: true, AutoOpenLiveStream: true, EnableDirectPlay: (quality === 'auto' || quality === 'original') && subtitleIndex === null && audioIndex === null, EnableDirectStream: true, EnableTranscoding: true, MaxStreamingBitrate: qualityRates[quality] || qualityRates.auto, MediaSourceId: item.MediaSources?.[0]?.Id, SubtitleStreamIndex: subtitleIndex, AudioStreamIndex: audioIndex, DeviceProfile: { MaxStreamingBitrate: qualityRates[quality] || qualityRates.auto } }) })
        if (!alive) return
        playSessionId = info.PlaySessionId; const source = info.MediaSources?.[0]; setTracks(source?.MediaStreams || [])
        const playSession = info.PlaySessionId ? `&PlaySessionId=${encodeURIComponent(info.PlaySessionId)}` : ''
        const canDirect = (quality === 'auto' || quality === 'original') && subtitleIndex === null && audioIndex === null && source?.SupportsDirectPlay
        timelineOffsetRef.current = canDirect ? 0 : startPosition
        const serverBase = auth.server.replace(/\/$/, '')
        const route = canDirect ? `Videos/${item.Id}/stream?static=true&MediaSourceId=${encodeURIComponent(source?.Id || '')}&DeviceId=cinematic-web${playSession}` : `Videos/${item.Id}/master.m3u8?MediaSourceId=${encodeURIComponent(source?.Id || '')}&DeviceId=cinematic-web&MaxStreamingBitrate=${qualityRates[quality] || qualityRates.auto}${subtitleIndex !== null ? `&SubtitleStreamIndex=${subtitleIndex}` : ''}${audioIndex !== null ? `&AudioStreamIndex=${audioIndex}` : ''}${playSession}`
        const serverTranscode = source?.TranscodingUrl ? (source.TranscodingUrl.startsWith('http') ? source.TranscodingUrl : `${serverBase}${source.TranscodingUrl.startsWith('/') ? '' : '/'}${source.TranscodingUrl}`) : `${serverBase}/${route}`
        const playbackUrl = new URL(canDirect ? `${serverBase}/${route}` : serverTranscode, location.href)
        if (!canDirect && startTicks > 0) playbackUrl.searchParams.set('startTimeTicks', String(startTicks))
        playbackUrl.searchParams.set('cinematic_token', auth.token)
        const url = playbackUrl.toString()
        await api('/Sessions/Playing', { method: 'POST', body: JSON.stringify({ ItemId: item.Id, PlaySessionId: info.PlaySessionId, PositionTicks: startTicks, IsPaused: false, CanSeek: true }) })
        const video = videoRef.current!; video.volume = volume
        let positionRestored = false
        restorePosition = () => { if (!positionRestored && positionRef.current > 0 && Number.isFinite(video.duration) && video.readyState >= 1) { positionRestored = true; video.currentTime = Math.min(positionRef.current, Math.max(0, video.duration - 0.25)); video.removeEventListener('loadedmetadata', restorePosition!); video.removeEventListener('durationchange', restorePosition!); video.removeEventListener('canplay', restorePosition!) } }
        if (canDirect) { video.addEventListener('loadedmetadata', restorePosition); video.addEventListener('durationchange', restorePosition); video.addEventListener('canplay', restorePosition) }
        if (url.includes('.m3u8') && Hls.isSupported()) { const hls = new Hls({ enableWorker: true, autoStartLoad: false, maxBufferLength: 25, xhrSetup: xhr => xhr.setRequestHeader('Authorization', `MediaBrowser Client="Cinematic", Device="${navigator.userAgent.slice(0, 80)}", DeviceId="cinematic-web", Version="0.1.0", Token="${auth.token}"`) }); hlsRef.current = hls; hls.on(Hls.Events.MANIFEST_PARSED, () => { hls.startLoad(0); void video.play().catch(() => undefined) }); hls.loadSource(url); hls.attachMedia(video); hls.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal) setError('This stream could not be played. Try another quality or check the server’s playback settings.') }) }
        else { video.src = url; if (url.includes('.m3u8') && video.canPlayType('application/vnd.apple.mpegurl')) video.src = url }
        await video.play().catch(() => undefined)
        progressTimer = window.setInterval(() => { const v = videoRef.current; if (!v || !alive) return; const absolutePosition = v.currentTime + timelineOffsetRef.current; positionRef.current = absolutePosition; setPosition(absolutePosition); void api('/Sessions/Playing/Progress', { method: 'POST', body: JSON.stringify({ ItemId: item.Id, PlaySessionId: info.PlaySessionId, PositionTicks: Math.round(absolutePosition * 10_000_000), IsPaused: v.paused, CanSeek: true }) }).catch(() => undefined) }, 10_000)
      } catch (e) { if (alive) setError(e instanceof Error ? e.message : 'Unable to start playback.') }
    }
    void start()
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); if (e.key === ' ' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'SELECT') { e.preventDefault(); const v = videoRef.current; if (v) { if (v.paused) void v.play(); else v.pause() } }; if (e.key === 'ArrowRight') seek(positionRef.current + 15); if (e.key === 'ArrowLeft') seek(positionRef.current - 15) }
    window.addEventListener('keydown', key)
    return () => { alive = false; if (progressTimer) clearInterval(progressTimer); window.removeEventListener('keydown', key); hlsRef.current?.destroy(); const v = videoRef.current; if (v && restorePosition) { v.removeEventListener('loadedmetadata', restorePosition); v.removeEventListener('durationchange', restorePosition); v.removeEventListener('canplay', restorePosition) }; if (v) void api('/Sessions/Playing/Stopped', { method: 'POST', body: JSON.stringify({ ItemId: item.Id, PlaySessionId: playSessionId, PositionTicks: Math.round((v.currentTime + timelineOffsetRef.current || positionRef.current) * 10_000_000) }) }).catch(() => undefined) }
  }, [item.Id, auth.server, auth.token, quality, subtitleIndex, audioIndex, streamRevision])

  const searchSubtitles = async () => {
    const code = subtitleLanguage.trim().toLowerCase()
    if (!/^[a-z]{2,3}$/.test(code)) { setSubtitleMessage('Enter a 2 or 3 letter language code, such as en or spa.'); return }
    setSubtitleBusy(true); setSubtitleMessage('Searching Jellyfin subtitle providers…'); setSubtitleResults([])
    try {
      const found = await api(`/Items/${item.Id}/RemoteSearch/Subtitles/${encodeURIComponent(code)}`)
      const results = Array.isArray(found) ? found : found?.Items || []
      setSubtitleResults(results)
      setSubtitleMessage(results.length ? '' : 'No matches. Check that a subtitle provider is installed and configured in Jellyfin.')
    } catch (e) { setSubtitleMessage(e instanceof Error ? e.message : 'Subtitle search failed.') }
    finally { setSubtitleBusy(false) }
  }
  const downloadSubtitle = async (subtitle: any) => {
    setSubtitleBusy(true); setSubtitleMessage('Downloading subtitle…')
    try {
      await api(`/Items/${item.Id}/RemoteSearch/Subtitles/${encodeURIComponent(subtitle.Id)}`, { method: 'POST' })
      setSubtitleMessage('Subtitle downloaded. Reopening playback at this position…')
      setSubtitleOpen(false); setSubtitleResults([]); setSubtitleIndex(null)
      positionRef.current = videoRef.current ? videoRef.current.currentTime + timelineOffsetRef.current : positionRef.current
      setStreamRevision(value => value + 1)
    } catch (e) { setSubtitleMessage(e instanceof Error ? e.message : 'Subtitle download failed.') }
    finally { setSubtitleBusy(false) }
  }
  const subtitleStreams = tracks.filter(stream => stream.Type === 'Subtitle')
  const videoStream = tracks.find(stream => stream.Type === 'Video')
  const sourceQuality = videoStream?.Height ? `${videoStream.Height}p source` : videoStream?.Width ? `${videoStream.Width} px source` : 'Jellyfin stream'
  const qualityOptions = [2160, 1080, 720, 480].filter(height => !videoStream?.Height || height <= videoStream.Height)
  return <div className="player" onMouseMove={() => setControls(true)} onTouchStart={() => setControls(true)}>
    <video ref={videoRef} playsInline onPlay={() => setIsPlaying(true)} onPause={() => setIsPlaying(false)} onTimeUpdate={e => { const absolutePosition = e.currentTarget.currentTime + timelineOffsetRef.current; positionRef.current = absolutePosition; setPosition(absolutePosition) }} onLoadedMetadata={e => setDuration(e.currentTarget.duration || duration)} onEnded={onEnded} onClick={() => { const v = videoRef.current; if (v) { if (v.paused) void v.play(); else v.pause() }; setControls(value => !value) }} />
    {error && <div className="player-error"><p>{error}</p><button onClick={onClose}>Close player</button><button onClick={() => { setError(''); setQuality('auto') }}>Try Auto quality</button></div>}
    <div className={`player-ui ${controls ? 'visible' : ''}`}>
      <div className="player-top"><button className="round-action" onClick={onClose} aria-label="Close player"><X size={20} /></button><span className="player-title">{item.Name}</span>
        <span className="player-quality">{sourceQuality} · {quality === 'auto' ? 'Auto' : quality.toUpperCase()}</span>
        <label className="player-menu">Quality<select aria-label="Playback quality" value={quality} onChange={e => { positionRef.current = videoRef.current ? videoRef.current.currentTime + timelineOffsetRef.current : positionRef.current; setQuality(e.target.value) }}><option value="auto">Auto</option><option value="original">Original</option>{qualityOptions.map(height => <option key={height} value={`${height}p`}>{height >= 2160 ? '4K' : `${height}p`}</option>)}</select></label>
        <button className="player-menu-button" onClick={() => { setSubtitleOpen(true); setSubtitleMessage('') }}>Subtitles &amp; Audio</button>
      </div>
      <div className="player-controls"><input aria-label="Seek" className="seek" type="range" min={0} max={duration || 1} value={Math.min(position, duration || position)} onChange={e => seek(Number(e.target.value))} style={{ '--progress': `${duration ? position / duration * 100 : 0}%` } as React.CSSProperties} />
        <div className="control-row"><span>{clock(position)} <i>/</i> {clock(duration)}</span><div className="center-controls"><button onClick={() => seek(position - 15)} aria-label="Back 15 seconds" title="Back 15 seconds"><SkipBack /><small>15</small></button><button className="main-play" onClick={() => { const v = videoRef.current; if (v) { if (v.paused) void v.play(); else v.pause() } }} aria-label={playing ? 'Pause' : 'Play'}>{playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}</button><button onClick={() => seek(position + 15)} aria-label="Forward 15 seconds" title="Forward 15 seconds"><SkipForward /><small>15</small></button></div>
          <div className="right-controls"><button onClick={() => { const v = videoRef.current; if (v) v.muted = !v.muted }} aria-label="Mute">{volume ? <Volume2 /> : <VolumeX />}</button><input aria-label="Volume" type="range" min="0" max="1" step="0.05" value={volume} onChange={e => { const n = Number(e.target.value); setVolume(n); if (videoRef.current) videoRef.current.volume = n }} /><button className="fullscreen-button" onClick={() => { const v = videoRef.current; if (v?.requestFullscreen) void v.requestFullscreen() }} aria-label="Fullscreen">⛶</button></div>
        </div>
      </div>
    </div>
    {subtitleOpen && <div className="subtitle-panel-backdrop" onMouseDown={e => { if (e.currentTarget === e.target) setSubtitleOpen(false) }}><section className="subtitle-panel" role="dialog" aria-modal="true" aria-label="Subtitles and audio"><div className="subtitle-panel-head"><div><p className="eyebrow">PLAYBACK OPTIONS</p><h2>Subtitles &amp; Audio</h2></div><button className="round-action" onClick={() => setSubtitleOpen(false)} aria-label="Close"><X size={18} /></button></div>
      <label className="subtitle-language">Subtitle language<input list="subtitle-language-options" value={subtitleLanguage} onChange={e => setSubtitleLanguage(e.target.value)} placeholder="Language code, e.g. eng" /><datalist id="subtitle-language-options"><option value="eng">English</option><option value="spa">Spanish</option><option value="fra">French</option><option value="deu">German</option><option value="hin">Hindi</option><option value="jpn">Japanese</option><option value="ita">Italian</option><option value="por">Portuguese</option><option value="ara">Arabic</option><option value="kor">Korean</option></datalist></label>
      <button className="primary-button subtitle-search" disabled={subtitleBusy} onClick={() => void searchSubtitles()}>{subtitleBusy ? 'Please wait…' : 'Search online subtitles'}</button>
      {subtitleMessage && <p className="subtitle-message">{subtitleMessage}</p>}
      <div className="subtitle-results">{subtitleResults.map((result, index) => { const name = result.Name || result.DisplayTitle || result.Id; const qualityLabel = name.match(/(?:2160|1080|720|480)p|4k|blu-?ray|web-?dl|web-?rip|hdtv/i)?.[0]; return <button className="subtitle-result" key={`${result.Id}-${index}`} disabled={subtitleBusy} onClick={() => void downloadSubtitle(result)}><span><b>{name}</b><small>{result.ProviderName || 'Jellyfin provider'} · {result.Format || 'Subtitle'}{result.IsHashMatch ? ' · File matched' : ''}</small></span>{qualityLabel && <em>{qualityLabel.toUpperCase()}</em>}</button> })}</div>
      <div className="subtitle-track-list"><h3>Available in this file</h3><button className={subtitleIndex === null ? 'selected' : ''} onClick={() => { positionRef.current = videoRef.current ? videoRef.current.currentTime + timelineOffsetRef.current : positionRef.current; setSubtitleIndex(null); setSubtitleOpen(false) }}>Off</button>{subtitleStreams.map((stream, i) => <button key={`${stream.Index}-${i}`} className={subtitleIndex === stream.Index ? 'selected' : ''} onClick={() => { positionRef.current = videoRef.current ? videoRef.current.currentTime + timelineOffsetRef.current : positionRef.current; setSubtitleIndex(stream.Index ?? i); setSubtitleOpen(false) }}>{stream.DisplayTitle || stream.Language || `Subtitle ${i + 1}`}{stream.IsDefault ? ' · Default' : ''}{stream.IsForced ? ' · Forced' : ''}</button>)}</div>
      <div className="subtitle-track-list"><h3>Audio</h3>{tracks.filter(stream => stream.Type === 'Audio').map((stream, i) => <button key={`${stream.Index}-${i}`} className={audioIndex === stream.Index || (audioIndex === null && stream.IsDefault) ? 'selected' : ''} onClick={() => { positionRef.current = videoRef.current ? videoRef.current.currentTime + timelineOffsetRef.current : positionRef.current; setAudioIndex(stream.Index ?? i); setSubtitleOpen(false) }}>{stream.DisplayTitle || stream.Language || `Audio ${i + 1}`}{stream.IsDefault ? ' · Default' : ''}</button>)}</div>
      <p className="subtitle-provider-note">Online search uses the subtitle providers configured on your Jellyfin server.</p>
    </section></div>}
  </div>
}

function SettingsModal({ auth, initialServer, onClose, onAuthenticated, onLogout, onToggleTv }: { auth: Auth; initialServer: string; onClose: () => void; onAuthenticated: (server: string, data: { AccessToken: string; User: JfUser }) => void; onLogout: () => void; onToggleTv: () => void }) {
  const [newServer, setNewServer] = useState(initialServer); const [reconnect, setReconnect] = useState(false)
  const [aiKey, setAiKey] = useState(''); const [visionModel, setVisionModel] = useState('openrouter/auto'); const [imageModel, setImageModel] = useState('bytedance-seed/seedream-4.5'); const [aiConfigured, setAiConfigured] = useState(false); const [aiMessage, setAiMessage] = useState(''); const [savingAI, setSavingAI] = useState(false)
  useEffect(() => { const headers = { Authorization: `MediaBrowser Client="Cinematic", Device="Web", DeviceId="cinematic-web", Version="0.1.0", Token="${auth.token}"` }; void fetch('/api/settings/openrouter', { headers }).then(r => r.ok ? r.json() : null).then(x => { setAiConfigured(!!x?.configured); if (x?.visionModel) setVisionModel(x.visionModel); if (x?.imageModel) setImageModel(x.imageModel) }).catch(() => undefined) }, [auth.token])
  const saveAI = async () => { setSavingAI(true); setAiMessage(''); try { const response = await fetch('/api/settings/openrouter', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `MediaBrowser Client="Cinematic", Device="Web", DeviceId="cinematic-web", Version="0.1.0", Token="${auth.token}"` }, body: JSON.stringify({ key: aiKey, visionModel, imageModel }) }); if (!response.ok) throw new Error(await response.text()); setAiConfigured(true); setAiKey(''); setAiMessage('OpenRouter key saved on this server.') } catch (e) { setAiMessage(e instanceof Error ? e.message : 'Could not save key.') } finally { setSavingAI(false) } }
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}><section className="settings-modal"><button className="modal-close" onClick={onClose}><X size={20} /></button><p className="eyebrow">YOUR ACCOUNT</p><h2>Welcome, {auth.user.Name}</h2><p className="form-sub">Connected to <b>{auth.server}</b></p><div className="settings-divider" /><div className="setting-line"><span><b>TV mode</b><small>Large cards and remote friendly navigation</small></span><button className="secondary-button compact" onClick={onToggleTv}><Tv size={16} /> Open TV mode</button></div>{auth.user.Policy?.IsAdministrator && auth.server === `${location.origin}/jellyfin` && <div className="ai-settings"><h3>OpenRouter media assistant</h3><p>Used to identify uploaded movies from sample frames and create original poster artwork. Your full video stays on this server.</p><label>API key<input type="password" value={aiKey} onChange={e => setAiKey(e.target.value)} placeholder={aiConfigured ? 'Saved securely · enter a new key to replace' : 'sk-or-…'} autoComplete="new-password" /></label><div className="model-fields"><label>Vision model<input value={visionModel} onChange={e => setVisionModel(e.target.value)} /></label><label>Poster model<input value={imageModel} onChange={e => setImageModel(e.target.value)} /></label></div><button className="secondary-button compact" disabled={!aiKey || savingAI} onClick={() => void saveAI()}>{savingAI ? 'Saving…' : 'Save OpenRouter key'}</button>{aiMessage && <small className="ai-message">{aiMessage}</small>}</div>}<div className="setting-line"><span><b>Switch server or account</b><small>Connect another Jellyfin server</small></span><button className="secondary-button compact" onClick={() => setReconnect(!reconnect)}><Settings size={15} /> Configure</button></div>{reconnect && <div className="reconnect-form"><QuickConnectPanel initialServer={newServer} compact onAuthenticated={onAuthenticated} /></div>}<button className="logout-button" onClick={onLogout}><LogOut size={16} /> Sign out</button></section></div>
}

function UploadModal({ auth, onClose, onComplete }: { auth: Auth; onClose: () => void; onComplete: () => void }) {
  const [files, setFiles] = useState<File[]>([]); const [progress, setProgress] = useState(0); const [busy, setBusy] = useState(false); const [message, setMessage] = useState(''); const [completeCount, setCompleteCount] = useState(0); const request = useRef<XMLHttpRequest | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const upload = async () => { if (!files.length) return; setBusy(true); setMessage(''); setCompleteCount(0); const completed: string[] = []
    try { for (let i = 0; i < files.length; i++) { const file = files[i]; setProgress(0); setMessage(`Uploading ${file.name}`); await new Promise<void>((resolve, reject) => { const xhr = new XMLHttpRequest(); request.current = xhr; xhr.open('POST', '/api/upload'); xhr.setRequestHeader('Authorization', `MediaBrowser Client="Cinematic", Device="Web", DeviceId="cinematic-web", Version="0.1.0", Token="${auth.token}"`); xhr.upload.onprogress = e => { if (e.lengthComputable) setProgress(Math.round(e.loaded / e.total * 100)) }; xhr.onerror = () => reject(new Error('Upload connection failed.')); xhr.onabort = () => reject(new Error('Upload cancelled.')); xhr.onload = () => { if (xhr.status < 200 || xhr.status >= 300) { let error = xhr.responseText; try { error = JSON.parse(error).error || error } catch { error = error.replace(/<[^>]*>/g, '').trim() }; reject(new Error(error || `Upload failed (${xhr.status})`)); return }; const result = JSON.parse(xhr.responseText); completed.push(`${result.title} · ${result.resolution} · poster ${result.poster}`); setCompleteCount(i + 1); resolve() }; const form = new FormData(); form.append('video', file, file.name); xhr.send(form) }) }; setMessage(`${completed.join(' · ')}. Jellyfin is scanning the library.`); setFiles([]); onComplete() } catch (e) { setMessage(e instanceof Error ? e.message : 'Upload failed.') } finally { setBusy(false); request.current = null }
  }
  return <div className="modal-backdrop upload-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}><section className="upload-modal"><button className="modal-close" disabled={busy} onClick={onClose}><X size={20} /></button><p className="eyebrow">LOCAL LIBRARY</p><h2>Upload a movie</h2><p className="form-sub">Uploads work on your local network only. Cinematic samples frames to identify the film, checks its resolution edition, then stores it in Movies.</p><label className="dropzone" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!busy) setFiles(Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('video/') || /\.(mkv|mp4|avi|mov|webm|m4v|mpeg|mpg|ts|flv)$/i.test(f.name))) }}><Upload size={25} /><b>Choose or drop movie files</b><span>MP4, MKV, AVI, MOV, WebM, M4V and MPEG</span><input type="file" accept="video/*,.mkv,.avi,.mov,.m4v,.mpeg,.mpg,.ts,.flv" multiple disabled={busy} onChange={e => setFiles(Array.from(e.target.files || []))} /></label>{files.length > 0 && <div className="upload-file-list">{files.map(f => <div key={`${f.name}-${f.size}`}><span>{f.name}</span><small>{(f.size / 1024 / 1024).toFixed(0)} MB</small></div>)}</div>}{busy && <div className="upload-progress"><span>{message}</span><div><i style={{ width: `${progress}%` }} /></div><small>{progress}% · {completeCount} complete</small></div>}{message && !busy && <p className="upload-message">{message}</p>}<div className="upload-actions">{busy ? <button className="secondary-button" onClick={() => request.current?.abort()}>Cancel upload</button> : <button className="secondary-button" onClick={onClose}>Close</button>}<button className="primary-button" disabled={busy || !files.length} onClick={() => void upload()}>{busy ? `Uploading ${progress}%` : 'Upload and identify'}</button></div><small className="upload-privacy">Sample frames and technical metadata are sent to your configured OpenRouter model. The original movie file is not.</small></section></div>
}

const visualPreview = new URLSearchParams(location.search).get('preview') === '1'
createRoot(document.getElementById('root')!).render(visualPreview ? <Showcase /> : <React.StrictMode><App /></React.StrictMode>)

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, ArrowRight, Check, ChevronDown, CircleHelp, Clapperboard, Clock3, Film, Home, Info, ListPlus, LogOut, Menu, MonitorPlay, Pause, Play, Search, Settings, ShieldCheck, SkipBack, SkipForward, Tv, Volume2, VolumeX, X } from 'lucide-react'
import Hls from 'hls.js'
import Showcase from './Showcase'
import './style.css'

type JfUser = { Id: string; Name: string }
type JfStream = { Type: string; Codec?: string; Language?: string; DisplayTitle?: string; IsDefault?: boolean }
type JfItem = { Id: string; Name: string; Type: string; SeriesId?: string; Overview?: string; ProductionYear?: number; RunTimeTicks?: number; CommunityRating?: number; OfficialRating?: string; Genres?: string[]; ImageTags?: Record<string, string>; BackdropImageTags?: string[]; UserData?: { Played?: boolean; PlaybackPositionTicks?: number; IsFavorite?: boolean; PlayedPercentage?: number }; MediaSources?: Array<{ Id: string; Name: string; Path?: string; SupportsDirectPlay?: boolean; MediaStreams?: JfStream[] }> }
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
  const [serverInput, setServerInput] = useState(readAuth()?.server || `${location.origin}/jellyfin`)
  const [menuOpen, setMenuOpen] = useState(false)
  const tvMode = useMemo(() => location.pathname === '/tv' || localStorage.getItem('cinematic.tv') === 'true', [])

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
    headers.set('X-Emby-Authorization', `MediaBrowser Client="Cinematic", Device="${navigator.userAgent.slice(0, 80)}", DeviceId="cinematic-web", Version="0.1.0", Token="${auth.token}"`)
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
      setResume(resumeData.Items || []); setLatest(recent || []); setItems(library.Items || []); setFavorites(favoriteData.Items || [])
      const candidates = (recent || []).filter((x: JfItem) => x.BackdropImageTags?.length || x.ImageTags?.Primary)
      setFeature(candidates[Math.floor(Math.random() * Math.min(candidates.length, 8))] || (recent || [])[0] || null)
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

  const signIn = async (server: string, username: string, password: string) => {
    setBusy(true); setError('')
    const normalized = server.trim().replace(/\/$/, '')
    try {
      const response = await fetch(`${normalized}/Users/AuthenticateByName`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Emby-Authorization': 'MediaBrowser Client="Cinematic", Device="Web browser", DeviceId="cinematic-web", Version="0.1.0"' }, body: JSON.stringify({ Username: username, Pw: password }) })
      if (!response.ok) throw new Error(response.status === 401 ? 'That username or password was not accepted.' : `Could not connect to Jellyfin (${response.status}).`)
      const data = await response.json(); const session = { token: data.AccessToken, user: data.User, server: normalized }
      localStorage.setItem(authKey, JSON.stringify(session)); setAuth(session); setPage('Home')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not connect to Jellyfin. Check the server address.') }
    finally { setBusy(false) }
  }
  const image = (item: JfItem, type: 'Primary' | 'Backdrop' = 'Primary', width = 480) => {
    const tag = type === 'Backdrop' ? item.BackdropImageTags?.[0] : item.ImageTags?.Primary
    if (!tag || !auth) return ''
    return `${auth.server.replace(/\/$/, '')}/Items/${item.Id}/Images/${type}/0?tag=${encodeURIComponent(tag)}&maxWidth=${width}&quality=82&api_key=${encodeURIComponent(auth.token)}`
  }
  const setWatched = async (item: JfItem) => { try { await api(`/Users/${auth!.user.Id}/PlayedItems/${item.Id}`, { method: item.UserData?.Played ? 'DELETE' : 'POST' }); await refresh(); setSelected({ ...item, UserData: { ...item.UserData, Played: !item.UserData?.Played } }) } catch (e) { setError(String(e)) } }
  const toggleFavorite = async (item: JfItem) => { try { await api(`/Users/${auth!.user.Id}/FavoriteItems/${item.Id}`, { method: item.UserData?.IsFavorite ? 'DELETE' : 'POST' }); await refresh(); setSelected({ ...item, UserData: { ...item.UserData, IsFavorite: !item.UserData?.IsFavorite } }) } catch (e) { setError(String(e)) } }

  const nav = [{ label: 'Home', icon: Home }, { label: 'Movies', icon: Film }, { label: 'TV Shows', icon: Tv }, { label: 'Search', icon: Search }, { label: 'My List', icon: ListPlus }]
  if (!auth) return <Login busy={busy} error={error} initialServer={serverInput} onSignIn={signIn} />

  return <div className={`app ${tvMode ? 'tv-mode' : ''}`}>
    <header className="topbar">
      <button className="brand" onClick={() => { setPage('Home'); setSelected(null) }} aria-label="Cinematic home"><span className="brand-mark"><Clapperboard size={19} /></span><span>CINEMATIC</span></button>
      <nav className={`nav ${menuOpen ? 'nav-open' : ''}`} aria-label="Main navigation">{nav.map(({ label, icon: Icon }) => <button key={label} className={`nav-link ${page === label ? 'active' : ''}`} onClick={() => { setPage(label); setSelected(null); if (label === 'Search') document.querySelector<HTMLInputElement>('.search-box input')?.focus(); setMenuOpen(false) }}><Icon size={17} />{label}</button>)}</nav>
      <div className="header-actions"><button className="icon-button mobile-menu" onClick={() => setMenuOpen(!menuOpen)} aria-label="Open menu"><Menu size={20} /></button><button className="avatar" title={auth.user.Name} onClick={() => setSettingsOpen(true)}>{auth.user.Name.slice(0, 1).toUpperCase()}</button></div>
    </header>
    {error && <button className="notice" onClick={() => setError('')}>{error}<X size={15} /></button>}
    {selected ? <Details item={selected} all={items} image={image} api={api} onBack={() => setSelected(null)} onPlay={() => setPlaying(selected)} onToggleFavorite={() => void toggleFavorite(selected)} onWatched={() => void setWatched(selected)} onOpen={setSelected} /> : <>
      {page === 'Home' && <>
        {feature && <section className="hero" style={image(feature, 'Backdrop', 1800) ? { backgroundImage: `linear-gradient(90deg, #080a0d 1%, rgba(8,10,13,.88) 24%, rgba(8,10,13,.23) 72%, rgba(8,10,13,.1)), linear-gradient(0deg,#080a0d 0%,transparent 40%), url("${image(feature, 'Backdrop', 1800)}")` } : undefined}>
          <div className="hero-content"><p className="eyebrow"><span className="live-dot" /> IN YOUR LIBRARY</p><h1>{feature.Name}</h1><div className="meta"><span>{feature.ProductionYear || '—'}</span>{feature.OfficialRating && <span className="rating">{feature.OfficialRating}</span>}<span>{feature.RunTimeTicks ? `${Math.round(ticksToSeconds(feature.RunTimeTicks) / 60)} min` : feature.Type === 'Series' ? 'Series' : ''}</span>{feature.CommunityRating && <span className="score">★ {feature.CommunityRating.toFixed(1)}</span>}</div><p className="hero-copy">{feature.Overview || 'A story from your personal collection.'}</p><div className="hero-buttons"><button className="primary-button" onClick={() => setPlaying(feature)}><Play size={17} fill="currentColor" />{feature.UserData?.PlaybackPositionTicks ? 'Resume' : 'Play now'}</button><button className="secondary-button" onClick={() => setSelected(feature)}><Info size={17} />More info</button></div></div>
          <div className="hero-index"><span>FEATURED FROM YOUR LIBRARY</span><i /><i /><i /></div>
        </section>}
        {!feature && <section className="empty-hero"><div className="empty-orbit"><Film size={30} /></div><p className="eyebrow">YOUR PRIVATE CINEMA</p><h1>Stories, on your terms.</h1><p>Connect a Jellyfin server to start exploring your own library.</p><button className="primary-button" onClick={() => setSettingsOpen(true)}><Settings size={17} />Connect server</button></section>}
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
    {settingsOpen && <SettingsModal auth={auth} serverInput={serverInput} setServerInput={setServerInput} onClose={() => setSettingsOpen(false)} onSignIn={signIn} onLogout={() => { localStorage.removeItem(authKey); setAuth(null); setSettingsOpen(false) }} onToggleTv={() => { const value = !tvMode; localStorage.setItem('cinematic.tv', String(value)); location.assign(value ? '/tv' : '/') }} />}
    {playing && <Player item={playing} auth={auth} api={api} onClose={() => setPlaying(null)} onEnded={() => { setPlaying(null); void refresh() }} />}
  </div>
}

function Login({ busy, error, initialServer, onSignIn }: { busy: boolean; error: string; initialServer: string; onSignIn: (s: string, u: string, p: string) => Promise<void> }) {
  const [server, setServer] = useState(initialServer); const [username, setUsername] = useState(''); const [password, setPassword] = useState('')
  return <main className="login-shell"><div className="login-art"><div className="art-grain" /><div className="login-copy"><span className="brand-mark"><Clapperboard size={19} /></span><p className="eyebrow">A QUIETER KIND OF STREAMING</p><h1>Your stories.<br /><em>Your space.</em></h1><p>Your own collection, beautifully brought together. Sign in with your Jellyfin account to begin.</p><div className="login-note"><ShieldCheck size={16} /> Your account stays on your server.</div></div><div className="art-caption">A PERSONAL CINEMA, ANYWHERE</div></div><section className="login-form-wrap"><form className="login-form" onSubmit={e => { e.preventDefault(); void onSignIn(server, username, password) }}><p className="eyebrow">WELCOME BACK</p><h2>Sign in</h2><p className="form-sub">Use your existing Jellyfin account.</p><label>Server address<input value={server} onChange={e => setServer(e.target.value)} placeholder="http://192.168.1.20:8096" required /></label><label>Username<input value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" required /></label><label>Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" /></label>{error && <div className="form-error">{error}</div>}<button className="primary-button login-button" disabled={busy}>{busy ? 'Connecting…' : 'Continue'}<ArrowRight size={16} /></button><p className="login-help"><CircleHelp size={14} /> New to Jellyfin? Finish setup on your server first.</p></form><span className="login-version">CINEMATIC <i /> PERSONAL MEDIA, REIMAGINED</span></section></main>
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
  const videoRef = useRef<HTMLVideoElement>(null); const hlsRef = useRef<Hls | null>(null); const [playing, setIsPlaying] = useState(false); const [controls, setControls] = useState(true); const [volume, setVolume] = useState(1); const [error, setError] = useState(''); const [position, setPosition] = useState(ticksToSeconds(item.UserData?.PlaybackPositionTicks)); const [duration, setDuration] = useState(ticksToSeconds(item.RunTimeTicks)); const [tracks, setTracks] = useState<JfStream[]>([])
  const seek = (seconds: number) => { if (videoRef.current) videoRef.current.currentTime = seconds }
  useEffect(() => {
    let alive = true; let progressTimer: number | undefined; let playSessionId: string | undefined
    const start = async () => {
      try {
        const info = await api(`/Items/${item.Id}/PlaybackInfo?UserId=${auth.user.Id}&StartTimeTicks=${item.UserData?.PlaybackPositionTicks || 0}`, { method: 'POST', body: JSON.stringify({ UserId: auth.user.Id, IsPlayback: true, AutoOpenLiveStream: true, EnableDirectPlay: true, EnableDirectStream: true, EnableTranscoding: true, DeviceProfile: { MaxStreamingBitrate: 120_000_000 } }) })
        if (!alive) return
        playSessionId = info.PlaySessionId; const source = info.MediaSources?.[0]; setTracks(source?.MediaStreams || [])
        const playSession = info.PlaySessionId ? `&PlaySessionId=${encodeURIComponent(info.PlaySessionId)}` : ''
        const route = source?.SupportsDirectPlay ? 'stream?static=true&' : 'master.m3u8?'
        const url = `${auth.server.replace(/\/$/, '')}/Videos/${item.Id}/${route}MediaSourceId=${encodeURIComponent(source?.Id || '')}&DeviceId=cinematic-web${playSession}&api_key=${encodeURIComponent(auth.token)}`
        await api('/Sessions/Playing', { method: 'POST', body: JSON.stringify({ ItemId: item.Id, PlaySessionId: info.PlaySessionId, PositionTicks: item.UserData?.PlaybackPositionTicks || 0, IsPaused: false, CanSeek: true }) })
        const video = videoRef.current!; video.currentTime = ticksToSeconds(item.UserData?.PlaybackPositionTicks); video.volume = volume
        if (url.includes('.m3u8') && Hls.isSupported()) { const hls = new Hls({ enableWorker: true, maxBufferLength: 25 }); hlsRef.current = hls; hls.loadSource(url); hls.attachMedia(video); hls.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal) setError('This stream could not be played. Try another title or check your server’s playback settings.') }) }
        else { video.src = url; if (url.includes('.m3u8') && video.canPlayType('application/vnd.apple.mpegurl')) video.src = url }
        await video.play().catch(() => undefined)
        progressTimer = window.setInterval(() => { const v = videoRef.current; if (!v || !alive) return; setPosition(v.currentTime); void api('/Sessions/Playing/Progress', { method: 'POST', body: JSON.stringify({ ItemId: item.Id, PlaySessionId: info.PlaySessionId, PositionTicks: Math.round(v.currentTime * 10_000_000), IsPaused: v.paused, CanSeek: true }) }).catch(() => undefined) }, 10_000)
      } catch (e) { if (alive) setError(e instanceof Error ? e.message : 'Unable to start playback.') }
    }
    void start()
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); if (e.key === ' ' && document.activeElement?.tagName !== 'INPUT') { e.preventDefault(); const v = videoRef.current; if (v) { if (v.paused) void v.play(); else v.pause() } }; if (e.key === 'ArrowRight') seek((videoRef.current?.currentTime || 0) + 10); if (e.key === 'ArrowLeft') seek((videoRef.current?.currentTime || 0) - 10) }
    window.addEventListener('keydown', key)
    return () => { alive = false; if (progressTimer) clearInterval(progressTimer); window.removeEventListener('keydown', key); hlsRef.current?.destroy(); const v = videoRef.current; if (v) void api('/Sessions/Playing/Stopped', { method: 'POST', body: JSON.stringify({ ItemId: item.Id, PlaySessionId: playSessionId, PositionTicks: Math.round(v.currentTime * 10_000_000) }) }).catch(() => undefined) }
  }, [item.Id, auth.server, auth.token])
  return <div className="player" onMouseMove={() => setControls(true)}><video ref={videoRef} playsInline onPlay={() => setIsPlaying(true)} onPause={() => setIsPlaying(false)} onTimeUpdate={e => setPosition(e.currentTarget.currentTime)} onLoadedMetadata={e => setDuration(e.currentTarget.duration || duration)} onEnded={onEnded} onClick={() => { const v = videoRef.current; if (v) { if (v.paused) void v.play(); else v.pause() }; setControls(true) }} />{error && <div className="player-error"><p>{error}</p><button onClick={onClose}>Close player</button></div>}<div className={`player-ui ${controls ? 'visible' : ''}`}><div className="player-top"><button className="round-action" onClick={onClose}><X size={20} /></button><span>{item.Name}</span><span className="player-quality">JELLYFIN STREAM</span></div><div className="player-controls"><input aria-label="Seek" className="seek" type="range" min={0} max={duration || 1} value={Math.min(position, duration || position)} onChange={e => seek(Number(e.target.value))} style={{ '--progress': `${duration ? position / duration * 100 : 0}%` } as React.CSSProperties} /><div className="control-row"><span>{clock(position)} <i>/</i> {clock(duration)}</span><div className="center-controls"><button onClick={() => seek(Math.max(0, position - 10))} aria-label="Back ten seconds"><SkipBack /></button><button className="main-play" onClick={() => { const v = videoRef.current; if (v) { if (v.paused) void v.play(); else v.pause() } }} aria-label={playing ? 'Pause' : 'Play'}>{playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}</button><button onClick={() => seek(position + 10)} aria-label="Forward ten seconds"><SkipForward /></button></div><div className="right-controls"><button onClick={() => { const v = videoRef.current; if (v) v.muted = !v.muted }}>{volume ? <Volume2 /> : <VolumeX />}</button><input aria-label="Volume" type="range" min="0" max="1" step="0.05" value={volume} onChange={e => { const n = Number(e.target.value); setVolume(n); if (videoRef.current) videoRef.current.volume = n }} /><select aria-label="Subtitle track" onChange={e => { const v = videoRef.current; if (v?.textTracks[e.target.selectedIndex - 1]) v.textTracks[e.target.selectedIndex - 1].mode = 'showing' }}><option>Subtitles</option>{(tracks || []).filter(x => x.Type === 'Subtitle').map((t, i) => <option key={i}>{t?.DisplayTitle || t?.Language || `Track ${i + 1}`}</option>)}</select><button onClick={() => { const v = videoRef.current; if (v?.requestFullscreen) void v.requestFullscreen() }}>⛶</button></div></div></div></div></div>
}

function SettingsModal({ auth, serverInput, setServerInput, onClose, onSignIn, onLogout, onToggleTv }: { auth: Auth; serverInput: string; setServerInput: (s: string) => void; onClose: () => void; onSignIn: (s: string, u: string, p: string) => Promise<void>; onLogout: () => void; onToggleTv: () => void }) {
  const [newServer, setNewServer] = useState(serverInput); const [username, setUsername] = useState(auth.user.Name); const [password, setPassword] = useState(''); const [reconnect, setReconnect] = useState(false)
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}><section className="settings-modal"><button className="modal-close" onClick={onClose}><X size={20} /></button><p className="eyebrow">YOUR ACCOUNT</p><h2>Welcome, {auth.user.Name}</h2><p className="form-sub">Connected to <b>{auth.server}</b></p><div className="settings-divider" /><div className="setting-line"><span><b>TV mode</b><small>Large cards and remote friendly navigation</small></span><button className="secondary-button compact" onClick={onToggleTv}><Tv size={16} /> Open TV mode</button></div><div className="setting-line"><span><b>Switch server or account</b><small>Connect another Jellyfin server</small></span><button className="secondary-button compact" onClick={() => setReconnect(!reconnect)}><Settings size={15} /> Configure</button></div>{reconnect && <form className="reconnect-form" onSubmit={e => { e.preventDefault(); void onSignIn(newServer, username, password) }}><input value={newServer} onChange={e => { setNewServer(e.target.value); setServerInput(e.target.value) }} placeholder="Server address" /><input value={username} onChange={e => setUsername(e.target.value)} placeholder="Username" /><input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Password" /><button className="primary-button">Connect</button></form>}<button className="logout-button" onClick={onLogout}><LogOut size={16} /> Sign out</button></section></div>
}

const visualPreview = new URLSearchParams(location.search).get('preview') === '1'
createRoot(document.getElementById('root')!).render(visualPreview ? <Showcase /> : <React.StrictMode><App /></React.StrictMode>)

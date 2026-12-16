import { useMemo, useState } from 'react'
import { ArrowDown, ArrowRight, Bookmark, Clapperboard, Search, X } from 'lucide-react'
import './showcase.css'

type PreviewItem = { id: string; title: string; year: string; type: 'Film' | 'Series'; genre: string; art: string; description: string }

const films: PreviewItem[] = [
  { id: 'quiet-between', title: 'The Quiet Between', year: '2025', type: 'Film', genre: 'Drama', art: 'amber', description: 'A sound archivist returns to a coastal town and discovers the recordings that shaped her family.' },
  { id: 'blue-hour', title: 'Blue Hour', year: '2024', type: 'Film', genre: 'Mystery', art: 'blue', description: 'One winter night, a citywide blackout brings two strangers to the same empty station.' },
  { id: 'north-star', title: 'North of the Stars', year: '2023', type: 'Film', genre: 'Adventure', art: 'violet', description: 'A cartographer and a young pilot map a passage through a changing Arctic.' },
  { id: 'wildlight', title: 'Wildlight', year: '2025', type: 'Film', genre: 'Documentary', art: 'green', description: 'An intimate portrait of the people restoring a forest after a century of mining.' },
  { id: 'after-rain', title: 'After the Rain', year: '2022', type: 'Film', genre: 'Romance', art: 'rose', description: 'Two former friends meet again while rebuilding the old neighborhood cinema.' },
  { id: 'signal-loss', title: 'Signal Loss', year: '2024', type: 'Film', genre: 'Science Fiction', art: 'silver', description: 'A radio engineer follows a signal that seems to arrive from tomorrow.' },
]

const series: PreviewItem[] = [
  { id: 'atlas-house', title: 'The Atlas House', year: '2025', type: 'Series', genre: 'Drama · 2 seasons', art: 'rose', description: 'The residents of an old apartment building find their lives connected by a hand-drawn map.' },
  { id: 'last-orbit', title: 'Last Orbit', year: '2024', type: 'Series', genre: 'Science Fiction · 1 season', art: 'blue', description: 'A small research crew keeps watch over the final station in a quiet stretch of space.' },
  { id: 'field-notes', title: 'Field Notes', year: '2023', type: 'Series', genre: 'Documentary · 3 seasons', art: 'green', description: 'A field biologist visits communities finding new ways to live alongside wild animals.' },
  { id: 'copperline', title: 'Copperline', year: '2022', type: 'Series', genre: 'Mystery · 2 seasons', art: 'amber', description: 'A late-night train makes an unscheduled stop in a town missing from every map.' },
]

const allItems = [...films, ...series]

function Artwork({ item, wide = false }: { item: PreviewItem; wide?: boolean }) {
  return <div className={`showcase-art art-${item.art} ${wide ? 'art-wide' : ''}`} aria-hidden="true"><span>{item.title.split(' ').map(word => word[0]).join('')}</span><i /></div>
}

export default function Showcase() {
  const [selected, setSelected] = useState<PreviewItem | null>(null)
  const [saved, setSaved] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const searchResults = useMemo(() => allItems.filter(item => `${item.title} ${item.genre} ${item.year}`.toLowerCase().includes(query.toLowerCase())), [query])

  const toggleSaved = (id: string) => setSaved(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
  const itemCard = (item: PreviewItem) => <article className="showcase-card" key={item.id}>
    <button className="showcase-card-open" onClick={() => setSelected(item)} aria-label={`View ${item.title} details`}>
      <Artwork item={item} />
      <span className="showcase-card-meta"><b>{item.title}</b><small>{item.year} <i>·</i> {item.genre.split(' · ')[0]}</small></span>
    </button>
    <button className={`showcase-save ${saved.includes(item.id) ? 'saved' : ''}`} aria-label={saved.includes(item.id) ? 'Remove from My List' : 'Add to My List'} onClick={() => toggleSaved(item.id)}><Bookmark size={16} fill={saved.includes(item.id) ? 'currentColor' : 'none'} /></button>
  </article>

  return <main className="showcase">
    <div className="showcase-disclosure"><span>VISUAL PREVIEW</span><p>Illustrative sample titles · no account or Jellyfin server required</p><a href="/">Open the sign-in app <ArrowRight size={14} /></a></div>
    <header className="showcase-nav">
      <a className="showcase-brand" href="#home"><span><Clapperboard size={18} /></span>CINEMATIC</a>
      <nav aria-label="Preview navigation"><a href="#home">Home</a><a href="#films">Movies</a><a href="#series">TV Shows</a><a href="#search">Search</a><a href="#my-list">My List{saved.length ? <i>{saved.length}</i> : null}</a></nav>
      <div className="showcase-avatar" aria-label="Preview profile">P</div>
    </header>

    <section className="showcase-hero" id="home">
      <div className="showcase-hero-art"><Artwork item={films[0]} wide /></div>
      <div className="showcase-hero-copy">
        <p className="showcase-kicker"><span /> CINEMATIC PREVIEW <i>·</i> FEATURED FILM</p>
        <h1>The Quiet<br /><em>Between</em></h1>
        <div className="showcase-meta"><span>2025</span><span className="showcase-rating">PG-13</span><span>1h 58m</span><span>Drama</span></div>
        <p className="showcase-description">A sound archivist returns to a coastal town and discovers the recordings that shaped her family.</p>
        <div className="showcase-actions"><a className="showcase-primary" href="#films"><ArrowDown size={16} /> Browse titles</a><button className="showcase-secondary" onClick={() => setSelected(films[0])}>More information <ArrowRight size={15} /></button></div>
      </div>
      <div className="showcase-edge-fade" />
      <span className="showcase-slide-count">01 <i>/</i> 06</span>
    </section>

    <section className="showcase-content" id="films">
      <div className="showcase-row-head"><div><p className="showcase-kicker">A FEW THINGS TO WATCH</p><h2>Films for tonight</h2></div><span>01 — 06</span></div>
      <div className="showcase-track">{films.map(itemCard)}</div>
    </section>
    <section className="showcase-content" id="series">
      <div className="showcase-row-head"><div><p className="showcase-kicker">LONGER STORIES</p><h2>Series worth settling into</h2></div><span>01 — 04</span></div>
      <div className="showcase-track">{series.map(itemCard)}</div>
    </section>
    <section className="showcase-search" id="search">
      <div><p className="showcase-kicker">FIND SOMETHING</p><h2>Search the preview</h2></div>
      <label><Search size={18} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Try a title, year or genre" /></label>
      {query && <div className="showcase-search-results">{searchResults.length ? searchResults.map(item => <button key={item.id} onClick={() => setSelected(item)}>{item.title}<span>{item.year} · {item.type}</span></button>) : <p>No sample titles match “{query}”.</p>}</div>}
    </section>
    <section className="showcase-content showcase-my-list" id="my-list">
      <div className="showcase-row-head"><div><p className="showcase-kicker">SAVED FOR LATER</p><h2>My List</h2></div></div>
      {saved.length ? <div className="showcase-track">{allItems.filter(item => saved.includes(item.id)).map(itemCard)}</div> : <p className="showcase-empty">Use the bookmark on any title to add it here.</p>}
    </section>
    <footer className="showcase-footer"><span>CINEMATIC</span><p>This preview uses illustrative sample titles and local artwork gradients. Your actual app uses your Jellyfin library.</p></footer>

    {selected && <div className="showcase-detail-backdrop" role="presentation" onClick={() => setSelected(null)}><section className="showcase-detail" role="dialog" aria-modal="true" aria-label={`${selected.title} preview details`} onClick={event => event.stopPropagation()}>
      <button className="showcase-detail-close" onClick={() => setSelected(null)} aria-label="Close details"><X size={19} /></button>
      <Artwork item={selected} wide />
      <div className="showcase-detail-copy"><p className="showcase-kicker">{selected.type.toUpperCase()} <i>·</i> PREVIEW TITLE</p><h2>{selected.title}</h2><p className="showcase-meta">{selected.year}<span>·</span>{selected.genre}</p><p>{selected.description}</p><button className="showcase-secondary" onClick={() => toggleSaved(selected.id)}><Bookmark size={15} /> {saved.includes(selected.id) ? 'Saved to My List' : 'Add to My List'}</button></div>
    </section></div>}
  </main>
}

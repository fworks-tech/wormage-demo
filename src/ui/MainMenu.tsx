import { MenuBackdrop } from './MenuBackdrop';

const ROADMAP = [
  { id: 'M0', title: 'Rename + ship', status: 'shipped' },
  { id: 'M1', title: 'Reproducible core', status: 'shipped' },
  { id: 'M2', title: 'Content pipeline', status: 'shipped' },
  { id: 'M3', title: 'AWS foundation', status: 'shipped' },
  { id: 'M4a', title: 'Hotseat', status: 'shipped' },
  { id: 'M4b', title: 'Authoritative online', status: 'planned' },
  { id: 'M5', title: 'Campaign + progression', status: 'planned' },
  { id: 'M6', title: 'Multiplatform', status: 'planned' },
] as const;

const UPDATES = [
  {
    label: 'Now',
    title: 'One Wormage',
    detail: 'Project page and demo, one shared visual system.',
  },
  {
    label: 'Shipped',
    title: 'Hotseat joins the arsenal',
    detail: 'Two players. One device. No server.',
  },
  {
    label: 'Foundation',
    title: 'Built to replay',
    detail: 'Fixed-step simulation. Replayable actions. Data-driven content.',
  },
];

export function MainMenu() {
  return (
    <div className="menu-shell project-shell" data-testid="project-landing">
      <MenuBackdrop />
      <header className="menu-top">
        <a className="wordmark small project-brand" href="/project" aria-label="Wormage project home">
          WORM<span>AGE</span>
        </a>
        <nav className="project-nav" aria-label="Project sections">
          <a href="#report">Project</a>
          <a href="#roadmap">Roadmap</a>
          <a href="#updates">Updates</a>
        </nav>
        <a className="primary-btn project-play" href="/demo">Play demo</a>
      </header>

      <main className="menu-main project-main">
        <section className="project-hero" aria-labelledby="project-title">
          <div>
            <p className="eyebrow">Turn-based artillery · Built in the open</p>
            <h1 id="project-title" className="wordmark">WORM<span>AGE</span></h1>
            <p className="project-lede">Aim true. Bend the wind. Make a mess.</p>
            <p className="project-intro">
              Artillery today. Battlefield RPG tomorrow.
            </p>
            <div className="hero-actions">
              <a className="primary-btn big" href="/demo" data-testid="btn-play">Play the demo</a>
              <a className="ghost-btn" href="#roadmap">Explore the roadmap</a>
            </div>
          </div>
          <aside className="project-status panel" id="report" data-testid="project-report">
            <p className="eyebrow">Project report</p>
            <h2>Skirmish now. More to come.</h2>
            <p>2–4 teams. Destructible terrain. Four weapons. Wind-driven shots. A fair-playing AI.</p>
            <dl className="project-facts">
              <div><dt>Shipped</dt><dd>5 milestones</dd></div>
              <div><dt>Next up</dt><dd>M4b · Online play</dd></div>
              <div><dt>Built with</dt><dd>React · TypeScript · PixiJS</dd></div>
            </dl>
            <a className="project-text-link" href="https://github.com/fworks-tech/wormage" target="_blank" rel="noreferrer">
              Explore the source <span aria-hidden>↗</span>
            </a>
          </aside>
        </section>

        <section className="project-lower" aria-label="Project progress and updates">
          <section className="project-section" id="roadmap" data-testid="project-roadmap">
            <div className="project-section-heading">
              <div>
                <p className="eyebrow">The build plan</p>
                <h2>Roadmap</h2>
              </div>
              <a className="project-text-link" href="https://github.com/fworks-tech/wormage/milestones" target="_blank" rel="noreferrer">
                All milestones <span aria-hidden>↗</span>
              </a>
            </div>
            <ol className="roadmap-list">
              {ROADMAP.map((item) => (
                <li key={item.id} data-status={item.status}>
                  <span className="roadmap-id">{item.id}</span>
                  <span className="roadmap-title">{item.title}</span>
                  <span className={`roadmap-status ${item.status === 'shipped' ? 'roadmap-status-shipped' : item.id === 'M4b' ? 'roadmap-status-next' : ''}`}>
                    {item.status === 'shipped' ? 'Shipped' : item.id === 'M4b' ? 'Next' : 'Planned'}
                  </span>
                </li>
              ))}
            </ol>
          </section>

          <section className="project-section updates-section" id="updates" data-testid="project-updates">
            <div className="project-section-heading">
              <div>
                <p className="eyebrow">From the workshop</p>
                <h2>Latest updates</h2>
              </div>
              <span className="curated-note">Curated project notes</span>
            </div>
            <ol className="updates-list">
              {UPDATES.map((update) => (
                <li key={update.title}>
                  <p className="update-label">{update.label}</p>
                  <h3>{update.title}</h3>
                  <p>{update.detail}</p>
                </li>
              ))}
            </ol>
          </section>
        </section>
      </main>

      <footer className="menu-foot project-foot">
        <span>Designed, built and battled in the open.</span>
        <a href="https://github.com/fworks-tech/wormage" target="_blank" rel="noreferrer">GitHub ↗</a>
      </footer>
    </div>
  );
}

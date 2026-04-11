import { useMemo, useState, type ReactElement } from 'react';
import { AutoApplyPanel } from './components/AutoApplyPanel';
import { BrowserSessionPanel } from './components/BrowserSessionPanel';
import { DiscoverPanel } from './components/DiscoverPanel';
import { EvaluatePanel } from './components/EvaluatePanel';
import { HomePanel } from './components/HomePanel';
import { PipelinePanel } from './components/PipelinePanel';
import { ProfilePanel } from './components/ProfilePanel';
import { SettingsPanel } from './components/SettingsPanel';

type TabId =
  | 'home'
  | 'profile'
  | 'browserSession'
  | 'discover'
  | 'evaluate'
  | 'autoApply'
  | 'pipeline'
  | 'settings';

const tabs: Array<{ id: TabId; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'profile', label: 'Profile' },
  { id: 'browserSession', label: 'Browser Session' },
  { id: 'discover', label: 'Discover Jobs' },
  { id: 'evaluate', label: 'Evaluate' },
  { id: 'autoApply', label: 'Auto-Apply' },
  { id: 'pipeline', label: 'Pipeline & Analytics' },
  { id: 'settings', label: 'Settings' }
];

export default function App(): ReactElement {
  const [activeTab, setActiveTab] = useState<TabId>('home');

  const panel = useMemo(() => {
    switch (activeTab) {
      case 'home':
        return <HomePanel />;
      case 'profile':
        return <ProfilePanel />;
      case 'browserSession':
        return <BrowserSessionPanel />;
      case 'discover':
        return <DiscoverPanel />;
      case 'evaluate':
        return <EvaluatePanel />;
      case 'autoApply':
        return <AutoApplyPanel />;
      case 'pipeline':
        return <PipelinePanel />;
      case 'settings':
        return <SettingsPanel />;
      default:
        return null;
    }
  }, [activeTab]);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <header className="sidebar-brand">
          <p>Local-First Job Ops</p>
          <h2>Automa</h2>
        </header>
        <nav className="sidebar-nav">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={tab.id === activeTab ? 'tab active' : 'tab'}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </aside>
      <main className="content">
        <div className="content-frame">{panel}</div>
      </main>
    </div>
  );
}

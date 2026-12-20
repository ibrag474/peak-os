import { useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, BookOpen, Monitor, Search, Volume2, Wifi, X } from 'lucide-react';
import { Button, SidebarItem } from '@peak-os/ui';
import styles from './SettingsLayout.module.css';

export type SettingsCategory = 'wifi' | 'sound' | 'display';

export function categoryForSearch(query: string): SettingsCategory {
  const term = query.trim().toLowerCase();
  if (
    [
      'display',
      'screen',
      'brightness',
      'screen brightness',
      'resolution',
      'screen resolution',
    ].includes(term)
  )
    return 'display';
  return ['sound', 'volume', 'output volume'].includes(term) ? 'sound' : 'wifi';
}

export function SettingsLayout({
  children,
  query,
  onQuery,
  category,
  onCategory,
}: {
  children: (detailOpen: boolean) => ReactNode;
  query: string;
  onQuery: (query: string) => void;
  category: SettingsCategory;
  onCategory: (category: SettingsCategory) => void;
}) {
  const [mobilePane, setMobilePane] = useState<'category' | 'detail'>('detail');
  const search = useRef<HTMLInputElement>(null);
  const main = useRef<HTMLElement>(null);

  function openCategory(next: SettingsCategory) {
    onCategory(next);
    setMobilePane('detail');
    requestAnimationFrame(() =>
      main.current?.querySelector<HTMLElement>('[data-settings-page]:not([hidden]) h1')?.focus(),
    );
  }

  return (
    <div className={styles.shell} data-pane={mobilePane}>
      <aside className={styles.sidebar} aria-label="Settings sidebar">
        <div className={styles.brand}>
          <img src="/peak.svg" width="32" height="32" alt="" />
          <span>System Settings</span>
        </div>
        <form
          className={styles.search}
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            openCategory(categoryForSearch(query));
          }}
        >
          <Search size={16} aria-hidden="true" />
          <input
            ref={search}
            type="search"
            aria-label="Search settings and networks"
            placeholder="Search settings"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
          {query && (
            <Button
              aria-label="Clear search"
              variant="ghost"
              iconOnly
              onClick={() => {
                onQuery('');
                search.current?.focus();
              }}
            >
              <X size={15} aria-hidden="true" />
            </Button>
          )}
        </form>
        <nav className={styles.navigation} aria-label="Settings">
          <SidebarItem
            current={category === 'wifi'}
            icon={
              <span className={styles.categoryIcon}>
                <Wifi size={16} aria-hidden="true" />
              </span>
            }
            onClick={() => openCategory('wifi')}
          >
            Wi-Fi
          </SidebarItem>
          <SidebarItem
            current={category === 'sound'}
            icon={
              <span className={`${styles.categoryIcon} ${styles.accentIcon}`}>
                <Volume2 size={16} aria-hidden="true" />
              </span>
            }
            onClick={() => openCategory('sound')}
          >
            Sound
          </SidebarItem>
          <SidebarItem
            current={category === 'display'}
            icon={
              <span className={`${styles.categoryIcon} ${styles.accentIcon}`}>
                <Monitor size={16} aria-hidden="true" />
              </span>
            }
            onClick={() => openCategory('display')}
          >
            Display
          </SidebarItem>
        </nav>
        <footer className={styles.footer}>
          <a href="/docs/">
            <BookOpen size={17} aria-hidden="true" /> Documentation
          </a>
        </footer>
      </aside>
      <main className={styles.main} ref={main}>
        <div className={styles.mobileBar}>
          <Button
            variant="ghost"
            onClick={() => {
              setMobilePane('category');
              requestAnimationFrame(() => search.current?.focus());
            }}
          >
            <ArrowLeft size={17} aria-hidden="true" /> Settings
          </Button>
        </div>
        {children(mobilePane === 'detail')}
      </main>
    </div>
  );
}

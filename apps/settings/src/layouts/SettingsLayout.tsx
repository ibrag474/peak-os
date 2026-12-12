import { useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, BookOpen, FlaskConical, Search, Wifi, X } from 'lucide-react';
import { Button, SidebarItem } from '@peak-os/ui';
import styles from './SettingsLayout.module.css';

export function SettingsLayout({
  children,
  query,
  onQuery,
}: {
  children: ReactNode;
  query: string;
  onQuery: (query: string) => void;
}) {
  const [mobilePane, setMobilePane] = useState<'category' | 'detail'>('detail');
  const search = useRef<HTMLInputElement>(null);
  const main = useRef<HTMLElement>(null);

  function openWifi() {
    setMobilePane('detail');
    requestAnimationFrame(() => main.current?.querySelector('h1')?.focus());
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
            openWifi();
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
            current
            icon={
              <span className={styles.wifiIcon}>
                <Wifi size={16} aria-hidden="true" />
              </span>
            }
            onClick={openWifi}
          >
            Wi-Fi
          </SidebarItem>
        </nav>
        <footer className={styles.footer}>
          <a href="/docs/">
            <BookOpen size={17} aria-hidden="true" /> Documentation
          </a>
          <div className={styles.simulated}>
            <FlaskConical size={15} aria-hidden="true" /> Simulated hardware
          </div>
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
        {children}
      </main>
    </div>
  );
}

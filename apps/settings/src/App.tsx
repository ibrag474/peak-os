import { useState } from 'react';
import { SettingsLayout } from './layouts/SettingsLayout';
import { WifiPage } from './modules/wifi/WifiPage';

export function App() {
  const [query, setQuery] = useState('');
  return (
    <SettingsLayout query={query} onQuery={setQuery}>
      <WifiPage query={query} />
    </SettingsLayout>
  );
}

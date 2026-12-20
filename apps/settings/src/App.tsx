import { useState } from 'react';
import { SettingsLayout, categoryForSearch, type SettingsCategory } from './layouts/SettingsLayout';
import { DisplayPage } from './modules/display/DisplayPage';
import { SoundPage } from './modules/sound/SoundPage';
import { WifiPage } from './modules/wifi/WifiPage';

export function App() {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<SettingsCategory>('wifi');
  return (
    <SettingsLayout query={query} onQuery={setQuery} category={category} onCategory={setCategory}>
      {(detailOpen) => (
        <>
          <div data-settings-page hidden={category !== 'wifi'}>
            <WifiPage query={categoryForSearch(query) === 'wifi' ? query : ''} />
          </div>
          <SoundPage active={category === 'sound'} detailOpen={detailOpen} />
          <DisplayPage active={category === 'display'} detailOpen={detailOpen} />
        </>
      )}
    </SettingsLayout>
  );
}

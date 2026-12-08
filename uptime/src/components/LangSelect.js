import React from 'react';
import { t, setLang, getLang, LANGS, LANGUAGE_NAMES } from '../i18n';
import { supabase } from '../lib/env';

// Language picker (the same setting as the hub's; saved to the profile so push messages follow it too)
export default function LangSelect({ onChange }) {
  return (
    <select className="lang-select" value={getLang()} onChange={(e) => onChange(e.target.value)} aria-label={t('Language')}>
      {LANGS.map((code) => (
        <option key={code} value={code} lang={code}>{LANGUAGE_NAMES[code]}</option>
      ))}
    </select>
  );
}

export const saveLanguage = async (lang) => {
  setLang(lang);
  const { error } = await supabase.rpc('set_my_language', { p_language: lang });
  if (error) console.error('Could not save language:', error.message);
};

import { LANGS, LANGUAGE_NAMES, getLang, t } from '../i18n.js';

// Language picker. Each option is written in its own language so anyone can find theirs.
export default function LangSelect({ onChange, title, className = 'lang-select' }) {
  return (
    <select
      className={className}
      value={getLang()}
      onChange={(e) => onChange(e.target.value)}
      aria-label={t('Language')}
      title={title || t('Language for screens and the messages you receive')}
    >
      {LANGS.map((code) => (
        <option key={code} value={code} lang={code}>
          {LANGUAGE_NAMES[code]}
        </option>
      ))}
    </select>
  );
}

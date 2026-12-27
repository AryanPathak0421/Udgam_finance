export const LANGUAGES = [
  { code: 'en', label: 'English', native: 'English' },
  { code: 'hi', label: 'Hindi', native: 'हिन्दी' },
  { code: 'mr', label: 'Marathi', native: 'मराठी' },
  { code: 'gu', label: 'Gujarati', native: 'ગુજરાતી' },
  { code: 'bn', label: 'Bengali', native: 'বাংলা' },
  { code: 'ta', label: 'Tamil', native: 'தமிழ்' },
  { code: 'te', label: 'Telugu', native: 'తెలుగు' },
  { code: 'kn', label: 'Kannada', native: 'ಕನ್ನಡ' },
  { code: 'pa', label: 'Punjabi', native: 'ਪੰਜਾਬੀ' },
];

const KEY = 'udgam_app_lang';
export const LANGUAGE_EVENT = 'udgam-language';

export const getLanguage = (pathname) => {
  try {
    const v = localStorage.getItem(KEY);
    if (LANGUAGES.some((l) => l.code === v)) return v;
  } catch {
    /* ignore storage error */
  }
  const p = pathname || (typeof window !== 'undefined' ? window.location.pathname : '');
  return /^\/member/.test(p) ? 'hi' : 'en';
};

export const setLanguage = (code) => {
  try {
    localStorage.setItem(KEY, code);
  } catch {
    /* ignore storage error */
  }
  window.dispatchEvent(new CustomEvent(LANGUAGE_EVENT, { detail: code }));
};

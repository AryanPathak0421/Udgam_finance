import mongoose from 'mongoose';

/**
 * One translated UI string cached permanently per (version, language, source).
 */
const translationCacheSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    lang: { type: String, required: true },
    source: { type: String, required: true },
    text: { type: String, required: true },
  },
  { timestamps: true }
);

export const TranslationCache = mongoose.model('TranslationCache', translationCacheSchema);

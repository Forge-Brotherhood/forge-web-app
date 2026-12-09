/**
 * Translation ID Mappings
 *
 * Maps Forge translation codes to provider-specific IDs.
 */

import { BibleProviderError, type BibleProviderType } from './types';

/**
 * Forge-supported translations.
 *
 * Note: BSB is only available via AO Lab provider.
 * NLT is only available via api.bible provider.
 */
export const SUPPORTED_TRANSLATIONS = ['BSB', 'KJV', 'WEB', 'ASV', 'NLT'] as const;
export type SupportedTranslation = (typeof SUPPORTED_TRANSLATIONS)[number];

/**
 * AO Lab translation IDs.
 * From: https://bible.helloao.org/api/available_translations.json
 *
 * NLT is not available on AO Lab.
 */
export const AO_LAB_TRANSLATION_IDS: Partial<Record<SupportedTranslation, string>> = {
  BSB: 'BSB',
  KJV: 'eng_kjv',
  WEB: 'ENGWEBP',
  ASV: 'eng_asv',
};

/**
 * api.bible translation IDs.
 * Retrieved via: GET https://rest.api.bible/v1/bibles
 *
 * BSB is not available on api.bible.
 */
export const API_BIBLE_TRANSLATION_IDS: Partial<Record<SupportedTranslation, string>> = {
  KJV: 'de4e12af7f28f599-01', // King James (Authorised) Version
  WEB: '9879dbb7cfe39e4d-01', // World English Bible
  ASV: '06125adad2d5898a-01', // The Holy Bible, American Standard Version
  NLT: 'd6e14a625393b4da-01', // New Living Translation
};

/**
 * Get provider-specific translation ID.
 */
export function getProviderTranslationId(
  provider: BibleProviderType,
  translation: string
): string {
  const normalized = translation.trim().toUpperCase() as SupportedTranslation;

  const ids = provider === 'aolab' ? AO_LAB_TRANSLATION_IDS : API_BIBLE_TRANSLATION_IDS;
  const id = isTranslationSupported(normalized) ? ids[normalized] : undefined;
  if (!id) {
    throw new BibleProviderError(
      `Translation ${normalized || '(empty)'} is not supported by ${provider}`,
      400,
      provider
    );
  }
  return id;
}

/**
 * Check if a translation is supported.
 */
export function isTranslationSupported(translation: string): boolean {
  const normalized = translation.trim().toUpperCase();
  return SUPPORTED_TRANSLATIONS.includes(normalized as SupportedTranslation);
}

/**
 * Translations actually available on each provider (no fallbacks).
 * Used by /api/bible/translations endpoint to return provider-specific options.
 */
export const AO_LAB_AVAILABLE_TRANSLATIONS = ['BSB', 'KJV', 'WEB', 'ASV'] as const;
export const API_BIBLE_AVAILABLE_TRANSLATIONS = ['NLT', 'KJV', 'WEB', 'ASV'] as const;

/**
 * Get available translations for a provider.
 */
export function getAvailableTranslations(provider: BibleProviderType): readonly string[] {
  if (provider === 'aolab') {
    return AO_LAB_AVAILABLE_TRANSLATIONS;
  }
  if (provider === 'apibible') {
    return API_BIBLE_AVAILABLE_TRANSLATIONS;
  }
  return SUPPORTED_TRANSLATIONS;
}

/**
 * Get the default translation for a provider.
 */
export function getDefaultTranslation(provider: BibleProviderType): string {
  if (provider === 'aolab') {
    return 'BSB';
  }
  if (provider === 'apibible') {
    return 'NLT';
  }
  return 'BSB';
}

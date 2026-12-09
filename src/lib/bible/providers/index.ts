/**
 * Bible Provider Factory
 *
 * Routes each translation to a provider that actually supplies it.
 */

import { type BibleProvider, type BibleProviderType, BibleProviderError } from './types';
import { AoLabBibleProvider } from './aoLabProvider';
import { ApiBibleProvider } from './apiBibleProvider';
import {
  SUPPORTED_TRANSLATIONS,
  AO_LAB_AVAILABLE_TRANSLATIONS,
  getDefaultTranslation,
  isTranslationSupported,
} from './translationMaps';

// Re-export types and utilities
export { type BibleProvider, type BibleProviderType, BibleProviderError } from './types';
export {
  SUPPORTED_TRANSLATIONS,
  type SupportedTranslation,
  getAvailableTranslations,
  getDefaultTranslation,
  isTranslationSupported,
} from './translationMaps';

/**
 * Default provider when BIBLE_API_PROVIDER is not set.
 */
const DEFAULT_PROVIDER: BibleProviderType = 'aolab';

/**
 * Cached provider instance.
 */
const cachedProviders = new Map<BibleProviderType, BibleProvider>();

/**
 * Preferred provider for translations available from both sources.
 * BSB and NLT always use their own providers, regardless of this setting.
 */
export function getCurrentProviderType(): BibleProviderType {
  const envProvider = process.env.BIBLE_API_PROVIDER?.toLowerCase().trim();

  if (envProvider === 'apibible' || envProvider === 'api.bible') {
    return 'apibible';
  }

  if (envProvider === 'aolab' || envProvider === 'ao-lab' || envProvider === 'helloao') {
    return 'aolab';
  }

  // Default to aolab if not specified or unrecognized
  return DEFAULT_PROVIDER;
}

/**
 * Create a new provider instance for the given type.
 */
function createProvider(type: BibleProviderType): BibleProvider {
  switch (type) {
    case 'aolab':
      return new AoLabBibleProvider();
    case 'apibible':
      return new ApiBibleProvider();
    default:
      throw new BibleProviderError(
        `Unknown Bible provider type: ${type}`,
        500,
        'factory'
      );
  }
}

/**
 * Translations enabled by the server's configured credentials.
 */
export function getEnabledTranslations(): readonly string[] {
  return process.env.API_BIBLE_KEY?.trim()
    ? SUPPORTED_TRANSLATIONS
    : AO_LAB_AVAILABLE_TRANSLATIONS;
}

export function getDefaultBibleTranslation(): string {
  const preferred = getDefaultTranslation(getCurrentProviderType());
  return getEnabledTranslations().includes(preferred) ? preferred : 'BSB';
}

/** Get a provider for the requested translation, without substituting another Bible. */
export function getBibleProvider(translation: string): BibleProvider {
  const normalized = translation.trim().toUpperCase();
  if (!isTranslationSupported(normalized)) {
    throw new BibleProviderError(`Unsupported Bible translation: ${normalized || '(empty)'}`, 400, 'factory');
  }

  const currentType = normalized === 'BSB'
    ? 'aolab'
    : normalized === 'NLT'
      ? 'apibible'
      : process.env.API_BIBLE_KEY?.trim() ? getCurrentProviderType() : 'aolab';

  let provider = cachedProviders.get(currentType);
  if (!provider) {
    provider = createProvider(currentType);
    cachedProviders.set(currentType, provider);
    console.log(`[BibleProvider] Using ${currentType} provider`);
  }
  return provider;
}

/**
 * Reset the cached provider (useful for testing).
 */
export function resetBibleProvider(): void {
  cachedProviders.clear();
}

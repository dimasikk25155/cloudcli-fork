import type { LLMProvider } from '../../types/app';
import ClaudeLogo from './ClaudeLogo';
import CodexLogo from './CodexLogo';
import CursorLogo from './CursorLogo';
import GeminiLogo from './GeminiLogo';
import GrokLogo from './GrokLogo';
import KimiLogo from './KimiLogo';
import OpenCodeLogo from './OpenCodeLogo';
import QwenLogo from './QwenLogo';

const QWEN_MODEL_PATTERN = /(?:^|[-_/])qwen/i;

export function isQwenModel(model?: string | null): boolean {
  return typeof model === 'string' && QWEN_MODEL_PATTERN.test(model.trim());
}

export function resolveLogoProvider(
  provider?: LLMProvider | string | null,
  model?: string | null,
): string {
  if (provider === 'qwen') {
    return 'qwen';
  }
  if ((provider === 'claude' || !provider) && isQwenModel(model)) {
    return 'qwen';
  }
  return provider || 'claude';
}

type SessionProviderLogoProps = {
  provider?: LLMProvider | string | null;
  model?: string | null;
  className?: string;
};

export default function SessionProviderLogo({
  provider = 'claude',
  model,
  className = 'w-5 h-5',
}: SessionProviderLogoProps) {
  const effective = resolveLogoProvider(provider, model);

  if (effective === 'qwen') {
    return <QwenLogo className={className} />;
  }

  if (effective === 'cursor') {
    return <CursorLogo className={className} />;
  }

  if (effective === 'codex') {
    return <CodexLogo className={className} />;
  }

  if (effective === 'opencode') {
    return <OpenCodeLogo className={className} />;
  }

  if (effective === 'kimi') {
    return <KimiLogo className={className} />;
  }

  if (effective === 'gemini') {
    return <GeminiLogo className={className} />;
  }

  if (effective === 'grok') {
    return <GrokLogo className={className} />;
  }

  return <ClaudeLogo className={className} />;
}

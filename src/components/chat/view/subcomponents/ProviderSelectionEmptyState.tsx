import React, { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import type {
  ProjectSession,
  LLMProvider,
  ProviderModelsDefinition,
} from "../../../../types/app";
import SessionProviderLogo from "../../../llm-logo-provider/SessionProviderLogo";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  Card,
} from "../../../../shared/view/ui";
import { applyProviderModel } from "../../utils/providerModelState";
import { LOCAL_MODEL_GROUP_LABEL, isLocalModelId, stripLocalModelPrefix } from "../../../../utils/providerSelectionPolicy";
import { readOpenCodeModelsVisible, subscribeOpenCodeModelsVisible } from "../../utils/openCodeModelMenu";
import { buildEmptyStateModelGroups, type EmptyStateModelGroup, type ProviderAuthCatalog } from "../../utils/composerModelMenu";
import NewYearTreeEmblem from "../../../branding/NewYearTreeEmblem";

import FirstTaskHints from "./FirstTaskHints";

const MOD_KEY =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

// cmdk's default filter is fuzzy (loose character-subsequence scoring), which
// surfaces unrelated models — e.g. searching "chatgpt" also matched "Fable".
// Require every whitespace-separated search token to appear as a literal
// substring instead, so "claude 4.5" still matches "Anthropic Claude Haiku 4.5"
// but "chatgpt" only matches models that actually contain it.
function modelSearchFilter(value: string, search: string): number {
  const haystack = value.toLowerCase();
  const tokens = search.toLowerCase().split(/\s+/).filter(Boolean);
  return tokens.every((token) => haystack.includes(token)) ? 1 : 0;
}

type ProviderSelectionEmptyStateProps = {
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  provider: LLMProvider;
  setProvider: (next: LLMProvider) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement>;
  claudeModel: string;
  setClaudeModel: (model: string) => void;
  cursorModel: string;
  setCursorModel: (model: string) => void;
  codexModel: string;
  setCodexModel: (model: string) => void;
  opencodeModel: string;
  setOpenCodeModel: (model: string) => void;
  kimiModel: string;
  setKimiModel: (model: string) => void;
  geminiModel: string;
  setGeminiModel: (model: string) => void;
  grokModel: string;
  setGrokModel: (model: string) => void;
  providerModelCatalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>;
  providerAuthCatalog?: ProviderAuthCatalog;
  providerModelsLoading: boolean;
  onSelectDraftModel?: (providerId: LLMProvider, modelValue: string) => void;
  onShowSettings?: () => void;
};

function getModelConfig(
  p: LLMProvider,
  catalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>,
): ProviderModelsDefinition {
  const entry = catalog[p];
  return entry ?? { OPTIONS: [], DEFAULT: "" };
}

function getCurrentModel(
  p: LLMProvider,
  c: string,
  cu: string,
  co: string,
  o: string,
  k: string,
  g: string,
  gr: string,
) {
  if (p === "claude") return c;
  if (p === "codex") return co;
  if (p === "opencode") return o;
  if (p === "kimi") return k;
  if (p === "gemini") return g;
  if (p === "grok") return gr;
  return cu;
}

function getProviderDisplayName(p: LLMProvider) {
  if (p === "claude") return "Claude";
  if (p === "cursor") return "Cursor";
  if (p === "codex") return "Codex";
  if (p === "opencode") return "OpenCode";
  if (p === "kimi") return "Kimi";
  if (p === "gemini") return "Antigravity";
  if (p === "grok") return "Grok";
  return "Claude";
}

export default function ProviderSelectionEmptyState({
  selectedSession,
  currentSessionId,
  provider,
  setProvider,
  textareaRef,
  claudeModel,
  setClaudeModel,
  cursorModel,
  setCursorModel,
  codexModel,
  setCodexModel,
  opencodeModel,
  setOpenCodeModel,
  kimiModel,
  setKimiModel,
  geminiModel,
  setGeminiModel,
  grokModel,
  setGrokModel,
  providerModelCatalog,
  providerAuthCatalog,
  providerModelsLoading,
  onSelectDraftModel,
  onShowSettings,
}: ProviderSelectionEmptyStateProps) {
  const { t } = useTranslation("chat");
  const [dialogOpen, setDialogOpen] = useState(false);
  const showOpenCodeModels = useSyncExternalStore(
    subscribeOpenCodeModelsVisible,
    readOpenCodeModelsVisible,
    () => false,
  );

  const visibleProviderGroups = useMemo<EmptyStateModelGroup[]>(() => {
    return buildEmptyStateModelGroups({
      providerModelCatalog,
      providerAuthCatalog,
      showOpenCodeModels,
      providerModelsLoading,
    });
  }, [providerModelCatalog, providerAuthCatalog, showOpenCodeModels, providerModelsLoading]);

  const currentModel = getCurrentModel(
    provider,
    claudeModel,
    cursorModel,
    codexModel,
    opencodeModel,
    kimiModel,
    geminiModel,
    grokModel,
  );

  const currentModelLabel = useMemo(() => {
    const config = getModelConfig(provider, providerModelCatalog);
    const found = config.OPTIONS.find(
      (o: { value: string; label: string }) => o.value === currentModel,
    );
    const raw = found?.label || currentModel;
    return isLocalModelId(currentModel) ? stripLocalModelPrefix(raw) : raw;
  }, [provider, currentModel, providerModelCatalog]);

  const setModelForProvider = useCallback(
    (providerId: LLMProvider, modelValue: string) => {
      applyProviderModel(providerId, modelValue, {
        claude: (model) => {
          setClaudeModel(model);
          localStorage.setItem("claude-model", model);
        },
        cursor: (model) => {
          setCursorModel(model);
          localStorage.setItem("cursor-model", model);
        },
        codex: (model) => {
          setCodexModel(model);
          localStorage.setItem("codex-model", model);
        },
        opencode: (model) => {
          setOpenCodeModel(model);
          localStorage.setItem("opencode-model", model);
        },
        kimi: (model) => {
          setKimiModel(model);
          localStorage.setItem("kimi-model", model);
        },
        gemini: (model) => {
          setGeminiModel(model);
          localStorage.setItem("gemini-model", model);
        },
        grok: (model) => {
          setGrokModel(model);
          localStorage.setItem("grok-model", model);
        },
      });
    },
    [setClaudeModel, setCursorModel, setCodexModel, setOpenCodeModel, setKimiModel, setGeminiModel, setGrokModel],
  );

  const handleModelSelect = useCallback(
    (providerId: LLMProvider, modelValue: string) => {
      if (onSelectDraftModel) {
        onSelectDraftModel(providerId, modelValue);
      } else {
        setProvider(providerId);
        localStorage.setItem("selected-provider", providerId);
        setModelForProvider(providerId, modelValue);
      }
      setDialogOpen(false);
      setTimeout(() => textareaRef.current?.focus(), 100);
    },
    [onSelectDraftModel, setProvider, setModelForProvider, textareaRef],
  );

  if (!selectedSession && !currentSessionId) {
    return (
      <div className="flex h-full items-center justify-center px-4">
        <div className="w-full max-w-[34.25rem]">
          <div className="mb-6 text-center sm:mb-8">
            <NewYearTreeEmblem />
            <h2 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
              {t("providerSelection.title")}
            </h2>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {t("providerSelection.description")}
            </p>
          </div>

          <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <DialogTrigger asChild>
              <Card
                className="group mx-auto max-w-xs cursor-pointer border-border/60 transition-all duration-150 hover:border-border hover:shadow-md active:scale-[0.99]"
                role="button"
                tabIndex={0}
              >
                <div className="flex items-center gap-2 p-3">
                  <SessionProviderLogo
                    provider={provider}
                    model={currentModel}
                    className="h-5 w-5 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <span className="text-xs font-semibold text-foreground">
                        {provider === "claude" && isLocalModelId(currentModel)
                          ? LOCAL_MODEL_GROUP_LABEL
                          : getProviderDisplayName(provider)}
                      </span>
                      <span className="text-xs text-muted-foreground">·</span>
                      <span className="truncate text-xs text-foreground">
                        {currentModelLabel}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {t("providerSelection.clickToChange", {
                        defaultValue: "Нажмите, чтобы сменить модель",
                      })}
                    </p>
                  </div>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-y-0.5" />
                </div>
              </Card>
            </DialogTrigger>

            <DialogContent className="max-w-md overflow-hidden p-0">
              <DialogTitle>Model Selector</DialogTitle>
              <div className="border-b border-border/60 bg-muted/20 px-4 py-3">
                <p className="text-sm font-semibold text-foreground">Choose a model</p>
              </div>
              <Command filter={modelSearchFilter}>
                <CommandInput
                  placeholder={t("providerSelection.searchModels", {
                    defaultValue: "Search models...",
                  })}
                />
                <CommandList className="max-h-[350px]">
                  <CommandEmpty>
                    {t("providerSelection.noModelsFound", {
                      defaultValue: "No models found.",
                    })}
                  </CommandEmpty>
                  {visibleProviderGroups.map((group, idx) => (
                    <CommandGroup
                      key={group.key}
                      className={
                        idx > 0
                          ? "border-t border-border/40 [&_[cmdk-group-heading]]:mt-1 [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider"
                          : "[&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider"
                      }
                      heading={
                        <span className="flex items-center gap-1.5">
                          <SessionProviderLogo
                            provider={group.providerId}
                            model={group.name === LOCAL_MODEL_GROUP_LABEL ? group.models[0]?.value : undefined}
                            className="h-3.5 w-3.5 shrink-0"
                          />
                          {group.name}
                        </span>
                      }
                    >
                      {group.models.length === 0 && providerModelsLoading ? (
                        <CommandItem disabled className="ml-4 border-l border-border/40 pl-4 text-muted-foreground">
                          {t("providerSelection.loadingModels", { defaultValue: "Loading models…" })}
                        </CommandItem>
                      ) : null}
                      {group.models.map((model) => {
                        const isSelected = provider === group.providerId && currentModel === model.value;
                        return (
                          <CommandItem
                            key={`${group.key}-${model.value}`}
                            value={`${group.name} ${model.label} ${model.description || ''}`}
                            onSelect={() => handleModelSelect(group.providerId, model.value)}
                            className="ml-4 border-l border-border/40 pl-4"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate">{model.label}</div>
                              {/* 
                              // * Temporarly commented out because the description of models from claude 
                              // * was a bit inconsistent.  Will return it back when it becomes more consistent.
                              */}
                              {/* {model.description && (
                                <div className="truncate text-xs text-muted-foreground">
                                  {model.description}
                                </div>
                              )} */}
                            </div>
                            {isSelected && (
                              <Check className="ml-auto h-4 w-4 shrink-0 text-primary" />
                            )}
                          </CommandItem>
                        );
                      })}
                    </CommandGroup>
                  ))}
                </CommandList>
              </Command>
            </DialogContent>
          </Dialog>

          {/* Человеческое имя, а не id из каталога: строка «Готов использовать
              Grok с grok-4.7-build-fast» ничего Диме не говорит. Тот же лейбл,
              что и в карточке выше. */}
          <p className="mt-4 text-center text-sm text-muted-foreground/70">
            {
              {
                claude: t("providerSelection.readyPrompt.claude", {
                  model: currentModelLabel,
                }),
                cursor: t("providerSelection.readyPrompt.cursor", {
                  model: currentModelLabel,
                }),
                codex: t("providerSelection.readyPrompt.codex", {
                  model: currentModelLabel,
                }),
                opencode: t("providerSelection.readyPrompt.opencode", {
                  model: currentModelLabel,
                  defaultValue: "Ready with OpenCode {{model}}",
                }),
                kimi: t("providerSelection.readyPrompt.kimi", {
                  model: currentModelLabel,
                  defaultValue: "Ready with Kimi {{model}}",
                }),
                gemini: t("providerSelection.readyPrompt.gemini", {
                  model: currentModelLabel,
                  defaultValue: "Ready with Gemini {{model}}",
                }),
                grok: t("providerSelection.readyPrompt.grok", {
                  model: currentModelLabel,
                  defaultValue: "Ready with Grok {{model}}",
                }),
              }[provider]
            }
          </p>

          <p className="mt-3 hidden items-center justify-center gap-1.5 text-center text-xs text-muted-foreground/60 md:flex">
            <Trans
              ns="chat"
              i18nKey="providerSelection.pressToSearch"
              values={{ shortcut: MOD_KEY === "⌘" ? "⌘K" : "Ctrl+K" }}
              components={{
                kbd: (
                  <kbd className="inline-flex items-center gap-0.5 rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px]" />
                ),
              }}
            />
          </p>

          <FirstTaskHints textareaRef={textareaRef} onShowSettings={onShowSettings} />
        </div>
      </div>
    );
  }

  if (selectedSession) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="max-w-[34.25rem] px-6 text-center">
          <NewYearTreeEmblem />
          <p className="mb-1.5 text-lg font-semibold text-foreground">
            {t("session.continue.title")}
          </p>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t("session.continue.description")}
          </p>
          <FirstTaskHints textareaRef={textareaRef} onShowSettings={onShowSettings} />
        </div>
      </div>
    );
  }

  return null;
}
